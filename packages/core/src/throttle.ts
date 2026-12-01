/**
 * @module core/throttle
 * @description Outgoing message pacing to reduce the risk of WhatsApp flagging
 * the number for spam: a global per-minute budget, a minimum gap per chat and a
 * little random jitter so sends do not look machine-timed.
 * @license Apache-2.0
 */

export interface SendRateLimitOptions {
  /** Maximum messages per rolling minute, across all chats. Default: 40. */
  maxPerMinute?: number;
  /** Minimum gap between two messages to the same chat. Default: 800ms. */
  minIntervalPerChatMs?: number;
  /** Random extra delay added to each send, between 0 and this value. Default: 300ms. */
  jitterMs?: number;
  /**
   * Show "typing…" before text messages, for a time proportional to the text
   * length. Default: false.
   */
  typingSimulation?: boolean | TypingSimulationOptions;
}

export interface TypingSimulationOptions {
  /** Milliseconds of "typing" per character. Default: 35. */
  msPerChar?: number;
  /** Lower bound of the typing time. Default: 600ms. */
  minMs?: number;
  /** Upper bound of the typing time. Default: 4000ms. */
  maxMs?: number;
}

export interface ThrottleClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

const ONE_MINUTE_MS = 60_000;

const defaultClock: ThrottleClock = {
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
};

export class SendThrottle {
  private readonly maxPerMinute: number;
  private readonly minIntervalPerChatMs: number;
  private readonly jitterMs: number;
  private readonly typing?: Required<TypingSimulationOptions>;
  private readonly sentAt: number[] = [];
  private readonly lastSendByChat = new Map<string, number>();

  constructor(
    options: SendRateLimitOptions = {},
    private readonly clock: ThrottleClock = defaultClock,
  ) {
    this.maxPerMinute = Math.max(1, options.maxPerMinute ?? 40);
    this.minIntervalPerChatMs = Math.max(0, options.minIntervalPerChatMs ?? 800);
    this.jitterMs = Math.max(0, options.jitterMs ?? 300);

    if (options.typingSimulation) {
      const typing = options.typingSimulation === true ? {} : options.typingSimulation;
      this.typing = {
        msPerChar: typing.msPerChar ?? 35,
        minMs: typing.minMs ?? 600,
        maxMs: typing.maxMs ?? 4_000,
      };
    }
  }

  /** How long to wait before a message to `chat` may go out (0 = now). */
  delayFor(chat: string): number {
    const now = this.clock.now();
    this.prune(now);

    const budgetWait =
      this.sentAt.length >= this.maxPerMinute ? this.sentAt[0] + ONE_MINUTE_MS - now : 0;
    const last = this.lastSendByChat.get(chat);
    const chatWait = last === undefined ? 0 : last + this.minIntervalPerChatMs - now;
    return Math.max(0, budgetWait, chatWait);
  }

  /** Waits until a message to `chat` is allowed, then records it as sent. */
  async waitTurn(chat: string): Promise<void> {
    for (let delay = this.delayFor(chat); delay > 0; delay = this.delayFor(chat)) {
      await this.clock.sleep(delay);
    }

    if (this.jitterMs > 0) {
      const jitter = Math.floor(this.clock.random() * this.jitterMs);
      if (jitter > 0) {
        await this.clock.sleep(jitter);
      }
    }

    const now = this.clock.now();
    this.sentAt.push(now);
    this.lastSendByChat.set(chat, now);
  }

  /** Typing duration for a text of `length` characters, or 0 when disabled. */
  typingDurationFor(length: number): number {
    if (!this.typing || length <= 0) {
      return 0;
    }

    return Math.round(
      Math.min(this.typing.maxMs, Math.max(this.typing.minMs, length * this.typing.msPerChar)),
    );
  }

  private prune(now: number): void {
    while (this.sentAt.length && this.sentAt[0] <= now - ONE_MINUTE_MS) {
      this.sentAt.shift();
    }

    if (this.lastSendByChat.size > 1_000) {
      for (const [chat, at] of this.lastSendByChat) {
        if (at < now - this.minIntervalPerChatMs) {
          this.lastSendByChat.delete(chat);
        }
      }
    }
  }
}
