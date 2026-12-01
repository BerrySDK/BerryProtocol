import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SendThrottle, type ThrottleClock } from "../src/throttle.js";

/** Deterministic clock: sleeping just advances time. */
const fakeClock = (random = 0) => {
  let now = 1_000_000;
  const sleeps: number[] = [];
  const clock: ThrottleClock = {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    random: () => random,
  };
  return { clock, sleeps, advance: (ms: number) => (now += ms), now: () => now };
};

describe("SendThrottle", () => {
  it("lets the first message through immediately", async () => {
    const { clock, sleeps } = fakeClock();
    const throttle = new SendThrottle({ jitterMs: 0 }, clock);
    await throttle.waitTurn("a");
    assert.deepEqual(sleeps, []);
  });

  it("enforces the minimum gap per chat but not across chats", async () => {
    const { clock, sleeps } = fakeClock();
    const throttle = new SendThrottle({ minIntervalPerChatMs: 1_000, jitterMs: 0 }, clock);
    await throttle.waitTurn("a");
    await throttle.waitTurn("b");
    assert.deepEqual(sleeps, []);
    await throttle.waitTurn("a");
    assert.deepEqual(sleeps, [1_000]);
  });

  it("enforces the per-minute budget", async () => {
    const { clock, now } = fakeClock();
    const throttle = new SendThrottle({ maxPerMinute: 3, minIntervalPerChatMs: 0, jitterMs: 0 }, clock);
    const start = now();
    for (const chat of ["a", "b", "c", "d"]) {
      await throttle.waitTurn(chat);
    }
    assert.equal(now() - start, 60_000);
    assert.equal(throttle.delayFor("e"), 0);
  });

  it("adds bounded jitter", async () => {
    const { clock, sleeps } = fakeClock(0.5);
    const throttle = new SendThrottle({ jitterMs: 400 }, clock);
    await throttle.waitTurn("a");
    assert.deepEqual(sleeps, [200]);
  });

  it("sizes typing time by text length within bounds", () => {
    const off = new SendThrottle({});
    assert.equal(off.typingDurationFor(100), 0);

    const on = new SendThrottle({ typingSimulation: { msPerChar: 10, minMs: 500, maxMs: 2_000 } });
    assert.equal(on.typingDurationFor(0), 0);
    assert.equal(on.typingDurationFor(10), 500);
    assert.equal(on.typingDurationFor(120), 1_200);
    assert.equal(on.typingDurationFor(10_000), 2_000);
  });
});
