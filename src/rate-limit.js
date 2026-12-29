export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_LOOKUP_RATE_LIMIT_MAX = 60;
export const DEFAULT_COVER_RATE_LIMIT_MAX = 10;

function parsePositiveInteger(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function rateLimitConfig(env = process.env) {
  const windowMs = parsePositiveInteger(env.RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS);
  return {
    lookup: {
      windowMs,
      max: parsePositiveInteger(env.RATE_LIMIT_LOOKUP_MAX, DEFAULT_LOOKUP_RATE_LIMIT_MAX)
    },
    cover: {
      windowMs,
      max: parsePositiveInteger(env.RATE_LIMIT_COVER_MAX, DEFAULT_COVER_RATE_LIMIT_MAX)
    }
  };
}

function defaultKeyGenerator(request) {
  return request.ip || request.socket?.remoteAddress || "unknown";
}

export function createRateLimiter({
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
  max = DEFAULT_LOOKUP_RATE_LIMIT_MAX,
  message = "Too many requests. Try again shortly.",
  now = Date.now,
  keyGenerator = defaultKeyGenerator,
  maxEntries = 1000
} = {}) {
  const safeWindowMs = parsePositiveInteger(windowMs, DEFAULT_RATE_LIMIT_WINDOW_MS);
  const safeMax = parsePositiveInteger(max, DEFAULT_LOOKUP_RATE_LIMIT_MAX);
  const safeMaxEntries = parsePositiveInteger(maxEntries, 1000);
  const entries = new Map();

  function prune(currentTime) {
    for (const [key, entry] of entries) {
      if (entry.resetAt <= currentTime) entries.delete(key);
    }
    while (entries.size >= safeMaxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  return function rateLimitMiddleware(request, response, next) {
    const currentTime = now();
    const key = String(keyGenerator(request) || "unknown");
    let entry = entries.get(key);

    if (!entry || entry.resetAt <= currentTime) {
      if (entries.size >= safeMaxEntries) prune(currentTime);
      entry = { count: 1, resetAt: currentTime + safeWindowMs };
      entries.set(key, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, safeMax - entry.count);
    const resetEpochSeconds = Math.ceil(entry.resetAt / 1000);
    response.set({
      "X-RateLimit-Limit": String(safeMax),
      "X-RateLimit-Remaining": String(remaining),
      "X-RateLimit-Reset": String(resetEpochSeconds)
    });

    if (entry.count > safeMax) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000));
      response.set("Retry-After", String(retryAfterSeconds));
      response.status(429).json({
        error: message,
        code: "rate_limited",
        retryAfterSeconds
      });
      return;
    }

    next();
  };
}
