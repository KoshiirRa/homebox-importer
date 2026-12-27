const MAX_QUANTITY = 100000;

export function parseStrictQuantityInput(value) {
  const trimmed = String(value ?? "").trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return { ok: false, error: "Enter a whole number of 1 or more for quantity." };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_QUANTITY) {
    return { ok: false, error: `Enter a whole number between 1 and ${MAX_QUANTITY} for quantity.` };
  }
  return { ok: true, value: parsed };
}

export function createImportSubmissionGuard() {
  let inFlight = false;
  return {
    isInFlight() {
      return inFlight;
    },
    async run(action, { onLock, onUnlock } = {}) {
      if (inFlight) return { skipped: true };
      inFlight = true;
      onLock?.();
      try {
        const result = await action();
        return { skipped: false, result };
      } finally {
        inFlight = false;
        onUnlock?.();
      }
    }
  };
}

export function partialImportMessage(result = {}) {
  const name = result.entity?.name || result.name || "Item";
  const entityId = result.entityId || result.entity?.id || "";
  const assetId = result.assetId || result.entity?.assetId || "";
  const idSummary = [entityId ? `ID ${entityId}` : "", assetId ? `asset ${assetId}` : ""].filter(Boolean).join(", ");
  return idSummary
    ? `Created “${name}” in HomeBox (${idSummary}), but saving full details failed. Do not add it again—update the existing record in HomeBox.`
    : `Created “${name}” in HomeBox, but saving full details failed. Do not add it again—update the existing record in HomeBox.`;
}
