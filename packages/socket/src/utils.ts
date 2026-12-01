/**
 * @module socket/utils
 * @description Pure helpers used by the Berry socket layer: bounded caches,
 * reconnect backoff and disconnect-reason parsing. Kept free of transport
 * side effects so they can be unit tested in isolation.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
import { randomInt } from "node:crypto";

export interface BoundedCacheOptions {
  /** Maximum number of entries kept in memory. Oldest entries are evicted first. */
  maxEntries: number;
  /** Optional time-to-live in milliseconds. Expired entries are dropped on access. */
  ttlMs?: number;
  /** Clock override, used by tests. */
  now?: () => number;
}

/**
 * Small LRU cache with optional TTL. Used for outgoing messages (so WhatsApp
 * retry receipts can be answered) and for the message retry counter, both of
 * which used to be unbounded `Map`s that grew for the whole process lifetime.
 */
export class BoundedCache<V> {
  private readonly entries = new Map<string, { value: V; expiresAt?: number }>();
  private readonly maxEntries: number;
  private readonly ttlMs?: number;
  private readonly now: () => number;

  constructor(options: BoundedCacheOptions) {
    if (!Number.isFinite(options.maxEntries) || options.maxEntries < 1) {
      throw new Error("BoundedCache maxEntries must be a positive number.");
    }

    this.maxEntries = Math.floor(options.maxEntries);
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt !== undefined && entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }

    // Refresh recency.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, {
      value,
      expiresAt: this.ttlMs !== undefined ? this.now() + this.ttlMs : undefined,
    });

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface BackoffOptions {
  /** Delay of the first retry in milliseconds. */
  baseDelayMs: number;
  /** Upper bound for a single delay in milliseconds. */
  maxDelayMs: number;
  /** Fraction (0-1) of random jitter applied to the computed delay. */
  jitterRatio?: number;
  /** Random source override (returns a value in [0, 1)), used by tests. */
  random?: () => number;
}

/**
 * Exponential backoff with jitter: base * 2^(attempt-1), capped at maxDelayMs,
 * then randomised by +/- jitterRatio so many sessions do not reconnect in lockstep.
 */
export const computeReconnectDelay = (attempt: number, options: BackoffOptions): number => {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const base = Math.max(0, options.baseDelayMs);
  const cap = Math.max(base, options.maxDelayMs);
  const exponential = Math.min(cap, base * 2 ** Math.min(safeAttempt - 1, 30));
  const jitterRatio = Math.min(1, Math.max(0, options.jitterRatio ?? 0.2));
  const random = options.random ?? Math.random;
  const jitter = exponential * jitterRatio * (random() * 2 - 1);
  return Math.max(0, Math.round(Math.min(cap, exponential + jitter)));
};

/** Known WhatsApp/Baileys disconnect status codes we look for in error messages. */
const KNOWN_STATUS_CODES = /\b(401|403|408|411|428|440|500|503|515)\b/;

/**
 * Extracts a numeric status code from the various error shapes the transport
 * produces (Boom errors, stream error nodes, plain errors).
 */
export const getDisconnectStatusCode = (
  error: unknown,
  restartRequiredCode = 515,
): number | undefined => {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const candidate = error as {
    output?: { statusCode?: number };
    data?: { attrs?: { code?: string | number } };
    message?: string;
  };

  const directCode = candidate.output?.statusCode;
  if (typeof directCode === "number") {
    return directCode;
  }

  const streamCode = candidate.data?.attrs?.code;
  if (typeof streamCode === "number") {
    return streamCode;
  }

  if (typeof streamCode === "string" && /^\d+$/.test(streamCode)) {
    return Number(streamCode);
  }

  if (typeof candidate.message === "string") {
    if (candidate.message.toLowerCase().includes("restart required")) {
      return restartRequiredCode;
    }

    const match = candidate.message.match(KNOWN_STATUS_CODES);
    if (match) {
      return Number(match[1]);
    }
  }

  return undefined;
};

/** Cryptographically secure 8 digit pairing code. */
export const generateNumericPairingCode = (): string => randomInt(10_000_000, 100_000_000).toString();

/** Resolves after `ms` or as soon as `signal` aborts, whichever comes first. */
export const abortableDelay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }

    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });

    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
  });

/** Races a promise against a timeout and returns `fallback` if it takes too long or fails. */
export const withTimeoutFallback = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
};
