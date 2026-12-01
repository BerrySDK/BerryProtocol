import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BerryEventBus, type BerryEventMap } from "@berrysdk/events";
import { proto } from "@berrysdk/transport";
import pino from "pino";
import { BerrySocket, type SocketOptions } from "../src/index.js";

const ME = "5511900000000@s.whatsapp.net";
const PEER = "5511987654321@s.whatsapp.net";

class FakeTransport {
  readonly ev = new EventEmitter();
  user = { id: "5511900000000:7@s.whatsapp.net" };
  readonly authState = { creds: { registered: true } };
  readonly rejected: Array<[string, string]> = [];
  readonly read: unknown[] = [];
  readonly sent: Array<[string, Record<string, unknown>]> = [];
  async end() {}
  async rejectCall(id: string, from: string) {
    this.rejected.push([id, from]);
  }
  async readMessages(keys: unknown[]) {
    this.read.push(...keys);
  }
  async sendMessage(jid: string, content: Record<string, unknown>) {
    this.sent.push([jid, content]);
    // Mimic the transport: polls get a random messageSecret.
    const message = content.poll
      ? {
          messageContextInfo: { messageSecret: randomBytes(32) },
          pollCreationMessageV3: {
            name: (content.poll as { name: string }).name,
            options: (content.poll as { values: string[] }).values.map((optionName) => ({ optionName })),
            selectableOptionsCount: 1,
          },
        }
      : { conversation: String(content.text ?? "") };
    return { key: { id: `SENT${this.sent.length}`, remoteJid: jid, fromMe: true }, message };
  }
}

const connect = async (overrides: Partial<SocketOptions> = {}) => {
  const bus = new BerryEventBus();
  const events: Partial<Record<keyof BerryEventMap, unknown[]>> = {};
  const record = <K extends keyof BerryEventMap>(name: K) =>
    bus.on(name, (payload) => (events[name] ??= []).push(payload));
  (
    ["message.received", "message.edited", "message.deleted", "poll.vote", "call.received", "group.participants", "group.update"] as const
  ).forEach(record);

  let transport!: FakeTransport;
  const socket = new BerrySocket(
    {
      sessionId: "s",
      logger: pino({ level: "silent" }),
      authFolder: mkdtempSync(join(tmpdir(), "berry-ev-")),
      version: [2, 3000, 1],
      makeSocket: (() => {
        transport = new FakeTransport();
        queueMicrotask(() => transport.ev.emit("connection.update", { connection: "open" }));
        return transport;
      }) as unknown as SocketOptions["makeSocket"],
      ...overrides,
    },
    bus,
  );
  await socket.connect();
  const upsert = (message: unknown) =>
    transport.ev.emit("messages.upsert", { type: "notify", messages: [message] });
  return { socket, transport, events, upsert };
};

/** Encrypts a poll vote exactly like a WhatsApp client does. */
const encryptVote = (options: { pollEncKey: Uint8Array; pollMsgId: string; creator: string; voter: string; selected: string[] }) => {
  const sign = Buffer.concat([
    Buffer.from(options.pollMsgId),
    Buffer.from(options.creator),
    Buffer.from(options.voter),
    Buffer.from("Poll Vote"),
    new Uint8Array([1]),
  ]);
  const key0 = createHmac("sha256", new Uint8Array(32)).update(options.pollEncKey).digest();
  const key = createHmac("sha256", key0).update(sign).digest();
  const iv = randomBytes(12);
  const plaintext = proto.Message.PollVoteMessage.encode({
    selectedOptions: options.selected.map((name) => createHash("sha256").update(name).digest()),
  }).finish();
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${options.pollMsgId}\u0000${options.voter}`));
  const encPayload = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { encPayload, encIv: iv };
};

describe("socket events", () => {
  it("emits message.received with sender metadata and auto-reads when enabled", async () => {
    const { transport, events, upsert } = await connect({ autoReadMessages: true });
    upsert({
      key: { id: "M1", remoteJid: PEER, fromMe: false },
      pushName: "Felipe",
      messageTimestamp: 1_700_000_000,
      message: { conversation: "oi" },
    });

    const [received] = events["message.received"] as Array<BerryEventMap["message.received"]>;
    assert.equal(received.pushName, "Felipe");
    assert.equal(received.isGroup, false);
    assert.equal(transport.read.length, 1);
  });

  it("emits message.edited and message.deleted instead of message.received", async () => {
    const { events, upsert } = await connect();
    upsert({
      key: { id: "P1", remoteJid: PEER, fromMe: false },
      message: {
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
          key: { id: "ORIG", remoteJid: PEER },
          editedMessage: { conversation: "texto novo" },
        },
      },
    });
    upsert({
      key: { id: "P2", remoteJid: PEER, fromMe: false },
      message: {
        protocolMessage: { type: proto.Message.ProtocolMessage.Type.REVOKE, key: { id: "GONE", remoteJid: PEER } },
      },
    });

    assert.equal((events["message.edited"]?.[0] as { text: string }).text, "texto novo");
    assert.equal((events["message.deleted"]?.[0] as { messageId: string }).messageId, "GONE");
    assert.equal(events["message.received"], undefined);
  });

  it("rejects calls when rejectCalls is on", async () => {
    const { transport, events } = await connect({ rejectCalls: true });
    transport.ev.emit("call", [
      { id: "C1", from: PEER, chatId: PEER, status: "offer", isVideo: true, date: new Date(), offline: false },
    ]);
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(transport.rejected, [["C1", PEER]]);
    const call = events["call.received"]?.[0] as BerryEventMap["call.received"];
    assert.equal(call.autoRejected, true);
    assert.equal(call.isVideo, true);
  });

  it("does not reject calls by default", async () => {
    const { transport, events } = await connect();
    transport.ev.emit("call", [{ id: "C2", from: PEER, chatId: PEER, status: "offer", date: new Date(), offline: false }]);
    assert.equal(transport.rejected.length, 0);
    assert.equal(events["call.received"]?.length, 1);
  });

  it("emits group participant and group setting updates", async () => {
    const { transport, events } = await connect();
    transport.ev.emit("group-participants.update", {
      id: "123@g.us",
      author: PEER,
      action: "add",
      participants: [{ id: "5511888888888@s.whatsapp.net" }],
    });
    transport.ev.emit("groups.update", [{ id: "123@g.us", subject: "Novo nome", announce: true }]);

    assert.deepEqual(events["group.participants"]?.[0], {
      groupId: "123@g.us",
      author: PEER,
      action: "add",
      participants: ["5511888888888@s.whatsapp.net"],
    });
    assert.equal((events["group.update"]?.[0] as { subject: string }).subject, "Novo nome");
  });

  it("decrypts poll votes for polls this session sent", async () => {
    const { socket, transport, events, upsert } = await connect();
    const sent = await socket.sendTransportMessage(PEER, {
      poll: { name: "Cor?", values: ["Azul", "Verde", "Roxo"], selectableCount: 1 },
    } as never);
    const pollEncKey = sent.message!.messageContextInfo!.messageSecret!;
    assert.equal(transport.sent.length, 1);

    const vote = encryptVote({ pollEncKey, pollMsgId: sent.key.id!, creator: ME, voter: PEER, selected: ["Roxo"] });
    upsert({
      key: { id: "V1", remoteJid: PEER, fromMe: false },
      message: {
        pollUpdateMessage: {
          pollCreationMessageKey: { id: sent.key.id, remoteJid: PEER, fromMe: true },
          vote,
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const [pollVote] = events["poll.vote"] as Array<BerryEventMap["poll.vote"]>;
    assert.deepEqual(pollVote.selectedOptions, ["Roxo"]);
    assert.equal(pollVote.voter, PEER);
    assert.equal(events["message.received"], undefined);
  });
});
