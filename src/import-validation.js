import { composeBookName } from "./candidate.js";
import { isbn13Key, isValidIsbn, normalizeIsbn } from "./isbn.js";
import { isValidGtin, normalizeBarcode } from "./media.js";
import { OperationalError } from "./operational-errors.js";

// HomeBox v0.26.2 Ent schema limits (UTF-8 bytes).
export const HOMEBOX_NAME_BYTES = 255;
export const HOMEBOX_DESCRIPTION_BYTES = 1000;
export const HOMEBOX_NOTES_BYTES = 1000;
export const HOMEBOX_SHORT_TEXT_BYTES = 255;
export const HOMEBOX_FIELD_TEXT_BYTES = 500;
export const MAX_CREATORS = 100;
export const MAX_EXTRA_FIELDS = 50;
export const MAX_QUANTITY = 100000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

export { composeBookName };

const BOOK_FIELDS = new Set([
  "title", "subtitle", "authors", "description", "isbn", "publisher", "publishedDate", "edition", "format",
  "alternateIdentifierType", "alternateIdentifier", "coverUrl", "quantity",
  // Lookup and review metadata returned with provider candidates.
  "mediaType", "provider", "providerId", "provenance", "lookupIdentifier", "catalogCandidateIsbn", "sourceUrl", "matchScore"
]);
const ITEM_FIELDS = new Set([
  "title", "creators", "description", "barcode", "manufacturer", "modelNumber", "releaseDate", "imageUrl",
  "mediaType", "quantity", "provider", "providerId", "provenance"
]);

export function utf8ByteLength(value) {
  return encoder.encode(String(value ?? "")).byteLength;
}

export function truncateUtf8(value, maxBytes = HOMEBOX_DESCRIPTION_BYTES) {
  const text = String(value ?? "");
  if (encoder.encode(text).byteLength <= maxBytes) return text;
  let result = "";
  let byteLength = 0;
  for (const character of text) {
    const characterBytes = encoder.encode(character).byteLength;
    if (byteLength + characterBytes > maxBytes) break;
    result += character;
    byteLength += characterBytes;
  }
  return result;
}

export function isValidUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function invalidField(field, message, { code = "invalid_input", status = 400 } = {}) {
  return new OperationalError(code, message, { status, details: { field } });
}

// A field this route does not read would otherwise be dropped while the import reports success.
function rejectUnexpectedFields(record, allowed, label) {
  const unexpected = Object.keys(record).find(key => !allowed.has(key));
  if (unexpected === undefined) return;
  const field = truncateUtf8(unexpected, 100);
  throw invalidField(field, `Unexpected ${label} field: ${field}`);
}

export function assertUuid(value, field = "id", label = "Entity ID") {
  if (!isValidUuid(value)) {
    throw invalidField(field, `${label} must be a valid UUID`, { code: "invalid_identifier" });
  }
  return value;
}

function validateOptionalString(value, field, { trim = true } = {}) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw invalidField(field, `${field} must be a string`);
  }
  return trim ? value.trim() : value;
}

export function validateStringArray(value, field, { maxItems = MAX_CREATORS, maxItemBytes = HOMEBOX_SHORT_TEXT_BYTES } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalidField(field, `${field} must be an array of strings`);
  }
  if (value.length > maxItems) {
    throw invalidField(field, `${field} must contain at most ${maxItems} entries`);
  }
  const normalized = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw invalidField(field, `Each entry in ${field} must be a string`);
    }
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (utf8ByteLength(trimmed) > maxItemBytes) {
      throw invalidField(field, `Each entry in ${field} must be ${maxItemBytes} bytes or fewer`);
    }
    normalized.push(trimmed);
  }
  return normalized;
}

export function validateQuantity(value, field = "quantity") {
  if (value === undefined) return 1;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_QUANTITY) {
    throw invalidField(field, `Quantity must be a whole number between 1 and ${MAX_QUANTITY}`);
  }
  return value;
}

export function validateExtraFields(value, field = "extraFields") {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalidField(field, `${field} must be an array`);
  }
  if (value.length > MAX_EXTRA_FIELDS) {
    throw invalidField(field, `${field} must contain at most ${MAX_EXTRA_FIELDS} entries`);
  }
  return value.map(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw invalidField(field, `Each entry in ${field} must be an object`);
    }
    if (typeof entry.name !== "string" || !entry.name.trim()) {
      throw invalidField(field, "Custom field name must be a non-empty string");
    }
    if (entry.type !== undefined && entry.type !== "text") {
      throw invalidField(field, "Only text custom fields are supported");
    }
    if (typeof entry.textValue !== "string") {
      throw invalidField(field, "Custom field textValue must be a string");
    }
    return {
      name: truncateUtf8(entry.name.trim(), HOMEBOX_SHORT_TEXT_BYTES),
      type: "text",
      textValue: truncateUtf8(entry.textValue.trim(), HOMEBOX_FIELD_TEXT_BYTES)
    };
  });
}

export function validateBookImport({ book, parentId }) {
  if (!book || typeof book !== "object" || Array.isArray(book)) {
    throw invalidField("book", "Book payload is required");
  }
  rejectUnexpectedFields(book, BOOK_FIELDS, "book");
  if (book.mediaType !== undefined && book.mediaType !== "Book") {
    throw invalidField("mediaType", "Only books can be imported as books");
  }
  if (!parentId) {
    throw invalidField("parentId", "Select a destination box or location", { code: "invalid_identifier" });
  }
  assertUuid(parentId, "parentId", "Destination ID");

  if (typeof book.title !== "string" || !book.title.trim()) {
    throw invalidField("title", "Book title is required", { code: "invalid_identifier" });
  }
  const title = book.title.trim();
  const subtitle = validateOptionalString(book.subtitle, "subtitle");
  const composedName = composeBookName(title, subtitle);
  if (utf8ByteLength(composedName) > HOMEBOX_NAME_BYTES) {
    throw invalidField("title", `Book title must be ${HOMEBOX_NAME_BYTES} bytes or fewer`);
  }

  const rawIsbn = validateOptionalString(book.isbn, "isbn");
  const rawLookupId = validateOptionalString(book.lookupIdentifier, "lookupIdentifier");
  const providerIsbn = rawIsbn ? normalizeIsbn(rawIsbn) : "";
  const scannedIsbn = rawLookupId ? normalizeIsbn(rawLookupId) : "";

  if (rawIsbn && !isValidIsbn(providerIsbn)) {
    throw invalidField("isbn", "Book ISBN must be a valid ISBN-10 or ISBN-13", { code: "invalid_identifier" });
  }
  if (rawLookupId && !isValidIsbn(scannedIsbn)) {
    throw invalidField("lookupIdentifier", "Scanned ISBN must be a valid ISBN-10 or ISBN-13", { code: "invalid_identifier" });
  }
  if (providerIsbn && scannedIsbn && isbn13Key(providerIsbn) !== isbn13Key(scannedIsbn)) {
    throw invalidField("isbn", "The provider ISBN conflicts with the scanned ISBN; review another match or use manual entry", {
      code: "invalid_identifier",
      status: 409
    });
  }

  const authors = validateStringArray(book.authors, "authors");
  const description = validateOptionalString(book.description, "description", { trim: false });
  const publisher = validateOptionalString(book.publisher, "publisher");
  const publishedDate = validateOptionalString(book.publishedDate, "publishedDate");
  const edition = validateOptionalString(book.edition, "edition");
  const format = validateOptionalString(book.format, "format");
  const alternateIdentifierType = validateOptionalString(book.alternateIdentifierType, "alternateIdentifierType");
  const alternateIdentifier = validateOptionalString(book.alternateIdentifier, "alternateIdentifier");
  const coverUrl = validateOptionalString(book.coverUrl, "coverUrl");
  const quantity = book.quantity === undefined ? 1 : validateQuantity(book.quantity, "quantity");

  return {
    title,
    subtitle,
    authors,
    description,
    isbn: providerIsbn || scannedIsbn,
    publisher,
    publishedDate,
    edition,
    format,
    alternateIdentifierType,
    alternateIdentifier,
    coverUrl,
    quantity,
    parentId,
    identifierProvenance: providerIsbn ? "provider" : scannedIsbn ? "scan" : "none"
  };
}

export function validateItemImport({ item, parentId }) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw invalidField("item", "Item payload is required");
  }
  rejectUnexpectedFields(item, ITEM_FIELDS, "item");
  if (!parentId) {
    throw invalidField("parentId", "Select a destination box or location", { code: "invalid_identifier" });
  }
  assertUuid(parentId, "parentId", "Destination ID");

  if (typeof item.title !== "string" || !item.title.trim()) {
    throw invalidField("title", "Item title is required", { code: "invalid_identifier" });
  }
  const title = item.title.trim();
  if (utf8ByteLength(title) > HOMEBOX_NAME_BYTES) {
    throw invalidField("title", `Item title must be ${HOMEBOX_NAME_BYTES} bytes or fewer`);
  }

  if (typeof item.barcode !== "string" || !item.barcode.trim()) {
    throw invalidField("barcode", "Item barcode is required", { code: "invalid_identifier" });
  }
  const normalizedGtin = normalizeBarcode(item.barcode);
  const normalizedIsbn = normalizeIsbn(item.barcode);
  let barcode = "";
  if (isValidGtin(normalizedGtin)) {
    barcode = normalizedGtin;
  } else if (isValidIsbn(normalizedIsbn)) {
    barcode = normalizedIsbn;
  } else {
    throw invalidField("barcode", "Item barcode must be a valid UPC, EAN, GTIN, or ISBN", { code: "invalid_identifier" });
  }

  const creators = validateStringArray(item.creators, "creators");
  const description = validateOptionalString(item.description, "description", { trim: false });
  const manufacturer = validateOptionalString(item.manufacturer, "manufacturer");
  const modelNumber = validateOptionalString(item.modelNumber, "modelNumber");
  const releaseDate = validateOptionalString(item.releaseDate, "releaseDate");
  const imageUrl = validateOptionalString(item.imageUrl, "imageUrl");
  const mediaType = validateOptionalString(item.mediaType, "mediaType") || "Item";
  if (utf8ByteLength(mediaType) > 100) {
    throw invalidField("mediaType", "Media type must be 100 bytes or fewer");
  }
  const quantity = validateQuantity(item.quantity, "quantity");

  return {
    title,
    creators,
    description,
    barcode,
    manufacturer,
    modelNumber,
    releaseDate,
    imageUrl,
    mediaType,
    quantity,
    parentId
  };
}
