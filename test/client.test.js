import assert from "node:assert/strict";
import test from "node:test";
import { initClient } from "../src/client-app.js";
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

function matchesSelector(node, selector) {
  if (selector === "button[data-import-action]") {
    return node.tagName === "BUTTON" && node.dataset.importAction !== undefined;
  }
  if (selector === "button") return node.tagName === "BUTTON";
  if (selector === "article") return node.tagName === "ARTICLE";
  if (selector === "h2") return node.tagName === "H2";
  if (selector === "h3") return node.tagName === "H3";
  if (selector === "li") return node.tagName === "LI";
  if (selector === "input") return node.tagName === "INPUT";
  return false;
}

function createFakeEnvironment({ url = "http://importer.test/", fetchImpl, prepareCoverImage = async () => "data:image/jpeg;base64,aA==" } = {}) {
  const byId = new Map([
    ["status", new FakeElement("p", "status")],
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
    ["cover-photo", new FakeElement("input", "cover-photo")],
    ["cover-status", new FakeElement("p", "cover-status")],
    ["cover-text", new FakeElement("details", "cover-text")],
    ["cover-text-value", new FakeElement("pre", "cover-text-value")]
  ]);
  byId.get("box-view").hidden = true;
  byId.get("cover-fallback").hidden = true;
  byId.get("cover-text").hidden = true;

  const doc = {
    querySelector: selector => byId.get(selector.replace(/^#/, "")) ?? null,
    createElement: tag => new FakeElement(tag)
  };

  let currentUrl = new URL(url);
  const win = {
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
  byId.get("results").querySelectorAll("button[data-import-action]")[0].click();
  await flushMicrotasks();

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
