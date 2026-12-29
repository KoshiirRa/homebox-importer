import express from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeBarcode, parseLookupIdentifier } from "./barcode.js";
import { lookupBook } from "./books.js";
import { normalizeIsbn, validatedIsbn } from "./isbn.js";
import { lookupMedia } from "./media.js";
import { HomeboxClient } from "./homebox.js";
import { assertUuid, validateBookImport, validateItemImport } from "./import-validation.js";
import { lookupBookCover } from "./vision.js";
import { correlationId, OperationalError, safeError } from "./operational-errors.js";
import { activeCoverServices, providerConfig } from "./provider-config.js";
import {
  createRateLimiter,
  DEFAULT_COVER_RATE_LIMIT_MAX,
  DEFAULT_LOOKUP_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  rateLimitConfig
} from "./rate-limit.js";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join("; ");

function normalizeCoverServices(coverLookup, coverServices) {
  if (!coverLookup) {
    return { imageProcessors: [], catalogProviders: [] };
  }
  if (!coverServices) {
    return { imageProcessors: [], catalogProviders: ["Google Books", "Open Library"] };
  }
  return {
    imageProcessors: Array.isArray(coverServices.imageProcessors) ? [...coverServices.imageProcessors] : [],
    catalogProviders: Array.isArray(coverServices.catalogProviders) ? [...coverServices.catalogProviders] : []
  };
}

// Writes one structured log line for every terminal lookup or import event.
function emitEvent(logger, event) {
  logger.info(JSON.stringify({ timestamp: new Date().toISOString(), ...event }));
}

function lookupSummary({ workflow, identifier, result, startedAt, correlationId: id }) {
  const matches = Array.isArray(result) ? result : result?.matches ?? [];
  return {
    event: "lookup.succeeded",
    workflow,
    identifier,
    provider: matches[0]?.provider || "none",
    resultCount: matches.length,
    durationMs: Date.now() - startedAt,
    correlationId: id
  };
}

function failureSummary({ workflow, identifier, error, startedAt, correlationId: id }) {
  return {
    event: "lookup.failed", workflow, ...(error.code !== "invalid_identifier" && identifier ? { identifier } : {}),
    failureCode: error.code, providerAttempts: error.attempts ?? [],
    durationMs: Date.now() - startedAt, correlationId: id
  };
}

function asBookCandidates(result, lookupIdentifier = "", identifierless = false) {
  const validatedLookupIsbn = identifierless ? "" : validatedIsbn(lookupIdentifier);
  const decorate = item => ({
    ...item,
    mediaType: "Book",
    lookupIdentifier: validatedLookupIsbn,
    ...(identifierless && item.isbn ? { catalogCandidateIsbn: item.isbn, isbn: "" } : {})
  });
  if (Array.isArray(result)) return result.map(decorate);
  return { ...result, matches: (result.matches ?? []).map(decorate) };
}

function safeLogString(value, fallback = "unknown") {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 100) : fallback;
}

function importFailureSummary({ workflow, identifier, provider, provenance, details = {}, error, startedAt, correlationId: id }) {
  return {
    event: "import.failed", workflow, ...(identifier ? { identifier } : {}),
    provider: safeLogString(provider), provenance: safeLogString(provenance),
    ...details, failureCode: error.code || "homebox_failure", durationMs: Date.now() - startedAt, correlationId: id
  };
}

async function runImport({ response, next, logger, workflow, identifier, provider, provenance, destinationId = () => "", details = () => ({}), operation }) {
  const startedAt = Date.now();
  const id = correlationId();
  response.set("x-correlation-id", id);
  try {
    const entity = await operation();
    emitEvent(logger, {
      event: "import.succeeded", workflow, ...(identifier() ? { identifier: identifier() } : {}),
      provider: safeLogString(provider()), provenance: safeLogString(provenance()), ...details(), destinationId: entity.destinationId,
      entityId: entity.id, assetId: entity.assetId || "", quantity: Number(entity.quantity ?? 1),
      durationMs: Date.now() - startedAt, correlationId: id
    });
    response.status(201).json(entity);
  } catch (caught) {
    if (caught instanceof OperationalError && caught.code === "import_incomplete" && caught.details?.entityId) {
      const entity = caught.details.entity ?? { id: caught.details.entityId, assetId: caught.details.assetId || "" };
      const destId = destinationId();
      emitEvent(logger, {
        event: "import.partial",
        workflow,
        ...(identifier() ? { identifier: identifier() } : {}),
        provider: safeLogString(provider()),
        provenance: safeLogString(provenance()),
        ...details(),
        ...(destId ? { destinationId: destId } : {}),
        entityId: caught.details.entityId,
        assetId: caught.details.assetId || "",
        failureCode: "import_incomplete",
        durationMs: Date.now() - startedAt,
        correlationId: id
      });
      response.status(207).json({
        partial: true,
        code: "import_incomplete",
        error: caught.message,
        entityId: caught.details.entityId,
        assetId: caught.details.assetId || "",
        ...(destId ? { destinationId: destId } : {}),
        entity: { ...entity, ...(destId ? { destinationId: destId } : {}) },
        correlationId: id
      });
      return;
    }
    const error = caught instanceof OperationalError ? caught : new OperationalError(
      "homebox_failure", `HomeBox could not create the ${workflow === "book" ? "book" : "item"}`, { status: 502, cause: caught }
    );
    emitEvent(logger, importFailureSummary({ workflow, identifier: identifier(), provider: provider(), provenance: provenance(), details: details(), error, startedAt, correlationId: id }));
    error.correlationId = id;
    next(error);
  }
}

async function runLookup({ request, response, next, logger, workflow, identifier, operation }) {
  const startedAt = Date.now();
  const id = correlationId();
  response.set("x-correlation-id", id);
  try {
    const result = await operation();
    emitEvent(logger, lookupSummary({ workflow, identifier: identifier(), result, startedAt, correlationId: id }));
    response.json(result);
  } catch (caught) {
    const error = caught instanceof OperationalError ? caught : safeError(caught);
    emitEvent(logger, failureSummary({ workflow, identifier: identifier(), error, startedAt, correlationId: id }));
    error.correlationId = id;
    error.unexpected = !(caught instanceof OperationalError);
    next(error);
  }
}

export function createApp({
  homebox,
  bookLookup = lookupBook,
  mediaLookup = lookupMedia,
  coverLookup = null,
  coverServices = null,
  rateLimits = {},
  logger = console
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.use((_request, response, next) => {
    response.set({
      "Content-Security-Policy": CONTENT_SECURITY_POLICY,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer"
    });
    next();
  });

  const exposedCoverServices = normalizeCoverServices(coverLookup, coverServices);
  const sharedLimiterOptions = {
    ...(rateLimits.now ? { now: rateLimits.now } : {}),
    ...(rateLimits.keyGenerator ? { keyGenerator: rateLimits.keyGenerator } : {})
  };
  const lookupLimiter = createRateLimiter({
    windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    max: DEFAULT_LOOKUP_RATE_LIMIT_MAX,
    message: "Too many lookup requests. Try again shortly.",
    ...sharedLimiterOptions,
    ...(rateLimits.lookup ?? {})
  });
  const coverLimiter = createRateLimiter({
    windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    max: DEFAULT_COVER_RATE_LIMIT_MAX,
    message: "Too many cover upload requests. Try again shortly.",
    ...sharedLimiterOptions,
    ...(rateLimits.cover ?? {})
  });

  // Rate-limit cover uploads before parsing large JSON image bodies.
  app.post("/api/books/cover", coverLimiter);
  app.use(express.json({ limit: "6mb" }));

  app.get("/api/health", async (_request, response, next) => {
    try {
      const status = await homebox.status();
      response.json({
        ok: true,
        homebox: { health: status.health, version: status.build?.version },
        features: {
          coverLookup: Boolean(coverLookup),
          coverServices: exposedCoverServices
        }
      });
    } catch (error) { next(error); }
  });

  app.get("/api/locations", async (_request, response, next) => {
    try { response.json(await homebox.locations()); } catch (error) { next(error); }
  });

  app.get("/api/label-destinations", async (_request, response, next) => {
    try { response.json(await homebox.labelDestinations()); } catch (error) { next(error); }
  });

  app.get("/api/boxes/:id", async (request, response, next) => {
    try {
      const boxId = assertUuid(request.params.id, "id", "Box ID");
      response.json(await homebox.boxContents(boxId));
    } catch (error) { next(error); }
  });

  app.get("/api/books/:isbn", lookupLimiter, async (request, response, next) => {
    await runLookup({ request, response, next, logger, workflow: "book",
      identifier: () => normalizeIsbn(request.params.isbn), operation: async () => asBookCandidates(await bookLookup(request.params.isbn), request.params.isbn) });
  });

  app.get("/api/lookup/:barcode", lookupLimiter, async (request, response, next) => {
    const parsed = parseLookupIdentifier(request.params.barcode, { format: request.query.format });
    const isBook = parsed?.kind === "book";
    await runLookup({
      request,
      response,
      next,
      logger,
      workflow: isBook ? "book" : "media",
      identifier: () => parsed?.identifier ?? "",
      operation: async () => {
        if (!parsed) {
          throw new OperationalError("invalid_identifier", "Enter a valid ISBN, UPC, EAN, or GTIN barcode", { status: 400 });
        }
        return isBook
          ? asBookCandidates(await bookLookup(parsed.identifier), parsed.identifier)
          : mediaLookup(parsed.identifier);
      }
    });
  });

  app.post("/api/books/cover", async (request, response, next) => {
    const { image, barcode, identifierless = false } = request.body ?? {};
    await runLookup({ request, response, next, logger, workflow: "cover",
      identifier: () => normalizeIsbn(barcode), operation: async () => {
        if (!coverLookup) throw new OperationalError("provider_unavailable", "Cover scanning is not configured", { status: 503 });
        if (!image) throw new OperationalError("invalid_identifier", "Choose a book cover photo", { status: 400 });
        return asBookCandidates(await coverLookup(image, barcode), barcode, Boolean(identifierless));
      } });
  });

  app.post("/api/import/books", async (request, response, next) => {
    const { book, parentId } = request.body ?? {};
    let validated = null;
    const providerIsbn = typeof book?.isbn === "string" ? normalizeIsbn(book.isbn) : "";
    const scannedIsbn = typeof book?.lookupIdentifier === "string" ? normalizeIsbn(book.lookupIdentifier) : "";
    const identifier = () => validated?.isbn ?? (providerIsbn || scannedIsbn);
    await runImport({
      response, next, logger, workflow: "book", identifier,
      provider: () => book?.provider || "unknown",
      provenance: () => book?.provenance || "provider_candidate",
      destinationId: () => validated?.parentId || "",
      details: () => ({ identifierProvenance: validated?.identifierProvenance ?? (providerIsbn ? "provider" : scannedIsbn ? "scan" : "none") }),
      operation: async () => {
        validated = validateBookImport({ book, parentId });
        const { identifierProvenance: _provenance, ...bookPayload } = validated;
        const entity = await homebox.createBook(bookPayload);
        return { ...entity, destinationId: validated.parentId };
      }
    });
  });

  app.post("/api/import/items", async (request, response, next) => {
    const { item, parentId } = request.body ?? {};
    let validated = null;
    await runImport({
      response, next, logger, workflow: "media",
      identifier: () => validated?.barcode ?? (typeof item?.barcode === "string" ? normalizeBarcode(item.barcode) : ""),
      provider: () => item?.provider || "unknown",
      provenance: () => item?.provenance || "provider_candidate",
      destinationId: () => validated?.parentId || "",
      operation: async () => {
        validated = validateItemImport({ item, parentId });
        const entity = await homebox.createInventoryItem(validated);
        return { ...entity, destinationId: validated.parentId };
      }
    });
  });

  app.use("/api", (_request, response) => {
    response.status(404).json({ error: "API endpoint not found", code: "not_found" });
  });

  const publicDirectory = fileURLToPath(new URL("../public", import.meta.url));
  const indexHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  app.use(express.static(publicDirectory));
  app.get("/{*path}", (_request, response) => response.type("html").send(indexHtml));
  app.use((error, _request, response, _next) => {
    if (error.unexpected) logger.error?.(error.stack || "Unexpected lookup defect");
    response.status(error.status || 502).json({
      error: error.message || "Unexpected integration error",
      ...(error.code ? { code: error.code } : {}),
      ...(error.correlationId ? { correlationId: error.correlationId } : {}),
      ...(error.details ? error.details : {})
    });
  });
  return app;
}

export function createConfiguredApp(env = process.env) {
  const config = providerConfig(env);
  const homebox = new HomeboxClient(config.homebox);
  const bookLookup = isbn => lookupBook(isbn, fetch, config.books);
  const mediaLookup = barcode => lookupMedia(barcode, fetch, config.media);
  const coverLookup = config.cover
    ? (image, barcode) => lookupBookCover(image, barcode, fetch, config.cover)
    : null;
  const coverServices = activeCoverServices(config.cover);
  const rateLimits = rateLimitConfig(env);
  return createApp({ homebox, bookLookup, mediaLookup, coverLookup, coverServices, rateLimits });
}
