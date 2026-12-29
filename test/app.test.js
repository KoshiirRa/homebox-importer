import test from "node:test";
import assert from "node:assert/strict";
import { CONTENT_SECURITY_POLICY, createApp, createConfiguredApp } from "../src/app.js";
import { lookupBook } from "../src/books.js";
import { HomeboxClient } from "../src/homebox.js";
import { OperationalError } from "../src/operational-errors.js";
import { lookupBookCover } from "../src/vision.js";

const BOX_ID = "11111111-1111-4111-8111-111111111111";
const RECORDS_ID = "22222222-2222-4222-8222-222222222222";
const BOOK_ID = "33333333-3333-4333-8333-333333333333";
const ITEM_ID = "44444444-4444-4444-8444-444444444444";

test("classifies lookup failures and emits exactly one terminal event", async t => {
  const lines = [];
  const logger = { info: line => lines.push(JSON.parse(line)), error: () => {} };
  const homebox = { status: async () => ({}), locations: async () => [] };
  const bookLookup = async () => { throw new OperationalError("provider_no_match", "No match", { status: 404, attempts: [{ provider: "Catalog", outcome: "no_match" }] }); };
  const server = createApp({ homebox, bookLookup, mediaLookup: bookLookup, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/books/9780306406157`);
  const body = await response.json();
  assert.equal(response.status, 404);
  assert.equal(body.code, "provider_no_match");
  assert.match(body.correlationId, /^[0-9a-f-]{36}$/);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event, "lookup.failed");
  assert.equal(lines[0].correlationId, body.correlationId);
  assert.deepEqual(lines[0].providerAttempts, [{ provider: "Catalog", outcome: "no_match" }]);
});

test("classifies invalid, cover no-text, cover no-match, and unexpected failures over HTTP", async t => {
  const events = [];
  const logger = { info: line => events.push(JSON.parse(line)), error: () => {} };
  const homebox = { status: async () => ({}), locations: async () => [] };
  const bookLookup = async value => {
    if (value === "bad") throw new OperationalError("invalid_identifier", "Invalid ISBN", { status: 400 });
    throw new Error("internal provider defect");
  };
  const coverLookup = async (_image, barcode) => {
    if (barcode === "no-text") throw new OperationalError("cover_no_text", "No readable text", { status: 404 });
    throw new OperationalError("cover_no_match", "No trustworthy match", { status: 404, details: { text: "Readable Title", draft: { source: "ocr", title: "Readable Title", authors: [], lines: ["Readable Title"] } } });
  };
  const server = createApp({ homebox, bookLookup, mediaLookup: bookLookup, coverLookup, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const invalid = await fetch(`${base}/api/books/bad`);
  assert.equal((await invalid.json()).code, "invalid_identifier");
  const cover = barcode => fetch(`${base}/api/books/cover`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: "data:image/jpeg;base64,aA==", barcode }) });
  assert.equal((await (await cover("no-text")).json()).code, "cover_no_text");
  const noMatch = await (await cover("no-match")).json();
  assert.equal(noMatch.code, "cover_no_match");
  assert.equal(noMatch.draft.title, "Readable Title");
  const unexpected = await fetch(`${base}/api/books/9780306406157`);
  assert.equal((await unexpected.json()).code, "provider_unavailable");
  assert.deepEqual(events.map(event => event.failureCode), ["invalid_identifier", "cover_no_text", "cover_no_match", "provider_unavailable"]);
  assert.ok(events.every(event => event.event === "lookup.failed"));
  assert.equal("identifier" in events[0], false);
});

test("serves the browser workflow through HTTP routes", async t => {
  const logLines = [];
  const logger = { info: line => logLines.push(line) };
  const homebox = {
    status: async () => ({ health: true, build: { version: "v-test" } }),
    locations: async () => [{ id: BOX_ID, name: "Test Box", path: "Storage → Test Box" }],
    labelDestinations: async () => [
      { id: BOX_ID, name: "Test Box", path: "Storage → Test Box", isLocation: true },
      { id: RECORDS_ID, name: "Uninventoried Records", path: "Storage → Uninventoried Records", isLocation: false }
    ],
    boxContents: async id => ({ box: { id, name: "Test Box", assetId: "BOX-001" }, items: [{ id: ITEM_ID, name: "Test Drill", quantity: 2 }] }),
    createBook: async book => ({ id: BOOK_ID, assetId: "BOOK-001", name: book.title, parent: { id: book.parentId, name: "Test Box" }, quantity: 1 }),
    createInventoryItem: async item => ({ id: ITEM_ID, assetId: "ITEM-001", name: item.title, parent: { id: item.parentId, name: "Test Box" }, quantity: item.quantity })
  };
  const bookLookup = async isbn => [{ provider: "Test Books", isbn, title: "Test Book", authors: ["Test Author"] }];
  const mediaLookup = async barcode => [{ provider: "Test Media", barcode, title: "Test Game", mediaType: "Video Game", quantity: 2 }];
  const coverLookup = async (_image, barcode) => ({
    text: "Test Book\nTest Author",
    matches: [{ provider: "Test Cover Search", isbn: barcode, title: "Test Book", authors: ["Test Author"] }]
  });
  const server = createApp({ homebox, bookLookup, mediaLookup, coverLookup, logger }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  t.after(() => server.close());
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const page = await fetch(base);
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  assert.match(pageHtml, /Scan it into the right box/);
  assert.match(pageHtml, /Scan container QR/);
  assert.match(pageHtml, /Scan the cover/);
  assert.match(pageHtml, /Book has no ISBN or barcode/);
  const labelsPage = await fetch(`${base}/labels.html`);
  assert.equal(labelsPage.status, 200);
  const labelsHtml = await labelsPage.text();
  assert.match(labelsHtml, /Label the boxes/);
  assert.match(labelsHtml, /QL-810WC/);
  assert.match(labelsHtml, /DK-2205/);
  assert.match(labelsHtml, /exact-size PDF/);

  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.homebox.version, "v-test");
  assert.equal(health.features.coverLookup, true);
  const locations = await (await fetch(`${base}/api/locations`)).json();
  assert.equal(locations[0].path, "Storage → Test Box");
  const labelDestinations = await (await fetch(`${base}/api/label-destinations`)).json();
  assert.equal(labelDestinations[1].name, "Uninventoried Records");
  const box = await (await fetch(`${base}/api/boxes/${BOX_ID}`)).json();
  assert.equal(box.box.name, "Test Box");
  assert.equal(box.items[0].quantity, 2);
  const matches = await (await fetch(`${base}/api/books/9780306406157`)).json();
  assert.equal(matches[0].title, "Test Book");
  assert.equal(matches[0].mediaType, "Book");
  assert.equal(matches[0].lookupIdentifier, "9780306406157");
  const mediaMatches = await (await fetch(`${base}/api/lookup/012345678905`)).json();
  assert.equal(mediaMatches[0].mediaType, "Video Game");
  const coverMatches = await (await fetch(`${base}/api/books/cover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: "data:image/jpeg;base64,aGVsbG8=", barcode: "9789190079249" })
  })).json();
  assert.equal(coverMatches.matches[0].isbn, "9789190079249");

  const response = await fetch(`${base}/api/import/books`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parentId: BOX_ID, book: matches[0] })
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(created.parent.id, BOX_ID);

  const itemResponse = await fetch(`${base}/api/import/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parentId: BOX_ID, item: mediaMatches[0] })
  });
  assert.equal(itemResponse.status, 201);
  assert.equal((await itemResponse.json()).quantity, 2);

  const events = logLines.map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => `${event.event}:${event.workflow}`), [
    "lookup.succeeded:book", "lookup.succeeded:media", "lookup.succeeded:cover",
    "import.succeeded:book", "import.succeeded:media"
  ]);
  assert.deepEqual(events.map(event => event.provider), [
    "Test Books", "Test Media", "Test Cover Search", "Test Books", "Test Media"
  ]);
  assert.equal(events[0].identifier, "9780306406157");
  assert.equal(events[0].resultCount, 1);
  assert.equal(events[3].destinationId, BOX_ID);
  assert.equal(events[3].entityId, BOOK_ID);
  assert.equal(events[3].assetId, "BOOK-001");
  assert.equal(events[3].provenance, "provider_candidate");
  assert.equal(events[4].quantity, 2);
  assert.ok(events.every(event => Number.isInteger(event.durationMs) && event.durationMs >= 0));
  const serializedLogs = logLines.join("\n");
  assert.doesNotMatch(serializedLogs, /data:image|aGVsbG8=|description|authorization|api.?key/i);
});

test("imports a scanned book when provider metadata omits its ISBN", async t => {
  const logLines = [];
  let createdBook;
  const logger = { info: line => logLines.push(JSON.parse(line)) };
  const homebox = {
    createBook: async book => {
      createdBook = book;
      return { id: BOOK_ID, assetId: "BOOK-008", name: book.title, quantity: 1 };
    }
  };
  const bookLookup = async () => [{ provider: "Google Books", isbn: "", title: "A Scanned Book", authors: ["A. Writer"] }];
  const server = createApp({ homebox, bookLookup, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const matches = await (await fetch(`${base}/api/lookup/9780786965595`)).json();
  assert.equal(matches[0].mediaType, "Book");
  assert.equal(matches[0].isbn, "");
  assert.equal(matches[0].lookupIdentifier, "9780786965595");
  const response = await fetch(`${base}/api/import/books`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ parentId: BOX_ID, book: matches[0] })
  });
  assert.equal(response.status, 201);
  assert.equal(createdBook.isbn, "9780786965595");
  assert.deepEqual(logLines.map(event => `${event.event}:${event.workflow}`), ["lookup.succeeded:book", "import.succeeded:book"]);
  assert.equal(logLines[1].identifier, "9780786965595");
  assert.equal(logLines[1].identifierProvenance, "scan");
});

test("blocks conflicting editions reported by each structured ISBN catalog", async t => {
  const scanned = "9780306406157";
  const other = "9780786965595";
  const title = "Wrong Edition";
  const fixtures = [
    ["Google Books", "www.googleapis.com/books/v1/volumes", { items: [{
      id: "wrong", volumeInfo: { title, industryIdentifiers: [{ identifier: other }] }
    }] }],
    ["Open Library books", "openlibrary.org/api/books", { [`ISBN:${scanned}`]: { title, identifiers: { isbn_13: [other] } } }],
    ["Open Library work", "openlibrary.org/search.json", { docs: [{ title, isbn: [other] }] }],
    ["Open Library edition", `openlibrary.org/isbn/${scanned}.json`, { title, isbn_13: [other] }],
    ["Hardcover", "api.hardcover.app/v1/graphql", { data: { editions: [{ id: 1, title, isbn_13: other }] } }],
    ["ISBNdb", `api2.isbndb.com/book/${scanned}`, { book: { title, isbn13: other } }]
  ];
  for (const [name, path, fixture] of fixtures) {
    await t.test(name, async t => {
      const providerFetch = async address => {
        const url = new URL(address);
        if (url.hostname + url.pathname === path) return Response.json(fixture);
        if (name === "Open Library edition" && url.pathname === "/search.json") {
          return Response.json({ docs: [{ title, isbn: [scanned, other] }] });
        }
        return new Response(null, { status: 404 });
      };
      const { base, imports } = await startCatalogApp(t, {
        bookLookup: value => lookupBook(value, providerFetch, { hardcoverApiToken: "test-token", isbnDbApiKey: "test-key" })
      });
      const lookup = await fetch(`${base}/api/books/${scanned}`);
      assert.equal(lookup.status, 200);
      const [book] = await lookup.json();
      assert.equal(book.isbn, other);
      const response = await postJson(base, "/api/import/books", { parentId: BOX_ID, book });
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /provider ISBN conflicts/);
      assert.equal(imports.length, 0);
    });
  }
});

test("keeps richer duplicate metadata and preserves other editions of the same title", async t => {
  const scanned = "9780306406157";
  const other = "9780786965595";
  const title = "A Catalogue of Clouds";
  const description = "An illustrated guide to cloud formations.";
  const providerFetch = async address => {
    const url = new URL(address);
    if (url.hostname === "www.googleapis.com") {
      return Response.json({ items: [
        { id: "rich", volumeInfo: { title, description, industryIdentifiers: [{ identifier: "0-306-40615-2" }] } },
        { id: "other", volumeInfo: { title, industryIdentifiers: [{ identifier: other }] } }
      ] });
    }
    if (url.pathname === "/api/books") return Response.json({ [`ISBN:${scanned}`]: { title } });
    return new Response(null, { status: 404 });
  };
  const { base, imports } = await startCatalogApp(t, { bookLookup: value => lookupBook(value, providerFetch) });
  const lookup = await fetch(`${base}/api/books/${scanned}`);
  assert.equal(lookup.status, 200);
  const books = await lookup.json();
  assert.deepEqual(books.map(book => book.isbn), [scanned, other]);
  const [book] = books;
  assert.equal(book.provider, "Google Books");
  const response = await postJson(base, "/api/import/books", { parentId: BOX_ID, book });
  assert.equal(response.status, 201);
  assert.equal(imports[0].isbn, scanned);
  assert.equal(imports[0].description, description);
});

test("imports a cover match when the scanned ISBN is later in the Open Library work's list", async t => {
  const scanned = "9780306406157";
  const title = "A Catalogue of Clouds";
  const providerFetch = async address => {
    const url = new URL(address);
    if (url.hostname === "vision.googleapis.com") {
      return Response.json({ responses: [{ fullTextAnnotation: { text: title } }] });
    }
    if (url.hostname === "openlibrary.org") {
      return Response.json({ docs: [{ title, isbn: ["9780786965595", "0306406152", scanned] }] });
    }
    return Response.json({ items: [] });
  };
  const { base, imports } = await startCatalogApp(t, {
    coverLookup: (image, isbn) => lookupBookCover(image, isbn, providerFetch, { apiKey: "vision-key" })
  });
  const image = "data:image/jpeg;base64,aGVsbG8=";
  const lookup = await postJson(base, "/api/books/cover", { image, barcode: scanned });
  assert.equal(lookup.status, 200);
  const { matches: [book] } = await lookup.json();
  assert.equal(book.isbn, scanned);
  assert.ok(book.matchScore >= 1000);
  const response = await postJson(base, "/api/import/books", { parentId: BOX_ID, book });
  assert.equal(response.status, 201);
  assert.equal(imports[0].isbn, scanned);

  // Clients with the equivalent ISBN-10 can also submit it alongside the scan.
  const equivalent = await postJson(base, "/api/import/books", {
    parentId: BOX_ID, book: { ...book, isbn: "0-306-40615-2" }
  });
  assert.equal(equivalent.status, 201);
  assert.equal(imports.length, 2);
});

async function startCatalogApp(t, lookups) {
  const imports = [];
  const homebox = { createBook: async book => {
    imports.push(book);
    return { id: BOOK_ID };
  } };
  const server = createApp({ homebox, logger: { info: () => {} }, ...lookups }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, imports };
}

function postJson(base, path, body) {
  return fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
}

for (const { provider, description, expected } of [
  { provider: "Google Books", description: "é".repeat(600), expected: "é".repeat(500) },
  { provider: "Hardcover", description: `${"a".repeat(997)}😀 Extra text`, expected: "a".repeat(997) }
]) {
  test(`imports an overlong ${provider} description within HomeBox's byte limit`, async t => {
    const isbn = "9780000000002";
    const title = "A Catalogue of Clouds";
    const author = "A. Fiction";
    const publisher = "Cloud Press";
    const publishedDate = "2020-04-01";
    const providerFetch = async url => {
      switch (new URL(url).hostname) {
        case "www.googleapis.com":
          return Response.json({ items: provider === "Google Books" ? [{ id: "clouds", volumeInfo: {
            title, authors: [author], publisher, publishedDate, description,
            industryIdentifiers: [{ type: "ISBN_13", identifier: isbn }]
          } }] : [] });
        case "openlibrary.org":
          return Response.json({});
        case "api.hardcover.app":
          return Response.json({ data: { editions: [{
            id: 1, title, isbn_13: isbn, release_date: publishedDate, publisher: { name: publisher },
            book: { description, contributions: [{ author: { name: author } }] }
          }] } });
        default:
          return new Response(null, { status: 404 });
      }
    };
    const writes = [];
    const homebox = new HomeboxClient({ baseUrl: "http://homebox.test", fetchImpl: async (url, options) => {
      if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
      const body = JSON.parse(options.body);
      writes.push({ path: new URL(url).pathname, method: options.method, body });
      if (Buffer.byteLength(body.description, "utf8") > 1000) return new Response(null, { status: 400 });
      return Response.json({ id: BOOK_ID, tags: [] }, { status: options.method === "POST" ? 201 : 200 });
    } });
    const bookLookup = value => lookupBook(value, providerFetch, {
      hardcoverApiToken: provider === "Hardcover" ? "test-token" : ""
    });
    const logger = { info: () => {} };
    const server = createApp({ homebox, bookLookup, logger }).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;

    const lookup = await fetch(`${base}/api/lookup/${isbn}`);
    assert.equal(lookup.status, 200);
    const [book] = await lookup.json();
    assert.equal(book.provider, provider);
    assert.equal(book.description, description);
    const response = await fetch(`${base}/api/import/books`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ parentId: BOX_ID, book })
    });
    assert.equal(response.status, 201);
    assert.deepEqual(writes.map(({ method, path }) => [method, path]), [
      ["POST", "/api/v1/entities"], ["PUT", `/api/v1/entities/${BOOK_ID}`]
    ]);
    for (const { body } of writes) {
      assert.equal(body.description, expected);
      assert.equal(body.name, title);
    }
    const update = writes[1].body;
    assert.equal(update.manufacturer, publisher);
    assert.ok(update.notes.includes(`Released: ${publishedDate}`));
    assert.equal(update.fields.find(field => field.name === "Creators").textValue, author);
    assert.equal(update.fields.find(field => field.name === "ISBN").textValue, isbn);
  });
}

test("blocks conflicting provider ISBNs and logs the failed import", async t => {
  const events = [];
  const logger = { info: line => events.push(JSON.parse(line)) };
  const homebox = { createBook: async () => { throw new Error("must not create"); } };
  const server = createApp({ homebox, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/import/books`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ parentId: BOX_ID, book: {
      title: "Wrong Edition", mediaType: "Book", provider: "Catalog",
      isbn: "9780306406157", lookupIdentifier: "9780786965595"
    } })
  });
  const body = await response.json();
  assert.equal(response.status, 409);
  assert.equal(body.code, "invalid_identifier");
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "import.failed");
  assert.equal(events[0].failureCode, "invalid_identifier");
  assert.equal(events[0].correlationId, body.correlationId);
});

test("imports a manual book without any identifier", async t => {
  const events = [];
  let createdBook;
  const logger = { info: line => events.push(JSON.parse(line)) };
  const homebox = { createBook: async book => {
    createdBook = book;
    return { id: BOOK_ID, assetId: "BOOK-009", name: book.title, quantity: 1 };
  } };
  const server = createApp({ homebox, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/import/books`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ parentId: BOX_ID, book: {
      title: "Character Options", mediaType: "Book", provider: "Manual entry", provenance: "manual_without_identifier",
      authors: ["Rob Boyle"], publisher: "Posthuman Studios", format: "Wirebound",
      alternateIdentifierType: "DriveThruRPG Product", alternateIdentifier: "461118"
    } })
  });
  assert.equal(response.status, 201);
  assert.equal(createdBook.isbn, "");
  assert.equal(events[0].event, "import.succeeded");
  assert.equal("identifier" in events[0], false);
  assert.equal(events[0].identifierProvenance, "none");
  assert.equal(events[0].provenance, "manual_without_identifier");
});

test("identifier-less cover lookup keeps catalog ISBN informational only", async t => {
  const logger = { info: () => {} };
  const coverLookup = async () => ({ text: "Old Book", matches: [{ provider: "Catalog", isbn: "9780306406157", title: "Old Book" }] });
  const server = createApp({ homebox: {}, coverLookup, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/books/cover`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ image: "data:image/jpeg;base64,aA==", identifierless: true })
  });
  const result = await response.json();
  assert.equal(result.matches[0].mediaType, "Book");
  assert.equal(result.matches[0].isbn, "");
  assert.equal(result.matches[0].lookupIdentifier, "");
  assert.equal(result.matches[0].catalogCandidateIsbn, "9780306406157");
});

test("rejects invalid import payloads and box IDs with field-specific 4xx errors and zero HomeBox writes", async t => {
  let homeboxCalls = 0;
  const homebox = new HomeboxClient({
    baseUrl: "http://homebox.test",
    fetchImpl: async () => { homeboxCalls += 1; return Response.json({}); }
  });
  const logger = { info: () => {}, error: () => {} };
  const server = createApp({ homebox, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const badBox = await fetch(`${base}/api/boxes/not-a-uuid`);
  assert.equal(badBox.status, 400);
  assert.equal((await badBox.json()).field, "id");

  const cases = [
    {
      path: "/api/import/books",
      body: { parentId: "not-a-uuid", book: { title: "Valid Book" } },
      field: "parentId"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "   " } },
      field: "title"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "A".repeat(180), subtitle: "B".repeat(100) } },
      field: "title"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", authors: "Single String" } },
      field: "authors"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", isbn: "not-an-isbn" } },
      field: "isbn"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", isbn: "071831002501" } },
      field: "isbn"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", lookupIdentifier: "071831002501" } },
      field: "lookupIdentifier"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", isbn: "4006381333931" } },
      field: "isbn"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", lookupIdentifier: "4006381333931" } },
      field: "lookupIdentifier"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "   ", barcode: "012345678905" } },
      field: "title"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "not-a-barcode" } },
      field: "barcode"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "071831002502" } },
      field: "barcode"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "012345678905", creators: "not-an-array" } },
      field: "creators"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "012345678905", quantity: 0 } },
      field: "quantity"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "012345678905", quantity: 1.5 } },
      field: "quantity"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "012345678905", quantity: "3abc" } },
      field: "quantity"
    },
    {
      // The shape the manual form once posted here, silently losing barcode and creators.
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", barcode: "012345678905", creators: ["A"], manufacturer: "M" } },
      field: "barcode"
    },
    {
      path: "/api/import/books",
      body: { parentId: BOX_ID, book: { title: "Valid Book", mediaType: "Music" } },
      field: "mediaType"
    },
    {
      path: "/api/import/items",
      body: { parentId: BOX_ID, item: { title: "Widget", barcode: "012345678905", authors: ["A"] } },
      field: "authors"
    }
  ];

  for (const testCase of cases) {
    const response = await fetch(`${base}${testCase.path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(testCase.body)
    });
    const json = await response.json();
    assert.equal(response.status, 400, `Expected 400 for ${testCase.field}`);
    assert.equal(json.field, testCase.field);
    assert.ok(json.error);
    assert.match(json.correlationId, /^[0-9a-f-]{36}$/);
  }
  assert.equal(homeboxCalls, 0);
});

test("returns 207 partial success and logs the created entity ID when PUT fails", async t => {
  const events = [];
  const writes = [];
  const logger = { info: line => events.push(JSON.parse(line)), error: () => {} };
  const homebox = new HomeboxClient({
    baseUrl: "http://homebox.test",
    putRetries: 1,
    putRetryDelayMs: 0,
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
      writes.push({ method: options.method, path: new URL(url).pathname });
      if (options.method === "POST") {
        return Response.json({ id: BOOK_ID, assetId: "BOOK-404", name: "Partial Book", tags: [] }, { status: 201 });
      }
      if (options.method === "PUT") {
        return new Response("Upstream error", { status: 502 });
      }
      return new Response("Not found", { status: 404 });
    }
  });
  const server = createApp({ homebox, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/import/books`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      parentId: BOX_ID,
      book: { title: "Partial Book", isbn: "9780306406157", provider: "Test Books" }
    })
  });
  const body = await response.json();
  assert.equal(response.status, 207);
  assert.equal(body.partial, true);
  assert.equal(body.code, "import_incomplete");
  assert.equal(body.entityId, BOOK_ID);
  assert.equal(body.assetId, "BOOK-404");
  assert.equal(body.destinationId, BOX_ID);
  assert.equal(body.entity.id, BOOK_ID);
  assert.match(body.correlationId, /^[0-9a-f-]{36}$/);

  assert.deepEqual(writes, [
    { method: "POST", path: "/api/v1/entities" },
    { method: "PUT", path: `/api/v1/entities/${BOOK_ID}` },
    { method: "PUT", path: `/api/v1/entities/${BOOK_ID}` }
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "import.partial");
  assert.equal(events[0].entityId, BOOK_ID);
  assert.equal(events[0].assetId, "BOOK-404");
  assert.equal(events[0].destinationId, BOX_ID);
  assert.equal(events[0].failureCode, "import_incomplete");
  assert.equal(events[0].correlationId, body.correlationId);
});

test("recovers from a transient PUT failure over HTTP without repeating POST", async t => {
  const writes = [];
  let putCalls = 0;
  const logger = { info: () => {}, error: () => {} };
  const homebox = new HomeboxClient({
    baseUrl: "http://homebox.test",
    putRetries: 2,
    putRetryDelayMs: 0,
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
      writes.push({ method: options.method, path: new URL(url).pathname });
      if (options.method === "POST") {
        return Response.json({ id: ITEM_ID, assetId: "ITEM-12", name: "Recovered Item", tags: [] }, { status: 201 });
      }
      if (options.method === "PUT") {
        putCalls += 1;
        if (putCalls === 1) return new Response("Temporary failure", { status: 503 });
        return Response.json({ id: ITEM_ID, assetId: "ITEM-12", name: "Recovered Item", quantity: 2 });
      }
      return new Response("Not found", { status: 404 });
    }
  });
  const server = createApp({ homebox, logger }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/import/items`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      parentId: BOX_ID,
      item: { title: "Recovered Item", barcode: "012345678905", quantity: 2 }
    })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.id, ITEM_ID);
  assert.deepEqual(writes, [
    { method: "POST", path: "/api/v1/entities" },
    { method: "PUT", path: `/api/v1/entities/${ITEM_ID}` },
    { method: "PUT", path: `/api/v1/entities/${ITEM_ID}` }
  ]);
});

test("routes ISBN-10 with X, UPC-E, 978-prefix 12-digit UPCs, rejects noisy input, and returns JSON 404 for unknown /api paths", async t => {
  const bookCalls = [];
  const mediaCalls = [];
  const homebox = { status: async () => ({ health: true }), locations: async () => [] };
  const bookLookup = async isbn => {
    bookCalls.push(isbn);
    return [{ provider: "Test Books", isbn, title: "ISBN-10 Book", authors: ["Author"] }];
  };
  const mediaLookup = async barcode => {
    mediaCalls.push(barcode);
    return [{ provider: "Test Media", barcode, title: "Retail Item", mediaType: "Item", quantity: 1 }];
  };
  const server = createApp({ homebox, bookLookup, mediaLookup, logger: { info: () => {}, error: () => {} } }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. ISBN-10 ending in X converts to ISBN-13 and routes to bookLookup.
  const isbn10Res = await fetch(`${base}/api/lookup/0-8044-2957-X`);
  assert.equal(isbn10Res.status, 200);
  const isbn10Matches = await isbn10Res.json();
  assert.equal(isbn10Matches[0].mediaType, "Book");
  assert.equal(isbn10Matches[0].lookupIdentifier, "9780804429573");
  assert.deepEqual(bookCalls, ["9780804429573"]);

  // 2. UPC-E expands to UPC-A and routes to mediaLookup.
  const upceRes = await fetch(`${base}/api/lookup/04252614`);
  assert.equal(upceRes.status, 200);
  assert.equal((await upceRes.json())[0].barcode, "042100005264");

  // 3. Ambiguous 8-digit code with UPC_E scanner format expands to UPC-A.
  const upceFmtRes = await fetch(`${base}/api/lookup/01200003?format=UPC_E`);
  assert.equal(upceFmtRes.status, 200);
  assert.equal((await upceFmtRes.json())[0].barcode, "012000000003");

  // 4. 12-digit UPC starting with 978 routes to mediaLookup, not bookLookup.
  const upc978Res = await fetch(`${base}/api/lookup/978123456786`);
  assert.equal(upc978Res.status, 200);
  assert.equal((await upc978Res.json())[0].barcode, "978123456786");
  assert.deepEqual(mediaCalls, ["042100005264", "012000000003", "978123456786"]);
  assert.deepEqual(bookCalls, ["9780804429573"]);

  // 5. Arbitrary noisy strings return 400 invalid_identifier without calling providers.
  for (const noisy of ["Order #978-0-306-40615-7", "item 012345678905", "not-a-barcode"]) {
    const res = await fetch(`${base}/api/lookup/${encodeURIComponent(noisy)}`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_identifier");
  }
  assert.equal(bookCalls.length, 1);
  assert.equal(mediaCalls.length, 3);

  // 6. Unknown or empty /api/* paths return JSON 404, not SPA HTML 200.
  for (const [method, path] of [
    ["GET", "/api/unknown"],
    ["GET", "/api/lookup/"],
    ["GET", "/api/books/"],
    ["POST", "/api/unknown"]
  ]) {
    const res = await fetch(`${base}${path}`, { method });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    assert.equal((await res.json()).code, "not_found");
  }

  // 7. Non-API SPA fallback serves index.html with root option (works under dot-prefixed paths) and text inputmode.
  const spaRes = await fetch(`${base}/box-scan-view`);
  assert.equal(spaRes.status, 200);
  const spaHtml = await spaRes.text();
  assert.match(spaHtml, /id="isbn"[^>]*inputmode="text"/);
});

test("sets browser security headers on HTML, static assets, API responses, and errors", async t => {
  const homebox = { status: async () => ({ health: true, build: { version: "0.26.2" } }) };
  const server = createApp({
    homebox,
    rateLimits: { lookup: { windowMs: 60_000, max: 1 } },
    bookLookup: async () => [{ provider: "Test Books", isbn: "9780306406157", title: "Book", authors: [] }],
    logger: { info: () => {}, error: () => {} }
  }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // Exhaust lookup limit to also inspect headers on 429.
  await fetch(`${base}/api/books/9780306406157`);

  for (const [path, expectedStatus] of [
    ["/", 200],
    ["/labels.html", 200],
    ["/styles.css", 200],
    ["/api/health", 200],
    ["/api/unknown", 404],
    ["/api/books/9780306406157", 429]
  ]) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, expectedStatus, path);
    assert.equal(response.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY, path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(response.headers.get("x-frame-options"), "DENY", path);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer", path);
    assert.equal(response.headers.get("x-powered-by"), null, path);
  }

  assert.match(CONTENT_SECURITY_POLICY, /default-src 'self'/);
  assert.match(CONTENT_SECURITY_POLICY, /script-src 'self'/);
  assert.match(CONTENT_SECURITY_POLICY, /img-src 'self' data: https:/);
  assert.match(CONTENT_SECURITY_POLICY, /connect-src 'self'/);
  assert.match(CONTENT_SECURITY_POLICY, /object-src 'none'/);
  assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'none'/);
});

test("/api/health reports active cover processors without exposing credentials", async t => {
  const realFetch = globalThis.fetch;
  const homeboxBase = "http://homebox.invalid";
  const cases = [
    {
      name: "unconfigured",
      env: { HOMEBOX_URL: homeboxBase, HOMEBOX_API_KEY: "hb-secret-none" },
      coverLookup: false,
      coverServices: { imageProcessors: [], catalogProviders: [] }
    },
    {
      name: "vision only",
      env: {
        HOMEBOX_URL: homeboxBase,
        HOMEBOX_API_KEY: "hb-secret-vision",
        GOOGLE_CLOUD_VISION_API_KEY: "vision-secret-123"
      },
      coverLookup: true,
      coverServices: {
        imageProcessors: ["Google Cloud Vision"],
        catalogProviders: ["Google Books", "Open Library"]
      }
    },
    {
      name: "gemini only",
      env: {
        HOMEBOX_URL: homeboxBase,
        HOMEBOX_API_KEY: "hb-secret-gemini",
        GEMINI_API_KEY: "gemini-secret-456"
      },
      coverLookup: true,
      coverServices: {
        imageProcessors: ["Google Gemini"],
        catalogProviders: ["Google Books", "Open Library"]
      }
    },
    {
      name: "vision, gemini, and brave",
      env: {
        HOMEBOX_URL: homeboxBase,
        HOMEBOX_API_KEY: "hb-secret-all",
        GOOGLE_CLOUD_VISION_API_KEY: "vision-secret-789",
        GEMINI_API_KEY: "gemini-secret-012",
        BRAVE_SEARCH_API_KEY: "brave-secret-345"
      },
      coverLookup: true,
      coverServices: {
        imageProcessors: ["Google Cloud Vision", "Google Gemini"],
        catalogProviders: ["Google Books", "Open Library", "Brave Search"]
      }
    }
  ];

  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith(homeboxBase)) {
      return Response.json({ health: true, build: { version: "0.26.2" } });
    }
    return realFetch(url, options);
  };

  for (const scenario of cases) {
    const server = createConfiguredApp(scenario.env).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    try {
      const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/health`);
      assert.equal(response.status, 200, scenario.name);
      const raw = await response.text();
      const body = JSON.parse(raw);
      assert.equal(body.features.coverLookup, scenario.coverLookup, scenario.name);
      assert.deepEqual(body.features.coverServices, scenario.coverServices, scenario.name);
      assert.doesNotMatch(raw, /secret-/i, scenario.name);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
});

test("rate limits lookup and cover upload routes independently and recovers after window expiry", async t => {
  let currentTime = 5_000_000;
  let bookCalls = 0;
  let coverCalls = 0;
  const homebox = { status: async () => ({ health: true, build: { version: "0.26.2" } }) };
  const bookLookup = async isbn => {
    bookCalls += 1;
    return [{ provider: "Test Books", isbn, title: "Rate Test Book", authors: [] }];
  };
  const coverLookup = async () => {
    coverCalls += 1;
    return { text: "Cover", matches: [{ provider: "Test Cover", isbn: "", title: "Cover Book", authors: [] }] };
  };
  const server = createApp({
    homebox,
    bookLookup,
    coverLookup,
    rateLimits: {
      lookup: { windowMs: 30_000, max: 2 },
      cover: { windowMs: 30_000, max: 1 },
      now: () => currentTime
    },
    logger: { info: () => {}, error: () => {} }
  }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // Two lookup calls across /api/lookup and /api/books share the lookup bucket.
  const firstLookup = await fetch(`${base}/api/lookup/9780306406157`);
  assert.equal(firstLookup.status, 200);
  assert.equal(firstLookup.headers.get("x-ratelimit-limit"), "2");
  assert.equal(firstLookup.headers.get("x-ratelimit-remaining"), "1");

  const secondLookup = await fetch(`${base}/api/books/9780306406157`);
  assert.equal(secondLookup.status, 200);
  assert.equal(secondLookup.headers.get("x-ratelimit-remaining"), "0");

  currentTime += 5_000;
  const blockedLookup = await fetch(`${base}/api/lookup/9780306406157`);
  assert.equal(blockedLookup.status, 429);
  assert.equal(blockedLookup.headers.get("retry-after"), "25");
  const blockedLookupBody = await blockedLookup.json();
  assert.equal(blockedLookupBody.code, "rate_limited");
  assert.equal(blockedLookupBody.retryAfterSeconds, 25);
  assert.equal(bookCalls, 2);

  // Cover upload uses its own tighter bucket even while lookup is limited.
  const firstCover = await postJson(base, "/api/books/cover", { image: "data:image/jpeg;base64,aA==" });
  assert.equal(firstCover.status, 200);
  assert.equal(firstCover.headers.get("x-ratelimit-limit"), "1");
  assert.equal(firstCover.headers.get("x-ratelimit-remaining"), "0");

  const blockedCover = await postJson(base, "/api/books/cover", { image: "data:image/jpeg;base64,aA==" });
  assert.equal(blockedCover.status, 429);
  assert.equal(blockedCover.headers.get("retry-after"), "30");
  assert.equal((await blockedCover.json()).code, "rate_limited");
  assert.equal(coverCalls, 1);

  // Health remains accessible while lookup and cover routes are rate-limited.
  assert.equal((await fetch(`${base}/api/health`)).status, 200);

  // Advancing past the window allows new lookup and cover calls.
  currentTime += 30_000;
  assert.equal((await fetch(`${base}/api/lookup/9780306406157`)).status, 200);
  assert.equal((await postJson(base, "/api/books/cover", { image: "data:image/jpeg;base64,aA==" })).status, 200);
  assert.equal(bookCalls, 3);
  assert.equal(coverCalls, 2);
});
