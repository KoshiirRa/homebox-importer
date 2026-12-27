import test from "node:test";
import assert from "node:assert/strict";
import { HomeboxClient, HomeboxPartialCreateError, truncateUtf8 } from "../src/homebox.js";

const BOX_ID = "11111111-1111-4111-8111-111111111111";
const ENTITY_ID = "22222222-2222-4222-8222-222222222222";
const GAME_ID = "33333333-3333-4333-8333-333333333333";
const BOOK_ID = "44444444-4444-4444-8444-444444444444";

test("bounds HomeBox descriptions by UTF-8 bytes without splitting characters", () => {
  assert.equal(truncateUtf8("Short description"), "Short description");
  const exactLimit = "😀".repeat(250);
  assert.equal(truncateUtf8(exactLimit), exactLimit);
  const accented = truncateUtf8("é".repeat(600));
  assert.equal(accented, "é".repeat(500));
  assert.equal(Buffer.byteLength(accented, "utf8"), 1000);
  const emojiBoundary = truncateUtf8(`${"a".repeat(999)}😀`);
  assert.equal(emojiBoundary, "a".repeat(999));
  assert.equal(emojiBoundary.includes("\uFFFD"), false);
});

test("uses the same bounded provider description for create and update", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
    if (url.endsWith("/api/v1/entities") && options.method === "POST") return Response.json({ id: ENTITY_ID, name: "A Book", tags: [] }, { status: 201 });
    if (url.endsWith(`/api/v1/entities/${ENTITY_ID}`) && options.method === "PUT") return Response.json({ id: ENTITY_ID });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  await client.createBook({ title: "A Book", description: "é".repeat(600), parentId: BOX_ID });
  const createDescription = JSON.parse(calls[1].options.body).description;
  const updateDescription = JSON.parse(calls[2].options.body).description;
  assert.equal(Buffer.byteLength(createDescription, "utf8"), 1000);
  assert.equal(updateDescription, createDescription);
});

test("sends bearer authentication and creates then enriches a book", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([{ id: "item-type", name: "Item", isLocation: false }]);
    if (url.endsWith("/api/v1/entities") && options.method === "POST") return Response.json({ id: ENTITY_ID, name: "A Book", assetId: "42", tags: [] }, { status: 201 });
    if (url.endsWith(`/api/v1/entities/${ENTITY_ID}`) && options.method === "PUT") return Response.json({ id: ENTITY_ID, name: "A Book" });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745/", apiKey: "secret", fetchImpl: fakeFetch });
  const result = await client.createBook({ title: "A Book", authors: ["A. Writer"], isbn: "9780306406157", parentId: BOX_ID });
  assert.equal(result.id, ENTITY_ID);
  assert.equal(new Headers(calls[0].options.headers).get("Authorization"), "Bearer secret");
  const createBody = JSON.parse(calls[1].options.body);
  assert.equal(createBody.parentId, BOX_ID);
  const updateBody = JSON.parse(calls[2].options.body);
  assert.equal(updateBody.quantity, 1);
  assert.equal(updateBody.entityTypeId, "item-type");
  assert.equal(updateBody.fields.find(field => field.name === "ISBN").textValue, "9780306406157");
});

test("includes provider subtitles in the HomeBox inventory name", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
    if (url.endsWith("/api/v1/entities") && options.method === "POST") return Response.json({ id: ENTITY_ID, name: "Pathfinder Adventure Path: The Six-Legend Soul", tags: [] }, { status: 201 });
    if (url.endsWith(`/api/v1/entities/${ENTITY_ID}`) && options.method === "PUT") return Response.json({ id: ENTITY_ID });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  await client.createBook({
    title: "Pathfinder Adventure Path",
    subtitle: "The Six-Legend Soul",
    isbn: "9781640780521",
    parentId: BOX_ID
  });
  assert.equal(JSON.parse(calls[1].options.body).name, "Pathfinder Adventure Path: The Six-Legend Soul");
});

test("creates identifier-less books without empty HomeBox identifier fields", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([{ id: "item-type", name: "Item", isLocation: false }]);
    if (url.endsWith("/api/v1/entities") && options.method === "POST") return Response.json({ id: ENTITY_ID, name: "Multiplicity & Synthesis", tags: [] }, { status: 201 });
    if (url.endsWith(`/api/v1/entities/${ENTITY_ID}`) && options.method === "PUT") return Response.json({ id: ENTITY_ID, name: "Multiplicity & Synthesis" });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  await client.createBook({
    title: "Multiplicity & Synthesis", authors: ["Rob Boyle", "Talia Dean"], publisher: "Posthuman Studios",
    publishedDate: "2022", edition: "Second Edition", format: "Softcover",
    alternateIdentifierType: "DriveThruRPG Product", alternateIdentifier: "410252", parentId: BOX_ID
  });
  const update = JSON.parse(calls[2].options.body);
  assert.equal("serialNumber" in update, false);
  assert.equal("modelNumber" in update, false);
  assert.equal(update.fields.some(field => field.name === "ISBN"), false);
  assert.equal(update.fields.find(field => field.name === "Media Type").textValue, "Book");
  assert.equal(update.fields.find(field => field.name === "Edition or Printing").textValue, "Second Edition");
  assert.equal(update.fields.find(field => field.name === "Format").textValue, "Softcover");
  assert.equal(update.fields.find(field => field.name === "Other Identifier").textValue, "DriveThruRPG Product: 410252");
});

test("supports a clean HomeBox instance without a non-location entity type", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([{ id: "location-type", name: "Location", isLocation: true }]);
    if (url.endsWith("/api/v1/entities") && options.method === "POST") return Response.json({ id: ENTITY_ID, name: "A Book", tags: [] }, { status: 201 });
    if (url.endsWith(`/api/v1/entities/${ENTITY_ID}`) && options.method === "PUT") return Response.json({ id: ENTITY_ID, name: "A Book" });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  await client.createBook({ title: "A Book", isbn: "9780306406157", parentId: BOX_ID });
  assert.equal("entityTypeId" in JSON.parse(calls[1].options.body), false);
  assert.equal("entityTypeId" in JSON.parse(calls[2].options.body), false);
});

test("creates a quantity-aware general media item", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([{ id: "item-type", name: "Item", isLocation: false }]);
    if (url.endsWith("/api/v1/entities") && options.method === "POST") return Response.json({ id: GAME_ID, name: "Test Game", tags: [] }, { status: 201 });
    if (url.endsWith(`/api/v1/entities/${GAME_ID}`) && options.method === "PUT") return Response.json({ id: GAME_ID, name: "Test Game", quantity: 3 });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  await client.createInventoryItem({ title: "Test Game", barcode: "012345678905", mediaType: "Video Game", manufacturer: "Test Studio", quantity: 3, parentId: BOX_ID });
  const update = JSON.parse(calls[2].options.body);
  assert.equal(update.quantity, 3);
  assert.equal(update.manufacturer, "Test Studio");
  assert.equal(update.fields.find(field => field.name === "Media Type").textValue, "Video Game");
});

test("flattens the HomeBox location tree for destination selection", async () => {
  const fakeFetch = async url => {
    assert.match(url, /\/api\/v1\/entities\/tree\?withItems=false$/);
    return Response.json([{ id: "unit", assetId: "LOC-001", name: "Storage Unit", children: [{ id: "box", assetId: "BOX-014", name: "Box 14", children: [] }] }]);
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  const locations = await client.locations();
  assert.deepEqual(locations, [
    { id: "unit", assetId: "LOC-001", name: "Storage Unit", path: "Storage Unit" },
    { id: "box", assetId: "BOX-014", name: "Box 14", path: "Storage Unit → Box 14" }
  ]);
});

test("includes non-location entities in the searchable label catalog", async () => {
  const fakeFetch = async url => {
    if (url.endsWith("withItems=false")) {
      return Response.json([{ id: "unit", name: "Storage Unit", children: [] }]);
    }
    if (url.endsWith("withItems=true")) {
      return Response.json([{ id: "unit", name: "Storage Unit", children: [
        { id: "records", name: "Uncle Bill's Records (Uninventoried) #1", children: [] }
      ] }]);
    }
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  const destinations = await client.labelDestinations();
  assert.equal(destinations[0].isLocation, true);
  assert.deepEqual(destinations[1], {
    id: "records", assetId: "", name: "Uncle Bill's Records (Uninventoried) #1",
    path: "Storage Unit → Uncle Bill's Records (Uninventoried) #1", isLocation: false
  });
});

test("queries active direct contents by parent when the entity response omits children", async () => {
  const fakeFetch = async url => {
    if (url.endsWith(`/api/v1/entities/${BOX_ID}`)) {
      return Response.json({ id: BOX_ID, assetId: "BOX-014", name: "Box 14", itemCount: 0 });
    }
    if (url.includes("/api/v1/entities?")) {
      const requestUrl = new URL(url);
      assert.deepEqual(requestUrl.searchParams.getAll("parentIds"), [BOX_ID]);
      return Response.json({ total: 2, page: 1, pageSize: 500, items: [
        { id: "drill", assetId: "ITEM-1", name: "Power Drill", quantity: 2, archived: false, entityType: { name: "Item", isLocation: false } },
        { id: "old", name: "Archived Cable", quantity: 1, archived: true, entityType: { name: "Item", isLocation: false } }
      ] });
    }
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  const contents = await client.boxContents(BOX_ID);
  assert.equal(contents.box.name, "Box 14");
  assert.equal(contents.box.itemCount, 2);
  assert.equal(contents.items.length, 1);
  assert.equal(contents.items[0].quantity, 2);
});

test("uses the v0.26.2 custom-field, pagination, tree, and full-update workflow", async () => {
  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/v1/entities/fields")) return Response.json(["Media Type"]);
    if (url.endsWith("/api/v1/entities/tree?withItems=true")) {
      return Response.json([{ id: "games", name: "Games", children: [{ id: BOOK_ID, name: "Core Book", children: [] }] }]);
    }
    if (url.includes("/api/v1/entities?page=1")) return Response.json({ total: 3, items: [{ id: "1" }, { id: "2" }] });
    if (url.includes("/api/v1/entities?page=2")) return Response.json({ total: 3, items: [{ id: "3" }] });
    if (url.endsWith(`/api/v1/entities/${BOOK_ID}`) && options.method === "PUT") return Response.json({ id: BOOK_ID });
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  assert.deepEqual(await client.customFieldNames(), ["Media Type"]);
  assert.deepEqual((await client.allEntities({ pageSize: 2 })).map(item => item.id), ["1", "2", "3"]);
  assert.equal((await client.entityPaths()).get(BOOK_ID), "Games → Core Book");
  await client.updateEntity(BOOK_ID, { id: BOOK_ID, name: "Core Book", fields: [] });
  const update = calls.find(call => call.options.method === "PUT");
  assert.equal(update.url, `http://homebox:7745/api/v1/entities/${BOOK_ID}`);
  assert.deepEqual(JSON.parse(update.options.body), { id: BOOK_ID, name: "Core Book", fields: [] });
});

test("rejects non-UUID entity IDs including path traversal before making any request", async () => {
  let called = 0;
  const client = new HomeboxClient({
    baseUrl: "http://homebox:7745",
    apiKey: "secret",
    fetchImpl: async () => { called += 1; return Response.json({}); }
  });
  await assert.rejects(() => client.entity(".."), { status: 400, code: "invalid_identifier" });
  await assert.rejects(() => client.updateEntity("../status", {}), { status: 400, code: "invalid_identifier" });
  await assert.rejects(() => client.boxContents("not-a-uuid"), { status: 400, code: "invalid_identifier" });
  await assert.rejects(() => client.entities({ parentIds: [".."] }), { status: 400, code: "invalid_identifier" });
  assert.equal(called, 0);
});

test("validates payloads before issuing POST so invalid inputs cause zero HomeBox writes", async () => {
  let called = 0;
  const client = new HomeboxClient({
    baseUrl: "http://homebox:7745",
    apiKey: "secret",
    fetchImpl: async () => { called += 1; return Response.json({}); }
  });
  await assert.rejects(
    () => client.createInventoryItem({ title: "   ", parentId: BOX_ID }),
    err => err.status === 400 && err.details?.field === "title"
  );
  await assert.rejects(
    () => client.createInventoryItem({ title: "Valid", creators: "not-an-array", parentId: BOX_ID }),
    err => err.status === 400 && err.details?.field === "creators"
  );
  await assert.rejects(
    () => client.createInventoryItem({ title: "Valid", quantity: 1.5, parentId: BOX_ID }),
    err => err.status === 400 && err.details?.field === "quantity"
  );
  await assert.rejects(
    () => client.createInventoryItem({ title: "Valid", quantity: "3", parentId: BOX_ID }),
    err => err.status === 400 && err.details?.field === "quantity"
  );
  await assert.rejects(
    () => client.createBook({ title: "a".repeat(200), subtitle: "b".repeat(100), parentId: BOX_ID }),
    err => err.status === 400 && err.details?.field === "title"
  );
  await assert.rejects(
    () => client.createInventoryItem({ title: "Valid", parentId: "not-a-uuid" }),
    err => err.status === 400 && err.details?.field === "parentId"
  );
  assert.equal(called, 0);
});

test("bounds all HomeBox v0.26.2 text fields before POST and PUT", async () => {
  const writes = [];
  const fakeFetch = async (url, options = {}) => {
    if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
    writes.push({ method: options.method, body: JSON.parse(options.body) });
    if (options.method === "POST") return Response.json({ id: ENTITY_ID, name: "Anthology", tags: [] }, { status: 201 });
    return Response.json({ id: ENTITY_ID, name: "Anthology" });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch });
  const contributors = Array.from({ length: 40 }, (_, i) => `Contributor Number ${i + 1} With A Long Name`);
  await client.createBook({
    title: "Anthology",
    authors: contributors,
    publisher: "P".repeat(400),
    description: "D".repeat(1500),
    edition: "E".repeat(700),
    isbn: "9780306406157",
    coverUrl: `https://example.com/${"c".repeat(1200)}`,
    parentId: BOX_ID
  });
  const update = writes[1].body;
  assert.ok(Buffer.byteLength(update.description, "utf8") <= 1000);
  assert.ok(Buffer.byteLength(update.notes, "utf8") <= 1000);
  assert.ok(Buffer.byteLength(update.manufacturer, "utf8") <= 255);
  assert.ok(Buffer.byteLength(update.modelNumber, "utf8") <= 255);
  assert.ok(Buffer.byteLength(update.serialNumber, "utf8") <= 255);
  for (const field of update.fields) {
    assert.ok(Buffer.byteLength(field.name, "utf8") <= 255);
    assert.ok(Buffer.byteLength(field.textValue, "utf8") <= 500);
  }
});

test("retries transient PUT failures against the same created ID without repeating POST", async () => {
  const calls = [];
  let putAttempts = 0;
  const fakeFetch = async (url, options = {}) => {
    calls.push({ method: options.method || "GET", url });
    if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
    if (options.method === "POST") return Response.json({ id: ENTITY_ID, assetId: "BOOK-7", name: "Retry Book", tags: [] }, { status: 201 });
    if (options.method === "PUT") {
      putAttempts += 1;
      if (putAttempts === 1) return new Response("Service unavailable", { status: 503 });
      return Response.json({ id: ENTITY_ID, assetId: "BOOK-7", name: "Retry Book" });
    }
    return new Response("Not found", { status: 404 });
  };
  const client = new HomeboxClient({ baseUrl: "http://homebox:7745", apiKey: "secret", fetchImpl: fakeFetch, putRetries: 2, putRetryDelayMs: 0 });
  const result = await client.createBook({ title: "Retry Book", isbn: "9780306406157", parentId: BOX_ID });
  assert.equal(result.id, ENTITY_ID);
  assert.equal(calls.filter(c => c.method === "POST").length, 1);
  assert.equal(calls.filter(c => c.method === "PUT").length, 2);
  assert.ok(calls.filter(c => c.method === "PUT").every(c => c.url.endsWith(`/api/v1/entities/${ENTITY_ID}`)));
});

test("returns a partial-create error with the created ID when PUT fails permanently or exhausts retries", async () => {
  const permanentCalls = [];
  const permanentClient = new HomeboxClient({
    baseUrl: "http://homebox:7745",
    apiKey: "secret",
    putRetries: 2,
    putRetryDelayMs: 0,
    fetchImpl: async (url, options = {}) => {
      permanentCalls.push(options.method || "GET");
      if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
      if (options.method === "POST") return Response.json({ id: ENTITY_ID, assetId: "BOOK-9", name: "Partial Book", tags: [] }, { status: 201 });
      if (options.method === "PUT") return new Response("Bad request", { status: 400 });
      return new Response("Not found", { status: 404 });
    }
  });
  await assert.rejects(
    () => permanentClient.createBook({ title: "Partial Book", isbn: "9780306406157", parentId: BOX_ID }),
    err => err instanceof HomeboxPartialCreateError
      && err.status === 207
      && err.code === "import_incomplete"
      && err.entityId === ENTITY_ID
      && err.entity.assetId === "BOOK-9"
  );
  assert.deepEqual(permanentCalls, ["GET", "POST", "PUT"]);

  const transientCalls = [];
  const transientClient = new HomeboxClient({
    baseUrl: "http://homebox:7745",
    apiKey: "secret",
    putRetries: 2,
    putRetryDelayMs: 0,
    fetchImpl: async (url, options = {}) => {
      transientCalls.push(options.method || "GET");
      if (url.endsWith("/api/v1/entity-types")) return Response.json([]);
      if (options.method === "POST") return Response.json({ id: ENTITY_ID, assetId: "BOOK-10", name: "Flaky Book", tags: [] }, { status: 201 });
      if (options.method === "PUT") return new Response("Gateway timeout", { status: 504 });
      return new Response("Not found", { status: 404 });
    }
  });
  await assert.rejects(
    () => transientClient.createBook({ title: "Flaky Book", isbn: "9780306406157", parentId: BOX_ID }),
    err => err instanceof HomeboxPartialCreateError && err.entityId === ENTITY_ID
  );
  assert.deepEqual(transientCalls, ["GET", "POST", "PUT", "PUT", "PUT"]);
});
