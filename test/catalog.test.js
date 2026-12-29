import assert from "node:assert/strict";
import test from "node:test";
import { lookupBook } from "../src/books.js";
import {
  assertBookMatch, googleVolumeItems, mapGoogleVolume, mapOpenLibraryBook, mapOpenLibraryDoc
} from "../src/catalog.js";
import { enrichRpgBooks } from "../src/rpg-enrichment.js";
import { lookupBookCover } from "../src/vision.js";
import {
  BOOK_TITLE, catalogFetch, googleVolume, OTHER_EDITION_ISBN, openLibraryBook, openLibraryDoc, openLibraryEdition,
  SCANNED_ISBN10, SCANNED_ISBN13
} from "./fixtures/catalog.js";

const IMAGE = "data:image/jpeg;base64,aGVsbG8=";
const EVIDENCE_FIELDS = ["providerId", "isbn", "title", "subtitle", "authors", "publisher", "publishedDate", "description", "coverUrl"];
const evidence = match => Object.fromEntries(EVIDENCE_FIELDS.map(field => [field, match[field]]));

test("maps a Google Books volume and returns the scanned form of an equivalent ISBN", () => {
  assert.deepEqual(mapGoogleVolume(googleVolume, { scannedIsbn: SCANNED_ISBN10 }), {
    provider: "Google Books",
    providerId: "google-fixture",
    isbn: SCANNED_ISBN10,
    title: BOOK_TITLE,
    subtitle: "7th Edition",
    authors: ["Test Author"],
    publisher: "Test Press",
    publishedDate: "2014",
    description: googleVolume.volumeInfo.description,
    coverUrl: "https://books.google.test/cover.jpg"
  });
  const labelled = mapGoogleVolume(googleVolume, { scannedIsbn: SCANNED_ISBN13, provider: "Google Books cover search" });
  assert.equal(labelled.provider, "Google Books cover search");
  assert.equal(labelled.isbn, SCANNED_ISBN13);
});

test("keeps a conflicting catalog ISBN as evidence instead of the scanned ISBN", () => {
  assert.equal(mapGoogleVolume(googleVolume, { scannedIsbn: OTHER_EDITION_ISBN }).isbn, SCANNED_ISBN13);
  assert.equal(mapGoogleVolume(googleVolume).isbn, SCANNED_ISBN13);
  assert.equal(mapOpenLibraryDoc(openLibraryDoc).isbn, OTHER_EDITION_ISBN);
  assert.equal(mapGoogleVolume({ id: "bare", volumeInfo: { title: "No identifiers" } }, { scannedIsbn: SCANNED_ISBN13 }).isbn, "");
});

test("maps Open Library work documents, preferring the scanned edition and edition details", () => {
  const work = mapOpenLibraryDoc(openLibraryDoc, { scannedIsbn: SCANNED_ISBN10 });
  assert.equal(work.isbn, SCANNED_ISBN10);
  assert.equal(work.providerId, "/works/OL1W");
  assert.equal(work.publishedDate, "1981");
  assert.equal(work.coverUrl, "https://covers.openlibrary.org/b/id/42-M.jpg");

  const edition = mapOpenLibraryDoc(openLibraryDoc, { scannedIsbn: SCANNED_ISBN13, edition: openLibraryEdition });
  assert.equal(edition.providerId, "/books/OL1M");
  assert.equal(edition.isbn, SCANNED_ISBN13);
  assert.equal(edition.subtitle, "7th Edition");
  assert.equal(edition.publisher, "Edition Publisher");
  assert.equal(edition.publishedDate, "2014");
  assert.equal(edition.coverUrl, "https://covers.openlibrary.org/b/id/7-M.jpg");

  const untitled = mapOpenLibraryDoc({ title: "" }, { fallbackId: SCANNED_ISBN13 });
  assert.equal(untitled.title, "Untitled book");
  assert.equal(untitled.providerId, SCANNED_ISBN13);
  assert.equal(mapOpenLibraryDoc({ title: "No key" }).providerId, "");
});

test("maps the Open Library books API and uses the scanned ISBN when the record reports none", () => {
  const match = mapOpenLibraryBook(openLibraryBook, { scannedIsbn: SCANNED_ISBN10 });
  assert.equal(match.isbn, SCANNED_ISBN10);
  assert.deepEqual(match.authors, ["Test Author"]);
  assert.equal(match.coverUrl, "https://covers.openlibrary.test/7-M.jpg");
  const conflicting = mapOpenLibraryBook({ ...openLibraryBook, identifiers: { isbn_13: [OTHER_EDITION_ISBN] } }, { scannedIsbn: SCANNED_ISBN10 });
  assert.equal(conflicting.isbn, OTHER_EDITION_ISBN);
});

test("enforces the book match contract and Google's empty-search shape", () => {
  assert.throws(() => assertBookMatch({ title: "Book", subtitle: "", description: "", authors: {} }), TypeError);
  assert.throws(() => mapGoogleVolume({ volumeInfo: { title: 7 } }), TypeError);
  assert.throws(() => mapOpenLibraryDoc({ title: "Book", author_name: "Test Author" }), TypeError);
  assert.deepEqual(googleVolumeItems({ totalItems: 0 }), []);
  assert.equal(googleVolumeItems({ totalItems: 3 }), undefined);
});

test("ISBN lookup and cover lookup map the same Google Books record identically", async () => {
  const [lookupMatch] = await lookupBook(SCANNED_ISBN10, catalogFetch({ docs: [] }));
  const { matches: [coverMatch] } = await lookupBookCover(IMAGE, "0-306-40615-2", catalogFetch({ docs: [] }), { apiKey: "vision-key" });
  assert.equal(lookupMatch.provider, "Google Books");
  assert.equal(coverMatch.provider, "Google Books cover search");
  assert.deepEqual(evidence(coverMatch), evidence(lookupMatch));
  assert.equal(lookupMatch.isbn, SCANNED_ISBN10);
});

test("ISBN lookup and cover lookup keep the scanned edition from the same Open Library work", async () => {
  const [lookupMatch] = await lookupBook(SCANNED_ISBN10, catalogFetch({ google: [] }));
  const { matches: [coverMatch] } = await lookupBookCover(IMAGE, SCANNED_ISBN10, catalogFetch({ google: [] }), { apiKey: "vision-key" });
  assert.equal(lookupMatch.provider, "Open Library");
  assert.equal(coverMatch.provider, "Open Library cover search");
  assert.equal(lookupMatch.isbn, SCANNED_ISBN10);
  assert.equal(coverMatch.isbn, SCANNED_ISBN10);
  // Only the ISBN workflow fetches the edition record.
  assert.equal(lookupMatch.providerId, "/books/OL1M");
  assert.equal(coverMatch.providerId, "/works/OL1W");
});

test("malformed catalog records are invalid responses in both lookup workflows", async () => {
  const malformed = [{ id: "bad", volumeInfo: { title: BOOK_TITLE, authors: {} } }];
  await assert.rejects(() => lookupBook(SCANNED_ISBN13, catalogFetch({ google: malformed, docs: [] })), error =>
    error.attempts.some(attempt => attempt.provider === "Google Books" && attempt.outcome === "invalid_response"));
  await assert.rejects(() => lookupBookCover(IMAGE, SCANNED_ISBN13, catalogFetch({ google: malformed, docs: [] }), { apiKey: "vision-key" }), error =>
    error.attempts.some(attempt => attempt.provider === "Google Books" && attempt.outcome === "invalid_response"));
});

test("RPG enrichment reads the same catalog record through the ISBN lookup", async () => {
  const requests = [];
  const item = {
    id: "item-1", name: "Roleplaying Book", description: "", archived: false, assetId: "HB-1", quantity: 1,
    manufacturer: "", modelNumber: "", serialNumber: "",
    parent: { id: "shelf-1", name: "RPG Shelf" }, entityType: { id: "type-1", name: "Item" },
    tags: [{ id: "tag-1", name: "Tabletop RPG" }],
    fields: [
      { id: "media", name: "Media Type", type: "text", textValue: "Book" },
      { id: "isbn", name: "ISBN", type: "text", textValue: "0-306-40615-2" }
    ]
  };
  const homebox = {
    allEntities: async () => [{ id: item.id, name: item.name, archived: false }],
    entityPaths: async () => new Map([[item.id, "Games"]]),
    customFieldNames: async () => ["Media Type"],
    entity: async () => structuredClone(item),
    updateEntity: async () => assert.fail("dry run must not write")
  };
  const report = await enrichRpgBooks({
    homebox,
    lookupIsbn: isbn => lookupBook(isbn, catalogFetch({ requests })),
    retryOptions: { baseDelayMs: 0 }
  });
  const googleRequest = requests.find(request => request.url.hostname === "www.googleapis.com");
  assert.equal(googleRequest.url.searchParams.get("q"), `isbn:${SCANNED_ISBN10}`);
  assert.deepEqual(report.proposedGameSystemUpdates.map(update => update.value), ["Call of Cthulhu"]);
  assert.deepEqual(report.proposedGameEditionUpdates.map(update => update.value), ["7th Edition"]);
});
