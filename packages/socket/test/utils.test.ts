import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  abortableDelay,
  BoundedCache,
  computeReconnectDelay,
  generateNumericPairingCode,
  getDisconnectStatusCode,
  withTimeoutFallback,
} from "../src/utils.js";

describe("BoundedCache", () => {
  it("evicts the least recently used entry when full", () => {
    const cache = new BoundedCache<number>({ maxEntries: 2 });
    cache.set("a", 1);
    cache.set("b", 2);
    assert.equal(cache.get("a"), 1); // "a" becomes most recent
    cache.set("c", 3);

    assert.equal(cache.get("b"), undefined);
    assert.equal(cache.get("a"), 1);
    assert.equal(cache.get("c"), 3);
    assert.equal(cache.size, 2);
  });

  it("expires entries after the ttl", () => {
    let now = 1_000;
    const cache = new BoundedCache<string>({ maxEntries: 10, ttlMs: 100, now: () => now });
    cache.set("id", "value");
    now += 99;
    assert.equal(cache.get("id"), "value");
    now += 200;
    assert.equal(cache.get("id"), undefined);
    assert.equal(cache.size, 0);
  });

  it("rejects invalid sizes", () => {
    assert.throws(() => new BoundedCache({ maxEntries: 0 }));
  });
});

describe("computeReconnectDelay", () => {
  const noJitter = { baseDelayMs: 1_000, maxDelayMs: 30_000, jitterRatio: 0 };

  it("grows exponentially and respects the cap", () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 20].map((attempt) => computeReconnectDelay(attempt, noJitter)),
      [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000],
    );
  });

  it("applies bounded jitter", () => {
    const low = computeReconnectDelay(3, { ...noJitter, jitterRatio: 0.5, random: () => 0 });
    const high = computeReconnectDelay(3, { ...noJitter, jitterRatio: 0.5, random: () => 0.999999 });
    assert.equal(low, 2_000);
    assert.ok(high > 4_000 && high <= 6_000);
  });
});

describe("getDisconnectStatusCode", () => {
  it("reads Boom style errors", () => {
    assert.equal(getDisconnectStatusCode({ output: { statusCode: 401 } }), 401);
  });

  it("reads stream error nodes", () => {
    assert.equal(getDisconnectStatusCode({ data: { attrs: { code: "515" } } }), 515);
  });

  it("parses messages", () => {
    assert.equal(getDisconnectStatusCode(new Error("Stream Errored (restart required)")), 515);
    assert.equal(getDisconnectStatusCode(new Error("Connection Failure 440")), 440);
    assert.equal(getDisconnectStatusCode(new Error("something else")), undefined);
    assert.equal(getDisconnectStatusCode(undefined), undefined);
  });
});

describe("misc helpers", () => {
  it("generates 8 digit pairing codes", () => {
    for (let index = 0; index < 50; index += 1) {
      assert.match(generateNumericPairingCode(), /^\d{8}$/);
    }
  });

  it("abortableDelay resolves early when aborted", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = abortableDelay(10_000, controller.signal);
    controller.abort();
    await pending;
    assert.ok(Date.now() - started < 1_000);
  });

  it("withTimeoutFallback returns the fallback on timeout or failure", async () => {
    assert.equal(await withTimeoutFallback(new Promise(() => undefined), 10, "fallback"), "fallback");
    assert.equal(await withTimeoutFallback(Promise.reject(new Error("x")), 1_000, "fallback"), "fallback");
    assert.equal(await withTimeoutFallback(Promise.resolve("value"), 1_000, "fallback"), "value");
  });
});
