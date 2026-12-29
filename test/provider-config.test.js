import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { lookupBook } from "../src/books.js";
import { lookupMedia } from "../src/media.js";
import { activeCoverServices, APP_VERSION, providerConfig, USER_AGENT } from "../src/provider-config.js";

const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

test("derives the outgoing User-Agent from package.json", () => {
  assert.equal(APP_VERSION, packageVersion);
  assert.equal(USER_AGENT, `HomeBox-Importer/${packageVersion} (+https://github.com/KoshiirRa/homebox-importer)`);
});

test("maps environment variables to HomeBox and provider options in one place", () => {
  const config = providerConfig({
    HOMEBOX_URL: "http://homebox.test:7745",
    HOMEBOX_API_KEY: "homebox-key",
    GOOGLE_BOOKS_API_KEY: "google-key",
    HARDCOVER_API_TOKEN: "hardcover-token",
    ISBNDB_API_KEY: "isbndb-key",
    BRAVE_SEARCH_API_KEY: "brave-key",
    DISCOGS_TOKEN: "discogs-token",
    UPCITEMDB_API_KEY: "upc-key",
    GEMINI_API_KEY: "gemini-key",
    GEMINI_MODEL: "gemini-test"
  });
  assert.deepEqual(config, {
    homebox: { baseUrl: "http://homebox.test:7745", apiKey: "homebox-key" },
    books: {
      googleBooksApiKey: "google-key",
      hardcoverApiToken: "hardcover-token",
      isbnDbApiKey: "isbndb-key",
      braveSearchApiKey: "brave-key"
    },
    media: { discogsToken: "discogs-token", upcItemDbApiKey: "upc-key" },
    cover: {
      apiKey: undefined,
      googleBooksApiKey: "google-key",
      braveSearchApiKey: "brave-key",
      geminiApiKey: "gemini-key",
      geminiModel: "gemini-test"
    }
  });
});

test("leaves cover scanning unconfigured without Vision or Gemini keys", () => {
  const config = providerConfig({});
  assert.equal(config.cover, null);
  assert.equal(config.homebox.baseUrl, "http://homebox:7745");
  assert.equal(providerConfig({ GOOGLE_CLOUD_VISION_API_KEY: "vision-key" }).cover.apiKey, "vision-key");
});

test("activeCoverServices reports only static names of enabled cover services without exposing keys", () => {
  assert.deepEqual(activeCoverServices(null), { imageProcessors: [], catalogProviders: [] });

  const visionOnly = activeCoverServices(providerConfig({
    GOOGLE_CLOUD_VISION_API_KEY: "secret-vision-key"
  }).cover);
  assert.deepEqual(visionOnly, {
    imageProcessors: ["Google Cloud Vision"],
    catalogProviders: ["Google Books", "Open Library"]
  });

  const geminiOnly = activeCoverServices(providerConfig({
    GEMINI_API_KEY: "secret-gemini-key"
  }).cover);
  assert.deepEqual(geminiOnly, {
    imageProcessors: ["Google Gemini"],
    catalogProviders: ["Google Books", "Open Library"]
  });

  const allServices = activeCoverServices(providerConfig({
    GOOGLE_CLOUD_VISION_API_KEY: "secret-vision-key",
    GEMINI_API_KEY: "secret-gemini-key",
    BRAVE_SEARCH_API_KEY: "secret-brave-key"
  }).cover);
  assert.deepEqual(allServices, {
    imageProcessors: ["Google Cloud Vision", "Google Gemini"],
    catalogProviders: ["Google Books", "Open Library", "Brave Search"]
  });
  assert.doesNotMatch(JSON.stringify(allServices), /secret-/);
});

test("book and media providers send the shared User-Agent", async () => {
  const agents = new Map();
  const fakeFetch = async (address, options = {}) => {
    const url = new URL(address);
    const headers = Object.fromEntries(Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    if (headers["user-agent"]) agents.set(url.hostname, headers["user-agent"]);
    return new Response(null, { status: 503 });
  };
  await assert.rejects(() => lookupBook("9780306406157", fakeFetch, { hardcoverApiToken: "token", isbnDbApiKey: "key" }));
  await assert.rejects(() => lookupMedia("4006381333931", fakeFetch, { discogsToken: "token" }));
  assert.deepEqual([...agents.keys()].sort(), [
    "api.discogs.com", "api.hardcover.app", "api.upcitemdb.com", "api2.isbndb.com", "musicbrainz.org", "openlibrary.org"
  ]);
  for (const agent of agents.values()) assert.equal(agent, USER_AGENT);
});
