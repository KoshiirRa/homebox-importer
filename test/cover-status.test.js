import assert from "node:assert/strict";
import test from "node:test";
import {
  canScanCoverInstead,
  coverFallbackIdentifier,
  coverOutcome,
  coverPrivacyNotice,
  createCoverContext,
  metadataSource
} from "../src/cover-status.js";

test("cover outcome distinguishes unreadable photos", () => {
  const outcome = coverOutcome({ text: "", matches: [] });
  assert.equal(outcome.kind, "error");
  assert.match(outcome.message, /No readable cover text/);
  assert.equal(outcome.text, "");
});

test("cover outcome preserves recognized text when catalogs have no match", () => {
  const outcome = coverOutcome({ text: "  Trials of Saruman\nFree League  ", matches: [] });
  assert.equal(outcome.kind, "info");
  assert.match(outcome.message, /no catalog match/);
  assert.equal(outcome.text, "Trials of Saruman\nFree League");
});

test("cover outcome reports singular and plural matches", () => {
  assert.match(coverOutcome({ text: "Book", matches: [{}] }).message, /1 possible cover match found/);
  assert.match(coverOutcome({ text: "Book", matches: [{}, {}] }).message, /2 possible cover matches found/);
});

test("cover outcome accepts Gemini-assisted matches without raw OCR text", () => {
  const outcome = coverOutcome({ text: "", draft: { source: "gemini", title: "Example Book" }, matches: [{ title: "Example Book" }] });
  assert.equal(outcome.kind, "success");
  assert.match(outcome.message, /1 possible catalog match/);
});

test("cover outcome discloses Gemini suggestions alongside catalog matches", () => {
  const outcome = coverOutcome({ text: "", draft: { source: "gemini", title: "Character Options" }, matches: [{ title: "Character Options" }] });
  assert.match(outcome.message, /AI-assisted cover metadata/);
  assert.match(outcome.message, /1 possible catalog match/);
});

test("metadata source labels identify the provider", () => {
  assert.equal(metadataSource("Open Library"), "Metadata source: Open Library");
  assert.equal(metadataSource(""), "Metadata source unavailable");
});

test("cover alternative is offered for provider-backed book and UPCitemdb matches", () => {
  assert.equal(canScanCoverInstead({ isbn: "9798987122006", provider: "Open Library" }, true), true);
  assert.equal(canScanCoverInstead({ isbn: "9798987122006", provider: "Manual entry" }, true), false);
  assert.equal(canScanCoverInstead({ barcode: "071831002501", provider: "UPCitemdb" }, true), true);
  assert.equal(canScanCoverInstead({ isbn: "9798987122006", provider: "Open Library" }, false), false);
  assert.equal(canScanCoverInstead({ barcode: "071831002501", provider: "UPCitemdb" }, false), false);
});

test("UPCitemdb cover pivots do not treat the scanned UPC as an ISBN", () => {
  assert.equal(coverFallbackIdentifier({ barcode: "071831002501", provider: "UPCitemdb" }, "071831002501"), "");
  assert.equal(coverFallbackIdentifier({ isbn: "9780425062456", provider: "Google Books" }, "9780425062456"), "9780425062456");
  assert.equal(coverFallbackIdentifier({ provider: "Google Books" }, "071831002501"), "");
  assert.equal(coverFallbackIdentifier({ provider: "Google Books" }, "4006381333931"), "");
});

test("cover context validates ISBNs, clears identifier-less ISBNs, and is immutable", () => {
  const valid = createCoverContext({ isbn: "978-0-306-40615-7", identifierless: false });
  assert.deepEqual(valid, { isbn: "9780306406157", identifierless: false });
  assert.equal(Object.isFrozen(valid), true);

  const rejectedUpc = createCoverContext({ isbn: "071831002501", identifierless: false });
  assert.deepEqual(rejectedUpc, { isbn: "", identifierless: false });

  const identifierless = createCoverContext({ isbn: "9780306406157", identifierless: true });
  assert.deepEqual(identifierless, { isbn: "", identifierless: true });
});

test("cover privacy notice names active processors and catalog providers accurately", () => {
  const visionOnly = coverPrivacyNotice({
    imageProcessors: ["Google Cloud Vision"],
    catalogProviders: ["Google Books", "Open Library"]
  });
  assert.match(visionOnly, /Google Cloud Vision/);
  assert.doesNotMatch(visionOnly, /Gemini/);
  assert.match(visionOnly, /Google Books and Open Library/);
  assert.match(visionOnly, /own retention and data-use policies/);

  const geminiOnly = coverPrivacyNotice({
    imageProcessors: ["Google Gemini"],
    catalogProviders: ["Google Books", "Open Library"]
  });
  assert.match(geminiOnly, /Google Gemini/);
  assert.doesNotMatch(geminiOnly, /Google Cloud Vision/);

  const allServices = coverPrivacyNotice({
    imageProcessors: ["Google Cloud Vision", "Google Gemini"],
    catalogProviders: ["Google Books", "Open Library", "Brave Search"]
  });
  assert.match(allServices, /Google Cloud Vision and Google Gemini/);
  assert.match(allServices, /Google Books, Open Library, and Brave Search/);

  const fallback = coverPrivacyNotice(null);
  assert.match(fallback, /configured cover-recognition service\(s\)/);
  assert.match(fallback, /configured book catalog providers/);
  assert.doesNotMatch(fallback, /Google Cloud Vision/);
  assert.doesNotMatch(fallback, /discarded/);
});
