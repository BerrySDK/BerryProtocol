/**
 * @module modulo
 * @description Enhanced message sending capabilities including albums, cards,
 * interactive buttons, and rich media support beyond standard WhatsApp messages.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
import pino, { type Logger } from "pino";
import qrcode from "qrcode-terminal";
import { randomUUID } from "node:crypto";
import { type URL } from "node:url";
import type { AnyMessageContent, BinaryNode } from "@berrysdk/transport";
import { SessionManager, SQLiteSessionStore } from "@berrysdk/auth";
import {
  type BerryAuthOptions,
  BerryEventBus,
  type BerryEventMap,
  type ButtonsPayload,
  type CarouselCard,
  type CarouselCardType,
  type CarouselMessagePayload,
  type ContactPayload,
  type IncomingMessage,
  type InteractivePayload,
  type ListPayload,
  type LocationPayload,
  type MediaPayload,
  type MessageAck,
  type OutgoingMessage,
  type PollPayload,
  type PresenceRecord,
} from "@berrysdk/events";
import { MediaManager } from "@berrysdk/media";
import {
  createContactMessage,
  createCarouselMessage,
  createLocationMessage,
  createReactionMessage,
  createTextMessage,
} from "@berrysdk/messages";
import {
  BerrySocket,
  type ChatModification,
  createEncodedMessageStore,
  type SocketOptions,
  toWhatsAppJid,
} from "@berrysdk/socket";
import { SQLiteStore } from "@berrysdk/store";
import { SendThrottle, type SendRateLimitOptions } from "./throttle.js";

export { SendThrottle, type SendRateLimitOptions, type TypingSimulationOptions } from "./throttle.js";

export interface BerryClientOptions {
  sessionId: string;
  databasePath?: string;
  authFolder?: string;
  auth?: BerryAuthOptions;
  logger?: Logger;
  reconnectMaxAttempts?: number;
  /** Base delay of the exponential reconnect backoff. Default: 3000ms. */
  reconnectDelayMs?: number;
  /** Upper bound of a single reconnect delay. Default: 60000ms. */
  reconnectMaxDelayMs?: number;
  /** Request full chat history on first link. Default: false. */
  syncFullHistory?: boolean;
  /** Pin the WhatsApp Web version instead of fetching the latest one. */
  version?: SocketOptions["version"];
  /** Delete the auth folder when WhatsApp reports a logout. Default: true. */
  clearAuthOnLogout?: boolean;
  /**
   * Persist sent messages in SQLite so WhatsApp retry receipts can be answered
   * after a restart. Default: true.
   */
  persistOutgoingMessages?: boolean;
  /** How long persisted outgoing messages are kept. Default: 7 days. */
  outgoingMessageRetentionMs?: number;
  /**
   * Outgoing pacing to protect the number from spam bans (per-minute budget,
   * per-chat gap, jitter, optional "typing…"). Pass false to disable.
   * Default: 40/min, 800ms per chat, 300ms jitter, no typing simulation.
   */
  rateLimit?: SendRateLimitOptions | false;
  /**
   * Header image used for copy-code buttons when none is given (WhatsApp hides
   * copy buttons without a header image). Default: a neutral banner; false disables.
   */
  copyButtonHeaderImage?: Buffer | false;
  /** Automatically reject incoming calls. Default: false. */
  rejectCalls?: boolean;
  /** Mark incoming messages as read as soon as they arrive. Default: false. */
  autoReadMessages?: boolean;
  /** Show the account as online while connected. Default: false. */
  alwaysOnline?: boolean;
  printQrInTerminal?: boolean;
  qrSmall?: boolean;
}

export interface ConnectFlowOptions {
  waitForConnection?: boolean;
}

type BerryMediaSource = Buffer | { url: string | URL };
/** Anything MediaManager can load: buffer, base64, file path or URL. */
export type BerryMediaInput = Buffer | MediaPayload;
const MAX_CAROUSEL_CARDS = 10;
const DEFAULT_OUTGOING_MESSAGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

/** Length of the human-visible text of a message, used to size "typing…". */
const typingLengthOf = (content: BerrySendMessageContent): number => {
  const text =
    content.text ??
    content.caption ??
    content.list?.text ??
    content.listMessage?.text ??
    content.buttonsMessage?.text ??
    content.interactiveMessage?.body?.text ??
    content.poll?.name ??
    "";
  return typeof text === "string" ? text.length : 0;
};

/** Drops raw media bytes (anywhere, e.g. carousel cards) before writing a sent message as JSON. */
const toStorableSentMessage = (message: OutgoingMessage, ownJid?: string): IncomingMessage =>
  JSON.parse(
    JSON.stringify({ ...message, from: ownJid ?? "me", fromMe: true }, (key, value: unknown) => {
      if (key === "base64") {
        return undefined;
      }
      if (value && typeof value === "object" && (value as { type?: string }).type === "Buffer"
        && Array.isArray((value as { data?: unknown }).data)) {
        return undefined;
      }
      return value;
    }),
  ) as IncomingMessage;

const assertWhatsAppJid = (jid: string): string => {
  const normalized = toWhatsAppJid(jid);
  if (!normalized || !normalized.includes("@")) {
    throw new Error(
      `Invalid WhatsApp JID "${jid}". Use a private, group, newsletter or status JID like "5511999999999@s.whatsapp.net".`,
    );
  }

  return normalized;
};

export interface BerrySendMessageContent {
  ai?: boolean;
  text?: string;
  cards?: CarouselCard[];
  carouselCardType?: CarouselCardType;
  image?: BerryMediaSource;
  video?: BerryMediaSource;
  sticker?: BerryMediaSource;
  gifPlayback?: boolean;
  poll?: PollPayload;
  audio?: BerryMediaSource;
  document?: BerryMediaSource;
  caption?: string;
  mimetype?: string;
  fileName?: string;
  ptt?: boolean;
  footer?: string;
  buttons?: Array<{
    buttonId?: string;
    buttonText?: { displayText?: string };
    type?: number;
  }>;
  headerType?: number;
  react?: {
    text?: string;
    key?: {
      id?: string;
      remoteJid?: string;
      fromMe?: boolean;
      participant?: string;
    };
  };
  location?: {
    degreesLatitude?: number;
    degreesLongitude?: number;
    name?: string;
    address?: string;
  };
  contacts?: {
    displayName?: string;
    contacts: Array<{
      displayName?: string;
      vcard?: string;
    }>;
  };
  list?: ListPayload;
  listMessage?: ListPayload;
  buttonsMessage?: ButtonsPayload;
  interactiveMessage?: InteractivePayload;
  [key: string]: unknown;
}

export interface BerrySendRawOptions {
  quoted?: unknown;
  mentions?: string[];
  contextInfo?: Record<string, unknown>;
  ephemeralExpiration?: number;
  forwardingScore?: number;
  statusJidList?: string[];
  [key: string]: unknown;
}

class MessageQueue {
  private tail = Promise.resolve();

  enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }
}

export class BerryClient {
  private readonly logger: Logger;
  private readonly store: SQLiteStore;
  private readonly sessions: SessionManager;
  private readonly media = new MediaManager();
  private readonly bus = new BerryEventBus();
  private readonly queue = new MessageQueue();
  private readonly throttle?: SendThrottle;
  private readonly socket: BerrySocket;
  private lastQr?: string;

  constructor(private readonly options: BerryClientOptions) {
    this.logger = options.logger ?? pino({ name: "berry-client" });
    this.store = new SQLiteStore(options.databasePath);
    this.sessions = new SessionManager(new SQLiteSessionStore(this.store));
    this.socket = new BerrySocket(
      {
        sessionId: options.sessionId,
        logger: this.logger,
        reconnectDelayMs: options.reconnectDelayMs,
        reconnectMaxDelayMs: options.reconnectMaxDelayMs,
        reconnectMaxAttempts: options.reconnectMaxAttempts,
        authFolder: options.authFolder,
        auth: options.auth,
        syncFullHistory: options.syncFullHistory,
        version: options.version,
        clearAuthOnLogout: options.clearAuthOnLogout,
        rejectCalls: options.rejectCalls,
        copyButtonHeaderImage: options.copyButtonHeaderImage,
        autoReadMessages: options.autoReadMessages,
        alwaysOnline: options.alwaysOnline,
        messageStore:
          options.persistOutgoingMessages === false
            ? undefined
            : createEncodedMessageStore({
                save: (messageId, payload) =>
                  this.store.saveOutgoingMessage(options.sessionId, messageId, payload),
                load: (messageId) => this.store.getOutgoingMessage(options.sessionId, messageId),
              }),
      },
      this.bus,
    );
    this.throttle = options.rateLimit === false ? undefined : new SendThrottle(options.rateLimit ?? {});
    this.bindInternals();
    this.pruneOutgoingMessages();
  }

  private pruneOutgoingMessages(): void {
    if (this.options.persistOutgoingMessages === false) {
      return;
    }

    try {
      this.store.pruneOutgoingMessages(
        this.options.sessionId,
        this.options.outgoingMessageRetentionMs ?? DEFAULT_OUTGOING_MESSAGE_RETENTION_MS,
      );
    } catch (error) {
      this.logger.warn({ err: error }, "failed to prune persisted outgoing messages");
    }
  }

  on<EventName extends keyof BerryEventMap>(
    event: EventName,
    listener: (payload: BerryEventMap[EventName]) => void,
  ): this {
    this.bus.on(event, listener);
    return this;
  }

  once<EventName extends keyof BerryEventMap>(
    event: EventName,
    listener: (payload: BerryEventMap[EventName]) => void,
  ): this {
    this.bus.once(event, listener);
    return this;
  }

  off<EventName extends keyof BerryEventMap>(
    event: EventName,
    listener: (payload: BerryEventMap[EventName]) => void,
  ): this {
    this.bus.off(event, listener);
    return this;
  }

  async connect(auth?: BerryAuthOptions): Promise<void> {
    await this.sessions.get(this.options.sessionId);
    await this.socket.connect(auth);
  }

  async connectWithLink(options?: ConnectFlowOptions): Promise<void> {
    await this.connectForAuthFlow({ method: "link" }, "auth.link", options);
  }

  async connectWithQr(options?: ConnectFlowOptions): Promise<void> {
    await this.connectForAuthFlow({ method: "qr" }, "auth.qr", options);
  }

  async connectWithPairingCode(
    phoneNumber: string,
    customPairingCode?: string,
    options?: ConnectFlowOptions,
  ): Promise<void> {
    await this.connectForAuthFlow(
      {
        method: "pairing_code",
        phoneNumber,
        customPairingCode,
      },
      "auth.pairing_code",
      options,
    );
  }

  async waitUntilConnected(timeoutMs = 120_000): Promise<void> {
    if (this.socket.isConnected()) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for WhatsApp connection after ${timeoutMs}ms.`));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timeout);
        this.bus.off("connection.open", handleOpen);
        this.bus.off("auth.error", handleAuthError);
        this.bus.off("connection.close", handleClose);
        this.bus.off("connection.failed", handleFailed);
      };

      const handleOpen = () => {
        cleanup();
        resolve();
      };

      const handleAuthError = ({ error }: BerryEventMap["auth.error"]) => {
        cleanup();
        reject(new Error(error));
      };

      const handleClose = ({ reason, willReconnect }: BerryEventMap["connection.close"]) => {
        // The socket reconnects on its own for transient closes; keep waiting.
        if (willReconnect || reason === "restart_required") {
          return;
        }

        cleanup();
        reject(new Error(`WhatsApp connection closed before opening (${reason}).`));
      };

      const handleFailed = ({ attempts, reason }: BerryEventMap["connection.failed"]) => {
        cleanup();
        reject(new Error(`WhatsApp connection failed after ${attempts} attempts (${reason}).`));
      };

      this.bus.on("connection.open", handleOpen);
      this.bus.on("auth.error", handleAuthError);
      this.bus.on("connection.close", handleClose);
      this.bus.on("connection.failed", handleFailed);
    });
  }

  async disconnect(): Promise<void> {
    await this.socket.disconnect();
  }

  async reconnect(): Promise<void> {
    await this.socket.reconnect();
  }

  async logout(): Promise<void> {
    await this.socket.logout();
    await this.sessions.clear(this.options.sessionId);
  }

  /** Toggle call rejection, auto-read and always-online at runtime. */
  async setBehavior(behavior: {
    rejectCalls?: boolean;
    autoReadMessages?: boolean;
    alwaysOnline?: boolean;
  }): Promise<void> {
    await this.socket.setBehavior(behavior);
  }

  isConnected(): boolean {
    return this.socket.isConnected();
  }

  getQrCode(): string | undefined {
    return this.lastQr;
  }

  async sendText(to: string, text: string): Promise<OutgoingMessage> {
    return this.sendMessage(to, { text });
  }

  async sendImage(to: string, media: MediaPayload): Promise<OutgoingMessage> {
    const loaded = await this.media.load(media);
    return this.sendMessage(to, {
      image: loaded.buffer,
      caption: media.caption,
      mimetype: media.mimetype ?? loaded.metadata.mimetype,
      fileName: media.fileName ?? loaded.metadata.fileName,
    });
  }

  async sendAudio(
    to: string,
    media: MediaPayload,
    options?: { voiceNote?: boolean },
  ): Promise<OutgoingMessage> {
    const loaded = await this.media.load(media);
    const voiceNote = options?.voiceNote ?? false;
    return this.sendMessage(to, {
      audio: loaded.buffer,
      // Voice notes must be OGG/Opus to play inline on phones.
      mimetype: media.mimetype ?? (voiceNote ? "audio/ogg; codecs=opus" : loaded.metadata.mimetype),
      ptt: voiceNote,
    });
  }

  /** Sends audio as a voice note (the green "recorded" bubble). Use OGG/Opus audio. */
  async sendVoiceNote(to: string, media: MediaPayload): Promise<OutgoingMessage> {
    return this.sendAudio(to, media, { voiceNote: true });
  }

  async sendVideo(
    to: string,
    media: MediaPayload,
    options?: { gifPlayback?: boolean },
  ): Promise<OutgoingMessage> {
    const loaded = await this.media.load(media);
    return this.sendMessage(to, {
      video: loaded.buffer,
      caption: media.caption,
      mimetype: media.mimetype ?? loaded.metadata.mimetype ?? "video/mp4",
      fileName: media.fileName ?? loaded.metadata.fileName,
      gifPlayback: options?.gifPlayback,
    });
  }

  /** Sends a sticker. The image should be a 512x512 WebP. */
  async sendSticker(to: string, media: MediaPayload): Promise<OutgoingMessage> {
    const loaded = await this.media.load(media);
    return this.sendMessage(to, {
      sticker: loaded.buffer,
      mimetype: media.mimetype ?? "image/webp",
    });
  }

  /**
   * Sends a poll. Votes arrive as "poll.vote" events with the selected option names.
   * `selectableCount: 1` makes it single choice.
   */
  async sendPoll(to: string, poll: PollPayload): Promise<OutgoingMessage> {
    return this.sendMessage(to, { poll });
  }

  async sendDocument(to: string, media: MediaPayload): Promise<OutgoingMessage> {
    const loaded = await this.media.load(media);
    return this.sendMessage(to, {
      document: loaded.buffer,
      mimetype: media.mimetype ?? loaded.metadata.mimetype ?? "application/octet-stream",
      fileName: media.fileName ?? loaded.metadata.fileName,
      caption: media.caption,
    });
  }

  async sendButtons(to: string, payload: ButtonsPayload): Promise<OutgoingMessage> {
    return this.sendMessage(to, { buttonsMessage: payload });
  }

  /** One-tap "copy" button, e.g. for OTP codes, PIX keys or coupons. */
  async sendCopyButton(
    to: string,
    payload: { text: string; code: string; buttonText?: string; footer?: string; header?: ButtonsPayload["header"] },
  ): Promise<OutgoingMessage> {
    return this.sendButtons(to, {
      text: payload.text,
      footer: payload.footer,
      header: payload.header,
      buttons: [{ id: "copy_code", title: payload.buttonText ?? "Copiar código", kind: "copy_code", code: payload.code }],
    });
  }

  /** Button that opens a link. */
  async sendUrlButton(
    to: string,
    payload: { text: string; url: string; buttonText: string; footer?: string },
  ): Promise<OutgoingMessage> {
    return this.sendButtons(to, {
      text: payload.text,
      footer: payload.footer,
      buttons: [{ id: "cta_url", title: payload.buttonText, kind: "cta_url", url: payload.url }],
    });
  }

  async sendList(to: string, list: ListPayload): Promise<OutgoingMessage> {
    return this.sendMessage(to, { list });
  }

  async sendCarousel(
    to: string,
    payload: CarouselMessagePayload,
  ): Promise<OutgoingMessage> {
    return this.sendMessage(to, payload as BerrySendMessageContent);
  }

  async sendLegacyButtons(to: string, payload: ButtonsPayload): Promise<OutgoingMessage> {
    return this.queue.enqueue(async () => {
      const message: OutgoingMessage = {
        id: randomUUID(),
        to,
        timestamp: new Date().toISOString(),
        ack: "pending",
        type: "buttons",
        buttons: payload,
      };

      await this.pace(assertWhatsAppJid(to), payload.text.length);
      const result = await this.socket.sendLegacyButtonsMessage(to, payload);
      const sent = {
        ...message,
        id: result.key.id ?? message.id,
        ack: "sent" as const,
      };
      this.bus.emit("message.sent", sent);
      return sent;
    });
  }

  /**
   * Reacts to a message. WhatsApp identifies the target by id + author, so
   * `fromMe` must match who sent it; when omitted it is detected from the
   * messages this session sent. In groups pass `participant` for others' messages.
   */
  async sendReaction(
    to: string,
    emoji: string,
    targetMessageId: string,
    options?: { fromMe?: boolean; participant?: string },
  ): Promise<OutgoingMessage> {
    const fromMe = options?.fromMe ?? (await this.socket.isOwnMessage(targetMessageId));
    return this.sendMessage(to, {
      react: {
        text: emoji,
        key: {
          id: targetMessageId,
          remoteJid: assertWhatsAppJid(to),
          fromMe,
          ...(options?.participant ? { participant: assertWhatsAppJid(options.participant) } : {}),
        },
      },
    });
  }

  /**
   * Advanced: relays raw message content with optional extra stanza nodes.
   * Bypasses Berry's builders; use it to experiment with WhatsApp formats.
   */
  async relayRaw(
    to: string,
    content: Record<string, unknown>,
    options?: { additionalNodes?: BinaryNode[] },
  ): Promise<{ id: string }> {
    return this.queue.enqueue(async () => {
      const recipientJid = assertWhatsAppJid(to);
      await this.pace(recipientJid, 0);
      const result = await this.socket.relayContent(recipientJid, content, options);
      return { id: result.key.id ?? "" };
    });
  }

  async sendLocation(to: string, location: LocationPayload): Promise<OutgoingMessage> {
    return this.sendMessage(to, {
      location: {
        degreesLatitude: location.latitude,
        degreesLongitude: location.longitude,
        name: location.name,
        address: location.address,
      },
    });
  }

  async sendContact(to: string, contact: ContactPayload): Promise<OutgoingMessage> {
    return this.sendMessage(to, {
      contacts: {
        displayName: contact.displayName,
        contacts: [
          {
            displayName: contact.displayName,
            vcard: contact.vcard,
          },
        ],
      },
    });
  }

  async editMessage(to: string, messageId: string, text: string): Promise<OutgoingMessage> {
    return this.queue.enqueue(async () => {
      const message = createTextMessage(to, text);
      await this.pace(assertWhatsAppJid(to), text.length);
      const result = await this.socket.editMessage(to, messageId, text);
      const sent = {
        ...message,
        id: result.key.id ?? message.id,
        ack: "sent" as const,
      };
      this.bus.emit("message.sent", sent);
      return sent;
    });
  }

  async fetchGroups() {
    return this.socket.fetchGroups();
  }

  /** Group management. Participants and group ids accept JIDs or phone numbers. */
  readonly groups = {
    list: () => this.socket.fetchGroups(),
    metadata: (jid: string) => this.socket.groupMetadata(jid),
    create: (subject: string, participants: string[]) => this.socket.groupCreate(subject, participants),
    updateSubject: (jid: string, subject: string) => this.socket.groupUpdateSubject(jid, subject),
    updateDescription: (jid: string, description?: string) =>
      this.socket.groupUpdateDescription(jid, description),
    updatePicture: async (jid: string, image: BerryMediaInput) =>
      this.socket.groupUpdatePicture(jid, await this.loadMediaBuffer(image)),
    addParticipants: (jid: string, participants: string[]) =>
      this.socket.groupParticipantsUpdate(jid, participants, "add"),
    removeParticipants: (jid: string, participants: string[]) =>
      this.socket.groupParticipantsUpdate(jid, participants, "remove"),
    promoteParticipants: (jid: string, participants: string[]) =>
      this.socket.groupParticipantsUpdate(jid, participants, "promote"),
    demoteParticipants: (jid: string, participants: string[]) =>
      this.socket.groupParticipantsUpdate(jid, participants, "demote"),
    approveJoinRequests: (jid: string, participants: string[]) =>
      this.socket.groupRequestParticipantsUpdate(jid, participants, "approve"),
    rejectJoinRequests: (jid: string, participants: string[]) =>
      this.socket.groupRequestParticipantsUpdate(jid, participants, "reject"),
    /** Sends the native "join group" invite card to one or more contacts. */
    sendInvite: async (groupJid: string, recipients: string[], caption?: string) => {
      const metadata = await this.socket.groupMetadata(groupJid);
      const inviteCode = await this.socket.groupInviteCode(groupJid);
      if (!inviteCode) {
        throw new Error("Could not get the group invite code. Is this session a group admin?");
      }

      const results: OutgoingMessage[] = [];
      for (const recipient of recipients) {
        results.push(
          await this.sendRaw(recipient, {
            groupInvite: {
              jid: metadata.id,
              subject: metadata.subject,
              inviteCode,
              inviteExpiration: Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60,
              text: caption ?? `Convite para o grupo ${metadata.subject}`,
            },
          }),
        );
      }
      return { inviteCode, inviteLink: `https://chat.whatsapp.com/${inviteCode}`, messages: results };
    },
    /** announcement = only admins send; locked = only admins edit info. */
    updateSetting: (jid: string, setting: "announcement" | "not_announcement" | "locked" | "unlocked") =>
      this.socket.groupSettingUpdate(jid, setting),
    /** Disappearing messages: 0 (off), 86400 (24h), 604800 (7d) or 7776000 (90d). */
    setEphemeral: (jid: string, expirationSeconds: number) =>
      this.socket.groupToggleEphemeral(jid, expirationSeconds),
    inviteCode: (jid: string) => this.socket.groupInviteCode(jid),
    inviteLink: async (jid: string) => {
      const code = await this.socket.groupInviteCode(jid);
      return code ? `https://chat.whatsapp.com/${code}` : undefined;
    },
    revokeInvite: (jid: string) => this.socket.groupRevokeInvite(jid),
    /** Accepts the code or the full chat.whatsapp.com link. */
    inviteInfo: (codeOrLink: string) => this.socket.groupGetInviteInfo(codeOrLink),
    join: (codeOrLink: string) => this.socket.groupAcceptInvite(codeOrLink),
    leave: (jid: string) => this.socket.groupLeave(jid),
  };

  /** Chat-level actions. */
  readonly chats = {
    markRead: (jid: string) => this.socket.modifyChat(jid, { action: "markRead", read: true }),
    markUnread: (jid: string) => this.socket.modifyChat(jid, { action: "markRead", read: false }),
    /** Marks specific received messages as read (blue ticks). */
    readMessages: (keys: Array<{ remoteJid: string; id: string; participant?: string }>) =>
      this.socket.readMessages(keys),
    archive: (jid: string, archived = true) => this.socket.modifyChat(jid, { action: "archive", archived }),
    pin: (jid: string, pinned = true) => this.socket.modifyChat(jid, { action: "pin", pinned }),
    /** Mutes until the given timestamp (ms). Pass null to unmute. */
    mute: (jid: string, mutedUntil: number | null) => this.socket.modifyChat(jid, { action: "mute", mutedUntil }),
    modify: (jid: string, modification: ChatModification) => this.socket.modifyChat(jid, modification),
    block: (jid: string) => this.socket.updateBlockStatus(jid, "block"),
    unblock: (jid: string) => this.socket.updateBlockStatus(jid, "unblock"),
    profilePictureUrl: (jid: string, type: "preview" | "image" = "image") =>
      this.socket.profilePictureUrl(jid, type),
    /** Deletes a message for everyone. */
    deleteMessage: (jid: string, messageId: string, options?: { fromMe?: boolean; participant?: string }) =>
      this.sendRaw(jid, {
        delete: {
          remoteJid: assertWhatsAppJid(jid),
          id: messageId,
          fromMe: options?.fromMe ?? true,
          participant: options?.participant,
        },
      }),
  };

  /** Searches the local SQLite history (contacts, chats and messages seen by this session). */
  readonly search = {
    contacts: (query?: string, limit?: number) =>
      this.store.searchContacts(this.options.sessionId, { query, limit }),
    chats: (query?: string, limit?: number) => this.store.searchChats(this.options.sessionId, { query, limit }),
    messages: (options: { query?: string; chat?: string; limit?: number } = {}) =>
      this.store.searchMessages(this.options.sessionId, {
        query: options.query,
        remoteJid: options.chat ? assertWhatsAppJid(options.chat) : undefined,
        excludeStatus: !options.chat,
        limit: options.limit,
      }),
    statuses: (query?: string, limit?: number) =>
      this.store.searchMessages(this.options.sessionId, { query, remoteJid: "status@broadcast", limit }),
  };

  /** The connected account's own profile. */
  readonly profile = {
    updateName: (name: string) => this.socket.updateProfileName(name),
    updateStatus: (status: string) => this.socket.updateProfileStatus(status),
    updatePicture: async (image: BerryMediaInput) =>
      this.socket.updateProfilePicture(await this.loadMediaBuffer(image)),
    removePicture: () => this.socket.removeProfilePicture(),
    jid: () => this.socket.getOwnJid(),
  };

  /**
   * Checks whether a phone number has WhatsApp and returns the JID WhatsApp uses
   * for it (handles Brazilian numbers with or without the extra 9).
   */
  async checkNumber(phoneOrJid: string): Promise<{ exists: boolean; jid?: string }> {
    const [result] = await this.socket.checkNumbers([phoneOrJid]);
    return { exists: result.exists, jid: result.jid };
  }

  /** Applies rate limiting and the optional "typing…" simulation before a send. */
  private async pace(jid: string, textLength: number): Promise<void> {
    if (!this.throttle) {
      return;
    }

    await this.throttle.waitTurn(jid);

    const typingMs = this.throttle.typingDurationFor(textLength);
    if (typingMs <= 0 || !this.socket.isConnected()) {
      return;
    }

    await this.socket.sendPresenceUpdate("composing", jid).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, typingMs));
    await this.socket.sendPresenceUpdate("paused", jid).catch(() => undefined);
  }

  private async loadMediaBuffer(input: BerryMediaInput): Promise<Buffer> {
    if (Buffer.isBuffer(input)) {
      return input;
    }
    return (await this.media.load(input)).buffer;
  }

  async subscribePresence(jid: string): Promise<void> {
    await this.socket.subscribePresence(jid);
  }

  async sendPresence(
    status: "available" | "composing" | "recording" | "paused" | "unavailable",
    jid?: string,
  ): Promise<void> {
    await this.socket.sendPresenceUpdate(status, jid);
  }

  async sendMessage(
    to: string,
    content: BerrySendMessageContent,
  ): Promise<OutgoingMessage> {
    return this.queue.enqueue(async () => {
      const recipientJid = assertWhatsAppJid(to);
      const normalized = await this.normalizeOutgoingMessage(recipientJid, content);
      await this.pace(recipientJid, typingLengthOf(content));
      const result = await normalized.dispatch(recipientJid);
      const sent = {
        ...normalized.message,
        id: result.key.id ?? normalized.message.id,
        ack: "sent" as const,
      };
      this.bus.emit("message.sent", sent);
      return sent;
    });
  }

  async sendRaw(
    to: string,
    content: Record<string, unknown>,
    options?: BerrySendRawOptions,
  ): Promise<OutgoingMessage> {
    return this.queue.enqueue(async () => {
      const recipientJid = assertWhatsAppJid(to);
      await this.pace(recipientJid, typeof content.text === "string" ? content.text.length : 0);
      const result = await this.socket.sendTransportMessage(
        recipientJid,
        content as AnyMessageContent,
        options as Record<string, unknown> | undefined,
      );

      const sent = {
        id: result.key.id ?? randomUUID(),
        to: recipientJid,
        timestamp: new Date().toISOString(),
        ack: "sent",
        type: "interactive",
      } as OutgoingMessage;
      this.bus.emit("message.sent", sent);
      return sent;
    });
  }

  private async normalizeOutgoingMessage(
    to: string,
    content: BerrySendMessageContent,
  ): Promise<{
    message: OutgoingMessage;
    dispatch: (recipientJid: string) => Promise<{ key: { id?: string | null } }>;
  }> {
    if (content.cards?.length) {
      const carousel = await this.normalizeCarouselPayload(content);
      return {
        message: createCarouselMessage(to, carousel),
        dispatch: (recipientJid) =>
          this.socket.sendCarouselMessage(recipientJid, carousel, {
            ai: content.ai,
          }),
      };
    }

    if (typeof content.text === "string") {
      const text = content.text;
      const message = createTextMessage(to, text);
      return {
        message,
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, { text, ...(content.ai ? { ai: true } : {}) }),
      };
    }

    if (content.image) {
      const media = await this.loadMediaPayload(content.image, {
        caption: content.caption,
        mimetype: content.mimetype,
        fileName: content.fileName,
      });
      return {
        message: {
          id: randomUUID(),
          to,
          timestamp: new Date().toISOString(),
          ack: "pending",
          type: "image",
          media,
        },
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            ...content,
            image: media.buffer!,
            caption: media.caption,
            mimetype: media.mimetype,
            fileName: media.fileName,
          }),
      };
    }

    if (content.video) {
      const media = await this.loadMediaPayload(content.video, {
        caption: content.caption,
        mimetype: content.mimetype ?? "video/mp4",
        fileName: content.fileName,
      });
      return {
        message: {
          id: randomUUID(),
          to,
          timestamp: new Date().toISOString(),
          ack: "pending",
          type: "video",
          media: { ...media, gifPlayback: content.gifPlayback },
        },
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            ...content,
            video: media.buffer!,
            caption: media.caption,
            mimetype: media.mimetype,
            ...(content.gifPlayback ? { gifPlayback: true } : {}),
          } as AnyMessageContent),
      };
    }

    if (content.sticker) {
      const media = await this.loadMediaPayload(content.sticker, {
        caption: undefined,
        mimetype: content.mimetype ?? "image/webp",
        fileName: content.fileName,
      });
      return {
        message: {
          id: randomUUID(),
          to,
          timestamp: new Date().toISOString(),
          ack: "pending",
          type: "sticker",
          media,
        },
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            sticker: media.buffer!,
            mimetype: media.mimetype,
          } as AnyMessageContent),
      };
    }

    if (content.poll) {
      const poll = content.poll;
      const options = poll.options.map((option) => option.trim()).filter(Boolean);
      if (!poll.name?.trim()) {
        throw new Error("Poll requires a name.");
      }
      if (options.length < 2 || options.length > 12) {
        throw new Error("Poll requires between 2 and 12 options.");
      }
      if (new Set(options).size !== options.length) {
        throw new Error("Poll options must be unique.");
      }

      return {
        message: {
          id: randomUUID(),
          to,
          timestamp: new Date().toISOString(),
          ack: "pending",
          type: "poll",
          poll: { ...poll, options },
        },
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            poll: {
              name: poll.name,
              values: options,
              selectableCount: poll.selectableCount ?? 0,
            },
          } as AnyMessageContent),
      };
    }

    if (content.audio) {
      const media = await this.loadMediaPayload(content.audio, {
        caption: undefined,
        mimetype: content.mimetype,
        fileName: content.fileName,
      });
      return {
        message: {
          id: randomUUID(),
          to,
          timestamp: new Date().toISOString(),
          ack: "pending",
          type: "audio",
          media,
        },
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            ...content,
            audio: media.buffer!,
            mimetype: media.mimetype,
          }),
      };
    }

    if (content.document) {
      const media = await this.loadMediaPayload(content.document, {
        caption: content.caption,
        mimetype: content.mimetype,
        fileName: content.fileName,
      });
      return {
        message: {
          id: randomUUID(),
          to,
          timestamp: new Date().toISOString(),
          ack: "pending",
          type: "document",
          media,
        },
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            ...content,
            document: media.buffer!,
            caption: media.caption,
            mimetype: media.mimetype ?? "application/octet-stream",
            fileName: media.fileName,
          }),
      };
    }

    if (content.buttonsMessage) {
      const message: OutgoingMessage = {
        id: randomUUID(),
        to,
        timestamp: new Date().toISOString(),
        ack: "pending",
        type: "buttons",
        buttons: content.buttonsMessage,
      };

      const headerImage = content.buttonsMessage.header?.image;
      const buttons: ButtonsPayload = headerImage
        ? {
            ...content.buttonsMessage,
            header: {
              ...content.buttonsMessage.header,
              image: { ...headerImage, buffer: (await this.media.load(headerImage)).buffer },
            },
          }
        : content.buttonsMessage;

      return {
        message,
        dispatch: (recipientJid) => this.socket.sendReplyButtonsMessage(recipientJid, buttons),
      };
    }

    const list = content.list ?? content.listMessage;
    if (list) {
      const message: OutgoingMessage = {
        id: randomUUID(),
        to,
        timestamp: new Date().toISOString(),
        ack: "pending",
        type: "list",
        list,
      };

      return {
        message,
        dispatch: (recipientJid) => this.socket.sendListMessage(recipientJid, list),
      };
    }

    if (content.interactiveMessage) {
      const message: OutgoingMessage = {
        id: randomUUID(),
        to,
        timestamp: new Date().toISOString(),
        ack: "pending",
        type: "interactive",
        interactive: content.interactiveMessage,
      };

      return {
        message,
        dispatch: (recipientJid) => this.socket.sendInteractiveMessage(recipientJid, content.interactiveMessage!),
      };
    }

    if (content.react) {
      const message = createReactionMessage(
        to,
        content.react.text ?? "",
        content.react.key?.id ?? "",
      );
      return {
        message,
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            react: content.react!,
            ...(content.ai ? { ai: true } : {}),
          }),
      };
    }

    if (content.location) {
      const location = {
        latitude: content.location.degreesLatitude ?? 0,
        longitude: content.location.degreesLongitude ?? 0,
        name: content.location.name ?? undefined,
        address: content.location.address ?? undefined,
      };
      return {
        message: createLocationMessage(to, location),
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            location: content.location!,
            ...(content.ai ? { ai: true } : {}),
          }),
      };
    }

    if (content.contacts?.contacts?.[0]) {
      const contact = {
        displayName: content.contacts.displayName ?? content.contacts.contacts[0].displayName ?? "",
        vcard: content.contacts.contacts[0].vcard ?? "",
      };
      return {
        message: createContactMessage(to, contact),
        dispatch: (recipientJid) =>
          this.socket.sendTransportMessage(recipientJid, {
            contacts: content.contacts!,
            ...(content.ai ? { ai: true } : {}),
          }),
      };
    }

    throw new Error(
      "Unsupported message content. Use text, image, video, sticker, audio, document, poll, buttonsMessage, list/listMessage, cards, interactiveMessage, react, location or contacts.",
    );
  }

  private async loadMediaPayload(
    source: BerryMediaSource,
    extras: Pick<MediaPayload, "caption" | "mimetype" | "fileName">,
  ): Promise<MediaPayload> {
    if (Buffer.isBuffer(source)) {
      return {
        ...extras,
        buffer: source,
      };
    }

    if (typeof source === "object" && source && "url" in source) {
      const loaded = await this.media.load({
        url: String(source.url),
        ...extras,
      });
      return {
        ...extras,
        buffer: loaded.buffer,
        mimetype: extras.mimetype ?? loaded.metadata.mimetype,
        fileName: extras.fileName ?? loaded.metadata.fileName,
      };
    }

    throw new Error("Only Buffer or { url } media inputs are supported for BerryProtocol-compatible sends.");
  }

  private async normalizeCarouselPayload(
    content: Pick<BerrySendMessageContent, "text" | "footer" | "cards" | "carouselCardType" | "ai">,
  ): Promise<CarouselMessagePayload> {
    const cards = content.cards ?? [];
    if (!cards.length) {
      throw new Error("Carousel payload requires at least one card.");
    }

    if (cards.length > MAX_CAROUSEL_CARDS) {
      throw new Error(`Carousel payload supports at most ${MAX_CAROUSEL_CARDS} cards.`);
    }

    this.assertCarouselCardType(content.carouselCardType, cards);
    this.assertCarouselCardMedia(cards);

    return {
      text: content.text ?? "",
      footer: content.footer,
      carouselCardType: content.carouselCardType,
      ai: content.ai,
      cards: await Promise.all(cards.map((card) => this.normalizeCarouselCard(card))),
    };
  }

  private assertCarouselCardMedia(cards: CarouselCard[]): void {
    for (const [index, card] of cards.entries()) {
      const hasImage = !!card.image;
      const hasVideo = !!card.video;

      if (!hasImage && !hasVideo) {
        throw new Error(`Carousel card ${index + 1} must contain image or video.`);
      }

      if (hasImage && hasVideo) {
        throw new Error(`Carousel card ${index + 1} cannot contain both image and video.`);
      }
    }
  }

  private assertCarouselCardType(
    carouselCardType: CarouselCardType | undefined,
    cards: CarouselCard[],
  ): void {
    if (!carouselCardType || carouselCardType === "mixed") {
      return;
    }

    for (const [index, card] of cards.entries()) {
      if (carouselCardType === "image" && card.video) {
        throw new Error(`Carousel card ${index + 1} contains video but carouselCardType is "image".`);
      }

      if (carouselCardType === "video" && card.image) {
        throw new Error(`Carousel card ${index + 1} contains image but carouselCardType is "video".`);
      }
    }
  }

  private async normalizeCarouselCard(card: CarouselCard): Promise<CarouselCard> {
    return {
      ...card,
      image: await this.normalizeCarouselMedia(card.image),
      video: await this.normalizeCarouselMedia(card.video),
    };
  }

  private async normalizeCarouselMedia(
    media?: CarouselCard["image"] | CarouselCard["video"],
  ): Promise<CarouselCard["image"] | undefined> {
    if (!media) {
      return undefined;
    }

    if (media.buffer || media.url) {
      return media;
    }

    if (media.path) {
      const loaded = await this.media.load(media);
      return {
        ...media,
        buffer: loaded.buffer,
        mimetype: media.mimetype ?? loaded.metadata.mimetype,
        fileName: media.fileName ?? loaded.metadata.fileName,
      };
    }

    throw new Error("Carousel media must provide url, path or buffer.");
  }

  private async connectForAuthFlow(
    auth: BerryAuthOptions,
    readyEvent: "auth.qr" | "auth.link" | "auth.pairing_code",
    options?: ConnectFlowOptions,
  ): Promise<void> {
    if (options?.waitForConnection) {
      await this.connect(auth);
      return;
    }

    await this.sessions.get(this.options.sessionId);

    const waitForArtifactOrOpen = new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.bus.off(readyEvent, handleReady);
        this.bus.off("connection.open", handleOpen);
        this.bus.off("auth.error", handleAuthError);
        this.bus.off("connection.close", handleClose);
        this.bus.off("connection.failed", handleFailed);
      };

      const handleReady = () => {
        cleanup();
        resolve();
      };

      const handleOpen = () => {
        cleanup();
        resolve();
      };

      const handleAuthError = ({ error }: BerryEventMap["auth.error"]) => {
        cleanup();
        reject(new Error(error));
      };

      const handleClose = ({ reason, willReconnect }: BerryEventMap["connection.close"]) => {
        if (willReconnect || reason === "restart_required") {
          return;
        }

        cleanup();
        reject(new Error(`WhatsApp connection closed during auth flow (${reason}).`));
      };

      const handleFailed = ({ attempts, reason }: BerryEventMap["connection.failed"]) => {
        cleanup();
        reject(new Error(`WhatsApp connection failed after ${attempts} attempts (${reason}).`));
      };

      this.bus.on(readyEvent, handleReady);
      this.bus.on("connection.open", handleOpen);
      this.bus.on("auth.error", handleAuthError);
      this.bus.on("connection.close", handleClose);
      this.bus.on("connection.failed", handleFailed);
    });

    const connectPromise = this.socket.connect(auth);
    void connectPromise.catch(() => undefined);

    await Promise.race([waitForArtifactOrOpen, connectPromise]);
  }

  private bindInternals(): void {
    this.bus.on("qr", async (qr) => {
      this.lastQr = qr;
      await this.sessions.update(this.options.sessionId, { qr });
    });

    this.bus.on("auth.link", async ({ value }) => {
      await this.sessions.update(this.options.sessionId, {
        authMethod: "link",
        linkCode: value,
      });
    });

    this.bus.on("auth.qr", async ({ value }) => {
      await this.sessions.update(this.options.sessionId, {
        authMethod: "qr",
        qr: value,
      });

      if (this.options.printQrInTerminal !== false) {
        qrcode.generate(value, {
          small: this.options.qrSmall ?? true,
        });
      }
    });

    this.bus.on("auth.pairing_code", async ({ code }) => {
      await this.sessions.update(this.options.sessionId, {
        authMethod: "pairing_code",
        pairingCode: code,
      });
    });

    this.bus.on("connection.open", async () => {
      const session = await this.sessions.update(this.options.sessionId, { registered: true });
      this.bus.emit("auth.success", session);
    });

    this.bus.on("protocol.error", async ({ error }) => {
      this.bus.emit("auth.error", {
        sessionId: this.options.sessionId,
        error,
      });
    });

    this.bus.on("message.received", (message: IncomingMessage) => {
      this.store.upsertMessages(this.options.sessionId, [message]);
    });

    this.bus.on("message.sent", (message: OutgoingMessage) => {
      try {
        this.store.upsertMessages(this.options.sessionId, [toStorableSentMessage(message, this.socket.getOwnJid())]);
      } catch (error) {
        this.logger.warn({ err: error }, "failed to store sent message");
      }
    });

    this.bus.on("message.ack", (ack: MessageAck) => {
      this.store.upsertAck(this.options.sessionId, ack);
    });

    this.bus.on("presence.update", (_presence: PresenceRecord) => undefined);
    this.bus.on("chats.update", (chats) => {
      this.store.upsertChats(this.options.sessionId, chats);
    });
    this.bus.on("sync.contacts", (contacts) => {
      this.store.upsertContacts(this.options.sessionId, contacts);
    });
    this.bus.on("sync.groups", (groups) => {
      this.store.upsertGroups(this.options.sessionId, groups);
    });
  }
}

export class BerryProtocol extends BerryClient {}

export default BerryProtocol;

export * from "@berrysdk/events";
