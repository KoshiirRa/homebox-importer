import test from "node:test";
import assert from "node:assert/strict";
import { isValidGtin, normalizeBarcode } from "../src/barcode.js";
import { lookupMedia } from "../src/media.js";

test("normalizes and validates retail barcodes", () => {
  assert.equal(normalizeBarcode("0 12345-67890 5"), "012345678905");
  assert.equal(normalizeBarcode("item 012345678905"), "");
  assert.equal(isValidGtin("012345678905"), true);
  assert.equal(isValidGtin("012345678906"), false);
});

test("expands UPC-E barcodes before querying media providers", async () => {
  const urls = [];
  const fakeFetch = async url => {
    urls.push(String(url));
    if (new URL(url).hostname === "musicbrainz.org") return Response.json({ releases: [] });
    return Response.json({ items: [{ upc: "042100005264", title: "Example Beverage", brand: "Example Co" }] });
  };
  const matches = await lookupMedia("04252614", fakeFetch);
  assert.equal(matches[0].barcode, "042100005264");
  assert.equal(urls.some(url => url.includes("upc=042100005264")), true);
});

test("uses Discogs first when a token is configured", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return Response.json({ results: [{ id: 17, title: "Test Artist - Test Album", label: ["Test Records"], catno: "TR-1", year: 2001, format: ["CD", "Album"], cover_image: "https://example.test/discogs.jpg" }] });
  };
  const matches = await lookupMedia("012345678905", fakeFetch, { discogsToken: "secret" });
  assert.equal(matches[0].provider, "Discogs");
  assert.equal(matches[0].title, "Test Album");
  assert.equal(matches[0].creators[0], "Test Artist");
  assert.equal(calls[0].options.headers.Authorization, "Discogs token=secret");
});

test("falls back through MusicBrainz to UPCitemdb and classifies a video game", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (new URL(url).hostname === "musicbrainz.org") return Response.json({ releases: [] });
    return Response.json({ items: [{ ean: "012345678905", title: "Example Nintendo Switch Video Game", brand: "Example Studio", category: "Video Games", images: ["https://example.test/game.jpg"] }] });
  };
  const matches = await lookupMedia("012345678905", fakeFetch);
  assert.equal(matches[0].provider, "UPCitemdb");
  assert.equal(matches[0].mediaType, "Video Game");
  assert.equal(calls.some(call => call.url.includes("prod/trial/lookup")), true);
});

test("maps MusicBrainz physical release metadata", async () => {
  const fakeFetch = async () => Response.json({ releases: [{
    id: "release-id", title: "Example Album", date: "1999-01-01",
    "artist-credit": [{ name: "Example Artist" }],
    "label-info": [{ "catalog-number": "CAT-1", label: { name: "Example Label" } }],
    media: [{ format: "CD" }]
  }] });
  const matches = await lookupMedia("012345678905", fakeFetch);
  assert.equal(matches[0].provider, "MusicBrainz");
  assert.equal(matches[0].creators[0], "Example Artist");
  assert.equal(matches[0].description, "CD");
});

test("classifies UPCitemdb products by category segments and specific title terms", async () => {
  const cases = [
    ["Light Switch", "Hardware > Power & Electrical Supplies > Electrical Switches", "Item"],
    ["Network Switch", "", "Item"],
    ["8-Port Gigabit Switch", "Electronics > Networking > Hubs & Switches", "Item"],
    ["Video Cable", "", "Item"],
    ["Plastic Wrap Film", "Home & Garden > Kitchen & Dining > Food Storage", "Item"],
    ["Vinyl Gloves", "", "Item"],
    ["Music Stand", "Arts & Entertainment > Hobbies & Creative Arts", "Item"],
    ["DVD Player", "Electronics > Video > Video Players & Recorders > DVD & Blu-ray Players", "Item"],
    ["Blank DVD-R 50 Pack", "", "Item"],
    ["Nintendo Switch Carrying Case", "Electronics > Electronics Accessories", "Item"],
    ["PlayStation 5 Console", "Electronics > Video Game Consoles", "Item"],
    ["Mario Kart 8 Deluxe - Nintendo Switch", "", "Video Game"],
    ["Halo", "Software > Video Game Software", "Video Game"],
    ["The Matrix (DVD)", "", "Movie"],
    ["The Drive", "Media > DVDs & Videos", "Movie"],
    ["Kind of Blue", "Media > Music & Sound Recordings > Records & LPs", "Music"],
    ["Kind of Blue [Vinyl]", "", "Music"],
    ["The Hobbit", "Media > Books > Print Books", "Book"]
  ];
  for (const [title, category, expected] of cases) {
    const fakeFetch = async url => new URL(url).hostname === "musicbrainz.org"
      ? Response.json({ releases: [] })
      : Response.json({ items: [{ title, category }] });
    const [match] = await lookupMedia("012345678905", fakeFetch);
    assert.equal(match.mediaType, expected, `${title} | ${category}`);
  }
});

test("continues past a Discogs 429 and a MusicBrainz network failure", async () => {
  const fakeFetch = async url => {
    switch (new URL(url).hostname) {
      case "api.discogs.com": return new Response(null, { status: 429 });
      case "musicbrainz.org": throw new TypeError("offline");
      default: return Response.json({ items: [{ title: "Fallback item" }] });
    }
  };
  const [match] = await lookupMedia("012345678905", fakeFetch, { discogsToken: "test-token" });
  assert.equal(match.provider, "UPCitemdb");
  assert.equal(match.title, "Fallback item");
});

test("returns provider_unavailable when media providers fail HTTP, parsing, or mapping", async () => {
  const fakeFetch = async url => {
    switch (new URL(url).hostname) {
      case "api.discogs.com": return new Response("not JSON");
      case "musicbrainz.org": return Response.json({ releases: [{ "artist-credit": {} }] });
      default: return new Response(null, { status: 429 });
    }
  };
  await assert.rejects(() => lookupMedia("012345678905", fakeFetch, { discogsToken: "test-token" }), {
    code: "provider_unavailable",
    status: 502,
    attempts: [
      { provider: "Discogs", outcome: "invalid_response" },
      { provider: "MusicBrainz", outcome: "invalid_response" },
      { provider: "UPCitemdb", outcome: "unavailable" }
    ]
  });
});

test("counts UPCitemdb's 404 as a genuine miss when other providers fail", async () => {
  const fakeFetch = async url => new URL(url).hostname === "musicbrainz.org"
    ? new Response("not JSON")
    : new Response(null, { status: 404 });
  await assert.rejects(() => lookupMedia("012345678905", fakeFetch), {
    code: "provider_no_match",
    status: 404,
    attempts: [
      { provider: "MusicBrainz", outcome: "invalid_response" },
      { provider: "UPCitemdb", outcome: "no_match" }
    ]
  });
});
