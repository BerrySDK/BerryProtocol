import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BerryEventBus, type BerryEventMap } from "@berrysdk/events";
import pino from "pino";
import { BerrySocket, type SocketOptions } from "../src/index.js";

const silentLogger = pino({ level: "silent" });
const boom = (statusCode: number) => Object.assign(new Error(`status ${statusCode}`), { output: { statusCode } });

/** Minimal stand-in for the transport socket: just enough surface for the connect loop. */
class FakeTransport {
  readonly ev = new EventEmitter();
  user?: { id: string };
  ended = false;
  readonly authState = { creds: { registered: true } };

  open() {
    this.user = { id: "5511900000000:1@s.whatsapp.net" };
    this.ev.emit("connection.update", { connection: "open" });
  }

  close(statusCode: number) {
    this.ev.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: boom(statusCode), date: new Date() },
    });
  }

  async end() {
    this.ended = true;
  }
}

const setup = (overrides: Partial<SocketOptions> = {}) => {
  const sockets: FakeTransport[] = [];
  const created: Array<(sock: FakeTransport) => void> = [];
  const bus = new BerryEventBus();
  const events: Array<[keyof BerryEventMap, unknown]> = [];
  for (const name of [
    "connection.open",
    "connection.close",
    "connection.reconnecting",
    "connection.failed",
    "protocol.error",
  ] as const) {
    bus.on(name, (payload) => events.push([name, payload]));
  }

  const authFolder = mkdtempSync(join(tmpdir(), "berry-auth-"));
  const socket = new BerrySocket(
    {
      sessionId: "session",
      logger: silentLogger,
      authFolder,
      version: [2, 3000, 1],
      reconnectDelayMs: 1,
      reconnectMaxDelayMs: 5,
      makeSocket: (() => {
        const sock = new FakeTransport();
        sockets.push(sock);
        queueMicrotask(() => created.shift()?.(sock));
        return sock;
      }) as unknown as SocketOptions["makeSocket"],
      ...overrides,
    },
    bus,
  );

  /** Registers what the next created transport socket should do. */
  const next = (behaviour: (sock: FakeTransport) => void) => created.push(behaviour);
  const nextSocket = (count: number) =>
    new Promise<FakeTransport>((resolve) => {
      const check = () => (sockets.length >= count ? resolve(sockets[count - 1]) : setTimeout(check, 1));
      check();
    });
  const names = () => events.map(([name]) => name);

  return { socket, sockets, next, nextSocket, events, names, authFolder };
};

describe("BerrySocket connection lifecycle", () => {
  it("resolves connect() once the transport opens", async () => {
    const { socket, next, names } = setup();
    next((sock) => sock.open());

    await socket.connect();

    assert.equal(socket.isConnected(), true);
    assert.deepEqual(names(), ["connection.open"]);
  });

  it("restarts immediately on 515 (restart required) before opening", async () => {
    const { socket, sockets, next, events } = setup();
    next((sock) => sock.close(515));
    next((sock) => sock.open());

    await socket.connect();

    assert.equal(sockets.length, 2);
    const reconnecting = events.find(([name]) => name === "connection.reconnecting")?.[1] as { delayMs: number };
    assert.equal(reconnecting.delayMs, 0);
  });

  it("retries with backoff when the first attempt closes before opening", async () => {
    const { socket, sockets, next, events } = setup();
    next((sock) => sock.close(408));
    next((sock) => sock.open());

    await socket.connect();

    assert.equal(sockets.length, 2);
    const close = events.find(([name]) => name === "connection.close")?.[1] as BerryEventMap["connection.close"];
    assert.equal(close.willReconnect, true);
    assert.equal(close.statusCode, 408);
  });

  it("reconnects automatically after an established connection drops", async () => {
    const { socket, sockets, next, nextSocket, names } = setup();
    next((sock) => sock.open());
    await socket.connect();

    next((sock) => sock.open());
    sockets[0].close(428);
    await nextSocket(2);
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(socket.isConnected(), true);
    assert.deepEqual(names(), [
      "connection.open",
      "connection.close",
      "connection.reconnecting",
      "connection.open",
    ]);
    // Listeners of the dead socket were removed.
    assert.equal(sockets[0].ev.listenerCount("connection.update"), 0);
  });

  it("gives up after reconnectMaxAttempts and emits connection.failed", async () => {
    const { socket, next, events } = setup({ reconnectMaxAttempts: 2 });
    next((sock) => sock.close(500));
    next((sock) => sock.close(500));
    next((sock) => sock.close(500));

    await assert.rejects(socket.connect(), /Unable to reconnect/);
    const failed = events.find(([name]) => name === "connection.failed")?.[1];
    assert.deepEqual(failed, { sessionId: "session", attempts: 2, reason: "connection_closed" });
  });

  it("rejects and clears auth state when logged out", async () => {
    const { socket, next, authFolder } = setup();
    next((sock) => sock.close(401));

    await assert.rejects(socket.connect(), /logged out/);
    assert.equal(existsSync(join(authFolder, "session")), false);
  });

  it("keeps auth state on logout when clearAuthOnLogout is false", async () => {
    const { socket, next, authFolder } = setup({ clearAuthOnLogout: false });
    next((sock) => sock.close(401));

    await assert.rejects(socket.connect(), /logged out/);
    assert.equal(existsSync(join(authFolder, "session")), true);
  });

  it("disconnect() stops a pending connect without reconnecting", async () => {
    const { socket, sockets, nextSocket, names } = setup();
    const pending = socket.connect();
    await nextSocket(1);

    await socket.disconnect();
    await assert.rejects(pending, /closed before it opened/);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].ended, true);
    assert.ok(!names().includes("protocol.error"));
  });

  it("disconnect() after open emits a manual close and does not reconnect", async () => {
    const { socket, sockets, next, events } = setup();
    next((sock) => sock.open());
    await socket.connect();

    await socket.disconnect();
    sockets[0].close(500); // late close from the transport must be ignored
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(sockets.length, 1);
    const closes = events.filter(([name]) => name === "connection.close");
    assert.equal(closes.length, 1);
    assert.deepEqual(
      { reason: (closes[0][1] as { reason: string }).reason, willReconnect: (closes[0][1] as { willReconnect: boolean }).willReconnect },
      { reason: "manual", willReconnect: false },
    );
  });

  it("connect() while already connected is a no-op", async () => {
    const { socket, sockets, next } = setup();
    next((sock) => sock.open());
    await socket.connect();
    await socket.connect();
    assert.equal(sockets.length, 1);
  });
});
