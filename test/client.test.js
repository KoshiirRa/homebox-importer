import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { initClient } from "../src/client-app.js";
import { initLabels } from "../src/labels-client.js";
import { labelBaseUrl, labelDestinationUrl, renderBrotherText } from "../src/label-print.js";
import { HomeboxClient } from "../src/homebox.js";
import { OperationalError } from "../src/operational-errors.js";
import { buildManualDraftItem, createClientState, createRequestCoordinator, destinationFromQr } from "../src/client-state.js";

const BOX_A = "11111111-1111-4111-8111-111111111111";
const BOX_B = "22222222-2222-4222-8222-222222222222";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.style = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.className = "";
    this.type = "";
    this.files = [];
    this.focused = false;
    this._textContent = "";
    this._innerHTML = "";
  }

  get textContent() {
    if (this.children.length) {
      return this.children.map(child => child.textContent).join("");
    }
    return this._textContent;
  }

  set textContent(value) {
    this._textContent = String(value ?? "");
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? "");
    this.children = [];
    if (this.tagName === "SELECT" && this._innerHTML.includes("<option")) {
      const placeholder = new FakeElement("option");
      placeholder.value = "";
      placeholder.textContent = "Choose a box or location…";
      this.children.push(placeholder);
    }
  }

  get options() {
    return this.children.filter(child => child.tagName === "OPTION");
  }

  get selectedOptions() {
    return this.options.filter(option => option.value === this.value);
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this.children = [...nodes];
  }

  addEventListener(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(handler);
  }

  dispatch(event, payload = {}) {
    for (const handler of this.listeners.get(event) ?? []) {
      handler(payload);
    }
  }

  click() {
    if (!this.disabled) this.dispatch("click");
  }

  focus() {
    this.focused = true;
  }

  scrollIntoView() {}

  async decode() {}

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  querySelectorAll(selector) {
    const results = [];
    const visit = node => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }
}

function findElementById(node, id) {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findElementById(child, id);
    if (found) return found;
  }
}

function matchesSelector(node, selector) {
  if (selector === "button[data-import-action]") {
    return node.tagName === "BUTTON" && node.dataset.importAction !== undefined;
  }
  if (selector === 'input[type="checkbox"]') return node.tagName === "INPUT" && node.type === "checkbox";
  if (selector === "button") return node.tagName === "BUTTON";
  if (selector === "label") return node.tagName === "LABEL";
  if (selector === "article") return node.tagName === "ARTICLE";
  if (selector === "h2") return node.tagName === "H2";
  if (selector === "h3") return node.tagName === "H3";
  if (selector === "li") return node.tagName === "LI";
  if (selector === "input") return node.tagName === "INPUT";
  if (selector === "img") return node.tagName === "IMG";
  return false;
}

function createFakeEnvironment({ url = "http://importer.test/", fetchImpl, createScanner = null, prepareCoverImage = async () => "data:image/jpeg;base64,aA==", online = true } = {}) {
  const byId = new Map([
    ["status", new FakeElement("p", "status")],
    ["retry-connection", new FakeElement("button", "retry-connection")],
    ["box-status", new FakeElement("p", "box-status")],
    ["location", new FakeElement("select", "location")],
    ["isbn", new FakeElement("input", "isbn")],
    ["lookup", new FakeElement("button", "lookup")],
    ["scan-container", new FakeElement("button", "scan-container")],
    ["scan", new FakeElement("button", "scan")],
    ["no-isbn", new FakeElement("button", "no-isbn")],
    ["stop", new FakeElement("button", "stop")],
    ["scanner-video", new FakeElement("video", "scanner-video")],
    ["results", new FakeElement("section", "results")],
    ["message", new FakeElement("p", "message")],
    ["box-view", new FakeElement("section", "box-view")],
    ["cover-fallback", new FakeElement("section", "cover-fallback")],
    ["cover-privacy-notice", new FakeElement("p", "cover-privacy-notice")],
    ["cover-photo", new FakeElement("input", "cover-photo")],
    ["cover-status", new FakeElement("p", "cover-status")],
    ["cover-text", new FakeElement("details", "cover-text")],
    ["cover-text-value", new FakeElement("pre", "cover-text-value")]
  ]);
  byId.get("location").append(new FakeElement("option"));
  byId.get("location").disabled = true;
  byId.get("retry-connection").hidden = true;
  byId.get("box-view").hidden = true;
  byId.get("cover-fallback").hidden = true;
  byId.get("cover-text").hidden = true;

  const doc = {
    querySelector: selector => byId.get(selector.replace(/^#/, "")) ?? null,
    createElement: tag => new FakeElement(tag)
  };

  let currentUrl = new URL(url);
  const events = new FakeElement("window");
  const win = {
    navigator: { onLine: online },
    addEventListener: events.addEventListener.bind(events),
    dispatch: events.dispatch.bind(events),
    get location() {
      return {
        get href() { return currentUrl.toString(); },
        get search() { return currentUrl.search; }
      };
    },
    history: {
      replaceState(_state, _title, nextUrl) {
        currentUrl = new URL(String(nextUrl), currentUrl);
      }
    }
  };

  const app = initClient({
    document: doc,
    window: win,
    fetch: fetchImpl,
    createScanner,
    prepareCoverImage
  });

  return { app, doc, win, byId };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

async function flushMicrotasks(turns = 3) {
  for (let i = 0; i < turns; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

test("pure client-state helpers validate QR links, manual book ISBNs, and request tokens", () => {
  assert.equal(destinationFromQr(`https://importer.test/?destination=${BOX_A}`), BOX_A);
  assert.equal(destinationFromQr("javascript:alert(1)"), "");
  assert.equal(destinationFromQr("not-a-url"), "");

  const upcBookDraft = buildManualDraftItem("071831002501", { isBook: true, draft: { title: "Manual Book" } });
  assert.equal(upcBookDraft.isbn, "");
  assert.equal(upcBookDraft.lookupIdentifier, "");
  assert.equal(upcBookDraft.title, "Manual Book");

  const validIsbnDraft = buildManualDraftItem("978-0-306-40615-7", { isBook: true });
  assert.equal(validIsbnDraft.isbn, "9780306406157");
  assert.equal(validIsbnDraft.lookupIdentifier, "9780306406157");

  const coordinator = createRequestCoordinator();
  const first = coordinator.start();
  assert.equal(coordinator.isCurrent(first.id), true);
  assert.equal(first.signal.aborted, false);
  const second = coordinator.start();
  assert.equal(first.signal.aborted, true);
  assert.equal(coordinator.isCurrent(first.id), false);
  assert.equal(coordinator.isCurrent(second.id), true);

  const state = createClientState();
  const draft1 = state.replaceMatches([{ title: "Book 1" }]);
  assert.equal(state.shouldResetAfterImport(draft1), true);
  state.beginLookup("9780306406157");
  assert.equal(state.shouldResetAfterImport(draft1), false);
});

test("box panel, dropdown, URL, late fetches, and post-import refresh stay synchronized", async () => {
  const boxAFetch1 = deferred();
  const boxBFetch1 = deferred();
  let boxBLoadCount = 0;
  const importRequests = [];

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/health") {
      return jsonResponse({ ok: true, homebox: { version: "0.26.2" }, features: { coverLookup: true } });
    }
    if (url === "/api/locations") {
      return jsonResponse([
        { id: BOX_A, name: "Box A", path: "Shelf → Box A" },
        { id: BOX_B, name: "Box B", path: "Shelf → Box B" }
      ]);
    }
    if (url === `/api/boxes/${BOX_A}`) {
      return boxAFetch1.promise;
    }
    if (url === `/api/boxes/${BOX_B}`) {
      boxBLoadCount += 1;
      if (boxBLoadCount === 1) return boxBFetch1.promise;
      return jsonResponse({
        box: { id: BOX_B, name: "Box B", assetId: "BOX-B" },
        items: [{ id: "item-1", name: "Imported Book", quantity: 1 }]
      });
    }
    if (url === "/api/lookup/9780306406157") {
      return jsonResponse([{ provider: "Google Books", isbn: "9780306406157", title: "Imported Book", authors: ["A. Author"] }]);
    }
    if (url === "/api/import/books") {
      const payload = JSON.parse(options.body);
      importRequests.push(payload);
      return jsonResponse({ id: "book-1", name: payload.book.title, destinationId: payload.parentId }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { app, win, byId } = createFakeEnvironment({
    url: `http://importer.test/?destination=${BOX_A}`,
    fetchImpl
  });
  await app.ready;

  // Deep link selected Box A and started loading Box A contents.
  assert.equal(byId.get("location").value, BOX_A);
  assert.equal(new URL(win.location.href).searchParams.get("destination"), BOX_A);

  // Switch dropdown to Box B before Box A resolves.
  byId.get("location").value = BOX_B;
  byId.get("location").dispatch("change");
  assert.equal(new URL(win.location.href).searchParams.get("destination"), BOX_B);

  // Box B resolves first, then stale Box A resolves late.
  boxBFetch1.resolve(jsonResponse({ box: { id: BOX_B, name: "Box B", assetId: "BOX-B" }, items: [] }));
  await flushMicrotasks();
  assert.equal(byId.get("box-view").querySelectorAll("h2")[0].textContent, "Box B");
  assert.equal(byId.get("box-status").textContent, "Box B contains 0 direct items.");

  boxAFetch1.resolve(jsonResponse({ box: { id: BOX_A, name: "Box A", assetId: "BOX-A" }, items: [{ id: "old", name: "Old Item", quantity: 1 }] }));
  await flushMicrotasks();
  // Stale Box A response must NOT overwrite Box B!
  assert.equal(byId.get("box-view").querySelectorAll("h2")[0].textContent, "Box B");

  // Clicking "Add items to this box" announces Box B and keeps dropdown on Box B.
  byId.get("box-view").querySelectorAll("button")[0].click();
  assert.match(byId.get("message").textContent, /Box B is selected/);
  assert.equal(byId.get("location").value, BOX_B);

  // Lookup and import a book -> posts to Box B and refreshes Box B contents.
  byId.get("isbn").value = "9780306406157";
  await app.lookup();
  const addButton = byId.get("results").querySelectorAll("button[data-import-action]")[0];
  assert.equal(addButton.attributes.get("aria-label"), "Add to selected box: Imported Book");
  byId.get("isbn").focused = false;
  addButton.click();
  await flushMicrotasks();

  assert.equal(byId.get("isbn").focused, true);
  assert.equal(importRequests.length, 1);
  assert.equal(importRequests[0].parentId, BOX_B);
  assert.equal(boxBLoadCount, 2);
  assert.equal(byId.get("box-view").querySelectorAll("li")[0].textContent.includes("Imported Book"), true);

  // Clearing dropdown hides box view and removes destination from URL.
  byId.get("location").value = "";
  byId.get("location").dispatch("change");
  assert.equal(byId.get("box-view").hidden, true);
  assert.equal(new URL(win.location.href).searchParams.has("destination"), false);
});

test("UPCitemdb cover pivot never reintroduces the rejected UPC as a book ISBN in Gemini or cover_no_match drafts", async () => {
  const coverRequests = [];
  const importRequests = [];
  let coverCall = 0;

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/health") {
      return jsonResponse({ ok: true, homebox: { version: "0.26.2" }, features: { coverLookup: true } });
    }
    if (url === "/api/locations") {
      return jsonResponse([{ id: BOX_A, name: "Box A", path: "Box A" }]);
    }
    if (url === `/api/boxes/${BOX_A}`) {
      return jsonResponse({ box: { id: BOX_A, name: "Box A" }, items: [] });
    }
    if (url === "/api/lookup/071831002501") {
      return jsonResponse([{ provider: "UPCitemdb", barcode: "071831002501", title: "Wrong Product" }]);
    }
    if (url === "/api/books/cover") {
      coverCall += 1;
      coverRequests.push(JSON.parse(options.body));
      if (coverCall === 1) {
        return jsonResponse({
          text: "Vintage Paperback",
          matches: [{ provider: "Google Books", title: "Catalog Match", isbn: "9780306406157" }],
          draft: { source: "gemini", title: "Gemini Suggested Book", authors: ["Author One"] }
        });
      }
      return jsonResponse({
        error: "No trustworthy catalog match",
        code: "cover_no_match",
        text: "Vintage Paperback",
        draft: { source: "ocr", title: "OCR Suggested Book", authors: ["Author Two"] }
      }, 404);
    }
    if (url === "/api/import/books") {
      const payload = JSON.parse(options.body);
      importRequests.push(payload);
      return jsonResponse({ id: "book-1", name: payload.book.title, destinationId: payload.parentId }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { app, byId } = createFakeEnvironment({ fetchImpl });
  await app.ready;
  app.selectDestination(BOX_A);

  // 1. Scan 12-digit UPC -> UPCitemdb match -> reject and scan cover instead.
  byId.get("isbn").value = "071831002501";
  await app.lookup();
  const rejectButton = byId.get("results").querySelectorAll("button").find(btn => btn.textContent.includes("Scan cover instead"));
  rejectButton.click();

  // Case A: Gemini suggestion alongside catalog matches.
  await app.lookupCover({ name: "cover1.jpg" });
  assert.equal(coverRequests[0].barcode, "");
  assert.equal(app.state.getMatches()[1].title, "Gemini Suggested Book");
  assert.equal(app.state.getMatches()[1].isbn, "");
  assert.equal(app.state.getMatches()[1].lookupIdentifier, "");

  // Case B: cover_no_match fallback draft (barcode input still holds the 12-digit UPC!).
  assert.equal(byId.get("isbn").value, "071831002501");
  await app.lookupCover({ name: "cover2.jpg" });
  assert.equal(coverRequests[1].barcode, "");
  assert.equal(app.state.getMatches()[0].title, "OCR Suggested Book");
  assert.equal(app.state.getMatches()[0].isbn, "");
  assert.equal(app.state.getMatches()[0].lookupIdentifier, "");

  // Importing the cover_no_match draft sends empty ISBN/lookupIdentifier, never the UPC.
  byId.get("results").querySelectorAll("button[data-import-action]")[0].click();
  await flushMicrotasks();
  assert.equal(importRequests.length, 1);
  assert.equal(importRequests[0].book.isbn, "");
  assert.equal(importRequests[0].book.lookupIdentifier, "");
});

test("successful import resets cover panel and coverLookupIdentifier so the next book never inherits the previous ISBN", async () => {
  const coverRequests = [];

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/health") {
      return jsonResponse({ ok: true, homebox: { version: "0.26.2" }, features: { coverLookup: true } });
    }
    if (url === "/api/locations") {
      return jsonResponse([{ id: BOX_A, name: "Box A", path: "Box A" }]);
    }
    if (url === `/api/boxes/${BOX_A}`) {
      return jsonResponse({ box: { id: BOX_A, name: "Box A" }, items: [] });
    }
    if (url === "/api/lookup/9780306406157") {
      return jsonResponse({ error: "No match", code: "provider_no_match" }, 404);
    }
    if (url === "/api/books/cover") {
      coverRequests.push(JSON.parse(options.body));
      return jsonResponse({ text: "Book Two", matches: [{ provider: "Google Books", title: "Book Two", isbn: "" }] });
    }
    if (url === "/api/import/books") {
      const payload = JSON.parse(options.body);
      return jsonResponse({ id: "book-1", name: payload.book.title, destinationId: payload.parentId }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { app, byId } = createFakeEnvironment({ fetchImpl });
  await app.ready;
  app.selectDestination(BOX_A);

  // Book 1: ISBN not found -> opens cover fallback + manual book draft with Book 1's ISBN.
  byId.get("isbn").value = "9780306406157";
  await app.lookup();
  assert.equal(byId.get("cover-fallback").hidden, false);
  assert.equal(app.state.getCoverContext().isbn, "9780306406157");

  // Fill title and import Book 1.
  const titleInput = byId.get("results").querySelectorAll("input")[0];
  titleInput.value = "First Book";
  titleInput.dispatch("input");
  byId.get("results").querySelectorAll("button[data-import-action]")[0].click();
  await flushMicrotasks();

  // After import: cover panel must be hidden and coverContext cleared!
  assert.equal(byId.get("cover-fallback").hidden, true);
  assert.equal(app.state.getCoverContext().isbn, "");
  assert.equal(byId.get("isbn").value, "");

  // Book 2: cover lookup must NOT send Book 1's ISBN.
  await app.lookupCover({ name: "book2.jpg" });
  assert.equal(coverRequests.length, 1);
  assert.equal(coverRequests[0].barcode, "");
});

test("failed lookups clear stale cards, out-of-order lookups are ignored, and older imports do not clear newer drafts", async () => {
  const slowLookupA = deferred();
  const fastLookupB = deferred();
  const slowImport = deferred();

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/health") {
      return jsonResponse({ ok: true, homebox: { version: "0.26.2" }, features: { coverLookup: true } });
    }
    if (url === "/api/locations") {
      return jsonResponse([{ id: BOX_A, name: "Box A", path: "Box A" }]);
    }
    if (url === `/api/boxes/${BOX_A}`) {
      return jsonResponse({ box: { id: BOX_A, name: "Box A" }, items: [] });
    }
    if (url === "/api/lookup/9780306406157") {
      return jsonResponse([{ provider: "Google Books", isbn: "9780306406157", title: "Book One" }]);
    }
    if (url === "/api/lookup/bad-code") {
      return jsonResponse({ error: "Enter a valid barcode", code: "invalid_identifier" }, 400);
    }
    if (url === "/api/lookup/9780786965595") {
      return slowLookupA.promise;
    }
    if (url === "/api/lookup/9789190079249") {
      return fastLookupB.promise;
    }
    if (url === "/api/import/books") {
      return slowImport.promise;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { app, byId } = createFakeEnvironment({ fetchImpl });
  await app.ready;
  app.selectDestination(BOX_A);

  // 1. Successful lookup displays Book One.
  byId.get("isbn").value = "9780306406157";
  await app.lookup();
  assert.equal(byId.get("results").querySelectorAll("article").length, 1);

  // 2. Failed lookup clears Book One's card and Add button immediately.
  byId.get("isbn").value = "bad-code";
  await app.lookup();
  assert.equal(byId.get("results").querySelectorAll("article").length, 0);
  assert.equal(byId.get("results").querySelectorAll("button[data-import-action]").length, 0);
  assert.equal(byId.get("message").dataset.kind, "error");

  // 3. Out-of-order lookups: Scan A slow, Scan B fast -> Scan A must not overwrite Scan B.
  byId.get("isbn").value = "9780786965595";
  const pendingA = app.lookup();
  byId.get("isbn").value = "9789190079249";
  const pendingB = app.lookup();

  fastLookupB.resolve(jsonResponse([{ provider: "Google Books", isbn: "9789190079249", title: "Newer Book B" }]));
  await pendingB;
  assert.equal(byId.get("results").querySelectorAll("h3")[0].textContent, "Newer Book B");

  slowLookupA.resolve(jsonResponse([{ provider: "Google Books", isbn: "9780786965595", title: "Older Book A" }]));
  await pendingA;
  assert.equal(byId.get("results").querySelectorAll("h3")[0].textContent, "Newer Book B");

  // 4. Start importing Newer Book B, then start an identifier-less book draft before import finishes.
  const importPromise = app.importMatch(0, byId.get("results").querySelectorAll("button[data-import-action]")[0]);
  app.startIdentifierlessBook();
  const draft2Title = byId.get("results").querySelectorAll("input")[0];
  draft2Title.value = "Draft 2 Book";
  draft2Title.dispatch("input");

  // Older import finishes -> must NOT clear Draft 2!
  slowImport.resolve(jsonResponse({ id: "book-b", name: "Newer Book B", destinationId: BOX_A }, 201));
  await importPromise;
  await flushMicrotasks();

  assert.equal(app.state.getMatches().length, 1);
  assert.equal(app.state.getMatches()[0].title, "Draft 2 Book");
  assert.equal(byId.get("results").querySelectorAll("article").length, 1);
  assert.equal(byId.get("results").querySelectorAll("button[data-import-action]")[0].disabled, false);
});

const TYPE_ID = "33333333-3333-4333-8333-333333333333";
const ENTITY_ID = "44444444-4444-4444-8444-444444444444";

// Drives the real browser client against the real server, mocking only HomeBox and the metadata providers.
async function startImportFlow(t, { bookMatches, mediaMatches } = {}) {
  const writes = [];
  const homebox = new HomeboxClient({
    baseUrl: "http://homebox.test",
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith("/api/v1/entity-types")) return Response.json([{ id: TYPE_ID, name: "Item", isLocation: false }]);
      writes.push({ method: options.method, path: new URL(url).pathname, body: JSON.parse(options.body) });
      return Response.json({ id: ENTITY_ID, assetId: "000-001", name: JSON.parse(options.body).name, tags: [] });
    }
  });
  const lookup = matches => async () => {
    if (matches) return structuredClone(matches);
    throw new OperationalError("provider_no_match", "No match", { status: 404 });
  };
  const server = createApp({
    homebox, bookLookup: lookup(bookMatches), mediaLookup: lookup(mediaMatches), logger: { info: () => {} }
  }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const { app, byId } = createFakeEnvironment({
    fetchImpl: async (url, options) => {
      if (url === "/api/health") return jsonResponse({ homebox: {}, features: { coverLookup: false } });
      if (url === "/api/locations") return jsonResponse([{ id: BOX_A, name: "Box A" }]);
      if (url.startsWith("/api/boxes/")) return jsonResponse({ box: { id: BOX_A, name: "Box A" }, items: [] });
      return fetch(base + url, options);
    }
  });
  await app.ready;
  app.selectDestination(BOX_A);
  const results = byId.get("results");

  return {
    writes,
    message: byId.get("message"),
    results,
    async lookup(barcode) {
      byId.get("isbn").value = barcode;
      await app.lookup();
    },
    startIdentifierlessBook: () => app.startIdentifierlessBook(),
    control(labelText) {
      return results.querySelectorAll("label").find(label => label._textContent === labelText)?.children[0];
    },
    fill(labelText, value) {
      const control = this.control(labelText);
      assert.ok(control, `missing field: ${labelText}`);
      control.value = value;
      control.dispatch(control.tagName === "SELECT" ? "change" : "input");
    },
    async add() {
      results.querySelectorAll("button[data-import-action]")[0].click();
      const message = byId.get("message");
      for (let turn = 0; turn < 200 && !/^Added /.test(message.textContent) && message.dataset.kind !== "error"; turn += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.match(message.textContent, /^Added /);
    }
  };
}

function expectedWrites({ name, description = "", quantity, manufacturer = "", identifier = "", identifierName = "Barcode", modelNumber = identifier, creators = "", released = "", image = "", mediaType, extraFields = [] }) {
  const create = { name, description, parentId: BOX_A, quantity };
  const notes = [
    creators && `Creators: ${creators}`, released && `Released: ${released}`, image && `Image: ${image}`,
    "Imported by HomeBox Importer"
  ].filter(Boolean).join("\n");
  const text = (fieldName, textValue) => ({ name: fieldName, type: "text", textValue });
  return [
    { method: "POST", path: "/api/v1/entities", body: { ...create, entityTypeId: TYPE_ID } },
    { method: "PUT", path: `/api/v1/entities/${ENTITY_ID}`, body: {
      id: ENTITY_ID, ...create, manufacturer, ...(modelNumber ? { modelNumber } : {}), notes,
      ...(identifier ? { serialNumber: identifier } : {}),
      fields: [
        ...(identifier ? [text(identifierName, identifier)] : []),
        text("Creators", creators), text("Media Type", mediaType), ...extraFields
      ],
      assetId: "000-001", tagIds: [], entityTypeId: TYPE_ID
    } }
  ];
}

const UPC = "012345678905";
const ISBN = "9780306406157";

for (const mediaType of ["Item", "Movie", "Video Game", "Music", "Book"]) {
  test(`manual ${mediaType} with a retail barcode keeps every field and the quantity`, async t => {
    const flow = await startImportFlow(t);
    await flow.lookup(UPC);
    flow.fill("Item type", mediaType);
    flow.fill("Title", "Manual Thing");
    flow.fill("Creator, artist, studio, or developer", "First Maker, Second Maker");
    flow.fill("Publisher or manufacturer", "Maker Press");
    flow.fill("Quantity", "3");
    await flow.add();
    assert.deepEqual(flow.writes, expectedWrites({
      name: "Manual Thing", quantity: 3, manufacturer: "Maker Press", identifier: UPC,
      creators: "First Maker, Second Maker", mediaType
    }));
  });
}

for (const { label, identifier, start } of [
  { label: "with an unmatched ISBN", identifier: ISBN, start: flow => flow.lookup(ISBN) },
  { label: "without an identifier", identifier: "", start: flow => flow.startIdentifierlessBook() }
]) {
  test(`manual book ${label} keeps every field and the quantity`, async t => {
    const flow = await startImportFlow(t);
    await start(flow);
    flow.fill("Title", "Manual Book");
    flow.fill("Subtitle", "A Subtitle");
    flow.fill("Author(s), separated by commas", "A. Writer");
    flow.fill("Publisher", "Book Press");
    flow.fill("Published date or year", "1999");
    flow.fill("Edition or printing", "Second");
    flow.fill("Format", "Hardcover");
    flow.fill("Quantity", "4");
    await flow.add();
    assert.deepEqual(flow.writes, expectedWrites({
      name: "Manual Book: A Subtitle", quantity: 4, manufacturer: "Book Press", identifier, identifierName: "ISBN",
      creators: "A. Writer", released: "1999", mediaType: "Book",
      extraFields: [
        { name: "Edition or Printing", type: "text", textValue: "Second" },
        { name: "Format", type: "text", textValue: "Hardcover" }
      ]
    }));
  });
}

const mediaMatch = {
  provider: "UPCitemdb", providerId: UPC, barcode: UPC, title: "Provider Title", mediaType: "Video Game",
  creators: [], manufacturer: "Provider Brand", modelNumber: "M-1", releaseDate: "", description: "Provider text",
  imageUrl: "https://example.test/item.jpg", quantity: 1
};

for (const mediaType of ["Item", "Movie", "Video Game", "Music", "Book"]) {
  test(`matched ${mediaType} can be retyped and edited before import`, async t => {
    const flow = await startImportFlow(t, { mediaMatches: [mediaMatch] });
    await flow.lookup(UPC);
    flow.fill("Item type", mediaType);
    flow.fill("Title", "Corrected Title");
    flow.fill("Creator, artist, studio, or developer", "Corrected Maker");
    flow.fill("Publisher or manufacturer", "Corrected Brand");
    flow.fill("Model or catalog number", "M-2");
    flow.fill("Release date or year", "2001");
    flow.fill("Quantity", "5");
    assert.equal(flow.results.querySelectorAll("h3")[0].textContent, "Corrected Title");
    await flow.add();
    assert.deepEqual(flow.writes, expectedWrites({
      name: "Corrected Title", description: "Provider text", quantity: 5, manufacturer: "Corrected Brand",
      identifier: UPC, modelNumber: "M-2", creators: "Corrected Maker", released: "2001",
      image: "https://example.test/item.jpg", mediaType
    }));
  });
}

const bookMatch = {
  provider: "Google Books", providerId: "volume", isbn: ISBN, title: "Catalog Title", subtitle: "",
  authors: ["Catalog Author"], publisher: "Catalog Press", publishedDate: "2000", description: "Catalog text",
  coverUrl: "https://example.test/book.jpg"
};
const editedBook = {
  name: "Corrected Book: Corrected Subtitle", description: "Catalog text", quantity: 2, manufacturer: "Corrected Press",
  identifier: ISBN, creators: "Corrected Author", released: "2002", image: "https://example.test/book.jpg"
};

for (const { mediaType, identifierName } of [
  { mediaType: "Book", identifierName: "ISBN" },
  { mediaType: "Music", identifierName: "Barcode" }
]) {
  test(`matched book saved as ${mediaType} keeps edited fields and the quantity`, async t => {
    const flow = await startImportFlow(t, { bookMatches: [bookMatch] });
    await flow.lookup(ISBN);
    flow.fill("Item type", mediaType);
    flow.fill("Title", "Corrected Book");
    flow.fill("Subtitle", "Corrected Subtitle");
    flow.fill("Author(s), separated by commas", "Corrected Author");
    flow.fill("Publisher", "Corrected Press");
    flow.fill("Published date or year", "2002");
    flow.fill("Quantity", "2");
    await flow.add();
    assert.deepEqual(flow.writes, expectedWrites({ ...editedBook, identifierName, mediaType }));
  });
}

test("an empty title or invalid quantity on a provider match writes nothing", async t => {
  const flow = await startImportFlow(t, { mediaMatches: [mediaMatch] });
  await flow.lookup(UPC);
  const addButton = flow.results.querySelectorAll("button[data-import-action]")[0];

  flow.fill("Quantity", "1.5");
  addButton.click();
  const quantity = flow.control("Quantity");
  assert.equal(quantity.attributes.get("aria-invalid"), "true");
  assert.match(findElementById(flow.results, quantity.attributes.get("aria-describedby")).textContent, /whole number/);
  assert.equal(quantity.focused, true);

  flow.fill("Quantity", "1");
  flow.fill("Title", "  ");
  addButton.click();
  const title = flow.control("Title");
  assert.equal(quantity.attributes.has("aria-invalid"), false);
  assert.equal(quantity.attributes.has("aria-describedby"), false);
  assert.equal(title.attributes.get("aria-invalid"), "true");
  assert.match(findElementById(flow.results, title.attributes.get("aria-describedby")).textContent, /Enter a title/);
  assert.equal(title.focused, true);
  assert.deepEqual(flow.writes, []);
});

test("manual fallback routes ISBN-10 with X to book form, 978-prefix UPC to item form, and passes scanner UPC-E format", async () => {
  const requestedUrls = [];
  let scanCallback;
  const fetchImpl = async url => {
    requestedUrls.push(url);
    if (url === "/api/health") {
      return jsonResponse({ ok: true, homebox: { version: "0.26.2" }, features: { coverLookup: true } });
    }
    if (url === "/api/locations") {
      return jsonResponse([{ id: BOX_A, name: "Box A", path: "Box A" }]);
    }
    if (url === `/api/boxes/${BOX_A}`) {
      return jsonResponse({ box: { id: BOX_A, name: "Box A" }, items: [] });
    }
    if (url.startsWith("/api/lookup/")) {
      return jsonResponse({ error: "No metadata found", code: "provider_no_match" }, 404);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const createScanner = () => ({
    decodeFromVideoDevice: async (_device, _video, onResult) => {
      scanCallback = onResult;
      return { stop: () => {} };
    }
  });
  const { app, byId } = createFakeEnvironment({ fetchImpl, createScanner });
  await app.ready;

  // 1. Unmatched ISBN-10 ending in X opens manual book form with preserved ISBN-10 and cover fallback.
  byId.get("isbn").value = "0-8044-2957-X";
  await app.lookup();
  assert.equal(byId.get("results").querySelectorAll("h3")[0].textContent, "Add book details");
  assert.equal(byId.get("cover-fallback").hidden, false);
  assert.equal(app.state.getMatches()[0].isbn, "080442957X");

  // 2. Unmatched 12-digit 978-prefix UPC opens manual item form, not book form.
  byId.get("isbn").value = "978123456786";
  await app.lookup();
  assert.equal(byId.get("results").querySelectorAll("h3")[0].textContent, "Add item details");
  assert.equal(byId.get("cover-fallback").hidden, true);
  assert.equal(app.state.getMatches()[0].barcode, "978123456786");

  // 3. Scanner UPC-E result sends ?format=UPC_E and expands UPC-E on manual item fallback.
  byId.get("scan").click();
  await Promise.resolve();
  scanCallback({ getText: () => "01200003", getBarcodeFormat: () => 15 });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(requestedUrls.includes("/api/lookup/01200003?format=UPC_E"), true);
  assert.equal(byId.get("results").querySelectorAll("h3")[0].textContent, "Add item details");
  assert.equal(app.state.getMatches()[0].barcode, "012000000003");
});

test("opens editable book and item drafts when metadata providers are unavailable", async () => {
  const fetchImpl = async url => {
    if (url === "/api/health") return jsonResponse({ homebox: { version: "0.26.2" }, features: { coverLookup: true } });
    if (url === "/api/locations") return jsonResponse([]);
    return jsonResponse({ code: "provider_unavailable", error: "Metadata unavailable" }, 502);
  };
  const { app, byId } = createFakeEnvironment({ fetchImpl });
  await app.ready;
  const cases = [
    ["9780306406157", "Add book details", "isbn", false],
    ["012345678905", "Add item details", "barcode", true]
  ];
  for (const [barcode, heading, field, coverHidden] of cases) {
    byId.get("isbn").value = barcode;
    await app.lookup();
    const results = byId.get("results");
    assert.equal(results.querySelectorAll("h3")[0].textContent, heading);
    assert.equal(results.querySelectorAll("input")[0].focused, true);
    assert.equal(byId.get("cover-fallback").hidden, coverHidden);
    assert.match(byId.get("message").textContent, /Metadata providers are temporarily unavailable/);
    assert.equal(app.state.getMatches()[0][field], barcode);
    assert.equal(app.state.getMatches()[0].provenance, "manual_after_provider_unavailable");
  }
});

test("sets referrerPolicy=no-referrer on cover images and updates cover privacy notice from /api/health", async () => {
  const fetchImpl = async url => {
    if (url === "/api/health") {
      return jsonResponse({
        ok: true,
        homebox: { version: "0.26.2" },
        features: {
          coverLookup: true,
          coverServices: {
            imageProcessors: ["Google Gemini"],
            catalogProviders: ["Google Books", "Open Library", "Brave Search"]
          }
        }
      });
    }
    if (url === "/api/locations") return jsonResponse([]);
    if (url === "/api/lookup/9780306406157") {
      return jsonResponse([{
        provider: "Google Books",
        isbn: "9780306406157",
        title: "Privacy Book",
        authors: ["Author"],
        coverUrl: "https://books.example.test/cover.jpg"
      }]);
    }
    if (url === "/api/lookup/012345678905") {
      return jsonResponse([{
        provider: "UPCitemdb",
        barcode: "012345678905",
        title: "Privacy Item",
        mediaType: "Item",
        imageUrl: "https://media.example.test/thumb.jpg"
      }]);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { app, byId } = createFakeEnvironment({ fetchImpl });
  await app.ready;

  const notice = byId.get("cover-privacy-notice").textContent;
  assert.match(notice, /Google Gemini/);
  assert.doesNotMatch(notice, /Google Cloud Vision/);
  assert.match(notice, /Google Books, Open Library, and Brave Search/);
  assert.match(notice, /own retention and data-use policies/);

  byId.get("isbn").value = "9780306406157";
  await app.lookup();
  const bookImage = byId.get("results").querySelectorAll("img")[0];
  assert.equal(bookImage.referrerPolicy, "no-referrer");
  assert.equal(bookImage.src, "https://books.example.test/cover.jpg");

  byId.get("isbn").value = "012345678905";
  await app.lookup();
  const itemImage = byId.get("results").querySelectorAll("img")[0];
  assert.equal(itemImage.referrerPolicy, "no-referrer");
  assert.equal(itemImage.src, "https://media.example.test/thumb.jpg");
});

test("startup retry handles either failed endpoint and preserves the current draft and destination", async () => {
  for (const failedEndpoint of ["/api/health", "/api/locations"]) {
    let fail = true;
    const requests = [];
    const { app, byId } = createFakeEnvironment({
      url: `https://importer.test/?destination=${BOX_B}`,
      fetchImpl: async url => {
        requests.push(url);
        if (fail && url === failedEndpoint) throw new Error("Network unavailable");
        if (url === "/api/health") return jsonResponse({ homebox: { version: "0.26.2" } });
        if (url === "/api/locations") return jsonResponse([
          { id: BOX_B, name: "Aye", path: "Basement → Aye" },
          { id: "garage", name: "Garage" },
          { id: BOX_A, name: "Zulu", path: "Attic → Zulu" }
        ]);
        return jsonResponse({ box: { id: BOX_B, name: "Aye" }, items: [] });
      }
    });

    await app.ready;
    const retry = byId.get("retry-connection");
    assert.equal(retry.hidden, false);
    app.startIdentifierlessBook();
    const draft = byId.get("results").querySelectorAll("input")[0];
    draft.value = "Draft title";
    draft.dispatch("input");
    byId.get("isbn").value = "9780306406157";

    fail = false;
    retry.click();
    await flushMicrotasks();
    assert.equal(retry.hidden, true);
    assert.equal(byId.get("status").textContent, "Connected to HomeBox 0.26.2");
    assert.equal(byId.get("isbn").value, "9780306406157");
    assert.equal(byId.get("results").querySelectorAll("input")[0], draft);
    assert.equal(draft.value, "Draft title");
    assert.deepEqual(byId.get("location").options.slice(1).map(option => option.textContent),
      ["Attic → Zulu", "Basement → Aye", "Garage"]);
    assert.equal(byId.get("location").value, BOX_B);
    assert.equal(requests.filter(url => url === failedEndpoint).length, 2);
    assert.equal(requests.filter(url => url === `/api/boxes/${BOX_B}`).length, 1);
  }
});

test("reconnects automatically when the browser comes online", async () => {
  const requests = [];
  const { app, byId, win } = createFakeEnvironment({
    online: false,
    fetchImpl: async url => {
      requests.push(url);
      return jsonResponse(url === "/api/health" ? { homebox: { version: "0.26.2" } } : []);
    }
  });

  await app.ready;
  assert.match(byId.get("status").textContent, /offline/);
  assert.equal(byId.get("retry-connection").hidden, false);
  assert.deepEqual(requests, []);
  win.navigator.onLine = true;
  win.dispatch("online");
  await flushMicrotasks();
  assert.deepEqual(requests, ["/api/health", "/api/locations"]);
  assert.equal(byId.get("retry-connection").hidden, true);

  win.navigator.onLine = false;
  win.dispatch("offline");
  assert.match(byId.get("status").textContent, /offline/);
  assert.equal(byId.get("retry-connection").hidden, false);
});

test("label URL keeps the configured path and rejects credentials and unsafe schemes", () => {
  const base = labelBaseUrl(" https://example.test/inventory/app/?lang=en&destination=old ");
  assert.equal(labelDestinationUrl(base, "box & shelf"),
    "https://example.test/inventory/app/?lang=en&destination=box+%26+shelf");
  assert.equal(base.searchParams.get("destination"), "old");
  for (const invalid of ["/inventory/", "ftp://example.test", "javascript:alert(1)",
    "https://user@example.test", "https://:password@example.test"]) {
    assert.throws(() => labelBaseUrl(invalid));
  }
});

test("Brother PDF text rendering passes accented and non-Latin label text through to the browser font", () => {
  const rendered = [];
  const canvas = {
    getContext: () => ({
      scale() {},
      measureText: () => ({ width: 10 }),
      fillText: text => rendered.push(text)
    })
  };
  renderBrotherText(canvas, {
    name: "Café", path: "倉庫 → Café", asset: "É-12", instruction: "Scan to select this box"
  });
  assert.deepEqual(rendered, ["Café", "倉庫 → Café", "É-12", "Scan to select this box"]);
});

test("label inputs invalidate the preview, including while QR generation is in flight", async () => {
  const ids = ["label-locations", "label-search", "label-base-url", "label-preset", "select-all",
    "preset-help", "generate-labels", "print-labels", "label-message", "label-preview"];
  const byId = new Map(ids.map(id => [id, new FakeElement("div", id)]));
  const preset = byId.get("label-preset");
  const baseUrl = byId.get("label-base-url");
  const preview = byId.get("label-preview");
  const generate = byId.get("generate-labels");
  const print = byId.get("print-labels");
  const selectAll = byId.get("select-all");
  const requests = [];
  let nextQr;
  let printed = 0;
  preset.value = "4x2";
  await initLabels({
    document: {
      querySelector: selector => byId.get(selector.slice(1)),
      createElement: tag => new FakeElement(tag)
    },
    window: {
      location: { href: "https://example.test/inventory/labels.html" },
      localStorage: { getItem: () => null },
      print: () => { printed += 1; }
    },
    fetch: async () => jsonResponse([{ id: BOX_A, name: "Café", path: "Shelf → Café", isLocation: true }]),
    makeQr: url => {
      requests.push(url);
      return nextQr ?? Promise.resolve("data:image/png;base64,AA==");
    }
  });
  assert.equal(baseUrl.value, "https://example.test/inventory/");
  selectAll.click();
  generate.click();
  await flushMicrotasks();
  assert.equal(preview.children.length, 1);
  assert.equal(print.hidden, false);
  print.click();
  assert.equal(printed, 1);
  assert.equal(requests[0], `https://example.test/inventory/?destination=${BOX_A}`);

  preset.value = "dk2205";
  preset.dispatch("change");
  assert.equal(preview.children.length, 0);
  assert.equal(print.hidden, true);
  print.click();
  assert.equal(printed, 1);

  generate.click();
  await flushMicrotasks();
  const checkbox = byId.get("label-locations").querySelectorAll("input")[0];
  checkbox.checked = false;
  checkbox.dispatch("change");
  assert.equal(preview.children.length, 0);
  assert.equal(print.hidden, true);

  selectAll.click();
  generate.click();
  await flushMicrotasks();
  selectAll.click();
  assert.equal(preview.children.length, 0);
  assert.equal(print.hidden, true);

  selectAll.click();
  const pending = deferred();
  nextQr = pending.promise;
  generate.click();
  baseUrl.value = "https://example.test/other/";
  baseUrl.dispatch("input");
  pending.resolve("data:image/png;base64,AA==");
  await flushMicrotasks();
  assert.equal(preview.children.length, 0);
  assert.equal(print.hidden, true);
  assert.equal(generate.disabled, false);

  nextQr = undefined;
  generate.click();
  await flushMicrotasks();
  assert.equal(preview.children.length, 1);
  assert.equal(print.hidden, false);
  assert.equal(requests.at(-1), `https://example.test/other/?destination=${BOX_A}`);
});
