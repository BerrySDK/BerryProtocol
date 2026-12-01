import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BerryEventBus } from "@berrysdk/events";
import pino from "pino";
import { BerrySocket, createEncodedMessageStore, type SocketOptions } from "../src/index.js";

const silentLogger = pino({ level: "silent" });

type Relayed = { jid: string; message: unknown; options: { messageId: string; additionalNodes?: unknown[] } };

/** Injects a fake transport socket so send paths can be exercised offline. */
const withFakeTransport = (socket: BerrySocket) => {
  const relayed: Relayed[] = [];
  const fake = {
    user: { id: "5511900000000:1@s.whatsapp.net" },
    waUploadToServer: async () => ({ mediaUrl: "https://mmg.whatsapp.net/x", directPath: "/v/t62/x" }),
    relayMessage: async (jid: string, message: unknown, options: Relayed["options"]) => {
      relayed.push({ jid, message, options });
      return options.messageId;
    },
  };
  (socket as unknown as { sock: unknown }).sock = fake;
  return relayed;
};

const getSentMessage = (socket: BerrySocket, id: string) =>
  (socket as unknown as { getSentMessage(id: string): Promise<unknown> }).getSentMessage(id);

describe("BerrySocket retry cache", () => {
  it("remembers list messages so retry receipts can be answered", async () => {
    const socket = new BerrySocket({ sessionId: "test", logger: silentLogger }, new BerryEventBus());
    const relayed = withFakeTransport(socket);

    const sent = await socket.sendListMessage("5511999999999@s.whatsapp.net", {
      text: "Escolha",
      buttonText: "Abrir",
      sections: [{ title: "S", rows: [{ id: "a", title: "A" }] }],
    });

    assert.equal(relayed.length, 1);
    assert.ok(relayed[0].options.additionalNodes?.length, "list must carry native flow biz node");
    assert.deepEqual(await getSentMessage(socket, sent.key.id!), sent.message);
  });

  it("remembers reply buttons and legacy buttons", async () => {
    const socket = new BerrySocket({ sessionId: "test", logger: silentLogger }, new BerryEventBus());
    withFakeTransport(socket);
    const payload = { text: "Oi", buttons: [{ id: "1", title: "Um" }] };

    const native = await socket.sendReplyButtonsMessage("5511999999999@s.whatsapp.net", payload);
    const legacy = await socket.sendLegacyButtonsMessage("5511999999999@s.whatsapp.net", payload);

    assert.ok(await getSentMessage(socket, native.key.id!));
    assert.ok(await getSentMessage(socket, legacy.key.id!));
  });

  it("relays legacy buttons with the biz node current clients require", async () => {
    const socket = new BerrySocket({ sessionId: "test", logger: silentLogger }, new BerryEventBus());
    const relayed = withFakeTransport(socket);
    await socket.sendLegacyButtonsMessage("5511999999999@s.whatsapp.net", { text: "Oi", buttons: [{ id: "1", title: "Um" }] });
    assert.equal((relayed[0].options.additionalNodes?.[0] as { tag: string }).tag, "biz");
  });

  it("gives copy-button messages an image header (WhatsApp hides them otherwise)", async () => {
    type Interactive = { interactiveMessage?: { header?: { imageMessage?: unknown; hasMediaAttachment?: boolean; title?: string } } };
    const send = async (options: Partial<SocketOptions>, buttons: Parameters<BerrySocket["sendReplyButtonsMessage"]>[1]) => {
      const socket = new BerrySocket({ sessionId: "test", logger: silentLogger, ...options }, new BerryEventBus());
      const relayed = withFakeTransport(socket);
      await socket.sendReplyButtonsMessage("5511999999999@s.whatsapp.net", buttons);
      return (relayed[0].message as Interactive).interactiveMessage?.header;
    };
    const copy = { id: "c", title: "Copiar", kind: "copy_code" as const, code: "482913" };

    const withCopy = await send({}, { text: "Código\nSeu código", buttons: [copy] });
    assert.ok(withCopy?.imageMessage, "default banner added");
    assert.equal(withCopy?.hasMediaAttachment, true);
    assert.equal(withCopy?.title, "Código");

    const disabled = await send({ copyButtonHeaderImage: false }, { text: "x", buttons: [copy] });
    assert.equal(disabled?.imageMessage, undefined);

    const replyOnly = await send({}, { text: "x", buttons: [{ id: "r", title: "R" }] });
    assert.ok(!replyOnly?.imageMessage, "no image for buttons without copy");
  });

  it("knows which messages it sent (used for reaction authorship)", async () => {
    const socket = new BerrySocket({ sessionId: "test", logger: silentLogger }, new BerryEventBus());
    withFakeTransport(socket);
    const sent = await socket.sendReplyButtonsMessage("5511999999999@s.whatsapp.net", { text: "Oi", buttons: [{ id: "1", title: "Um" }] });
    assert.equal(await socket.isOwnMessage(sent.key.id!), true);
    assert.equal(await socket.isOwnMessage("SOMEONE_ELSES"), false);
  });

  it("falls back to the persistent message store", async () => {
    const backend = new Map<string, Uint8Array>();
    const messageStore = createEncodedMessageStore({
      save: (id, payload) => void backend.set(id, payload),
      load: (id) => backend.get(id),
    });

    const first = new BerrySocket({ sessionId: "test", logger: silentLogger, messageStore }, new BerryEventBus());
    withFakeTransport(first);
    const sent = await first.sendListMessage("5511999999999@s.whatsapp.net", {
      text: "Escolha",
      buttonText: "Abrir",
      sections: [{ title: "S", rows: [{ id: "a", title: "A" }] }],
    });
    await new Promise((resolve) => setImmediate(resolve));

    // A brand new socket (e.g. after a restart) has an empty memory cache.
    const second = new BerrySocket({ sessionId: "test", logger: silentLogger, messageStore }, new BerryEventBus());
    const restored = (await getSentMessage(second, sent.key.id!)) as { viewOnceMessage?: unknown } | undefined;
    assert.ok(restored?.viewOnceMessage, "message restored from store");
  });

  it("rejects unsafe session ids", async () => {
    const socket = new BerrySocket(
      { sessionId: "../escape", logger: silentLogger, authFolder: "/tmp/berry-test-auth" },
      new BerryEventBus(),
    );
    await assert.rejects(socket.connect(), /Invalid sessionId/);
  });
});

describe("BerrySocket reconnect budget", () => {
  it("emits connection.failed when attempts are exhausted", async () => {
    const bus = new BerryEventBus();
    const events: unknown[] = [];
    bus.on("connection.failed", (payload) => events.push(payload));
    const socket = new BerrySocket(
      { sessionId: "test", logger: silentLogger, reconnectMaxAttempts: 0 },
      bus,
    );

    const wait = (socket as unknown as { waitBeforeReconnect(reason: string): Promise<void> })
      .waitBeforeReconnect("connection_closed");

    await assert.rejects(wait, /Unable to reconnect/);
    assert.deepEqual(events, [{ sessionId: "test", attempts: 0, reason: "connection_closed" }]);
  });

  it("disconnect before connecting is a no-op", async () => {
    const socket = new BerrySocket({ sessionId: "test", logger: silentLogger }, new BerryEventBus());
    await socket.disconnect();
    assert.equal(socket.isConnected(), false);
  });
});
