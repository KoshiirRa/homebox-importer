import { attemptProvider } from "./provider-lookup.js";
import { isValidIsbn, normalizeIsbn } from "./isbn.js";

const SEARCH_URL = "https://api.search.brave.com/res/v1/web/search";
const STOP_WORDS = new Set(["a", "an", "and", "book", "edition", "for", "game", "of", "roleplaying", "the"]);

function words(value) {
  return new Set(String(value ?? "")
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter(word => word.length >= 2 && !STOP_WORDS.has(word)));
}

export function titleSimilarity(query, title) {
  const expected = words(query);
  if (!expected.size) return 0;
  const candidate = words(title);
  let overlap = 0;
  for (const word of expected) if (candidate.has(word)) overlap += 1;
  return overlap / expected.size;
}

function containsIsbn(value, isbn) {
  const digits = String(value ?? "").replace(/[^0-9X]/gi, "").toUpperCase();
  return digits.includes(isbn);
}

function cleanTitle(value, isbn) {
  let title = String(value ?? "");
  if (isbn) title = title.replace(new RegExp(isbn.split("").join("[^0-9]*"), "g"), "");
  title = title.split(/\s+\|\s+/)[0].trim().replace(/[\s:–—|-]+$/, "");
  return title || "Untitled book";
}

function braveMatch(result, isbn) {
  const evidence = [result.title, result.description, result.url].some(value => containsIsbn(value, isbn));
  return {
    provider: "Brave Search",
    providerId: result.url,
    isbn: evidence ? isbn : "",
    title: cleanTitle(result.title, isbn),
    subtitle: "",
    authors: [],
    publisher: result.profile?.long_name ?? "",
    publishedDate: "",
    description: result.description ?? "",
    coverUrl: result.thumbnail?.original ?? result.thumbnail?.src ?? "",
    sourceUrl: result.url ?? ""
  };
}

async function request(fetchImpl, apiKey, query, map, attempts) {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("count", "10");
  url.searchParams.set("country", "us");
  url.searchParams.set("search_lang", "en");
  const result = await attemptProvider("Brave Search", () => fetchImpl(url, {
    headers: { accept: "application/json", "x-subscription-token": apiKey }
  }), data => map(data.web === undefined && data.type === "search" ? [] : data.web.results));
  attempts.push(result.attempt);
  return result.value ?? [];
}

export async function searchBraveBooks({ isbn: isbnValue = "", text = "" }, fetchImpl = fetch, { apiKey = "", attempts = [] } = {}) {
  if (!apiKey) return [];
  const isbn = normalizeIsbn(isbnValue);
  if (isValidIsbn(isbn)) {
    const exact = await request(fetchImpl, apiKey, `"${isbn}"`, results => results
      .map(result => braveMatch(result, isbn))
      .filter(book => book.isbn === isbn), attempts);
    if (exact.length) return exact;
  }

  const query = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!query) return [];
  return request(fetchImpl, apiKey, `"${query}"`, results => results
    .filter(result => titleSimilarity(query, result.title) >= 0.7)
    .map(result => braveMatch(result, isbn)), attempts);
}
