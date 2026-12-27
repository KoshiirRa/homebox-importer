import test from "node:test";
import assert from "node:assert/strict";
import { isValidIsbn, lookupBook, normalizeIsbn } from "../src/books.js";
import { isbn13Key } from "../src/isbn.js";

test("normalizes and validates ISBN values", () => {
  assert.equal(normalizeIsbn("978-0-306-40615-7"), "9780306406157");
  assert.equal(isValidIsbn("978-0-306-40615-7"), true);
  assert.equal(isValidIsbn("0-306-40615-2"), true);
  assert.equal(isValidIsbn("9780306406158"), false);
});

test("canonicalizes ISBN-10 check digits for edition comparisons", () => {
  assert.equal(isbn13Key("0-8044-2957-X"), "9780804429573");
  assert.equal(isbn13Key("978-0-8044-2957-3"), "9780804429573");
  assert.equal(isbn13Key("9798986753447"), "9798986753447");
  assert.equal(isbn13Key("0-8044-2957-0"), "");
});

test("maps Google Books metadata", async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ items: [{ id: "abc", volumeInfo: { title: "Pathfinder Adventure Path", subtitle: "The Six-Legend Soul", authors: ["A. Writer"], publisher: "Example Press", publishedDate: "2026", imageLinks: { thumbnail: "http://example.test/cover.jpg" } } }] }), { status: 200 });
  const result = await lookupBook("9780306406157", fakeFetch);
  assert.equal(result[0].title, "Pathfinder Adventure Path");
  assert.equal(result[0].subtitle, "The Six-Legend Soul");
  assert.equal(result[0].coverUrl, "https://example.test/cover.jpg");
});

test("identifies Google Books requests with the configured API key", async () => {
  let googleRequest;
  const fakeFetch = async url => {
    if (String(url).includes("googleapis.com")) {
      googleRequest = new URL(url);
      return Response.json({ items: [{ id: "google-1", volumeInfo: { title: "Authenticated Book" } }] });
    }
    return Response.json({});
  };

  await lookupBook("9780306406157", fakeFetch, { googleBooksApiKey: "test-google-books-key" });
  assert.equal(googleRequest.searchParams.get("key"), "test-google-books-key");
});

test("falls back to Open Library when Google Books is rate limited", async () => {
  const fakeFetch = async url => {
    if (String(url).includes("googleapis.com")) return new Response("rate limited", { status: 429 });
    if (String(url).includes("/isbn/")) return new Response("not found", { status: 404 });
    return Response.json({ docs: [{ key: "/works/OL1W", title: "Fallback Book", author_name: ["Library Author"], publisher: ["Library Press"], first_publish_year: 1999, cover_i: 123 }] });
  };
  const result = await lookupBook("9780306406157", fakeFetch);
  assert.equal(result[0].provider, "Open Library");
  assert.equal(result[0].title, "Fallback Book");
  assert.equal(result[0].coverUrl, "https://covers.openlibrary.org/b/id/123-M.jpg");
});

test("falls back to Open Library when Google Books cannot be reached", async () => {
  const fakeFetch = async url => {
    if (String(url).includes("googleapis.com")) throw new TypeError("fetch failed");
    if (String(url).includes("/api/books")) {
      return Response.json({
        "ISBN:9789190079249": {
          key: "/books/OL1M",
          title: "Fallback Book",
          authors: [{ name: "Library Author" }]
        }
      });
    }
    throw new Error(`Unexpected provider request: ${url}`);
  };

  const result = await lookupBook("9789190079249", fakeFetch);
  assert.equal(result[0].provider, "Open Library");
  assert.equal(result[0].title, "Fallback Book");
});

test("returns the manual-entry condition when every provider cannot be reached", async () => {
  const fakeFetch = async () => { throw new TypeError("fetch failed"); };

  await assert.rejects(
    () => lookupBook("9789190079249", fakeFetch),
    {
      code: "provider_unavailable",
      status: 502,
      attempts: [
        { provider: "Google Books", outcome: "unavailable" },
        { provider: "Open Library", outcome: "unavailable" },
        { provider: "Open Library", outcome: "unavailable" }
      ]
    }
  );
});

test("enriches a generic Open Library work title with exact-edition metadata", async () => {
  const fakeFetch = async url => {
    if (String(url).includes("googleapis.com")) return new Response("rate limited", { status: 429 });
    if (String(url).includes("/isbn/")) {
      return Response.json({
        key: "/books/OL27810046M",
        title: "Pathfinder Adventure Path",
        subtitle: "The Six-Legend Soul",
        publishers: ["Paizo Inc."],
        publish_date: "Aug 28, 2018",
        covers: [9206282]
      });
    }
    return Response.json({ docs: [{
      key: "/works/OL20564730W",
      title: "Pathfinder Adventure Path",
      author_name: ["Amber E. Scott"],
      publisher: ["Paizo Inc."],
      first_publish_year: 2018,
      cover_i: 9206282,
      edition_key: ["OL27810046M"]
    }] });
  };
  const result = await lookupBook("9781640780521", fakeFetch);
  assert.equal(result[0].providerId, "/books/OL27810046M");
  assert.equal(result[0].title, "Pathfinder Adventure Path");
  assert.equal(result[0].subtitle, "The Six-Legend Soul");
  assert.equal(result[0].publishedDate, "Aug 28, 2018");
  assert.equal(result[0].coverUrl, "https://covers.openlibrary.org/b/id/9206282-M.jpg");
});

test("uses the Open Library exact-books API when search coverage is unreliable", async () => {
  const urls = [];
  const fakeFetch = async url => {
    urls.push(String(url));
    if (String(url).includes("googleapis.com")) return new Response("rate limited", { status: 429 });
    if (String(url).includes("/api/books")) {
      return Response.json({
        "ISBN:9781601253903": {
          key: "/books/OL25358482M",
          title: "Pathfinder Roleplaying Game",
          subtitle: "Advanced Race Guide",
          authors: [{ name: "James Jacobs" }],
          publishers: [{ name: "Paizo Inc." }],
          publish_date: "June 2012",
          cover: { medium: "https://covers.openlibrary.org/b/id/7143705-M.jpg" }
        }
      });
    }
    throw new Error(`Unexpected provider request: ${url}`);
  };
  const result = await lookupBook("9781601253903", fakeFetch);
  assert.equal(result[0].provider, "Open Library");
  assert.equal(result[0].title, "Pathfinder Roleplaying Game");
  assert.equal(result[0].subtitle, "Advanced Race Guide");
  assert.equal(result[0].publisher, "Paizo Inc.");
  assert.equal(urls.some(url => url.includes("search.json")), false);
});

test("ranks a detailed Hardcover volume above generic Google and Open Library matches", async () => {
  const fakeFetch = async url => {
    if (String(url).includes("googleapis.com")) {
      return Response.json({ items: [{ id: "google-generic", volumeInfo: {
        title: "Ruins of Azlant",
        authors: ["Amber E. Scott"],
        publisher: "Paizo Inc.",
        publishedDate: "2017"
      } }] });
    }
    if (String(url).includes("openlibrary.org/search")) {
      return Response.json({ docs: [{
        key: "/works/OL21301715W",
        title: "Ruins of Azlant",
        author_name: ["Amber E. Scott"],
        publisher: ["Paizo Inc."],
        first_publish_year: 2017
      }] });
    }
    if (String(url).includes("openlibrary.org/isbn")) {
      return Response.json({
        key: "/books/OL28849703M",
        title: "Ruins of Azlant",
        publishers: ["Paizo Inc."],
        publish_date: "2017"
      });
    }
    return Response.json({ data: { editions: [{
      id: 124,
      title: "Pathfinder Adventure Path: Ruins of Azlant 4 of 6",
      subtitle: "City in the Deep",
      release_date: "2017-12-05",
      publisher: { name: "Paizo Inc." },
      book: {
        description: "The fourth installment of the Ruins of Azlant Adventure Path.",
        contributions: [{ author: { name: "Amber E. Scott" } }]
      }
    }] } });
  };
  const result = await lookupBook("9781601259882", fakeFetch, { hardcoverApiToken: "test-token" });
  assert.equal(result[0].provider, "Hardcover");
  assert.equal(result[0].title, "Pathfinder Adventure Path: Ruins of Azlant 4 of 6");
  assert.equal(result[0].subtitle, "City in the Deep");
  assert.equal(result.some(book => book.title === "Ruins of Azlant"), true);
});

test("falls back to ISBNdb when the free providers have no match", async () => {
  const requests = [];
  const fakeFetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("googleapis.com")) return Response.json({ totalItems: 0 });
    if (String(url).includes("openlibrary.org")) return Response.json({ numFound: 0, docs: [] });
    return Response.json({ book: { isbn13: "9798986753447", title: "The Legend of Heroes: Trails of Destiny", authors: ["Ashram Kain"], publisher: "Promethium Books", date_published: "2026-06-01", synopsys: "Explore Zemuria.", image: "https://example.test/cover.jpg" } });
  };
  const result = await lookupBook("9798986753447", fakeFetch, { isbnDbApiKey: "test-isbndb-key" });
  assert.equal(result[0].provider, "ISBNdb");
  assert.equal(result[0].title, "The Legend of Heroes: Trails of Destiny");
  assert.equal(result[0].authors[0], "Ashram Kain");
  const isbnDbRequest = requests.find(request => request.url.includes("api2.isbndb.com"));
  assert.equal(isbnDbRequest.options.headers.Authorization, "test-isbndb-key");
});

test("falls back to Hardcover and keeps its token in the server request", async () => {
  const requests = [];
  const fakeFetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("googleapis.com")) return Response.json({ totalItems: 0 });
    if (String(url).includes("openlibrary.org")) return Response.json({ numFound: 0, docs: [] });
    return Response.json({ data: { editions: [{
      id: 42,
      title: "The Legend of Heroes: Trails of Destiny",
      subtitle: "A Test Subtitle",
      release_date: "2026-06-01",
      isbn_13: "9798986753447",
      image: { url: "https://example.test/hardcover.jpg" },
      publisher: { name: "Promethium Books" },
      book: { description: "Explore Zemuria.", contributions: [{ author: { name: "Ashram Kain" } }] }
    }] } });
  };
  const result = await lookupBook("9798986753447", fakeFetch, { hardcoverApiToken: "test-hardcover-token" });
  assert.equal(result[0].provider, "Hardcover");
  assert.equal(result[0].authors[0], "Ashram Kain");
  const hardcoverRequest = requests.find(request => request.url.includes("api.hardcover.app"));
  assert.equal(hardcoverRequest.options.headers.authorization, "Bearer test-hardcover-token");
  assert.equal(JSON.parse(hardcoverRequest.options.body).variables.isbn, "9798986753447");
});

test("preserves a Hardcover token that already includes the Bearer prefix", async () => {
  const fakeFetch = async (url, options = {}) => {
    if (String(url).includes("googleapis.com")) return Response.json({ totalItems: 0 });
    if (String(url).includes("openlibrary.org")) return Response.json({ docs: [] });
    assert.equal(options.headers.authorization, "Bearer complete-token");
    return Response.json({ data: { editions: [] } });
  };
  await assert.rejects(
    () => lookupBook("9798986753447", fakeFetch, { hardcoverApiToken: "Bearer complete-token" }),
    /No book metadata found/
  );
});

test("does not call ISBNdb when no key is configured", async () => {
  const urls = [];
  const fakeFetch = async url => {
    urls.push(String(url));
    if (String(url).includes("googleapis.com")) return Response.json({ totalItems: 0 });
    return Response.json({ numFound: 0, docs: [] });
  };
  await assert.rejects(() => lookupBook("9798986753447", fakeFetch), /No book metadata found/);
  assert.equal(urls.some(url => url.includes("isbndb.com")), false);
});

test("ranks an exact-ISBN Brave fallback above an unverified catalog candidate", async () => {
  const fakeFetch = async url => {
    const requestUrl = String(url);
    if (requestUrl.includes("googleapis.com")) {
      return Response.json({ items: [{ id: "wrong-google", volumeInfo: {
        title: "Star Trek Adventures: The Sciences Division",
        description: "A long and detailed description that must not outweigh exact ISBN evidence."
      } }] });
    }
    if (requestUrl.includes("openlibrary.org")) return Response.json({ docs: [] });
    if (requestUrl.includes("api.search.brave.com")) {
      return Response.json({ web: { results: [{
        title: "Star Trek Adventures RPG: Species Sourcebook | 978-1-80281-218-3",
        url: "https://example.test/978-1-80281-218-3",
        description: "Species Sourcebook"
      }] } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await lookupBook("9781802812183", fakeFetch, { braveSearchApiKey: "brave-key" });
  assert.equal(result[0].provider, "Brave Search");
  assert.equal(result[0].isbn, "9781802812183");
  assert.equal(result[1].isbn, "");
});

test("isolates book parsing and mapping errors through to a Brave Search match", async () => {
  const fakeFetch = async input => {
    const url = new URL(input);
    if (url.hostname === "www.googleapis.com") return new Response("not JSON");
    if (url.pathname === "/api/books") return Response.json({ "ISBN:9789190079249": { authors: {} } });
    if (url.hostname === "openlibrary.org") return Response.json({ docs: [null] });
    if (url.hostname === "api.hardcover.app") return Response.json({ errors: [{ message: "Unavailable" }] });
    if (url.hostname === "api2.isbndb.com") return new Response(null, { status: 429 });
    return Response.json({ web: { results: [{ title: "Fallback Book", url: "https://example.test/9789190079249" }] } });
  };
  const [match] = await lookupBook("9789190079249", fakeFetch, {
    hardcoverApiToken: "test-token", isbnDbApiKey: "test-key", braveSearchApiKey: "test-key"
  });
  assert.equal(match.provider, "Brave Search");
});

test("distinguishes book outages and malformed responses from a genuine empty search", async () => {
  for (const hasEmptySearch of [false, true]) {
    const fakeFetch = async input => {
      const url = new URL(input);
      if (url.hostname === "www.googleapis.com") return new Response("not JSON");
      if (url.pathname === "/api/books") return new Response(null, { status: 503 });
      if (url.hostname === "openlibrary.org") return Response.json({ docs: hasEmptySearch ? [] : [null] });
      if (url.hostname === "api.hardcover.app") return Response.json({ data: { editions: [] }, errors: [{ message: "Unavailable" }] });
      return new Response(null, { status: 429 });
    };
    await assert.rejects(() => lookupBook("9789190079249", fakeFetch, {
      hardcoverApiToken: "test-token", braveSearchApiKey: "test-key"
    }), {
      code: hasEmptySearch ? "provider_no_match" : "provider_unavailable",
      status: hasEmptySearch ? 404 : 502,
      attempts: [
        { provider: "Google Books", outcome: "invalid_response" },
        { provider: "Open Library", outcome: "unavailable" },
        { provider: "Open Library", outcome: hasEmptySearch ? "no_match" : "invalid_response" },
        { provider: "Hardcover", outcome: "unavailable" },
        { provider: "Brave Search", outcome: "unavailable" }
      ]
    });
  }
});
