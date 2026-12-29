import { validatedIsbn } from "./isbn.js";

export function coverOutcome(result = {}) {
  const text = String(result.text ?? "").trim();
  const matchCount = Array.isArray(result.matches) ? result.matches.length : 0;

  if (matchCount) {
    return {
      message: result.draft?.source === "gemini"
        ? `AI-assisted cover metadata and ${matchCount} possible catalog match${matchCount === 1 ? "" : "es"} found. Review every value before adding.`
        : `${matchCount} possible cover match${matchCount === 1 ? "" : "es"} found. Review before adding.`,
      kind: "success",
      text
    };
  }
  if (!text && result.draft?.source !== "gemini") {
    return {
      message: "No readable cover text was recognized. Try a closer, well-lit photo or enter the details manually.",
      kind: "error",
      text: ""
    };
  }
  if (result.draft?.source === "gemini") {
    return {
      message: "Cover metadata was extracted, but no catalog match was found. Review the suggestions below.",
      kind: "info",
      text
    };
  }
  if (!matchCount) {
    return {
      message: "Cover text was recognized, but no catalog match was found. Use the recognized text below to complete the manual entry.",
      kind: "info",
      text
    };
  }
}

export function metadataSource(provider) {
  const source = String(provider ?? "").trim();
  return source ? `Metadata source: ${source}` : "Metadata source unavailable";
}

export function canScanCoverInstead(item, coverLookupAvailable) {
  return Boolean(coverLookupAvailable
    && item?.provider !== "Manual entry"
    && (item?.isbn || item?.provider === "UPCitemdb"));
}

export function coverFallbackIdentifier(item, scannedIdentifier) {
  return item?.provider === "UPCitemdb" ? "" : validatedIsbn(scannedIdentifier);
}

export function createCoverContext({ isbn = "", identifierless = false } = {}) {
  const isIdentifierless = Boolean(identifierless);
  return Object.freeze({
    isbn: isIdentifierless ? "" : validatedIsbn(isbn),
    identifierless: isIdentifierless
  });
}

function formatServiceList(services) {
  const names = (Array.isArray(services) ? services : [])
    .map(name => String(name ?? "").trim())
    .filter(Boolean);
  if (!names.length) return "";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

export function coverPrivacyNotice(coverServices = null) {
  const processors = formatServiceList(coverServices?.imageProcessors);
  const catalogs = formatServiceList(coverServices?.catalogProviders);
  const imageDestination = processors || "the configured cover-recognition service(s)";
  const catalogDestination = catalogs || "configured book catalog providers";
  return `Take a clear photo of the front cover. The photo is sent to ${imageDestination} for cover recognition, and extracted text is searched on ${catalogDestination}. The importer does not store or log cover photos; external providers apply their own retention and data-use policies.`;
}
