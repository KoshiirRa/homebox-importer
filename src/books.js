import { searchBraveBooks } from "./brave.js";
import { isbn13Key, isValidIsbn, normalizeIsbn, selectCatalogIsbn } from "./isbn.js";
import { OperationalError } from "./operational-errors.js";
import { attemptProvider, metadataLookupError, providerObject, ProviderUnavailable } from "./provider-lookup.js";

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

export async function lookupBook(isbnValue, fetchImpl = fetch, { googleBooksApiKey = "", hardcoverApiToken = "", isbnDbApiKey = "", braveSearchApiKey = "" } = {}) {
  const isbn = normalizeIsbn(isbnValue);
  if (!isValidIsbn(isbn)) throw new OperationalError("invalid_identifier", "Enter a valid ISBN-10 or ISBN-13", { status: 400 });
  const matches = [];
  const attempts = [];

  const googleUrl = new URL("https://www.googleapis.com/books/v1/volumes");
  googleUrl.searchParams.set("q", `isbn:${isbn}`);
  googleUrl.searchParams.set("maxResults", "5");
  if (googleBooksApiKey) googleUrl.searchParams.set("key", googleBooksApiKey);
  const google = await attemptProvider("Google Books", () => fetchImpl(googleUrl), data =>
    (data.items === undefined && data.totalItems === 0 ? [] : data.items).map(item => {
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
  attempts.push(google.attempt);
  matches.push(...(google.value ?? []));

  const openLibraryBooksUrl = new URL("https://openlibrary.org/api/books");
  openLibraryBooksUrl.searchParams.set("bibkeys", `ISBN:${isbn}`);
  openLibraryBooksUrl.searchParams.set("jscmd", "data");
  openLibraryBooksUrl.searchParams.set("format", "json");
  const openLibraryOptions = { headers: { "User-Agent": "HomeBox-Importer/0.1 (personal inventory application)" } };
  const exact = await attemptProvider("Open Library", () => fetchImpl(openLibraryBooksUrl, openLibraryOptions), data => {
    if (Object.keys(data).length === 0) return null;
    const exactBook = providerObject(data[`ISBN:${isbn}`]);
    return {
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
    };
  });

  attempts.push(exact.attempt);
  if (exact.value) {
    matches.push(exact.value);
  } else {
    const openLibraryUrl = new URL("https://openlibrary.org/search.json");
    openLibraryUrl.searchParams.set("isbn", isbn);
    openLibraryUrl.searchParams.set("fields", "key,title,subtitle,author_name,publisher,first_publish_year,cover_i,edition_key,isbn");
    openLibraryUrl.searchParams.set("limit", "5");
    const mapWork = (book, edition = null) => ({
      provider: "Open Library",
      providerId: edition?.key ?? book.key ?? isbn,
      isbn: (edition
        ? selectCatalogIsbn([...(edition.isbn_13 ?? []), ...(edition.isbn_10 ?? [])], isbn)
        : "") || selectCatalogIsbn(book.isbn ?? [], isbn),
      title: edition?.title || book.title || "Untitled book",
      subtitle: edition?.subtitle || book.subtitle || "",
      authors: book.author_name ?? [],
      publisher: edition?.publishers?.[0] || book.publisher?.[0] || "",
      publishedDate: edition?.publish_date || (book.first_publish_year ? String(book.first_publish_year) : ""),
      description: "",
      coverUrl: edition?.covers?.[0]
        ? `https://covers.openlibrary.org/b/id/${edition.covers[0]}-M.jpg`
        : book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg` : ""
    });
    const search = await attemptProvider("Open Library", () => fetchImpl(openLibraryUrl, openLibraryOptions),
      data => data.docs.map(book => ({ book, match: mapWork(book) })));
    if (search.value?.length) {
      // Edition details are optional enrichment. Keep the work match if they fail.
      const edition = await attemptProvider("Open Library", () => fetchImpl(
        `https://openlibrary.org/isbn/${encodeURIComponent(isbn)}.json`, openLibraryOptions
      ), data => mapWork(search.value[0].book, data));
      if (edition.value) search.value[0].match = edition.value;
      matches.push(...search.value.map(({ match }) => match));
    }
    attempts.push(search.attempt);
  }

  if (hardcoverApiToken) {
    const hardcover = await attemptProvider("Hardcover", () => fetchImpl("https://api.hardcover.app/v1/graphql", {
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
    }), data => {
      if (data.errors?.length) throw new ProviderUnavailable();
      return data.data.editions.map(edition => ({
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
    });
    attempts.push(hardcover.attempt);
    matches.push(...(hardcover.value ?? []));
  }

  if (isbnDbApiKey) {
    const isbnDb = await attemptProvider("ISBNdb", () => fetchImpl(`https://api2.isbndb.com/book/${encodeURIComponent(isbn)}`, {
      headers: {
        Authorization: isbnDbApiKey,
        "User-Agent": "HomeBox-Importer/0.1 (+https://github.com/KoshiirRa/homebox-importer)"
      }
    }), data => {
      const book = providerObject(data.book);
      if (typeof book.title !== "string" || !book.title.trim()) throw new TypeError("Expected an ISBNdb book title");
      return {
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
      };
    }, { notFound: true });
    attempts.push(isbnDb.attempt);
    if (isbnDb.value) matches.push(isbnDb.value);
  }

  if (braveSearchApiKey && !matches.some(book => book.isbn === isbn)) {
    matches.push(...await searchBraveBooks({ isbn }, fetchImpl, { apiKey: braveSearchApiKey, attempts }));
  }

  if (!matches.length) {
    throw metadataLookupError(attempts, `No book metadata found for ISBN ${isbn}`);
  }
  return rankBookMatches(matches, isbn);
}
