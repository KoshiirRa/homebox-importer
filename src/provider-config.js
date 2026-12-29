import { readFileSync } from "node:fs";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export const APP_VERSION = packageJson.version;
export const USER_AGENT = `HomeBox-Importer/${APP_VERSION} (+https://github.com/KoshiirRa/homebox-importer)`;

// One place maps environment variables to HomeBox and provider options, so the
// browser server and the CLI scripts cannot drift apart.
export function providerConfig(env = process.env) {
  const coverConfigured = Boolean(env.GOOGLE_CLOUD_VISION_API_KEY || env.GEMINI_API_KEY);
  return {
    homebox: {
      baseUrl: env.HOMEBOX_URL ?? "http://homebox:7745",
      apiKey: env.HOMEBOX_API_KEY
    },
    books: {
      googleBooksApiKey: env.GOOGLE_BOOKS_API_KEY,
      hardcoverApiToken: env.HARDCOVER_API_TOKEN,
      isbnDbApiKey: env.ISBNDB_API_KEY,
      braveSearchApiKey: env.BRAVE_SEARCH_API_KEY
    },
    media: {
      discogsToken: env.DISCOGS_TOKEN,
      upcItemDbApiKey: env.UPCITEMDB_API_KEY
    },
    cover: coverConfigured
      ? {
        apiKey: env.GOOGLE_CLOUD_VISION_API_KEY,
        googleBooksApiKey: env.GOOGLE_BOOKS_API_KEY,
        braveSearchApiKey: env.BRAVE_SEARCH_API_KEY,
        geminiApiKey: env.GEMINI_API_KEY,
        geminiModel: env.GEMINI_MODEL
      }
      : null
  };
}

// Exposes only static service names for UI disclosure; key values are never returned.
export function activeCoverServices(coverConfig) {
  if (!coverConfig) {
    return { imageProcessors: [], catalogProviders: [] };
  }
  const imageProcessors = [];
  if (coverConfig.apiKey) imageProcessors.push("Google Cloud Vision");
  if (coverConfig.geminiApiKey) imageProcessors.push("Google Gemini");
  const catalogProviders = ["Google Books", "Open Library"];
  if (coverConfig.braveSearchApiKey) catalogProviders.push("Brave Search");
  return { imageProcessors, catalogProviders };
}
