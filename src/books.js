import { searchBraveBooks } from "./brave.js";
import { isbn13Key, isValidIsbn, normalizeIsbn, selectCatalogIsbn } from "./isbn.js";
import { OperationalError, providerAttempt } from "./operational-errors.js";

export { isValidIsbn, normalizeIsbn };

function bookDisplayTitle(book) {
  return [book.title, book.subtitle].filter(Boolean).join(": ");
}

function metadataScore(book) {
  const displayTitle = bookDisplayTitle(book);
  return displayTitle.length
    + (book.subtitle ? 30 : 0)
    + Math.min(book.description?.length ?? 0, 300) / 20
    + (book.authors?.length ? 5 : 0)
    + (book.publisher ? 2 : 0)
    + (book.publishedDate ? 2 : 0)
    + (book.coverUrl ? 3 : 0);
}

function rankBookMatches(matches, isbn) {
  const ranked = matches.map(book => ({
    book,
    titleKey: bookDisplayTitle(book).trim().toLocaleLowerCase(),
    isbnKey: isbn13Key(book.isbn),
    // The adapters return the scanned ISBN for an equivalent match.
    rank: book.isbn === isbn ? 2 : book.isbn ? 0 : 1,
    score: metadataScore(book)
  })).sort((left, right) => right.rank - left.rank || right.score - left.score);

  const exactTitles = new Set(ranked.filter(entry => entry.rank === 2).map(entry => entry.titleKey));
  const seen = new Set();
  return ranked.filter(({ titleKey, isbnKey }) => {
    if (!isbnKey && exactTitles.has(titleKey)) return false;
    const key = JSON.stringify([titleKey, isbnKey]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(entry => entry.book);
}

async function fetchProvider(fetchImpl, ...args) {
  try {
    return await fetchImpl(...args);
  } catch {
    return null;
  }
}

async function readJson(response) {
  if (!response?.ok) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function lookupBook(isbnValue, fetchImpl = fetch, { googleBooksApiKey = "", hardcoverApiToken = "", isbnDbApiKey = "", braveSearchApiKey = "" } = {}) {
  const isbn = normalizeIsbn(isbnValue);
  if (!isValidIsbn(isbn)) throw new OperationalError("invalid_identifier", "Enter a valid ISBN-10 or ISBN-13", { status: 400 });
  const matches = [];
  const attempts = [];

  const googleUrl = new URL("https://www.googleapis.com/books/v1/volumes");
  googleUrl.searchParams.set("q", `isbn:${isbn}`);
  googleUrl.searchParams.set("maxResults", "5");
  if (googleBooksApiKey) googleUrl.searchParams.set("key", googleBooksApiKey);
  const response = await fetchProvider(fetchImpl, googleUrl);
  const data = await readJson(response);
  attempts.push(providerAttempt("Google Books", data ? ((data.items ?? []).length ? "matched" : "no_match") : "unavailable"));
  if (data) {
    matches.push(...(data.items ?? []).map(item => {
      const info = item.volumeInfo ?? {};
      const reportedIsbns = (info.industryIdentifiers ?? []).map(identifier => identifier.identifier);
      return {
        provider: "Google Books",
        providerId: item.id,
        isbn: selectCatalogIsbn(reportedIsbns, isbn),
        title: info.title ?? "Untitled book",
        subtitle: info.subtitle ?? "",
        authors: info.authors ?? [],
        publisher: info.publisher ?? "",
        publishedDate: info.publishedDate ?? "",
        description: info.description ?? "",
        coverUrl: info.imageLinks?.thumbnail?.replace(/^http:/, "https:") ?? ""
      };
    }));
  }

  const openLibraryBooksUrl = new URL("https://openlibrary.org/api/books");
  openLibraryBooksUrl.searchParams.set("bibkeys", `ISBN:${isbn}`);
  openLibraryBooksUrl.searchParams.set("jscmd", "data");
  openLibraryBooksUrl.searchParams.set("format", "json");
  const exactBookResponse = await fetchProvider(fetchImpl, openLibraryBooksUrl, {
    headers: { "User-Agent": "HomeBox-Importer/0.1 (personal inventory application)" }
  });
  const exactBookData = await readJson(exactBookResponse) ?? {};
  const exactBook = exactBookData[`ISBN:${isbn}`];
  attempts.push(providerAttempt("Open Library", exactBook ? "matched" : "no_match"));
  if (exactBook) {
    matches.push({
      provider: "Open Library",
      providerId: exactBook.key ?? isbn,
      isbn: selectCatalogIsbn([
        ...(exactBook.identifiers?.isbn_13 ?? []),
        ...(exactBook.identifiers?.isbn_10 ?? [])
      ], isbn) || isbn,
      title: exactBook.title ?? "Untitled book",
      subtitle: exactBook.subtitle ?? "",
      authors: (exactBook.authors ?? []).map(author => author.name).filter(Boolean),
      publisher: exactBook.publishers?.[0]?.name ?? "",
      publishedDate: exactBook.publish_date ?? "",
      description: "",
      coverUrl: exactBook.cover?.medium?.replace(/^http:/, "https:") ?? ""
    });
  } else {
    const openLibraryUrl = new URL("https://openlibrary.org/search.json");
    openLibraryUrl.searchParams.set("isbn", isbn);
    openLibraryUrl.searchParams.set("fields", "key,title,subtitle,author_name,publisher,first_publish_year,cover_i,edition_key,isbn");
    openLibraryUrl.searchParams.set("limit", "5");
    const fallbackResponse = await fetchProvider(fetchImpl, openLibraryUrl, {
      headers: { "User-Agent": "HomeBox-Importer/0.1 (personal inventory application)" }
    });
    const fallbackData = await readJson(fallbackResponse);
    if (fallbackData) {
      let edition = null;
      if (fallbackData.docs?.length) {
        const editionResponse = await fetchProvider(fetchImpl, `https://openlibrary.org/isbn/${encodeURIComponent(isbn)}.json`, {
          headers: { "User-Agent": "HomeBox-Importer/0.1 (personal inventory application)" }
        });
        edition = await readJson(editionResponse);
      }
      matches.push(...(fallbackData.docs ?? []).map((book, index) => ({
        provider: "Open Library",
        providerId: index === 0 && edition?.key ? edition.key : book.key ?? isbn,
        isbn: (index === 0 && edition
          ? selectCatalogIsbn([...(edition.isbn_13 ?? []), ...(edition.isbn_10 ?? [])], isbn)
          : "") || selectCatalogIsbn(book.isbn ?? [], isbn),
        title: index === 0 ? edition?.title || book.title || "Untitled book" : book.title ?? "Untitled book",
        subtitle: index === 0 ? edition?.subtitle || book.subtitle || "" : book.subtitle ?? "",
        authors: book.author_name ?? [],
        publisher: index === 0 ? edition?.publishers?.[0] || book.publisher?.[0] || "" : book.publisher?.[0] ?? "",
        publishedDate: index === 0 ? edition?.publish_date || (book.first_publish_year ? String(book.first_publish_year) : "") : book.first_publish_year ? String(book.first_publish_year) : "",
        description: "",
        coverUrl: index === 0 && edition?.covers?.[0]
          ? `https://covers.openlibrary.org/b/id/${edition.covers[0]}-M.jpg`
          : book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg` : ""
      })));
    }
  }

  if (hardcoverApiToken) {
    const hardcoverResponse = await fetchProvider(fetchImpl, "https://api.hardcover.app/v1/graphql", {
      method: "POST",
      headers: {
        authorization: /^Bearer\s/i.test(hardcoverApiToken) ? hardcoverApiToken : `Bearer ${hardcoverApiToken}`,
        "content-type": "application/json",
        "user-agent": "HomeBox-Importer/0.1 (+https://github.com/KoshiirRa/homebox-importer)"
      },
      body: JSON.stringify({
        query: `query BookByIsbn($isbn: String!) {
          editions(where: {_or: [{isbn_10: {_eq: $isbn}}, {isbn_13: {_eq: $isbn}}]}, limit: 5) {
            id title subtitle release_date isbn_10 isbn_13
            image { url }
            publisher { name }
            book {
              title subtitle description release_date
              contributions { author { name } }
            }
          }
        }`,
        variables: { isbn }
      })
    });
    const hardcoverData = await readJson(hardcoverResponse);
    attempts.push(providerAttempt("Hardcover", hardcoverData ? ((hardcoverData.data?.editions ?? []).length ? "matched" : "no_match") : "unavailable"));
    if (hardcoverData && !hardcoverData.errors?.length) {
      const hardcoverMatches = (hardcoverData.data?.editions ?? []).map(edition => ({
        provider: "Hardcover",
        providerId: String(edition.id),
        isbn: selectCatalogIsbn([edition.isbn_13, edition.isbn_10], isbn),
        title: edition.title || edition.book?.title || "Untitled book",
        subtitle: edition.subtitle || edition.book?.subtitle || "",
        authors: (edition.book?.contributions ?? []).map(contribution => contribution.author?.name).filter(Boolean),
        publisher: edition.publisher?.name ?? "",
        publishedDate: edition.release_date || edition.book?.release_date || "",
        description: edition.book?.description ?? "",
        coverUrl: edition.image?.url ?? ""
      }));
      matches.push(...hardcoverMatches);
    }
  }

  if (isbnDbApiKey) {
    const isbnDbResponse = await fetchProvider(fetchImpl, `https://api2.isbndb.com/book/${encodeURIComponent(isbn)}`, {
      headers: {
        Authorization: isbnDbApiKey,
        "User-Agent": "HomeBox-Importer/0.1 (+https://github.com/KoshiirRa/homebox-importer)"
      }
    });
    const isbnDbData = await readJson(isbnDbResponse);
    attempts.push(providerAttempt("ISBNdb", isbnDbData ? (isbnDbData.book?.title ? "matched" : "no_match") : "unavailable"));
    if (isbnDbData) {
      const { book } = isbnDbData;
      if (book?.title) {
        matches.push({
          provider: "ISBNdb",
          providerId: book.isbn13 || book.isbn || isbn,
          isbn: selectCatalogIsbn([book.isbn13, book.isbn], isbn),
          title: book.title,
          subtitle: "",
          authors: book.authors ?? [],
          publisher: book.publisher ?? "",
          publishedDate: book.date_published ?? "",
          description: book.synopsys || book.overview || book.excerpt || "",
          coverUrl: book.image ?? ""
        });
      }
    }
  }

  if (braveSearchApiKey && !matches.some(book => book.isbn === isbn)) {
    const braveMatches = await searchBraveBooks({ isbn }, fetchImpl, { apiKey: braveSearchApiKey });
    attempts.push(providerAttempt("Brave Search", braveMatches.length ? "matched" : "no_match"));
    matches.push(...braveMatches);
  }

  if (!matches.length) {
    const unavailable = attempts.length && attempts.every(attempt => attempt.outcome === "unavailable");
    throw new OperationalError(unavailable ? "provider_unavailable" : "provider_no_match", `No book metadata found for ISBN ${isbn}`, {
      status: unavailable ? 502 : 404, attempts
    });
  }
  return rankBookMatches(matches, isbn);
}
