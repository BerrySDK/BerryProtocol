import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SQLiteStore } from "../src/index.js";

const message = (id: string, remoteJid: string, text: string, timestamp: string, extra: Record<string, unknown> = {}) =>
  ({ id, to: remoteJid, remoteJid, chatId: remoteJid, from: remoteJid, timestamp, ack: "sent", type: "text", text, ...extra }) as never;

describe("SQLiteStore search", () => {
  const store = new SQLiteStore(":memory:");
  store.upsertContacts("s", [
    { id: "5511111111111@s.whatsapp.net", name: "Maria Silva" },
    { id: "5522222222222@s.whatsapp.net", pushName: "João" },
  ]);
  store.upsertContacts("other", [{ id: "x@s.whatsapp.net", name: "Maria de outra sessão" }]);
  store.upsertChats("s", [
    { id: "123@g.us", name: "Família", lastMessageAt: "2026-01-02T00:00:00.000Z" },
    { id: "5511111111111@s.whatsapp.net", name: "Maria", lastMessageAt: "2026-01-03T00:00:00.000Z" },
  ]);
  store.upsertMessages("s", [
    message("1", "5511111111111@s.whatsapp.net", "Pedido CONFIRMADO", "2026-01-01T10:00:00.000Z"),
    message("2", "5511111111111@s.whatsapp.net", "obrigado", "2026-01-01T11:00:00.000Z"),
    message("3", "123@g.us", "pedido novo no grupo", "2026-01-01T12:00:00.000Z"),
    message("4", "status@broadcast", "meu status sobre pedido", "2026-01-01T13:00:00.000Z"),
    message("5", "123@g.us", "", "2026-01-01T14:00:00.000Z", { type: "image", media: { caption: "foto do pedido" } }),
  ]);

  it("finds contacts case-insensitively and per session", () => {
    assert.deepEqual(store.searchContacts("s", { query: "maria" }).map((c) => c.id), ["5511111111111@s.whatsapp.net"]);
    assert.equal(store.searchContacts("s", { query: "JOÃO" }).length, 1);
    assert.equal(store.searchContacts("s", { query: "joao" }).length, 1);
    assert.equal(store.searchContacts("s").length, 2);
  });

  it("finds chats, newest first", () => {
    assert.deepEqual(store.searchChats("s").map((c) => c.id), ["5511111111111@s.whatsapp.net", "123@g.us"]);
    assert.equal(store.searchChats("s", { query: "fam" })[0].id, "123@g.us");
  });

  it("searches message text and captions, excluding statuses by default", () => {
    const results = store.searchMessages("s", { query: "pedido", excludeStatus: true });
    assert.deepEqual(results.map((m) => m.id), ["5", "3", "1"]);
  });

  it("filters by chat and lists statuses", () => {
    assert.deepEqual(store.searchMessages("s", { remoteJid: "123@g.us" }).map((m) => m.id), ["5", "3"]);
    assert.deepEqual(store.searchMessages("s", { remoteJid: "status@broadcast" }).map((m) => m.id), ["4"]);
  });

  it("clamps limits", () => {
    assert.equal(store.searchMessages("s", { limit: 1 }).length, 1);
    assert.equal(store.searchMessages("s", { limit: 0 }).length, 1);
  });

  it("persists and prunes outgoing messages", () => {
    store.saveOutgoingMessage("s", "OUT1", new Uint8Array([1, 2, 3]));
    assert.deepEqual([...store.getOutgoingMessage("s", "OUT1")!], [1, 2, 3]);
    assert.equal(store.pruneOutgoingMessages("s", -1), 1);
    assert.equal(store.getOutgoingMessage("s", "OUT1"), null);
  });
});
