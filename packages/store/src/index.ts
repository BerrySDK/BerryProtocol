/**
 * @module modulo
 * @description Enhanced message sending capabilities including albums, cards,
 * interactive buttons, and rich media support beyond standard WhatsApp messages.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
import Database from "better-sqlite3";
import {
  AuthStateSnapshot,
  ChatRecord,
  ContactRecord,
  GroupRecord,
  IncomingMessage,
  MessageAck,
} from "@berrysdk/events";

export interface SearchOptions {
  /** Free text, matched case-insensitively. Empty = everything. */
  query?: string;
  /** Max results (1-500). Default 50. */
  limit?: number;
}

const clampLimit = (limit?: number): number =>
  Math.min(500, Math.max(1, Math.floor(Number.isFinite(limit) ? Number(limit) : 50)));

export class SQLiteStore {
  readonly db: Database.Database;

  constructor(path = process.env.BERRY_SQLITE_PATH ?? "berrysdk.db") {
    this.db = new Database(path);
    // Unicode-aware, accent-insensitive normalisation for search ("JOÃO" ~ "joao").
    this.db.function("berry_norm", { deterministic: true }, (value: unknown) =>
      value === null || value === undefined
        ? ""
        : String(value).normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase(),
    );
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        session_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chats (
        id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (id, session_id)
      );

      CREATE TABLE IF NOT EXISTS contacts (
        id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (id, session_id)
      );

      CREATE TABLE IF NOT EXISTS groups (
        id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (id, session_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        remote_jid TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (id, session_id)
      );

      CREATE TABLE IF NOT EXISTS message_acks (
        message_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (message_id, session_id)
      );

      CREATE TABLE IF NOT EXISTS outgoing_messages (
        message_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (message_id, session_id)
      );

      CREATE INDEX IF NOT EXISTS outgoing_messages_created_at
        ON outgoing_messages(session_id, created_at);
    `);
  }

  /** Case-insensitive search over stored contacts (id, name, push name). */
  searchContacts(sessionId: string, options: SearchOptions = {}): ContactRecord[] {
    return this.searchJson<ContactRecord>(
      "contacts",
      sessionId,
      ["$.id", "$.name", "$.pushName", "$.shortName"],
      options,
      "json_extract(payload, '$.name') IS NULL, json_extract(payload, '$.name')",
    );
  }

  /** Case-insensitive search over stored chats (id, name). */
  searchChats(sessionId: string, options: SearchOptions = {}): ChatRecord[] {
    return this.searchJson<ChatRecord>(
      "chats",
      sessionId,
      ["$.id", "$.name"],
      options,
      "json_extract(payload, '$.lastMessageAt') DESC",
    );
  }

  /**
   * Searches stored messages by text/caption/sender. Newest first.
   * Pass `remoteJid` to limit to one chat ("status@broadcast" for statuses).
   */
  searchMessages(
    sessionId: string,
    options: SearchOptions & { remoteJid?: string; excludeStatus?: boolean } = {},
  ): IncomingMessage[] {
    const where = ["session_id = @session_id"];
    const params: Record<string, unknown> = { session_id: sessionId, limit: clampLimit(options.limit) };

    if (options.remoteJid) {
      where.push("remote_jid = @remote_jid");
      params.remote_jid = options.remoteJid;
    } else if (options.excludeStatus) {
      where.push("remote_jid <> 'status@broadcast'");
    }

    if (options.query?.trim()) {
      where.push(`instr(berry_norm(
        coalesce(json_extract(payload, '$.text'), '') || ' ' ||
        coalesce(json_extract(payload, '$.media.caption'), '') || ' ' ||
        coalesce(json_extract(payload, '$.pushName'), '') || ' ' ||
        coalesce(json_extract(payload, '$.from'), '')
      ), berry_norm(@query)) > 0`);
      params.query = options.query.trim();
    }

    const rows = this.db
      .prepare(
        `SELECT payload FROM messages WHERE ${where.join(" AND ")}
         ORDER BY json_extract(payload, '$.timestamp') DESC LIMIT @limit`,
      )
      .all(params) as Array<{ payload: string }>;
    return rows.map((row) => JSON.parse(row.payload) as IncomingMessage);
  }

  private searchJson<T>(
    table: "contacts" | "chats",
    sessionId: string,
    fields: string[],
    options: SearchOptions,
    orderBy: string,
  ): T[] {
    const params: Record<string, unknown> = { session_id: sessionId, limit: clampLimit(options.limit) };
    let filter = "";
    if (options.query?.trim()) {
      const haystack = fields
        .map((field) => `coalesce(json_extract(payload, '${field}'), '')`)
        .join(" || ' ' || ");
      filter = ` AND instr(berry_norm(${haystack}), berry_norm(@query)) > 0`;
      params.query = options.query.trim();
    }

    const rows = this.db
      .prepare(`SELECT payload FROM ${table} WHERE session_id = @session_id${filter} ORDER BY ${orderBy} LIMIT @limit`)
      .all(params) as Array<{ payload: string }>;
    return rows.map((row) => JSON.parse(row.payload) as T);
  }

  /**
   * Stores the encoded protobuf of a message this session sent, so the socket can
   * answer WhatsApp retry receipts even after a process restart.
   */
  saveOutgoingMessage(sessionId: string, messageId: string, payload: Uint8Array): void {
    this.db
      .prepare(`
        INSERT INTO outgoing_messages(message_id, session_id, payload, created_at)
        VALUES (@message_id, @session_id, @payload, @created_at)
        ON CONFLICT(message_id, session_id) DO UPDATE SET
          payload = excluded.payload,
          created_at = excluded.created_at
      `)
      .run({
        message_id: messageId,
        session_id: sessionId,
        payload: Buffer.from(payload),
        created_at: Date.now(),
      });
  }

  getOutgoingMessage(sessionId: string, messageId: string): Buffer | null {
    const row = this.db
      .prepare(
        "SELECT payload FROM outgoing_messages WHERE session_id = ? AND message_id = ?",
      )
      .get(sessionId, messageId) as { payload: Buffer } | undefined;
    return row?.payload ?? null;
  }

  /** Deletes stored outgoing messages older than `maxAgeMs`. Returns the number of rows removed. */
  pruneOutgoingMessages(sessionId: string, maxAgeMs: number): number {
    const result = this.db
      .prepare("DELETE FROM outgoing_messages WHERE session_id = ? AND created_at < ?")
      .run(sessionId, Date.now() - maxAgeMs);
    return result.changes;
  }

  saveSession(sessionId: string, snapshot: AuthStateSnapshot): void {
    this.db
      .prepare(
        `
          INSERT INTO auth_sessions(session_id, payload, updated_at)
          VALUES (@session_id, @payload, @updated_at)
          ON CONFLICT(session_id) DO UPDATE SET
            payload = excluded.payload,
            updated_at = excluded.updated_at
        `,
      )
      .run({
        session_id: sessionId,
        payload: JSON.stringify(snapshot),
        updated_at: new Date().toISOString(),
      });
  }

  getSession(sessionId: string): AuthStateSnapshot | null {
    const row = this.db
      .prepare(`SELECT payload FROM auth_sessions WHERE session_id = ?`)
      .get(sessionId) as { payload: string } | undefined;

    return row ? (JSON.parse(row.payload) as AuthStateSnapshot) : null;
  }

  deleteSession(sessionId: string): void {
    this.db.prepare(`DELETE FROM auth_sessions WHERE session_id = ?`).run(sessionId);
  }

  upsertChats(sessionId: string, chats: ChatRecord[]): void {
    const statement = this.db.prepare(`
      INSERT INTO chats(id, session_id, payload)
      VALUES (@id, @session_id, @payload)
      ON CONFLICT(id, session_id) DO UPDATE SET payload = excluded.payload
    `);
    const transaction = this.db.transaction((items: ChatRecord[]) => {
      for (const chat of items) {
        statement.run({
          id: chat.id,
          session_id: sessionId,
          payload: JSON.stringify(chat),
        });
      }
    });
    transaction(chats);
  }

  upsertContacts(sessionId: string, contacts: ContactRecord[]): void {
    const statement = this.db.prepare(`
      INSERT INTO contacts(id, session_id, payload)
      VALUES (@id, @session_id, @payload)
      ON CONFLICT(id, session_id) DO UPDATE SET payload = excluded.payload
    `);
    const transaction = this.db.transaction((items: ContactRecord[]) => {
      for (const contact of items) {
        statement.run({
          id: contact.id,
          session_id: sessionId,
          payload: JSON.stringify(contact),
        });
      }
    });
    transaction(contacts);
  }

  upsertGroups(sessionId: string, groups: GroupRecord[]): void {
    const statement = this.db.prepare(`
      INSERT INTO groups(id, session_id, payload)
      VALUES (@id, @session_id, @payload)
      ON CONFLICT(id, session_id) DO UPDATE SET payload = excluded.payload
    `);
    const transaction = this.db.transaction((items: GroupRecord[]) => {
      for (const group of items) {
        statement.run({
          id: group.id,
          session_id: sessionId,
          payload: JSON.stringify(group),
        });
      }
    });
    transaction(groups);
  }

  upsertMessages(sessionId: string, messages: IncomingMessage[]): void {
    const statement = this.db.prepare(`
      INSERT INTO messages(id, session_id, remote_jid, payload)
      VALUES (@id, @session_id, @remote_jid, @payload)
      ON CONFLICT(id, session_id) DO UPDATE SET payload = excluded.payload
    `);
    const transaction = this.db.transaction((items: IncomingMessage[]) => {
      for (const message of items) {
        statement.run({
          id: message.id,
          session_id: sessionId,
          remote_jid: message.chatId ?? message.remoteJid ?? message.to ?? message.from ?? "",
          payload: JSON.stringify(message),
        });
      }
    });
    transaction(messages);
  }

  upsertAck(sessionId: string, ack: MessageAck): void {
    this.db
      .prepare(`
        INSERT INTO message_acks(message_id, session_id, payload)
        VALUES (@message_id, @session_id, @payload)
        ON CONFLICT(message_id, session_id) DO UPDATE SET payload = excluded.payload
      `)
      .run({
        message_id: ack.messageId,
        session_id: sessionId,
        payload: JSON.stringify(ack),
      });
  }
}
