import { normalizeBarcodeFormat, parseLookupIdentifier } from "./barcode.js";
import { isBookShaped, MEDIA_TYPES, toImportRequest } from "./candidate.js";
import { buildManualDraftItem, createClientState, createRequestCoordinator, destinationFromQr } from "./client-state.js";
import { canScanCoverInstead, coverOutcome, coverPrivacyNotice, metadataSource } from "./cover-status.js";
import { createImportSubmissionGuard, parseStrictQuantityInput, partialImportMessage } from "./import-submission.js";

const DEFAULT_COVER_PROMPT = "Choose or take a clear cover photo to begin.";

async function defaultPrepareCoverImage(file, document, createImageBitmapImpl, FileReaderImpl) {
  const bitmap = await createImageBitmapImpl(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .82));
  if (!blob) throw new Error("Unable to prepare that cover photo");
  return await new Promise((resolve, reject) => {
    const reader = new FileReaderImpl();
    reader.addEventListener("load", () => resolve(reader.result), { once: true });
    reader.addEventListener("error", () => reject(new Error("Unable to read that cover photo")), { once: true });
    reader.readAsDataURL(blob);
  });
}

export function initClient({
  document: doc = globalThis.document,
  window: win = globalThis.window,
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  createScanner = null,
  prepareCoverImage = null,
  createImageBitmapImpl = globalThis.createImageBitmap,
  FileReaderImpl = globalThis.FileReader
} = {}) {
  const elements = {
    status: doc.querySelector("#status"), retry: doc.querySelector("#retry-connection"),
    boxStatus: doc.querySelector("#box-status"), location: doc.querySelector("#location"),
    barcode: doc.querySelector("#isbn"), lookup: doc.querySelector("#lookup"),
    scanContainer: doc.querySelector("#scan-container"), scan: doc.querySelector("#scan"), noIsbn: doc.querySelector("#no-isbn"), stop: doc.querySelector("#stop"),
    video: doc.querySelector("#scanner-video"), results: doc.querySelector("#results"),
    message: doc.querySelector("#message"), boxView: doc.querySelector("#box-view"),
    coverFallback: doc.querySelector("#cover-fallback"), coverPhoto: doc.querySelector("#cover-photo"),
    coverPrivacyNotice: doc.querySelector("#cover-privacy-notice"),
    coverStatus: doc.querySelector("#cover-status"), coverText: doc.querySelector("#cover-text"),
    coverTextValue: doc.querySelector("#cover-text-value")
  };

  let scannerControls;
  let coverLookupAvailable = false;
  let validationId = 0;
  const state = createClientState();
  const boxRequests = createRequestCoordinator();
  const workflowRequests = createRequestCoordinator();
  const importGuard = createImportSubmissionGuard();

  const coverDataUrl = prepareCoverImage
    ?? (file => defaultPrepareCoverImage(file, doc, createImageBitmapImpl, FileReaderImpl));

  function message(text, kind = "info") {
    elements.message.textContent = text;
    elements.message.dataset.kind = kind;
  }

  function coverMessage(text, kind = "info") {
    elements.coverStatus.textContent = text;
    elements.coverStatus.dataset.kind = kind;
  }

  function showRecognizedCoverText(text = "") {
    elements.coverTextValue.textContent = text;
    elements.coverText.hidden = !text;
  }

  function resetCoverPanel() {
    elements.coverFallback.hidden = true;
    elements.coverFallback.removeAttribute("aria-busy");
    elements.coverPhoto.disabled = false;
    elements.coverPhoto.value = "";
    coverMessage(DEFAULT_COVER_PROMPT);
    showRecognizedCoverText();
  }

  function resetWorkflow({ clearBarcode = true, cancelInFlight = false } = {}) {
    if (cancelInFlight) workflowRequests.cancel();
    state.resetWorkflow();
    resetCoverPanel();
    if (clearBarcode) elements.barcode.value = "";
    renderMatches();
  }

  async function jsonRequest(url, options) {
    const response = await fetchImpl(url, options);
    const body = await response.json();
    if (!response.ok) {
      const error = new Error(body.error ?? `Request failed (${response.status})`);
      Object.assign(error, body);
      throw error;
    }
    return body;
  }

  function renderLocations(locations) {
    const sorted = [...locations].sort((a, b) => (a.path || a.name).localeCompare(b.path || b.name));
    elements.location.innerHTML = '<option value="">Choose a box or location…</option>';
    for (const location of sorted) {
      const option = doc.createElement("option");
      option.value = location.id;
      option.textContent = location.path || location.name;
      elements.location.append(option);
    }
  }

  function syncDestinationUrl(destinationId) {
    const destinationUrl = new URL(win.location.href);
    if (destinationId) destinationUrl.searchParams.set("destination", destinationId);
    else destinationUrl.searchParams.delete("destination");
    win.history.replaceState({}, "", destinationUrl);
  }

  function selectDestination(destinationId, { source = "dropdown", focusBarcode = false, refreshContents = true, messageText = null } = {}) {
    const id = String(destinationId ?? "").trim();
    if (!id) {
      boxRequests.cancel();
      state.setDestinationId("");
      elements.location.value = "";
      syncDestinationUrl("");
      elements.boxStatus.textContent = "";
      elements.boxView.hidden = true;
      elements.boxView.replaceChildren();
      return true;
    }
    const option = [...elements.location.options].find(entry => entry.value === id);
    if (!option) {
      if (source === "qr") {
        message("That QR code does not identify an available HomeBox container.", "error");
      }
      return false;
    }
    state.setDestinationId(id);
    elements.location.value = id;
    syncDestinationUrl(id);
    if (messageText !== null) {
      message(messageText, "success");
    } else if (source === "qr") {
      message(`Container selected: ${option.textContent}`, "success");
    } else if (source === "deep-link") {
      message(`Destination selected: ${option.textContent}`, "success");
    }
    if (refreshContents) renderBoxContents(id);
    if (focusBarcode) elements.barcode.focus();
    return true;
  }

  function scanCoverInstead(item) {
    workflowRequests.cancel();
    const { coverContext, manualProvenance } = state.beginCoverFallbackFromCandidate(item, elements.barcode.value);
    renderManualDraft(coverContext.isbn, true, null, manualProvenance);
    elements.coverFallback.hidden = false;
    coverMessage("The barcode result was set aside. Choose or take a clear cover photo.");
    showRecognizedCoverText();
    message("Incorrect barcode result set aside. Scan the cover or complete the manual entry below.");
    const reducedMotion = win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    elements.coverFallback.scrollIntoView?.({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
  }

  function renderMatches() {
    elements.results.replaceChildren();
    state.getMatches().forEach((item, index) => {
      const imageUrl = item.coverUrl || item.imageUrl;
      const identifier = item.isbn || item.lookupIdentifier || item.barcode;
      const card = doc.createElement("article");
      card.className = "book-card";
      const image = imageUrl ? doc.createElement("img") : doc.createElement("div");
      if (imageUrl) {
        image.referrerPolicy = "no-referrer";
        image.src = imageUrl;
        image.alt = "";
      } else {
        image.className = "cover-placeholder";
        image.textContent = "No image";
      }
      const details = doc.createElement("div");
      const heading = doc.createElement("h3");
      const byline = doc.createElement("p");
      byline.className = "byline";
      const metadata = doc.createElement("p");
      metadata.className = "details";
      const button = doc.createElement("button");
      const describe = () => {
        heading.textContent = item.subtitle ? `${item.title}: ${item.subtitle}` : item.title;
        button.setAttribute("aria-label", heading.textContent
          ? `Add to selected box: ${heading.textContent}`
          : "Add to selected box");
        const creators = item.authors || item.creators || [];
        byline.textContent = creators.join(", ") || item.manufacturer || item.mediaType || "Item";
        metadata.textContent = [item.mediaType || "Book", item.publisher || item.manufacturer, item.publishedDate || item.releaseDate, identifier].filter(Boolean).join(" · ");
        if (item.catalogCandidateIsbn) metadata.textContent += ` · Catalog candidate ISBN ${item.catalogCandidateIsbn} (not applied)`;
      };
      describe();
      const source = doc.createElement("p");
      source.className = "metadata-source";
      source.textContent = metadataSource(item.provider);
      const actions = doc.createElement("div");
      actions.className = "match-actions";
      button.type = "button";
      button.dataset.importAction = "true";
      button.dataset.defaultLabel = "Add to selected box";
      button.textContent = button.dataset.defaultLabel;
      button.disabled = importGuard.isInFlight();
      const { editor, titleError, quantityRow, quantityInput, quantityError } = buildMatchEditor(item, describe);
      button.addEventListener("click", () => {
        if (importGuard.isInFlight()) return;
        if (!item.title) {
          editor.open = true;
          return titleError("Enter a title before adding it.");
        }
        if (!applyQuantity(item, quantityInput, quantityError)) return;
        importMatch(index, button);
      });
      actions.append(button);
      if (canScanCoverInstead(item, coverLookupAvailable)) {
        const coverButton = doc.createElement("button");
        coverButton.type = "button";
        coverButton.className = "secondary";
        coverButton.textContent = "Incorrect match? Scan cover instead";
        coverButton.addEventListener("click", () => scanCoverInstead(item));
        actions.append(coverButton);
      }
      details.append(heading, byline, metadata, source, editor, quantityRow, actions);
      card.append(image, details);
      elements.results.append(card);
    });
  }

  async function renderBoxContents(id, { announce = true } = {}) {
    const { id: requestId, signal } = boxRequests.start();
    elements.boxStatus.textContent = "";
    elements.boxView.hidden = false;
    elements.boxView.replaceChildren();
    const loading = doc.createElement("p");
    loading.textContent = "Loading box contents…";
    elements.boxView.append(loading);
    try {
      const { box, items } = await jsonRequest(`/api/boxes/${encodeURIComponent(id)}`, { signal });
      if (!boxRequests.isCurrent(requestId) || state.getDestinationId() !== id) return;
      elements.boxView.replaceChildren();
      const eyebrow = doc.createElement("p");
      eyebrow.className = "eyebrow";
      eyebrow.textContent = "Scanned container";
      const heading = doc.createElement("h2");
      heading.textContent = box.name;
      const summary = doc.createElement("p");
      const count = `${items.length} direct item${items.length === 1 ? "" : "s"}`;
      summary.textContent = [box.assetId, count].filter(Boolean).join(" · ");
      if (announce) elements.boxStatus.textContent = `${box.name} contains ${count}.`;
      elements.boxView.append(eyebrow, heading, summary);
      if (items.length) {
        const list = doc.createElement("ul");
        list.className = "box-contents";
        for (const item of [...items].sort((a, b) => a.name.localeCompare(b.name))) {
          const row = doc.createElement("li");
          const name = doc.createElement("strong");
          name.textContent = item.name;
          const details = doc.createElement("span");
          details.textContent = [item.quantity > 1 ? `Qty ${item.quantity}` : "", item.entityType, item.assetId].filter(Boolean).join(" · ");
          row.append(name, details);
          list.append(row);
        }
        elements.boxView.append(list);
      } else {
        const empty = doc.createElement("p");
        empty.textContent = "This box is currently empty.";
        elements.boxView.append(empty);
      }
      const useButton = doc.createElement("button");
      useButton.type = "button";
      useButton.textContent = "Add items to this box";
      useButton.addEventListener("click", () => {
        selectDestination(box.id || id, {
          source: "panel",
          focusBarcode: true,
          refreshContents: false,
          messageText: `${box.name} is selected. Scan an item barcode.`
        });
      });
      elements.boxView.append(useButton);
    } catch (error) {
      if (error?.name === "AbortError" || !boxRequests.isCurrent(requestId) || state.getDestinationId() !== id) return;
      elements.boxView.replaceChildren();
      const failure = doc.createElement("p");
      failure.textContent = `Unable to load box contents: ${error.message}`;
      elements.boxView.append(failure);
      elements.boxStatus.textContent = failure.textContent;
    }
  }

  function addTextField(container, labelText, value, onInput, required = false) {
    const label = doc.createElement("label");
    label.textContent = labelText;
    const input = doc.createElement("input");
    input.value = value;
    input.required = required;
    input.addEventListener("input", () => onInput(input.value));
    label.append(input);
    container.append(label);
    return input;
  }

  function addTypeField(container, item, onChange = () => {}) {
    const label = doc.createElement("label");
    label.textContent = "Item type";
    const select = doc.createElement("select");
    for (const type of MEDIA_TYPES) {
      const option = doc.createElement("option");
      option.value = option.textContent = type;
      select.append(option);
    }
    select.value = item.mediaType || (isBookShaped(item) ? "Book" : "Item");
    select.addEventListener("change", () => {
      item.mediaType = select.value;
      onChange();
    });
    label.append(select);
    container.append(label);
  }

  function addListField(container, labelText, item, key, onChange = () => {}) {
    return addTextField(container, labelText, (item[key] ?? []).join(", "), value => {
      item[key] = value.split(",").map(entry => entry.trim()).filter(Boolean);
      onChange();
    });
  }

  function addQuantityField(container, item) {
    const input = addTextField(container, "Quantity", String(item.quantity ?? 1), value => {
      const parsed = parseStrictQuantityInput(value);
      item.quantity = parsed.ok ? parsed.value : value;
    });
    input.type = "number";
    input.min = "1";
    input.step = "1";
    input.inputMode = "numeric";
    return input;
  }

  function validationError(container, input) {
    const error = doc.createElement("p");
    error.id = `field-error-${++validationId}`;
    error.className = "field-error";
    error.hidden = true;
    container.append(error);
    input.addEventListener("input", () => {
      error.hidden = true;
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    });
    return text => {
      error.textContent = text;
      error.hidden = false;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", error.id);
      input.focus();
    };
  }

  function applyQuantity(item, input, showError) {
    const parsed = parseStrictQuantityInput(input.value);
    if (!parsed.ok) {
      showError(parsed.error);
      return false;
    }
    item.quantity = parsed.value;
    return true;
  }

  function buildMatchEditor(item, onChange) {
    const editor = doc.createElement("details");
    editor.className = "match-editor";
    const summary = doc.createElement("summary");
    summary.textContent = "Edit details before adding";
    editor.append(summary);
    const field = (labelText, key) => addTextField(editor, labelText, item[key] ?? "", value => {
      item[key] = value.trim();
      onChange();
    });
    const bookShaped = isBookShaped(item);
    // Saving a book record as another type needs an identifier to keep as its barcode.
    if (!bookShaped || item.lookupIdentifier || item.isbn) addTypeField(editor, item, onChange);
    const titleError = validationError(editor, field("Title", "title"));
    if (bookShaped) {
      field("Subtitle", "subtitle");
      addListField(editor, "Author(s), separated by commas", item, "authors", onChange);
      field("Publisher", "publisher");
      field("Published date or year", "publishedDate");
    } else {
      addListField(editor, "Creator, artist, studio, or developer", item, "creators", onChange);
      field("Publisher or manufacturer", "manufacturer");
      field("Model or catalog number", "modelNumber");
      field("Release date or year", "releaseDate");
    }
    const quantityRow = doc.createElement("div");
    const quantityInput = addQuantityField(quantityRow, item);
    const quantityError = validationError(quantityRow, quantityInput);
    return { editor, titleError, quantityRow, quantityInput, quantityError };
  }

  function renderManualDraft(barcode, isBook = false, draft = null, provenance = "manual_after_no_match", { append = false, focus = true } = {}) {
    const item = buildManualDraftItem(barcode, { isBook, draft, provenance });
    let matchIndex;
    if (append) {
      matchIndex = state.appendMatch(item);
    } else {
      state.replaceMatches([item]);
      matchIndex = 0;
      elements.results.replaceChildren();
    }
    const card = doc.createElement("article");
    card.className = "book-card manual-card";
    const placeholder = doc.createElement("div");
    placeholder.className = "cover-placeholder";
    placeholder.textContent = "Manual entry";
    const fields = doc.createElement("div");
    const heading = doc.createElement("h3");
    heading.textContent = isBook ? "Add book details" : "Add item details";
    fields.append(heading);
    if (draft) {
      const suggestion = doc.createElement("p");
      suggestion.className = "field-help";
      suggestion.textContent = draft.source === "gemini"
        ? "AI-assisted suggestions from the cover. Review and edit every value before importing."
        : "Suggested from cover OCR. Review and edit every value before importing.";
      fields.append(suggestion);
    }
    const titleInput = addTextField(fields, draft ? "Title (cover suggestion)" : "Title", item.title, value => { item.title = value.trim(); }, true);
    const titleError = validationError(fields, titleInput);
    if (isBook) {
      addTextField(fields, draft ? "Subtitle (cover suggestion)" : "Subtitle", item.subtitle, value => { item.subtitle = value.trim(); });
      addTextField(fields, draft ? "Author(s), separated by commas (cover suggestion)" : "Author(s), separated by commas", item.authors.join(", "), value => {
        item.authors = value.split(",").map(author => author.trim()).filter(Boolean);
      });
      addTextField(fields, draft?.publisher ? "Publisher (cover suggestion)" : "Publisher", item.publisher, value => { item.publisher = value.trim(); });
      addTextField(fields, draft?.publishedDate ? "Published date or year (cover suggestion)" : "Published date or year", item.publishedDate, value => { item.publishedDate = value.trim(); });
      addTextField(fields, draft?.edition ? "Edition or printing (cover suggestion)" : "Edition or printing", item.edition, value => { item.edition = value.trim(); });
      addTextField(fields, draft?.format ? "Format (cover suggestion)" : "Format", item.format, value => { item.format = value.trim(); });
      addTextField(fields, "Other identifier type (optional)", "", value => { item.alternateIdentifierType = value.trim(); });
      addTextField(fields, "Other identifier value (optional)", "", value => { item.alternateIdentifier = value.trim(); });
    } else {
      addTypeField(fields, item);
      addListField(fields, "Creator, artist, studio, or developer", item, "creators");
      addTextField(fields, "Publisher or manufacturer", "", value => { item.manufacturer = value.trim(); });
    }
    const quantityInput = addQuantityField(fields, item);
    const quantityError = validationError(fields, quantityInput);
    const button = doc.createElement("button");
    button.type = "button";
    button.dataset.importAction = "true";
    button.dataset.defaultLabel = `Add ${isBook ? "book" : "item"} to selected box`;
    button.textContent = button.dataset.defaultLabel;
    button.disabled = importGuard.isInFlight();
    button.addEventListener("click", () => {
      if (importGuard.isInFlight()) return;
      if (!item.title) {
        return titleError(`Enter the ${isBook ? "book" : "item"} title before adding it.`);
      }
      if (!applyQuantity(item, quantityInput, quantityError)) return;
      importMatch(matchIndex, button);
    });
    fields.append(button);
    card.append(placeholder, fields);
    elements.results.append(card);
    if (focus) titleInput.focus();
  }

  async function lookupCover(file) {
    if (!file) return;
    const { id: requestId, signal } = workflowRequests.start();
    const { coverContext } = state.snapshotCoverRequest();
    coverMessage("Preparing and reading the book cover…");
    showRecognizedCoverText();
    elements.coverFallback.setAttribute("aria-busy", "true");
    elements.coverPhoto.disabled = true;
    try {
      const image = await coverDataUrl(file);
      if (!workflowRequests.isCurrent(requestId)) return;
      const result = await jsonRequest("/api/books/cover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          image,
          barcode: coverContext.isbn,
          identifierless: coverContext.identifierless
        })
      });
      if (!workflowRequests.isCurrent(requestId)) return;
      const outcome = coverOutcome(result);
      coverMessage(outcome.message, outcome.kind);
      showRecognizedCoverText(outcome.text);
      if (!result.matches.length) return;
      state.replaceMatches(result.matches);
      renderMatches();
      if (result.draft?.source === "gemini") {
        renderManualDraft(coverContext.isbn, true, result.draft, "manual_after_cover_candidates", { append: true, focus: false });
      }
      elements.coverFallback.hidden = true;
      message(outcome.message, outcome.kind);
    } catch (error) {
      if (error?.name === "AbortError" || !workflowRequests.isCurrent(requestId)) return;
      if ((error.code === "cover_no_match" || error.code === "provider_unavailable") && error.draft) {
        const unavailable = error.code === "provider_unavailable";
        showRecognizedCoverText(error.text);
        renderManualDraft(coverContext.isbn, true, error.draft, unavailable ? "manual_after_provider_unavailable" : "manual_after_cover_no_match");
        if (unavailable) return coverMessage("Catalog providers could not complete the lookup. Review the cover suggestions below.");
        return coverMessage(error.draft.source === "gemini"
          ? "AI-assisted cover metadata was extracted, but no trustworthy catalog match survived. Review the suggestions below."
          : "Readable cover text was found, but no trustworthy catalog match survived. Review the OCR suggestions below.");
      }
      coverMessage(`Cover lookup failed: ${error.message}`, "error");
    } finally {
      if (workflowRequests.isCurrent(requestId)) {
        elements.coverFallback.removeAttribute("aria-busy");
        elements.coverPhoto.disabled = false;
        elements.coverPhoto.value = "";
      }
    }
  }

  async function lookup({ format = "" } = {}) {
    const { id: requestId, signal } = workflowRequests.start();
    const { scannedBarcode, coverContext } = state.beginLookup(elements.barcode.value);
    resetCoverPanel();
    renderMatches();
    if (!scannedBarcode.trim()) {
      message("Enter or scan a barcode first.", "error");
      return;
    }
    const parsed = parseLookupIdentifier(scannedBarcode, { format });
    const normalizedFormat = normalizeBarcodeFormat(format);
    const lookupUrl = normalizedFormat
      ? `/api/lookup/${encodeURIComponent(scannedBarcode)}?format=${encodeURIComponent(normalizedFormat)}`
      : `/api/lookup/${encodeURIComponent(scannedBarcode)}`;
    message("Looking up barcode…");
    try {
      const found = await jsonRequest(lookupUrl, { signal });
      if (!workflowRequests.isCurrent(requestId)) return;
      state.replaceMatches(found);
      renderMatches();
      message(`${found.length} metadata match${found.length === 1 ? "" : "es"} found.`, "success");
    } catch (error) {
      if (error?.name === "AbortError" || !workflowRequests.isCurrent(requestId)) return;
      const unavailable = error.code === "provider_unavailable";
      if (parsed && (unavailable || error.code === "provider_no_match")) {
        const provenance = unavailable ? "manual_after_provider_unavailable" : "manual_after_no_match";
        const isBook = parsed.kind === "book";
        renderManualDraft(isBook ? coverContext.isbn : parsed.identifier, isBook, null, provenance);
        if (isBook) elements.coverFallback.hidden = !coverLookupAvailable;
        if (unavailable) {
          return message(isBook && coverLookupAvailable
            ? "Metadata providers are temporarily unavailable. Scan the cover or enter the book details below."
            : "Metadata providers are temporarily unavailable. Enter the details below.");
        }
        return message(isBook
          ? (coverLookupAvailable
            ? "No barcode match found. Scan the cover or enter the missing details below."
            : "No public book match found. Enter the missing details below.")
          : "No public product match found. Enter the item details below.");
      }
      message(error.message, "error");
    }
  }

  function setImportButtonsLocked(locked, activeButton = null) {
    for (const button of elements.results.querySelectorAll("button[data-import-action]")) {
      if (button.dataset.partiallyCreated === "true") {
        button.disabled = true;
        continue;
      }
      button.disabled = locked;
      if (!locked && button.dataset.defaultLabel) {
        button.textContent = button.dataset.defaultLabel;
        button.removeAttribute("aria-busy");
      }
    }
    if (locked && activeButton) {
      activeButton.setAttribute("aria-busy", "true");
      activeButton.textContent = "Adding…";
    }
  }

  async function importMatch(index, triggerButton = null) {
    if (importGuard.isInFlight()) return;
    const destinationId = state.getDestinationId() || elements.location.value;
    if (!destinationId) return message("Select a destination box first.", "error");
    const { draftId: submittedDraftId, item } = state.snapshotImport(index);
    if (!item) return;
    let request;
    try { request = toImportRequest(item); } catch (error) { return message(error.message, "error"); }
    const isBook = request.kind === "book";
    await importGuard.run(async () => {
      message(`Adding ${isBook ? "book" : request.record.mediaType?.toLowerCase() || "item"} to HomeBox…`);
      try {
        const entity = await jsonRequest(isBook ? "/api/import/books" : "/api/import/items", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [request.kind]: request.record, parentId: destinationId })
        });
        if (entity?.partial) {
          if (triggerButton) {
            triggerButton.dataset.partiallyCreated = "true";
            triggerButton.disabled = true;
            triggerButton.removeAttribute("aria-busy");
            triggerButton.textContent = "Created (details incomplete)";
          }
          message(partialImportMessage(entity), "error");
          return;
        }
        message(`Added “${entity.name}” to HomeBox.`, "success");
        if (state.shouldResetAfterImport(submittedDraftId)) {
          resetWorkflow({ clearBarcode: true, cancelInFlight: true });
          elements.barcode.focus();
        }
        if ((state.getDestinationId() || elements.location.value) === destinationId) {
          renderBoxContents(destinationId, { announce: false });
        }
      } catch (error) { message(error.message, "error"); }
    }, {
      onLock: () => setImportButtonsLocked(true, triggerButton),
      onUnlock: () => setImportButtonsLocked(false, triggerButton)
    });
  }

  function startIdentifierlessBook() {
    stopScanner();
    workflowRequests.cancel();
    const { manualProvenance } = state.beginIdentifierlessBook();
    elements.barcode.value = "";
    renderManualDraft("", true, null, manualProvenance);
    elements.coverFallback.hidden = !coverLookupAvailable;
    showRecognizedCoverText();
    if (coverLookupAvailable) coverMessage("Choose or take a clear cover photo, or complete the manual book details below.");
    message(coverLookupAvailable
      ? "Add the book manually or scan its cover. No ISBN will be invented or applied."
      : "Enter the book details. ISBN is optional for this workflow.");
  }

  function selectScannedContainer(value) {
    const destinationId = destinationFromQr(value);
    if (!destinationId) {
      message("That QR code does not identify an available HomeBox container.", "error");
      return false;
    }
    return selectDestination(destinationId, { source: "qr", focusBarcode: true });
  }

  async function startScanner(mode = "item") {
    stopScanner();
    if (!createScanner) return;
    elements.video.hidden = false;
    elements.stop.hidden = false;
    const reader = createScanner();
    try {
      scannerControls = await reader.decodeFromVideoDevice(undefined, elements.video, result => {
        if (!result) return;
        const value = result.getText();
        const format = normalizeBarcodeFormat(result.getBarcodeFormat?.());
        stopScanner();
        if (mode === "container" || destinationFromQr(value)) {
          selectScannedContainer(value);
        } else {
          elements.barcode.value = value;
          lookup({ format });
        }
      });
      message(mode === "container"
        ? "Point the camera at a HomeBox Importer container QR label."
        : "Point the camera at a UPC, EAN, or ISBN barcode.");
    } catch (error) {
      stopScanner();
      message(`Camera unavailable: ${error.message}`, "error");
    }
  }

  function stopScanner() {
    scannerControls?.stop();
    scannerControls = undefined;
    elements.video.hidden = true;
    elements.stop.hidden = true;
  }

  elements.location.addEventListener("change", () => {
    selectDestination(elements.location.value, { source: "dropdown" });
  });
  elements.lookup.addEventListener("click", () => lookup());
  elements.scanContainer.addEventListener("click", () => startScanner("container"));
  elements.scan.addEventListener("click", () => startScanner("item"));
  elements.noIsbn.addEventListener("click", startIdentifierlessBook);
  elements.stop.addEventListener("click", stopScanner);
  elements.coverPhoto.addEventListener("change", () => lookupCover(elements.coverPhoto.files[0]));
  elements.barcode.addEventListener("keydown", event => { if (event.key === "Enter") lookup(); });

  let connectionCheck;
  let version;
  let locationsLoaded = false;
  const isOffline = () => win.navigator?.onLine === false;

  function showOffline() {
    elements.status.textContent = "You are offline. Reconnect to reach HomeBox.";
    if (!locationsLoaded) elements.location.options[0].textContent = "Destinations unavailable";
    elements.retry.hidden = false;
  }

  function connect() {
    if (isOffline()) {
      showOffline();
      return Promise.resolve();
    }
    if (connectionCheck) return connectionCheck;

    elements.status.textContent = "Connecting to HomeBox…";
    elements.retry.disabled = true;
    if (!locationsLoaded) elements.location.options[0].textContent = "Loading locations…";
    const healthRequest = jsonRequest("/api/health").then(health => {
      version = health.homebox.version ?? "";
      coverLookupAvailable = Boolean(health.features?.coverLookup);
      if (elements.coverPrivacyNotice) {
        elements.coverPrivacyNotice.textContent = coverPrivacyNotice(health.features?.coverServices);
      }
    });
    const locationsRequest = locationsLoaded ? null : jsonRequest("/api/locations").then(locations => {
      renderLocations(locations);
      locationsLoaded = true;
      elements.location.disabled = false;
      const destinationId = new URLSearchParams(win.location.search).get("destination");
      if (destinationId) selectDestination(destinationId, { source: "deep-link" });
    });
    connectionCheck = Promise.allSettled([healthRequest, locationsRequest]).then(([health, locations]) => {
      connectionCheck = null;
      elements.retry.disabled = false;
      if (isOffline()) {
        showOffline();
      } else if (health.status === "rejected" || locations.status === "rejected") {
        if (!locationsLoaded) elements.location.options[0].textContent = "Destinations unavailable";
        elements.status.textContent = health.status === "rejected"
          ? "Could not connect to HomeBox. Retry to check the connection."
          : "Could not load HomeBox destinations. Retry to load them.";
        elements.retry.hidden = false;
      } else {
        elements.status.textContent = `Connected to HomeBox ${version}`.trimEnd();
        elements.retry.hidden = true;
      }
    });
    return connectionCheck;
  }

  elements.retry.addEventListener("click", connect);
  win.addEventListener("offline", showOffline);
  win.addEventListener("online", connect);
  const ready = connect();

  return {
    ready,
    state,
    selectDestination,
    selectScannedContainer,
    lookup,
    lookupCover,
    importMatch,
    startIdentifierlessBook
  };
}
