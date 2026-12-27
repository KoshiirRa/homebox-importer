import {
  assertUuid,
  composeBookName,
  HOMEBOX_DESCRIPTION_BYTES,
  HOMEBOX_FIELD_TEXT_BYTES,
  HOMEBOX_NAME_BYTES,
  HOMEBOX_NOTES_BYTES,
  HOMEBOX_SHORT_TEXT_BYTES,
  isValidUuid,
  truncateUtf8,
  utf8ByteLength,
  validateExtraFields,
  validateQuantity,
  validateStringArray
} from "./import-validation.js";
import { OperationalError } from "./operational-errors.js";

export { truncateUtf8 };

const trimTrailingSlash = value => value.replace(/\/+$/, "");
const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export class HomeboxHttpError extends Error {
  constructor(status, message, { cause } = {}) {
    super(message, { cause });
    this.name = "HomeboxHttpError";
    this.status = status;
  }
}

export class HomeboxPartialCreateError extends OperationalError {
  constructor(entity, { cause } = {}) {
    super(
      "import_incomplete",
      "Created the item in HomeBox, but saving its full details failed. Do not submit again—update the existing record in HomeBox.",
      {
        status: 207,
        cause,
        details: {
          partial: true,
          entityId: entity.id,
          assetId: entity.assetId || "",
          entity
        }
      }
    );
    this.name = "HomeboxPartialCreateError";
    this.entity = entity;
    this.entityId = entity.id;
  }
}

export function isTransientHomeboxError(error) {
  if (!error) return false;
  if (error instanceof HomeboxHttpError) {
    return TRANSIENT_HTTP_STATUSES.has(error.status);
  }
  if (error instanceof OperationalError) return false;
  // Network/transport errors from fetch (TypeError, AbortError, socket errors) have no HTTP status.
  return typeof error.status !== "number";
}

function sleep(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

function validateOptionalText(value, field) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new OperationalError("invalid_input", `${field} must be a string`, {
      status: 400,
      details: { field }
    });
  }
  return value;
}

export function prepareInventoryItemPayloads({
  title,
  creators = [],
  description = "",
  barcode = "",
  manufacturer = "",
  modelNumber = "",
  releaseDate = "",
  parentId = null,
  imageUrl = "",
  mediaType = "Item",
  quantity = 1,
  identifierName = "Barcode",
  extraFields = []
}) {
  if (typeof title !== "string" || !title.trim()) {
    throw new OperationalError("invalid_input", "Item title is required", {
      status: 400,
      details: { field: "title" }
    });
  }
  const normalizedTitle = title.trim();
  if (utf8ByteLength(normalizedTitle) > HOMEBOX_NAME_BYTES) {
    throw new OperationalError("invalid_input", `Item title must be ${HOMEBOX_NAME_BYTES} bytes or fewer`, {
      status: 400,
      details: { field: "title" }
    });
  }

  let resolvedParentId = null;
  if (parentId !== undefined && parentId !== null && parentId !== "") {
    resolvedParentId = assertUuid(parentId, "parentId", "Destination ID");
  }

  const normalizedCreators = validateStringArray(creators, "creators");
  const resolvedQuantity = validateQuantity(quantity, "quantity");
  const boundedDescription = truncateUtf8(validateOptionalText(description, "description"), HOMEBOX_DESCRIPTION_BYTES);
  const normalizedBarcode = validateOptionalText(barcode, "barcode").trim();
  const boundedManufacturer = truncateUtf8(validateOptionalText(manufacturer, "manufacturer").trim(), HOMEBOX_SHORT_TEXT_BYTES);
  const normalizedModelNumber = validateOptionalText(modelNumber, "modelNumber").trim();
  const normalizedReleaseDate = validateOptionalText(releaseDate, "releaseDate").trim();
  const normalizedImageUrl = validateOptionalText(imageUrl, "imageUrl").trim();
  const normalizedMediaType = validateOptionalText(mediaType, "mediaType").trim() || "Item";
  const normalizedIdentifierName = validateOptionalText(identifierName, "identifierName").trim() || "Barcode";
  const validatedExtraFields = validateExtraFields(extraFields, "extraFields");

  const boundedModelNumber = truncateUtf8(normalizedModelNumber || normalizedBarcode, HOMEBOX_SHORT_TEXT_BYTES);
  const boundedSerialNumber = truncateUtf8(normalizedBarcode, HOMEBOX_SHORT_TEXT_BYTES);

  const rawNotes = [
    normalizedCreators.length ? `Creators: ${normalizedCreators.join(", ")}` : "",
    normalizedReleaseDate ? `Released: ${normalizedReleaseDate}` : "",
    normalizedImageUrl ? `Image: ${normalizedImageUrl}` : "",
    "Imported by HomeBox Importer"
  ].filter(Boolean).join("\n");
  const boundedNotes = truncateUtf8(rawNotes, HOMEBOX_NOTES_BYTES);

  const fields = [
    ...(boundedSerialNumber ? [{
      name: truncateUtf8(normalizedIdentifierName, HOMEBOX_SHORT_TEXT_BYTES),
      type: "text",
      textValue: truncateUtf8(boundedSerialNumber, HOMEBOX_FIELD_TEXT_BYTES)
    }] : []),
    {
      name: "Creators",
      type: "text",
      textValue: truncateUtf8(normalizedCreators.join(", "), HOMEBOX_FIELD_TEXT_BYTES)
    },
    {
      name: "Media Type",
      type: "text",
      textValue: truncateUtf8(normalizedMediaType, HOMEBOX_FIELD_TEXT_BYTES)
    },
    ...validatedExtraFields
  ];

  return {
    create: {
      name: normalizedTitle,
      description: boundedDescription,
      parentId: resolvedParentId,
      quantity: resolvedQuantity
    },
    update: {
      name: normalizedTitle,
      description: boundedDescription,
      parentId: resolvedParentId,
      quantity: resolvedQuantity,
      manufacturer: boundedManufacturer,
      ...(boundedModelNumber ? { modelNumber: boundedModelNumber } : {}),
      notes: boundedNotes,
      ...(boundedSerialNumber ? { serialNumber: boundedSerialNumber } : {}),
      fields
    }
  };
}

export class HomeboxClient {
  constructor({ baseUrl, apiKey, fetchImpl = fetch, putRetries = 2, putRetryDelayMs = 150 }) {
    if (!baseUrl) throw new Error("HOMEBOX_URL is required");
    this.baseUrl = trimTrailingSlash(baseUrl);
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.putRetries = Math.max(0, Number.isInteger(putRetries) ? putRetries : 2);
    this.putRetryDelayMs = Math.max(0, Number.isFinite(putRetryDelayMs) ? putRetryDelayMs : 150);
  }

  async request(path, options = {}) {
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (this.apiKey) headers.set("Authorization", `Bearer ${this.apiKey}`);

    const response = await this.fetch(`${this.baseUrl}/api${path}`, {
      ...options,
      headers
    });
    const text = await response.text();
    let body = null;
    if (text) {
      try { body = JSON.parse(text); } catch { body = text; }
    }
    if (!response.ok) {
      const detail = typeof body === "object" ? JSON.stringify(body) : body;
      throw new HomeboxHttpError(response.status, `HomeBox ${response.status}: ${detail || response.statusText}`);
    }
    return body;
  }

  status() {
    return this.request("/v1/status");
  }

  entityTypes() {
    return this.request("/v1/entity-types");
  }

  async entities({ page = 1, pageSize = 500, parentIds = [] } = {}) {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    for (const parentId of parentIds) {
      params.append("parentIds", assertUuid(parentId, "parentIds", "Parent ID"));
    }
    return this.request(`/v1/entities?${params}`);
  }

  async entity(id) {
    const validId = assertUuid(id, "id", "Entity ID");
    return this.request(`/v1/entities/${encodeURIComponent(validId)}`);
  }

  customFieldNames() {
    return this.request("/v1/entities/fields");
  }

  async allEntities({ pageSize = 500 } = {}) {
    const items = [];
    for (let page = 1; ; page += 1) {
      const result = await this.entities({ page, pageSize });
      const pageItems = Array.isArray(result) ? result : result?.items ?? [];
      items.push(...pageItems);
      if (Array.isArray(result) || pageItems.length < pageSize || items.length >= Number(result?.total ?? Infinity)) break;
    }
    return items;
  }

  async entityPaths() {
    const tree = await this.request("/v1/entities/tree?withItems=true");
    const paths = new Map();
    const walk = (nodes, ancestors = []) => {
      for (const node of nodes ?? []) {
        const path = [...ancestors, node.name];
        paths.set(node.id, path.join(" → "));
        walk(node.children, path);
      }
    };
    walk(Array.isArray(tree) ? tree : []);
    return paths;
  }

  async updateEntity(id, payload) {
    const validId = assertUuid(id, "id", "Entity ID");
    return this.request(`/v1/entities/${encodeURIComponent(validId)}`, {
      method: "PUT",
      body: JSON.stringify(payload)
    });
  }

  async boxContents(id) {
    const validId = assertUuid(id, "id", "Box ID");
    const [box, result] = await Promise.all([
      this.entity(validId),
      this.entities({ parentIds: [validId] })
    ]);
    const children = Array.isArray(result) ? result : result?.items ?? [];
    return {
      box: {
        id: box.id,
        assetId: box.assetId || "",
        name: box.name,
        description: box.description || "",
        itemCount: children.length
      },
      items: children.filter(item => !item.archived).map(item => ({
        id: item.id,
        assetId: item.assetId || "",
        name: item.name,
        quantity: Number(item.quantity ?? 1),
        itemCount: Number(item.itemCount ?? 0),
        isLocation: Boolean(item.entityType?.isLocation),
        entityType: item.entityType?.name || ""
      }))
    };
  }

  async locations() {
    const tree = await this.request("/v1/entities/tree?withItems=false");
    return this.flattenTree(tree);
  }

  flattenTree(tree, locationIds = null) {
    const flatten = (nodes, ancestors = []) => nodes.flatMap(node => {
      const path = [...ancestors, node.name];
      return [
        {
          id: node.id, assetId: node.assetId || "", name: node.name, path: path.join(" → "),
          ...(locationIds ? { isLocation: locationIds.has(node.id) } : {})
        },
        ...flatten(node.children ?? [], path)
      ];
    });
    return flatten(Array.isArray(tree) ? tree : []);
  }

  async labelDestinations() {
    const [locationTree, fullTree] = await Promise.all([
      this.request("/v1/entities/tree?withItems=false"),
      this.request("/v1/entities/tree?withItems=true")
    ]);
    const locationIds = new Set(this.flattenTree(locationTree).map(location => location.id));
    return this.flattenTree(fullTree, locationIds);
  }

  async defaultItemTypeId() {
    const types = await this.entityTypes();
    const preferred = types.find(type => !type.isLocation && type.name.toLowerCase() === "item")
      ?? types.find(type => !type.isLocation);
    return preferred?.id ?? null;
  }

  async createBook({ title, subtitle = "", authors = [], description = "", isbn = "", publisher = "", publishedDate = "", edition = "", format = "", alternateIdentifierType = "", alternateIdentifier = "", parentId, coverUrl = "", quantity = 1 }) {
    if (typeof title !== "string" || !title.trim()) {
      throw new OperationalError("invalid_input", "Book title is required", {
        status: 400,
        details: { field: "title" }
      });
    }
    const normalizedSubtitle = validateOptionalText(subtitle, "subtitle");
    const inventoryTitle = composeBookName(title, normalizedSubtitle);
    const normalizedEdition = validateOptionalText(edition, "edition").trim();
    const normalizedFormat = validateOptionalText(format, "format").trim();
    const normalizedAltType = validateOptionalText(alternateIdentifierType, "alternateIdentifierType").trim();
    const normalizedAltId = validateOptionalText(alternateIdentifier, "alternateIdentifier").trim();

    return this.createInventoryItem({
      title: inventoryTitle,
      creators: authors,
      description,
      barcode: isbn,
      manufacturer: publisher,
      modelNumber: isbn,
      releaseDate: publishedDate,
      parentId,
      imageUrl: coverUrl,
      mediaType: "Book",
      quantity,
      identifierName: "ISBN",
      extraFields: [
        normalizedEdition ? { name: "Edition or Printing", type: "text", textValue: normalizedEdition } : null,
        normalizedFormat ? { name: "Format", type: "text", textValue: normalizedFormat } : null,
        normalizedAltId ? {
          name: "Other Identifier", type: "text",
          textValue: normalizedAltType ? `${normalizedAltType}: ${normalizedAltId}` : normalizedAltId
        } : null
      ].filter(Boolean)
    });
  }

  async createInventoryItem(input) {
    // Validate and bound all fields before any HomeBox request so invalid input causes zero writes.
    const prepared = prepareInventoryItemPayloads(input);
    const entityTypeId = await this.defaultItemTypeId();
    const created = await this.request("/v1/entities", {
      method: "POST",
      body: JSON.stringify({
        ...prepared.create,
        ...(entityTypeId ? { entityTypeId } : {})
      })
    });

    if (!isValidUuid(created?.id)) {
      throw new OperationalError("homebox_failure", "HomeBox returned an invalid entity ID", { status: 502 });
    }

    const update = {
      id: created.id,
      ...prepared.update,
      assetId: created.assetId || "",
      tagIds: created.tags?.map(tag => tag.id) ?? []
    };
    const resolvedTypeId = entityTypeId || created.entityType?.id;
    if (resolvedTypeId) update.entityTypeId = resolvedTypeId;

    const maxAttempts = this.putRetries + 1;
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.request(`/v1/entities/${encodeURIComponent(created.id)}`, {
          method: "PUT",
          body: JSON.stringify(update)
        });
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts && isTransientHomeboxError(error)) {
          await sleep(this.putRetryDelayMs);
          continue;
        }
        break;
      }
    }

    throw new HomeboxPartialCreateError(
      {
        id: created.id,
        assetId: created.assetId || "",
        name: created.name || prepared.create.name,
        quantity: prepared.create.quantity,
        parentId: prepared.create.parentId
      },
      { cause: lastError }
    );
  }
}
