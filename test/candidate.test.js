import test from "node:test";
import assert from "node:assert/strict";
import { toImportRequest } from "../src/candidate.js";

test("routes imports by record shape", () => {
  assert.equal(toImportRequest({ mediaType: "Book", isbn: "", lookupIdentifier: "9780786965595" }).kind, "book");
  assert.equal(toImportRequest({ title: "Untyped book match", isbn: "" }).kind, "book");
  assert.equal(toImportRequest({ mediaType: "Video Game", barcode: "012345678905" }).kind, "item");
  const retailBook = { mediaType: "Book", barcode: "012345678905", quantity: 4 };
  assert.deepEqual(toImportRequest(retailBook), { kind: "item", record: retailBook });
});

test("refuses to reclassify a book match whose ISBN conflicts with the scan", () => {
  assert.throws(
    () => toImportRequest({ mediaType: "Music", isbn: "9780306406157", lookupIdentifier: "9780786965595" }),
    /conflicts with the scanned ISBN/
  );
});
