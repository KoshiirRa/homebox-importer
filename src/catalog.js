import { selectCatalogIsbn } from "./isbn.js";

// Every book provider returns matches in this shape. Malformed upstream data
// throws, which attemptProvider records as an `invalid_response` attempt.
export function assertBookMatch(match) {
  if (typeof match.title !== "string" || typeof match.subtitle !== "string"
    || typeof match.description !== "string" || !Array.isArray(match.authors)) {
    throw new TypeError("Expected catalog title, description, and authors");
  }
  return match;
}

function httpsUrl(value) {
  return value?.replace(/^http:/, "https:") ?? "";
}

function openLibraryCover(id) {
  return id ? `https://covers.openlibrary.org/b/id/${id}-M.jpg` : "";
}

// Google returns no `items` for a genuine empty search; anything else must be a list.
export function googleVolumeItems(data) {
  return data.items === undefined && data.totalItems === 0 ? [] : data.items;
}

// Google Books volume search result. The reported ISBN is kept as evidence even
// when it conflicts with the scan; an equivalent ISBN-10/13 returns the scanned form.
export function mapGoogleVolume(item, { scannedIsbn = "", provider = "Google Books" } = {}) {
  const info = item.volumeInfo ?? {};
  const reportedIsbns = (info.industryIdentifiers ?? []).map(identifier => identifier.identifier);
  return assertBookMatch({
    provider,
    providerId: item.id,
    isbn: selectCatalogIsbn(reportedIsbns, scannedIsbn),
    title: info.title ?? "Untitled book",
    subtitle: info.subtitle ?? "",
    authors: info.authors ?? [],
    publisher: info.publisher ?? "",
    publishedDate: info.publishedDate ?? "",
    description: info.description ?? "",
    coverUrl: httpsUrl(info.imageLinks?.thumbnail)
  });
}

// Open Library `/api/books?jscmd=data` record. This endpoint is keyed by the
// scanned ISBN, so that ISBN is used when the record reports none.
export function mapOpenLibraryBook(book, { scannedIsbn, provider = "Open Library" }) {
  return assertBookMatch({
    provider,
    providerId: book.key ?? scannedIsbn,
    isbn: selectCatalogIsbn([
      ...(book.identifiers?.isbn_13 ?? []),
      ...(book.identifiers?.isbn_10 ?? [])
    ], scannedIsbn) || scannedIsbn,
    title: book.title ?? "Untitled book",
    subtitle: book.subtitle ?? "",
    authors: (book.authors ?? []).map(author => author.name).filter(Boolean),
    publisher: book.publishers?.[0]?.name ?? "",
    publishedDate: book.publish_date ?? "",
    description: "",
    coverUrl: httpsUrl(book.cover?.medium)
  });
}

// Open Library `search.json` work document, optionally enriched with an
// `/isbn/{isbn}.json` edition record whose details take precedence.
export function mapOpenLibraryDoc(doc, { scannedIsbn = "", provider = "Open Library", edition = null, fallbackId = "" } = {}) {
  const editionIsbn = edition
    ? selectCatalogIsbn([...(edition.isbn_13 ?? []), ...(edition.isbn_10 ?? [])], scannedIsbn)
    : "";
  return assertBookMatch({
    provider,
    providerId: edition?.key ?? doc.key ?? fallbackId,
    isbn: editionIsbn || selectCatalogIsbn(doc.isbn ?? [], scannedIsbn),
    title: edition?.title || doc.title || "Untitled book",
    subtitle: edition?.subtitle || doc.subtitle || "",
    authors: doc.author_name ?? [],
    publisher: edition?.publishers?.[0] || doc.publisher?.[0] || "",
    publishedDate: edition?.publish_date || (doc.first_publish_year ? String(doc.first_publish_year) : ""),
    description: "",
    coverUrl: openLibraryCover(edition?.covers?.[0]) || openLibraryCover(doc.cover_i)
  });
}
