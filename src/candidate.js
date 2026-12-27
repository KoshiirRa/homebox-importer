import { isbn13Key } from "./isbn.js";

export const MEDIA_TYPES = ["Item", "Movie", "Video Game", "Music", "Book"];

export function composeBookName(title, subtitle = "") {
  const normalizedTitle = title.trim();
  const normalizedSubtitle = subtitle.trim();
  if (!normalizedSubtitle || normalizedTitle.toLocaleLowerCase().includes(normalizedSubtitle.toLocaleLowerCase())) {
    return normalizedTitle;
  }
  return `${normalizedTitle}${/[:\-–—]\s*$/.test(normalizedTitle) ? " " : ": "}${normalizedSubtitle}`;
}

// Retail-barcode records carry `barcode`; book records carry ISBN evidence instead.
export function isBookShaped(record) {
  return !Object.hasOwn(record ?? {}, "barcode");
}

// Route by record shape, so a retail-barcode product typed as a Book keeps its barcode.
export function toImportRequest(record) {
  if (!isBookShaped(record)) return { kind: "item", record };
  if (!record.mediaType || record.mediaType === "Book") return { kind: "book", record };

  if (record.isbn && record.lookupIdentifier && isbn13Key(record.isbn) !== isbn13Key(record.lookupIdentifier)) {
    throw new Error("The provider ISBN conflicts with the scanned ISBN; review another match or use manual entry");
  }
  return {
    kind: "item",
    record: {
      provider: record.provider,
      providerId: record.providerId,
      provenance: record.provenance,
      title: composeBookName(record.title ?? "", record.subtitle ?? ""),
      creators: record.authors ?? [],
      description: record.description,
      barcode: record.lookupIdentifier || record.isbn,
      manufacturer: record.publisher,
      releaseDate: record.publishedDate,
      imageUrl: record.coverUrl,
      mediaType: record.mediaType,
      quantity: record.quantity
    }
  };
}
