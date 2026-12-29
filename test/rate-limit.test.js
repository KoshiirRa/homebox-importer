import assert from "node:assert/strict";
import test from "node:test";
import {
  createRateLimiter,
  DEFAULT_COVER_RATE_LIMIT_MAX,
  DEFAULT_LOOKUP_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  rateLimitConfig
} from "../src/rate-limit.js";

function createFakeResponse() {
  const headers = new Map();
  let statusCode = 200;
  let body = null;
  return {
    headers,
    get statusCode() { return statusCode; },
    get body() { return body; },
    set(nameOrObject, value) {
      if (typeof nameOrObject === "string") {
        headers.set(nameOrObject.toLowerCase(), value);
      } else {
        for (const [key, val] of Object.entries(nameOrObject)) {
          headers.set(key.toLowerCase(), val);
        }
      }
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    }
  };
}

test("rateLimitConfig parses positive integers and falls back safely on invalid values", () => {
  assert.deepEqual(rateLimitConfig({}), {
    lookup: { windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS, max: DEFAULT_LOOKUP_RATE_LIMIT_MAX },
    cover: { windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS, max: DEFAULT_COVER_RATE_LIMIT_MAX }
  });

  assert.deepEqual(rateLimitConfig({
    RATE_LIMIT_WINDOW_MS: "30000",
    RATE_LIMIT_LOOKUP_MAX: "25",
    RATE_LIMIT_COVER_MAX: "4"
  }), {
    lookup: { windowMs: 30_000, max: 25 },
    cover: { windowMs: 30_000, max: 4 }
  });

  assert.deepEqual(rateLimitConfig({
    RATE_LIMIT_WINDOW_MS: "0",
    RATE_LIMIT_LOOKUP_MAX: "-5",
    RATE_LIMIT_COVER_MAX: "abc"
  }), {
    lookup: { windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS, max: DEFAULT_LOOKUP_RATE_LIMIT_MAX },
    cover: { windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS, max: DEFAULT_COVER_RATE_LIMIT_MAX }
  });
});

test("createRateLimiter enforces per-client windows, resets after expiry, and bounds stored keys", () => {
  let currentTime = 1_000_000;
  const limiter = createRateLimiter({
    windowMs: 10_000,
    max: 2,
    message: "Slow down",
    now: () => currentTime,
    maxEntries: 2
  });

  const hit = ip => {
    let passed = false;
    const response = createFakeResponse();
    limiter({ ip }, response, () => { passed = true; });
    return { passed, response };
  };

  const first = hit("127.0.0.1");
  assert.equal(first.passed, true);
  assert.equal(first.response.headers.get("x-ratelimit-limit"), "2");
  assert.equal(first.response.headers.get("x-ratelimit-remaining"), "1");
  assert.equal(first.response.headers.get("x-ratelimit-reset"), "1010");

  const second = hit("127.0.0.1");
  assert.equal(second.passed, true);
  assert.equal(second.response.headers.get("x-ratelimit-remaining"), "0");

  currentTime += 3_000;
  const third = hit("127.0.0.1");
  assert.equal(third.passed, false);
  assert.equal(third.response.statusCode, 429);
  assert.equal(third.response.headers.get("retry-after"), "7");
  assert.deepEqual(third.response.body, {
    error: "Slow down",
    code: "rate_limited",
    retryAfterSeconds: 7
  });

  // Separate client gets its own bucket.
  const otherClient = hit("127.0.0.2");
  assert.equal(otherClient.passed, true);
  assert.equal(otherClient.response.headers.get("x-ratelimit-remaining"), "1");

  // Adding a third client while at maxEntries evicts the oldest entry without failing.
  const thirdClient = hit("127.0.0.3");
  assert.equal(thirdClient.passed, true);

  // Advancing past the window resets the counter.
  currentTime += 10_000;
  const afterReset = hit("127.0.0.2");
  assert.equal(afterReset.passed, true);
  assert.equal(afterReset.response.headers.get("x-ratelimit-remaining"), "1");
});
