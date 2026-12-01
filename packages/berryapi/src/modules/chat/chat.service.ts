import { readFile } from "node:fs/promises";
import { InstanceManager } from "../../managers/InstanceManager.js";
import { HttpError } from "../../utils/http-error.js";
import { resolveMediaPath } from "../../utils/media-input.js";

const MAX_BASE64_BYTES = 64 * 1024 * 1024;

export class ChatService {
  constructor(private readonly manager: InstanceManager) {}

  private async provider(instanceName: string) {
    return this.manager.getProvider(instanceName);
  }

  /** Asks WhatsApp whether the number has an account and returns its real JID. */
  async checkWhatsApp(instanceName: string, input: { jid: string }) {
    const result = await (await this.provider(instanceName)).checkNumber(input.jid);
    return { input: input.jid, exists: result.exists, jid: result.jid };
  }

  async markRead(instanceName: string, input: { jid: string }) {
    await (await this.provider(instanceName)).chats.markRead(input.jid);
    return { jid: input.jid, read: true };
  }

  async markUnread(instanceName: string, input: { jid: string }) {
    await (await this.provider(instanceName)).chats.markUnread(input.jid);
    return { jid: input.jid, read: false };
  }

  async archive(instanceName: string, input: { jid: string; archived?: boolean }) {
    const archived = input.archived ?? true;
    await (await this.provider(instanceName)).chats.archive(input.jid, archived);
    return { jid: input.jid, archived };
  }

  async deleteMessageForEveryone(instanceName: string, input: { remoteJid: string; messageId: string; fromMe: boolean; participant?: string }) {
    return (await this.provider(instanceName)).chats.deleteMessage(input.remoteJid, input.messageId, {
      fromMe: input.fromMe,
      participant: input.participant,
    });
  }

  async updateMessage(instanceName: string, input: { jid: string; messageId: string; text: string }) {
    return this.manager.editMessage(instanceName, input.jid, input.messageId, input.text);
  }

  async sendPresence(instanceName: string, input: { presence: "available" | "composing" | "recording" | "paused" | "unavailable"; jid?: string }) {
    await this.manager.setPresence(instanceName, input.presence, input.jid);
    return { jid: input.jid, presence: input.presence };
  }

  async updateBlockStatus(instanceName: string, input: { jid: string; action: "block" | "unblock" }) {
    const chats = (await this.provider(instanceName)).chats;
    await (input.action === "block" ? chats.block(input.jid) : chats.unblock(input.jid));
    return { jid: input.jid, action: input.action };
  }

  async fetchProfilePictureUrl(instanceName: string, input: { jid: string }) {
    const url = await (await this.provider(instanceName)).chats.profilePictureUrl(input.jid);
    return { jid: input.jid, profilePictureUrl: url ?? null };
  }

  async getBase64(_instanceName: string, input: { url?: string; path?: string }) {
    if (input.url) {
      const response = await fetch(input.url);
      if (!response.ok) {
        throw new HttpError(502, `Download failed with HTTP ${response.status}.`);
      }
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (declared > MAX_BASE64_BYTES) {
        throw new HttpError(413, "File is too large to convert to base64.");
      }
      const arrayBuffer = await response.arrayBuffer();
      return {
        source: input.url,
        mimetype: response.headers.get("content-type") ?? undefined,
        base64: Buffer.from(arrayBuffer).toString("base64"),
      };
    }

    const file = await readFile(await resolveMediaPath(String(input.path)));
    return {
      source: input.path,
      base64: file.toString("base64"),
    };
  }

  async findContacts(instanceName: string, input: { query?: string; limit?: number }) {
    return (await this.provider(instanceName)).search.contacts(input.query, input.limit);
  }

  async findMessages(instanceName: string, input: { query?: string; jid?: string; limit?: number }) {
    return (await this.provider(instanceName)).search.messages({
      query: input.query,
      chat: input.jid,
      limit: input.limit,
    });
  }

  async findStatusMessage(instanceName: string, input: { query?: string; limit?: number }) {
    return (await this.provider(instanceName)).search.statuses(input.query, input.limit);
  }

  async findChats(instanceName: string, input: { query?: string; limit?: number }) {
    return (await this.provider(instanceName)).search.chats(input.query, input.limit);
  }
}
