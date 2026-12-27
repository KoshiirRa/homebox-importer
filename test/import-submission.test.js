import test from "node:test";
import assert from "node:assert/strict";
import { createImportSubmissionGuard, parseStrictQuantityInput, partialImportMessage } from "../src/import-submission.js";

test("parses positive whole-number quantities strictly without silent coercion", () => {
  assert.deepEqual(parseStrictQuantityInput("1"), { ok: true, value: 1 });
  assert.deepEqual(parseStrictQuantityInput(" 42 "), { ok: true, value: 42 });
  assert.deepEqual(parseStrictQuantityInput(5), { ok: true, value: 5 });

  for (const invalid of ["", "   ", "0", "-1", "1.5", "3abc", "abc", "1e2", "100001", null, undefined]) {
    const result = parseStrictQuantityInput(invalid);
    assert.equal(result.ok, false, `Expected ${JSON.stringify(invalid)} to be rejected`);
    assert.ok(result.error);
  }
});

test("prevents simultaneous and double-tap import submissions while locking and unlocking", async () => {
  const guard = createImportSubmissionGuard();
  let calls = 0;
  let locks = 0;
  let unlocks = 0;
  let release;
  const deferred = () => new Promise(resolve => { release = resolve; });

  const first = guard.run(async () => {
    calls += 1;
    await deferred();
    return { id: "entity-1" };
  }, {
    onLock: () => { locks += 1; },
    onUnlock: () => { unlocks += 1; }
  });

  assert.equal(guard.isInFlight(), true);
  assert.equal(locks, 1);
  assert.equal(unlocks, 0);

  // Simulate immediate double-tap while the first request is in flight.
  const second = await guard.run(async () => {
    calls += 1;
    return { id: "entity-2" };
  }, {
    onLock: () => { locks += 1; },
    onUnlock: () => { unlocks += 1; }
  });

  assert.deepEqual(second, { skipped: true });
  assert.equal(calls, 1);
  assert.equal(locks, 1);

  release();
  const firstResult = await first;
  assert.deepEqual(firstResult, { skipped: false, result: { id: "entity-1" } });
  assert.equal(guard.isInFlight(), false);
  assert.equal(unlocks, 1);

  // Subsequent submission after completion is allowed, and errors still release the lock.
  await assert.rejects(() => guard.run(async () => {
    calls += 1;
    throw new Error("boom");
  }, {
    onLock: () => { locks += 1; },
    onUnlock: () => { unlocks += 1; }
  }), /boom/);
  assert.equal(calls, 2);
  assert.equal(guard.isInFlight(), false);
  assert.equal(unlocks, 2);
});

test("formats partial-import messages with entity ID and recovery guidance", () => {
  const withAsset = partialImportMessage({
    entityId: "33333333-3333-4333-8333-333333333333",
    assetId: "BOOK-42",
    entity: { name: "Dune" }
  });
  assert.match(withAsset, /Dune/);
  assert.match(withAsset, /33333333-3333-4333-8333-333333333333/);
  assert.match(withAsset, /BOOK-42/);
  assert.match(withAsset, /Do not add it again/);
});
