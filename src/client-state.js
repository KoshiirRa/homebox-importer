import { normalizeBarcode, parseRetailBarcode } from "./barcode.js";
import { coverFallbackIdentifier, createCoverContext } from "./cover-status.js";
import { validatedIsbn } from "./isbn.js";

export function destinationFromQr(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return "";
    return url.searchParams.get("destination")?.trim() || "";
  } catch {
    return "";
  }
}

export function createRequestCoordinator() {
  let currentId = 0;
  let activeController = null;

  return {
    start() {
      activeController?.abort();
      currentId += 1;
      activeController = new AbortController();
      return { id: currentId, signal: activeController.signal };
    },
    cancel() {
      activeController?.abort();
      activeController = null;
      currentId += 1;
      return currentId;
    },
    isCurrent(id) {
      return id === currentId;
    }
  };
}

export function buildManualDraftItem(identifier, { isBook = false, draft = null, provenance = "manual_after_no_match" } = {}) {
  if (isBook) {
    const normalizedBookIdentifier = validatedIsbn(identifier);
    return {
      provider: "Manual entry",
      providerId: normalizedBookIdentifier,
      mediaType: "Book",
      isbn: normalizedBookIdentifier,
      lookupIdentifier: normalizedBookIdentifier,
      title: draft?.title ?? "",
      subtitle: draft?.subtitle ?? "",
      authors: Array.isArray(draft?.authors) ? [...draft.authors] : [],
      publisher: draft?.publisher ?? "",
      publishedDate: draft?.publishedDate ?? "",
      edition: draft?.edition ?? "",
      format: draft?.format ?? "",
      alternateIdentifierType: "",
      alternateIdentifier: "",
      description: "",
      coverUrl: "",
      quantity: 1,
      provenance
    };
  }
  return {
    provider: "Manual entry",
    providerId: String(identifier ?? ""),
    barcode: parseRetailBarcode(identifier) || normalizeBarcode(identifier),
    title: "",
    mediaType: "Item",
    creators: [],
    manufacturer: "",
    modelNumber: "",
    releaseDate: "",
    description: "",
    imageUrl: "",
    quantity: 1,
    provenance
  };
}

export function createClientState() {
  let destinationId = "";
  let draftId = 0;
  let matches = [];
  let coverContext = createCoverContext();
  let manualProvenance = "manual_after_no_match";

  return {
    getDestinationId() {
      return destinationId;
    },
    setDestinationId(id) {
      destinationId = String(id ?? "").trim();
      return destinationId;
    },
    getDraftId() {
      return draftId;
    },
    getMatches() {
      return matches;
    },
    getCoverContext() {
      return coverContext;
    },
    getManualProvenance() {
      return manualProvenance;
    },
    beginLookup(rawBarcode) {
      draftId += 1;
      matches = [];
      const scannedBarcode = String(rawBarcode ?? "");
      coverContext = createCoverContext({ isbn: scannedBarcode, identifierless: false });
      manualProvenance = "manual_after_no_match";
      return { draftId, scannedBarcode, coverContext };
    },
    beginCoverFallbackFromCandidate(item, rawBarcode) {
      draftId += 1;
      matches = [];
      coverContext = createCoverContext({
        isbn: coverFallbackIdentifier(item, rawBarcode),
        identifierless: false
      });
      manualProvenance = "manual_after_rejected_candidate";
      return { draftId, coverContext, manualProvenance };
    },
    beginIdentifierlessBook() {
      draftId += 1;
      matches = [];
      coverContext = createCoverContext({ isbn: "", identifierless: true });
      manualProvenance = "manual_without_identifier";
      return { draftId, coverContext, manualProvenance };
    },
    snapshotCoverRequest() {
      return { draftId, coverContext };
    },
    replaceMatches(nextMatches) {
      draftId += 1;
      matches = [...nextMatches];
      return draftId;
    },
    appendMatch(item) {
      matches.push(item);
      return matches.length - 1;
    },
    snapshotImport(index) {
      const item = matches[index];
      return {
        draftId,
        destinationId,
        item: item ? {
          ...item,
          ...(Array.isArray(item.authors) ? { authors: [...item.authors] } : {}),
          ...(Array.isArray(item.creators) ? { creators: [...item.creators] } : {})
        } : null
      };
    },
    shouldResetAfterImport(submittedDraftId) {
      return draftId === submittedDraftId;
    },
    resetWorkflow() {
      draftId += 1;
      matches = [];
      coverContext = createCoverContext();
      manualProvenance = "manual_after_no_match";
      return draftId;
    }
  };
}
