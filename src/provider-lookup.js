import { OperationalError, providerAttempt } from "./operational-errors.js";

export class ProviderUnavailable extends Error {}

export function providerObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Expected a provider response object");
  }
  return value;
}

export async function attemptProvider(provider, request, map, { notFound = false, emptyOutcome = "no_match" } = {}) {
  const result = (outcome, value = null) => ({ attempt: providerAttempt(provider, outcome), value });
  let response;
  try {
    response = await request();
  } catch {
    return result("unavailable");
  }
  if (!response?.ok) {
    return result(notFound && response?.status === 404 ? emptyOutcome : "unavailable");
  }

  try {
    const value = await map(providerObject(await response.json()));
    const empty = value == null || (Array.isArray(value) && value.length === 0);
    return result(empty ? emptyOutcome : "matched", value);
  } catch (error) {
    return result(error instanceof ProviderUnavailable ? "unavailable" : "invalid_response");
  }
}

export function allProvidersFailed(attempts) {
  return attempts.length > 0 && attempts.every(({ outcome }) => outcome === "unavailable" || outcome === "invalid_response");
}

export function metadataLookupError(attempts, noMatchMessage) {
  return allProvidersFailed(attempts)
    ? new OperationalError("provider_unavailable", "Metadata providers are temporarily unavailable", { status: 502, attempts })
    : new OperationalError("provider_no_match", noMatchMessage, { status: 404, attempts });
}
