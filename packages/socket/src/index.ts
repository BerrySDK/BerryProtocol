/**
 * @module modulo
 * @description Enhanced message sending capabilities including albums, cards,
 * interactive buttons, and rich media support beyond standard WhatsApp messages.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import makeWASocket, {
  type AnyMessageContent,
  type BinaryNode,
  DisconnectReason,
  decryptPollVote,
  downloadMediaMessage,
  fetchLatestBerryWebVersion,
  generateWAMessageFromContent,
  type GroupMetadata,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  type ParticipantAction,
  prepareWAMessageMedia,
  proto,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@berrysdk/transport";
import pino, { type Logger } from "pino";
import {
  type BerryAuthOptions,
  type BerryEventBus,
  type ButtonsPayload,
  type CallRecord,
  type CarouselCard,
  type CarouselMessagePayload,
  type ChatRecord,
  type ContactRecord,
  type GroupRecord,
  type IncomingMessage,
  type InteractivePayload,
  type ListPayload,
  type MessageAck,
  type PresenceRecord,
  type SyncBundle,
} from "@berrysdk/events";
import {
  ackFromWebMessageStatus,
  buttonsPayloadToLegacyButtonsMessageContent,
  buttonsPayloadToNativeFlowInteractiveContent,
  carouselButtonToNativeFlowButton,
  carouselPayloadToMessageContent,
  extractMessageEdit,
  extractMessageRevoke,
  extractPollPayload,
  interactivePayloadToMessageContent,
  interactiveNativeFlowAdditionalNodes,
  listToInteractiveMessageContent,
  hasCopyButton,
  normalizeIncomingMessage,
  sanitizeHeaderText,
} from "@berrysdk/wa-message";
import { getDefaultCopyHeaderImage } from "./placeholder-image.js";
import {
  abortableDelay,
  BoundedCache,
  computeReconnectDelay,
  generateNumericPairingCode,
  getDisconnectStatusCode,
  withTimeoutFallback,
} from "./utils.js";

export * from "./utils.js";
export { createGradientPng, getDefaultCopyHeaderImage } from "./placeholder-image.js";

/**
 * Optional persistent store for messages this session sent. WhatsApp asks the
 * sender to re-encrypt and resend a message when the recipient device could not
 * decrypt it ("retry receipt"); without the original content the recipient sees
 * "Waiting for this message". The in-memory cache covers the common case; a
 * persistent store also covers retries that arrive after a process restart.
 */
export interface OutgoingMessageStore {
  get(messageId: string): Promise<proto.IMessage | undefined> | proto.IMessage | undefined;
  set(messageId: string, message: proto.IMessage): Promise<void> | void;
}

/**
 * Adapts a byte-oriented backend (SQLite, Redis, files...) into an
 * {@link OutgoingMessageStore} by protobuf-encoding the message content.
 */
export const createEncodedMessageStore = (backend: {
  save(messageId: string, payload: Uint8Array): Promise<void> | void;
  load(messageId: string): Promise<Uint8Array | null | undefined> | Uint8Array | null | undefined;
}): OutgoingMessageStore => ({
  set: (messageId, message) => backend.save(messageId, proto.Message.encode(message).finish()),
  get: async (messageId) => {
    const payload = await backend.load(messageId);
    return payload ? proto.Message.decode(payload) : undefined;
  },
});

export interface SocketOptions {
  sessionId: string;
  logger?: Logger;
  /** Maximum automatic reconnect attempts before giving up. Default: 10. */
  reconnectMaxAttempts?: number;
  /** Base delay for exponential reconnect backoff. Default: 3000ms. */
  reconnectDelayMs?: number;
  /** Upper bound for a single reconnect delay. Default: 60000ms. */
  reconnectMaxDelayMs?: number;
  authFolder?: string;
  auth?: BerryAuthOptions;
  /** Request the full chat history on first link. Heavy for big accounts. Default: false. */
  syncFullHistory?: boolean;
  /** Pin the WhatsApp Web version instead of fetching the latest one. */
  version?: WAVersion;
  /** How many sent messages to keep in memory for retry receipts. Default: 2000. */
  messageCacheSize?: number;
  /** How long sent messages stay in the in-memory retry cache. Default: 24h. */
  messageCacheTtlMs?: number;
  /** Persistent fallback for sent messages (see {@link OutgoingMessageStore}). */
  messageStore?: OutgoingMessageStore;
  /** Delete the auth folder when WhatsApp reports the session as logged out. Default: true. */
  clearAuthOnLogout?: boolean;
  /**
   * Advanced: override the transport socket factory (custom transports, tests).
   * Defaults to the bundled WhatsApp Web transport.
   */
  makeSocket?: typeof makeWASocket;
  /** Automatically reject incoming voice/video calls. Default: false. */
  rejectCalls?: boolean;
  /** Mark incoming messages as read (blue ticks) as soon as they arrive. Default: false. */
  autoReadMessages?: boolean;
  /** Show this session as "online" while connected. Default: false. */
  alwaysOnline?: boolean;
  /**
   * WhatsApp only shows copy-code buttons when the message header has an image.
   * Messages with a copy button and no header image get this one (a neutral
   * gradient banner by default). Pass your own image, or false to disable.
   */
  copyButtonHeaderImage?: Buffer | false;
}

export interface GroupParticipantResult {
  jid: string;
  status: string;
}

export type ChatModification =
  | { action: "archive"; archived: boolean }
  | { action: "pin"; pinned: boolean }
  | { action: "mute"; mutedUntil: number | null }
  | { action: "markRead"; read: boolean }
  | { action: "delete" }
  | { action: "clear" };

type WAVersion = [number, number, number];
type SocketEventEmitter = WASocket["ev"];
type ConnectOutcome = "open" | "restart_required" | "logged_out" | "closed";
type CloseReason = "logged_out" | "restart_required" | "manual" | "connection_closed";

interface SocketContext {
  sock: WASocket;
  generation: number;
  opened: boolean;
  disposed: boolean;
  dispose: () => void;
  settle: (outcome: ConnectOutcome) => void;
}

const DEFAULT_RECONNECT_MAX_ATTEMPTS = 10;
const DEFAULT_RECONNECT_DELAY_MS = 3_000;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 60_000;
const DEFAULT_MESSAGE_CACHE_SIZE = 2_000;
const DEFAULT_MESSAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const RETRY_COUNTER_CACHE_SIZE = 5_000;
const RETRY_COUNTER_TTL_MS = 60 * 60 * 1_000;
const VERSION_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
const VERSION_FETCH_TIMEOUT_MS = 10_000;

let cachedWebVersion: { version: WAVersion; fetchedAt: number } | undefined;

type MessageContent = Record<string, unknown>;
const shouldDebugOutgoingMessages = process.env.BERRY_DEBUG_WA_MESSAGE === "1";
const MAX_CAROUSEL_CARDS = 10;
const BIZ_BOT_SUPPORT_PAYLOAD = "{}";

const debugJsonReplacer = (_key: string, value: unknown) => {
  if (Buffer.isBuffer(value)) {
    return `<Buffer ${value.length} bytes>`;
  }

  if (value instanceof Uint8Array) {
    return `<Uint8Array ${value.length} bytes>`;
  }

  return value;
};

const normalizePhoneNumber = (value: string): string => value.replace(/\D/g, "");

/**
 * Accepts a JID or a bare phone number ("+55 (11) 99999-9999") and returns a JID.
 */
export const toWhatsAppJid = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.includes("@")) {
    return trimmed;
  }

  const digits = trimmed.replace(/\D/g, "");
  return digits.length >= 8 ? `${digits}@s.whatsapp.net` : trimmed;
};

const assertTransportJid = (jid: string): string => {
  const normalized = toWhatsAppJid(jid);
  if (!normalized || !normalized.includes("@")) {
    throw new Error(
      `Invalid WhatsApp JID "${jid}". BerryProtocol expected something like "5511999999999@s.whatsapp.net".`,
    );
  }

  return normalized;
};

/** Accepts "AbCd123", "https://chat.whatsapp.com/AbCd123" etc. */
const extractInviteCode = (value: string): string => {
  const trimmed = value.trim();
  const match = trimmed.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]+)/);
  return match ? match[1] : trimmed;
};

const isPrivateChatJid = (jid: string): boolean =>
  jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid");

const aiLabelAdditionalNode = (): BinaryNode => ({
  tag: "bot",
  attrs: {
    biz_bot: "1",
  },
  content: undefined,
});

const toChatRecord = (chat: Record<string, unknown>): ChatRecord => ({
  id: String(chat.id ?? ""),
  name: typeof chat.name === "string" ? chat.name : undefined,
  unreadCount: typeof chat.unreadCount === "number" ? chat.unreadCount : undefined,
  lastMessageAt:
    typeof chat.conversationTimestamp === "number"
      ? new Date(chat.conversationTimestamp * 1000).toISOString()
      : undefined,
});

const toContactRecord = (contact: Record<string, unknown>): ContactRecord => ({
  id: String(contact.id ?? ""),
  name: typeof contact.name === "string" ? contact.name : undefined,
  pushName: typeof contact.notify === "string" ? contact.notify : undefined,
  shortName: typeof contact.verifiedName === "string" ? contact.verifiedName : undefined,
});

const toGroupRecord = (group: Record<string, unknown>): GroupRecord => ({
  id: String(group.id ?? ""),
  subject: String(group.subject ?? ""),
  participants: Array.isArray(group.participants)
    ? group.participants
        .map((participant) =>
          typeof participant === "object" && participant && "id" in participant
            ? String((participant as { id?: string }).id ?? "")
            : "",
        )
        .filter(Boolean)
    : [],
});

export class BerrySocket {
  private readonly logger: Logger;
  private reconnectAttempts = 0;
  private manualClose = false;
  private connected = false;
  private sock?: WASocket;
  private current?: SocketContext;
  private connectPromise?: Promise<void>;
  /** Bumped on every manual disconnect so stale connect loops stop themselves. */
  private loopGeneration = 0;
  private delayAbort?: AbortController;
  private authFolder?: string;
  private auth: BerryAuthOptions;
  private pairingCodeRequested = false;
  private readonly retryCounterCache = new BoundedCache<unknown>({
    maxEntries: RETRY_COUNTER_CACHE_SIZE,
    ttlMs: RETRY_COUNTER_TTL_MS,
  });
  private readonly msgRetryCounterCache = {
    get: <T>(key: string) => this.retryCounterCache.get(key) as T | undefined,
    set: <T>(key: string, value: T) => {
      this.retryCounterCache.set(key, value);
      return true;
    },
    del: (key: string) => (this.retryCounterCache.delete(key) ? 1 : 0),
    flushAll: () => this.retryCounterCache.clear(),
  };
  private readonly sentMessages: BoundedCache<proto.IMessage>;
  /** Last message seen per chat; WhatsApp wants it for archive/read sync patches. */
  private readonly lastMessageByChat = new BoundedCache<{
    key: WAMessage["key"];
    messageTimestamp: WAMessage["messageTimestamp"];
  }>({ maxEntries: 5_000 });
  private readonly receivedPolls = new BoundedCache<proto.IMessage>({
    maxEntries: 500,
    ttlMs: DEFAULT_MESSAGE_CACHE_TTL_MS * 7,
  });

  constructor(
    private readonly options: SocketOptions,
    private readonly bus: BerryEventBus,
  ) {
    this.logger = options.logger ?? pino({ name: "berry-socket" });
    this.auth = options.auth ?? { method: "link" };
    this.sentMessages = new BoundedCache<proto.IMessage>({
      maxEntries: options.messageCacheSize ?? DEFAULT_MESSAGE_CACHE_SIZE,
      ttlMs: options.messageCacheTtlMs ?? DEFAULT_MESSAGE_CACHE_TTL_MS,
    });
  }

  setAuth(auth: BerryAuthOptions): void {
    const method = auth.method ?? "link";
    const customPairingCode =
      method === "pairing_code"
        ? this.resolvePairingCode(auth.customPairingCode)
        : auth.customPairingCode;

    this.auth = {
      method,
      phoneNumber: auth.phoneNumber ? normalizePhoneNumber(auth.phoneNumber) : undefined,
      customPairingCode,
    };
    this.pairingCodeRequested = false;
  }

  /**
   * Opens the WhatsApp connection. Resolves once the session is open, rejects if
   * the session was logged out, reconnection gave up, or `disconnect()` was called
   * before the connection opened. Concurrent calls share the same attempt.
   */
  async connect(auth?: BerryAuthOptions): Promise<void> {
    if (auth) {
      this.setAuth(auth);
    }

    if (this.connectPromise) {
      return this.connectPromise;
    }

    if (this.isConnected()) {
      return;
    }

    this.manualClose = false;
    this.pairingCodeRequested = false;
    this.reconnectAttempts = 0;
    return this.startConnectLoop(false);
  }

  async disconnect(reason = "manual"): Promise<void> {
    this.manualClose = true;
    this.loopGeneration += 1;
    this.delayAbort?.abort();
    this.delayAbort = undefined;
    this.connectPromise = undefined;

    const context = this.current;
    this.current = undefined;
    this.sock = undefined;
    const wasConnected = this.connected;
    this.connected = false;

    if (!context) {
      return;
    }

    context.dispose();
    context.settle("closed");

    if (wasConnected || context.opened) {
      this.bus.emit("connection.close", {
        sessionId: this.options.sessionId,
        disconnectedAt: new Date().toISOString(),
        reason: "manual",
        willReconnect: false,
      });
    }

    try {
      await context.sock.end(new Error(reason));
    } catch (error) {
      this.logger.debug({ err: error }, "error while closing WhatsApp socket");
    }
  }

  async reconnect(): Promise<void> {
    await this.disconnect("reconnect");
    await this.connect();
  }

  async logout(): Promise<void> {
    // Mark as intentional before the transport emits its "logged out" close.
    this.manualClose = true;
    const sock = this.sock;
    try {
      await sock?.logout();
    } finally {
      await this.disconnect("logout");
      await this.clearAuthState();
    }
  }

  /** Changes runtime behaviour flags without reconnecting. */
  async setBehavior(behavior: Pick<SocketOptions, "rejectCalls" | "autoReadMessages" | "alwaysOnline">): Promise<void> {
    if (behavior.rejectCalls !== undefined) {
      this.options.rejectCalls = behavior.rejectCalls;
    }
    if (behavior.autoReadMessages !== undefined) {
      this.options.autoReadMessages = behavior.autoReadMessages;
    }
    if (behavior.alwaysOnline !== undefined && behavior.alwaysOnline !== this.options.alwaysOnline) {
      this.options.alwaysOnline = behavior.alwaysOnline;
      if (this.isConnected()) {
        await this.sock!.sendPresenceUpdate(behavior.alwaysOnline ? "available" : "unavailable");
      }
    }
  }

  isConnected(): boolean {
    return this.connected && Boolean(this.sock?.user?.id);
  }

  async sendMessage(
    to: string,
    content: MessageContent,
    options?: Record<string, unknown>,
  ): Promise<WAMessage> {
    if (!this.sock) {
      throw new Error("Socket is not connected.");
    }

    const result = await this.sock.sendMessage(to, content as never, options as never);
    if (!result) {
      throw new Error("WhatsApp did not return a message receipt for the send operation.");
    }

    this.rememberSentMessage(result);
    return result;
  }

  async sendTransportMessage(
    to: string,
    content: AnyMessageContent,
    options?: Record<string, unknown>,
  ): Promise<WAMessage> {
    return this.sendMessage(assertTransportJid(to), content as MessageContent, options);
  }

  async editMessage(to: string, messageId: string, text: string): Promise<WAMessage> {
    const recipientJid = assertTransportJid(to);
    return this.sendTransportMessage(recipientJid, {
      text,
      edit: {
        remoteJid: recipientJid,
        fromMe: true,
        id: messageId,
      },
    });
  }

  async sendLegacyButtonsMessage(to: string, buttons: ButtonsPayload): Promise<WAMessage> {
    // Like the legacy list, legacy buttons need a biz node or current clients
    // drop them silently.
    return this.relayPreparedMessage(
      "buttons-legacy",
      to,
      buttonsPayloadToLegacyButtonsMessageContent(buttons),
      { additionalNodes: interactiveNativeFlowAdditionalNodes() },
    );
  }

  async sendInteractiveMessage(to: string, interactive: InteractivePayload): Promise<WAMessage> {
    return this.relayPreparedMessage(
      "interactive",
      to,
      interactivePayloadToMessageContent(interactive),
      { additionalNodes: interactiveNativeFlowAdditionalNodes() },
    );
  }

  async sendReplyButtonsMessage(to: string, buttons: ButtonsPayload): Promise<WAMessage> {
    const content = buttonsPayloadToNativeFlowInteractiveContent(buttons);

    const fallbackImage = this.options.copyButtonHeaderImage === false
      ? undefined
      : this.options.copyButtonHeaderImage ?? getDefaultCopyHeaderImage();
    const image =
      buttons.header?.image ??
      (hasCopyButton(buttons) && fallbackImage ? { buffer: fallbackImage, mimetype: "image/png" } : undefined);
    if (image) {
      // Same upload path carousel cards use; the image becomes the header.
      const media = await prepareWAMessageMedia(this.toCarouselImageMediaMessage(image), {
        upload: this.requireSocket().waUploadToServer,
        logger: this.logger,
      });
      const interactive = (content as { interactiveMessage: proto.Message.IInteractiveMessage }).interactiveMessage;
      interactive.header = {
        title: interactive.header?.title ?? sanitizeHeaderText(buttons.header?.title ?? ""),
        subtitle: interactive.header?.subtitle ?? (buttons.header?.subtitle ? sanitizeHeaderText(buttons.header.subtitle) : undefined),
        hasMediaAttachment: true,
        imageMessage: media.imageMessage ?? undefined,
      };
    }

    return this.relayPreparedMessage("buttons", to, content, {
      additionalNodes: interactiveNativeFlowAdditionalNodes(),
    });
  }

  async sendListMessage(to: string, list: ListPayload): Promise<WAMessage> {
    return this.relayPreparedMessage("list", to, listToInteractiveMessageContent(list), {
      additionalNodes: interactiveNativeFlowAdditionalNodes(),
    });
  }

  async sendCarouselMessage(
    to: string,
    payload: CarouselMessagePayload,
    options?: { ai?: boolean },
  ): Promise<WAMessage> {
    this.requireSocketUser();
    const recipientJid = assertTransportJid(to);
    const cards = payload.cards ?? [];

    if (!cards.length) {
      throw new Error("Carousel payload requires at least one card.");
    }

    if (cards.length > MAX_CAROUSEL_CARDS) {
      throw new Error(`Carousel payload supports at most ${MAX_CAROUSEL_CARDS} cards.`);
    }

    if (options?.ai && !isPrivateChatJid(recipientJid)) {
      throw new Error("AI labeled carousel messages are only allowed in private chat.");
    }

    this.assertCarouselCardType(payload);

    const preparedCards = await Promise.all(
      cards.map((card, index) => this.prepareCarouselCard(card, index)),
    );
    const content = carouselPayloadToMessageContent({
      text: payload.text,
      footer: payload.footer,
      cards: preparedCards,
    });

    const additionalNodes: BinaryNode[] = [];
    if (preparedCards.some((card) => !!card.nativeFlowMessage?.buttons?.length)) {
      additionalNodes.push(...interactiveNativeFlowAdditionalNodes());
    }

    if (options?.ai) {
      additionalNodes.push(aiLabelAdditionalNode());
    }

    return this.relayPreparedMessage("carousel", recipientJid, content, {
      additionalNodes: additionalNodes.length ? additionalNodes : undefined,
      beforeRelay: options?.ai
        ? (message) => this.applyAiLabelToCarouselMessage(recipientJid, message)
        : undefined,
    });
  }

  async subscribePresence(jid: string): Promise<void> {
    if (!this.sock) {
      throw new Error("Socket is not connected.");
    }

    await this.sock.presenceSubscribe(jid);
  }

  async sendPresenceUpdate(
    status: "available" | "composing" | "recording" | "paused" | "unavailable",
    jid?: string,
  ): Promise<void> {
    if (!this.sock) {
      throw new Error("Socket is not connected.");
    }

    await this.sock.sendPresenceUpdate(status, jid);
  }

  async fetchGroups(): Promise<GroupRecord[]> {
    if (!this.sock) {
      throw new Error("Socket is not connected.");
    }

    const groups = await this.sock.groupFetchAllParticipating();
    return Object.values(groups).map((group) =>
      toGroupRecord(group as unknown as Record<string, unknown>),
    );
  }

  // ---------------------------------------------------------------- groups

  async groupMetadata(jid: string): Promise<GroupMetadata> {
    return this.requireSocket().groupMetadata(assertTransportJid(jid));
  }

  async groupCreate(subject: string, participants: string[]): Promise<GroupMetadata> {
    return this.requireSocket().groupCreate(subject, participants.map(assertTransportJid));
  }

  async groupUpdateSubject(jid: string, subject: string): Promise<void> {
    await this.requireSocket().groupUpdateSubject(assertTransportJid(jid), subject);
  }

  async groupUpdateDescription(jid: string, description?: string): Promise<void> {
    await this.requireSocket().groupUpdateDescription(assertTransportJid(jid), description);
  }

  async groupUpdatePicture(jid: string, image: Buffer): Promise<void> {
    await this.requireSocket().updateProfilePicture(assertTransportJid(jid), image);
  }

  async groupParticipantsUpdate(
    jid: string,
    participants: string[],
    action: Exclude<ParticipantAction, "modify">,
  ): Promise<GroupParticipantResult[]> {
    const result = await this.requireSocket().groupParticipantsUpdate(
      assertTransportJid(jid),
      participants.map(assertTransportJid),
      action,
    );
    return result.map((item) => ({ jid: item.jid ?? "", status: String(item.status ?? "") }));
  }

  /** Approves or rejects pending join requests (groups with admin approval). */
  async groupRequestParticipantsUpdate(
    jid: string,
    participants: string[],
    action: "approve" | "reject",
  ): Promise<GroupParticipantResult[]> {
    const result = await this.requireSocket().groupRequestParticipantsUpdate(
      assertTransportJid(jid),
      participants.map(assertTransportJid),
      action,
    );
    return result.map((item) => ({ jid: item.jid ?? "", status: String(item.status ?? "") }));
  }

  async groupSettingUpdate(
    jid: string,
    setting: "announcement" | "not_announcement" | "locked" | "unlocked",
  ): Promise<void> {
    await this.requireSocket().groupSettingUpdate(assertTransportJid(jid), setting);
  }

  async groupToggleEphemeral(jid: string, expirationSeconds: number): Promise<void> {
    await this.requireSocket().groupToggleEphemeral(assertTransportJid(jid), expirationSeconds);
  }

  async groupInviteCode(jid: string): Promise<string | undefined> {
    return this.requireSocket().groupInviteCode(assertTransportJid(jid));
  }

  async groupRevokeInvite(jid: string): Promise<string | undefined> {
    return this.requireSocket().groupRevokeInvite(assertTransportJid(jid));
  }

  async groupGetInviteInfo(code: string): Promise<GroupMetadata> {
    return this.requireSocket().groupGetInviteInfo(extractInviteCode(code));
  }

  async groupAcceptInvite(code: string): Promise<string | undefined> {
    return this.requireSocket().groupAcceptInvite(extractInviteCode(code));
  }

  async groupLeave(jid: string): Promise<void> {
    await this.requireSocket().groupLeave(assertTransportJid(jid));
  }

  // ----------------------------------------------------------------- chats

  /** Marks the given messages as read (blue ticks). */
  async readMessages(keys: Array<{ remoteJid: string; id: string; participant?: string; fromMe?: boolean }>): Promise<void> {
    await this.requireSocket().readMessages(
      keys.map((key) => ({ ...key, remoteJid: assertTransportJid(key.remoteJid), fromMe: key.fromMe ?? false })),
    );
  }

  async modifyChat(jid: string, modification: ChatModification): Promise<void> {
    const sock = this.requireSocket();
    const chatJid = assertTransportJid(jid);
    const last = this.lastMessageByChat.get(jidNormalizedUser(chatJid));
    const lastMessages = (last ? [last] : []) as never[];

    switch (modification.action) {
      case "archive":
        await sock.chatModify({ archive: modification.archived, lastMessages } as never, chatJid);
        return;
      case "pin":
        await sock.chatModify({ pin: modification.pinned } as never, chatJid);
        return;
      case "mute":
        await sock.chatModify({ mute: modification.mutedUntil } as never, chatJid);
        return;
      case "markRead":
        await sock.chatModify({ markRead: modification.read, lastMessages } as never, chatJid);
        return;
      case "delete":
        await sock.chatModify({ delete: true, lastMessages } as never, chatJid);
        return;
      case "clear":
        await sock.chatModify({ clear: true, lastMessages } as never, chatJid);
        return;
    }
  }

  async updateBlockStatus(jid: string, action: "block" | "unblock"): Promise<void> {
    await this.requireSocket().updateBlockStatus(assertTransportJid(jid), action);
  }

  async profilePictureUrl(jid: string, type: "preview" | "image" = "image"): Promise<string | undefined> {
    try {
      return await this.requireSocket().profilePictureUrl(assertTransportJid(jid), type);
    } catch (error) {
      // WhatsApp answers 404/401 when there is no picture or it is private.
      const status = getDisconnectStatusCode(error);
      if (status === 401 || status === 404 || /item-not-found|not-authorized/i.test(String((error as Error).message))) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Checks which numbers have WhatsApp and returns the JID WhatsApp actually
   * uses (important for Brazilian numbers with/without the extra 9 digit).
   */
  async checkNumbers(numbers: string[]): Promise<Array<{ input: string; exists: boolean; jid?: string }>> {
    const sock = this.requireSocket();
    const results = await Promise.all(
      numbers.map(async (input) => {
        if (input.includes("@g.us") || input.includes("@newsletter")) {
          return { input, exists: true, jid: input };
        }

        const digits = toWhatsAppJid(input).split("@")[0].replace(/\D/g, "");
        const [match] = (await sock.onWhatsApp(digits)) ?? [];
        return match?.exists
          ? { input, exists: true, jid: String(match.jid) }
          : { input, exists: false };
      }),
    );
    return results;
  }

  // --------------------------------------------------------------- profile

  async updateProfileName(name: string): Promise<void> {
    await this.requireSocket().updateProfileName(name);
  }

  async updateProfileStatus(status: string): Promise<void> {
    await this.requireSocket().updateProfileStatus(status);
  }

  async updateProfilePicture(image: Buffer): Promise<void> {
    const sock = this.requireSocketUser();
    await sock.updateProfilePicture(jidNormalizedUser(sock.user!.id), image);
  }

  async removeProfilePicture(): Promise<void> {
    const sock = this.requireSocketUser();
    await sock.removeProfilePicture(jidNormalizedUser(sock.user!.id));
  }

  /** Own account JID (without device suffix), when connected. */
  getOwnJid(): string | undefined {
    const id = this.sock?.user?.id;
    return id ? jidNormalizedUser(id) : undefined;
  }

  async downloadMedia(message: WAMessage): Promise<Buffer> {
    const data = await downloadMediaMessage(
      message,
      "buffer",
      {},
      this.sock
        ? {
            logger: this.logger,
            reuploadRequest: this.sock.updateMediaMessage,
          }
        : undefined,
    );
    return Buffer.isBuffer(data) ? data : Buffer.from(data);
  }

  /**
   * Advanced: relays arbitrary message content with optional extra stanza nodes
   * (e.g. the `biz` node interactive messages need). Useful to experiment with
   * new WhatsApp formats.
   */
  async relayContent(
    to: string,
    content: Record<string, unknown>,
    options?: { additionalNodes?: BinaryNode[] },
  ): Promise<WAMessage> {
    return this.relayPreparedMessage("raw", to, content, options);
  }

  /** True when `messageId` is a message this session sent (memory cache or store). */
  async isOwnMessage(messageId: string): Promise<boolean> {
    return (await this.getSentMessage(messageId)) !== undefined;
  }

  /**
   * Builds, relays and remembers a message assembled outside `sendMessage`
   * (interactive lists, buttons, carousels). Remembering is what lets the
   * transport answer WhatsApp retry receipts for these messages.
   */
  private async relayPreparedMessage(
    kind: string,
    to: string,
    content: Record<string, unknown>,
    options?: {
      additionalNodes?: BinaryNode[];
      beforeRelay?: (message: WAMessage) => void;
    },
  ): Promise<WAMessage> {
    const sock = this.requireSocketUser();
    const recipientJid = assertTransportJid(to);
    const fullMessage = generateWAMessageFromContent(recipientJid, content as never, {
      userJid: sock.user!.id,
    }) as WAMessage;

    options?.beforeRelay?.(fullMessage);
    this.logOutgoingMessage(kind, fullMessage);

    await sock.relayMessage(recipientJid, fullMessage.message!, {
      messageId: fullMessage.key.id!,
      ...(options?.additionalNodes?.length ? { additionalNodes: options.additionalNodes } : {}),
    });

    this.rememberSentMessage(fullMessage);
    return fullMessage;
  }

  private requireSocket(): WASocket {
    if (!this.sock) {
      throw new Error("Socket is not connected.");
    }

    return this.sock;
  }

  private requireSocketUser(): WASocket {
    if (!this.sock?.user?.id) {
      throw new Error("Socket is not connected.");
    }

    return this.sock;
  }

  private rememberSentMessage(message: WAMessage): void {
    const id = message.key.id;
    if (!id || !message.message) {
      return;
    }

    this.sentMessages.set(id, message.message);

    const store = this.options.messageStore;
    if (!store) {
      return;
    }

    void Promise.resolve()
      .then(() => store.set(id, message.message!))
      .catch((error: unknown) => {
        this.logger.warn({ err: error, messageId: id }, "failed to persist outgoing message");
      });
  }

  private async getSentMessage(messageId: string): Promise<proto.IMessage | undefined> {
    const cached = this.sentMessages.get(messageId);
    if (cached) {
      return cached;
    }

    const store = this.options.messageStore;
    if (!store) {
      return undefined;
    }

    try {
      const stored = await store.get(messageId);
      if (stored) {
        this.sentMessages.set(messageId, stored);
      }
      return stored ?? undefined;
    } catch (error) {
      this.logger.warn({ err: error, messageId }, "failed to load outgoing message from store");
      return undefined;
    }
  }

  private startConnectLoop(backoffFirst: boolean): Promise<void> {
    const generation = this.loopGeneration;
    const loop = this.runConnectLoop(generation, backoffFirst);
    const tracked: Promise<void> = loop.finally(() => {
      if (this.connectPromise === tracked) {
        this.connectPromise = undefined;
      }
    });
    this.connectPromise = tracked;
    return tracked;
  }

  private isLoopActive(generation: number): boolean {
    return !this.manualClose && generation === this.loopGeneration;
  }

  private async runConnectLoop(generation: number, backoffFirst: boolean): Promise<void> {
    let needsBackoff = backoffFirst;
    let lastReason = "connection_closed";

    while (true) {
      if (!this.isLoopActive(generation)) {
        throw new Error("WhatsApp connection was closed before it opened.");
      }

      if (needsBackoff) {
        await this.waitBeforeReconnect(lastReason);
        if (!this.isLoopActive(generation)) {
          throw new Error("WhatsApp connection was closed before it opened.");
        }
      }

      const outcome = await this.openSocketOnce(generation);

      switch (outcome) {
        case "open":
          return;
        case "restart_required":
          // WhatsApp asks for an immediate restart right after linking; no backoff.
          needsBackoff = false;
          this.bus.emit("connection.reconnecting", {
            sessionId: this.options.sessionId,
            attempt: this.reconnectAttempts + 1,
            delayMs: 0,
          });
          continue;
        case "logged_out":
          await this.handleLoggedOut();
          throw new Error("WhatsApp session logged out.");
        case "closed":
          needsBackoff = true;
          lastReason = "connection_closed";
          continue;
      }
    }
  }

  private async waitBeforeReconnect(reason: string): Promise<void> {
    const maxAttempts = this.options.reconnectMaxAttempts ?? DEFAULT_RECONNECT_MAX_ATTEMPTS;
    if (this.reconnectAttempts >= maxAttempts) {
      this.bus.emit("connection.failed", {
        sessionId: this.options.sessionId,
        attempts: this.reconnectAttempts,
        reason,
      });
      throw new Error(
        `Unable to reconnect to WhatsApp after ${this.reconnectAttempts} attempts (${reason}).`,
      );
    }

    this.reconnectAttempts += 1;
    const delayMs = computeReconnectDelay(this.reconnectAttempts, {
      baseDelayMs: this.options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS,
      maxDelayMs: this.options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS,
    });

    this.bus.emit("connection.reconnecting", {
      sessionId: this.options.sessionId,
      attempt: this.reconnectAttempts,
      delayMs,
    });

    this.delayAbort = new AbortController();
    await abortableDelay(delayMs, this.delayAbort.signal);
    this.delayAbort = undefined;
  }

  private willReconnectAfter(reason: CloseReason): boolean {
    if (this.manualClose || reason === "logged_out" || reason === "manual") {
      return false;
    }

    if (reason === "restart_required") {
      return true;
    }

    const maxAttempts = this.options.reconnectMaxAttempts ?? DEFAULT_RECONNECT_MAX_ATTEMPTS;
    return this.reconnectAttempts < maxAttempts;
  }

  private async resolveWebVersion(): Promise<WAVersion | undefined> {
    if (this.options.version) {
      return this.options.version;
    }

    if (cachedWebVersion && Date.now() - cachedWebVersion.fetchedAt < VERSION_CACHE_TTL_MS) {
      return cachedWebVersion.version;
    }

    const result = await withTimeoutFallback(
      fetchLatestBerryWebVersion(),
      VERSION_FETCH_TIMEOUT_MS,
      undefined,
    );

    if (!result?.version) {
      // Fall back to the version bundled with the transport.
      return cachedWebVersion?.version;
    }

    if (result.isLatest) {
      cachedWebVersion = { version: result.version as WAVersion, fetchedAt: Date.now() };
    }

    return result.version as WAVersion;
  }

  private assertCarouselCardType(payload: CarouselMessagePayload): void {
    if (!payload.carouselCardType || payload.carouselCardType === "mixed") {
      return;
    }

    for (const [index, card] of payload.cards.entries()) {
      if (payload.carouselCardType === "image" && card.video) {
        throw new Error(`Carousel card ${index + 1} contains video but carouselCardType is "image".`);
      }

      if (payload.carouselCardType === "video" && card.image) {
        throw new Error(`Carousel card ${index + 1} contains image but carouselCardType is "video".`);
      }
    }
  }

  private applyAiLabelToCarouselMessage(jid: string, message: WAMessage): void {
    if (!isPrivateChatJid(jid)) {
      throw new Error("AI labeled carousel messages are only allowed in private chat.");
    }

    const viewOnceMessage = message.message?.viewOnceMessage;
    const innerMessage = viewOnceMessage?.message;
    if (!innerMessage) {
      throw new Error("BerryProtocol expected a viewOnceMessage wrapper for carousel AI label injection.");
    }

    innerMessage.messageContextInfo ||= {};
    innerMessage.messageContextInfo.supportPayload = BIZ_BOT_SUPPORT_PAYLOAD;
  }

  private async prepareCarouselCard(
    card: CarouselCard,
    index: number,
  ): Promise<proto.Message.IInteractiveMessage> {
    const hasImage = !!card.image;
    const hasVideo = !!card.video;

    if (!hasImage && !hasVideo) {
      throw new Error(`Carousel card ${index + 1} must contain image or video.`);
    }

    if (hasImage && hasVideo) {
      throw new Error(`Carousel card ${index + 1} cannot contain both image and video.`);
    }

    const header: {
      title?: string;
      hasMediaAttachment: boolean;
      imageMessage?: proto.Message.IImageMessage;
      videoMessage?: proto.Message.IVideoMessage;
    } = {
      title: card.title ?? "",
      hasMediaAttachment: true,
    };

    if (card.image) {
      const media = await prepareWAMessageMedia(
        this.toCarouselImageMediaMessage(card.image),
        {
          upload: this.sock!.waUploadToServer,
          logger: this.logger,
        },
      );
      header.imageMessage = media.imageMessage ?? undefined;
    } else if (card.video) {
      const media = await prepareWAMessageMedia(
        this.toCarouselVideoMediaMessage(card.video),
        {
          upload: this.sock!.waUploadToServer,
          logger: this.logger,
        },
      );
      header.videoMessage = media.videoMessage ?? undefined;
    }

    return {
      header,
      body: card.body
        ? {
            text: card.body,
          }
        : undefined,
      footer: card.footer
        ? {
            text: card.footer,
          }
        : undefined,
      nativeFlowMessage:
        card.buttons && card.buttons.length > 0
          ? {
              buttons: card.buttons.map((button, buttonIndex) =>
                carouselButtonToNativeFlowButton(button, buttonIndex),
              ),
              messageParamsJson: "",
              messageVersion: 1,
            }
          : undefined,
    };
  }

  private toCarouselImageMediaMessage(media: NonNullable<CarouselCard["image"]>) {
    const source = media.buffer ?? (media.url ? { url: media.url } : undefined);
    if (!source) {
      throw new Error("Carousel image media must provide buffer or url before reaching the socket layer.");
    }

    return {
      image: source,
      ...(media.mimetype ? { mimetype: media.mimetype } : {}),
      ...(media.fileName ? { fileName: media.fileName } : {}),
    };
  }

  private toCarouselVideoMediaMessage(media: NonNullable<CarouselCard["video"]>) {
    const source = media.buffer ?? (media.url ? { url: media.url } : undefined);
    if (!source) {
      throw new Error("Carousel video media must provide buffer or url before reaching the socket layer.");
    }

    return {
      video: source,
      ...(media.mimetype ? { mimetype: media.mimetype } : {}),
      ...(media.fileName ? { fileName: media.fileName } : {}),
    };
  }

  /**
   * Creates one transport socket and resolves with how its first connection
   * attempt ended. Closes that happen after the socket opened are handled by
   * {@link handleCloseAfterOpen}, which starts a new connect loop if needed.
   */
  private async openSocketOnce(generation: number): Promise<ConnectOutcome> {
    const sessionDir = await this.ensureAuthDir();
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const version = await this.resolveWebVersion();

    if (!this.isLoopActive(generation)) {
      return "closed";
    }

    return new Promise<ConnectOutcome>((resolveOutcome, rejectOutcome) => {
      let settled = false;
      const disposers: Array<() => void> = [];

      let sock: WASocket;
      try {
        const createSocket = this.options.makeSocket ?? makeWASocket;
        sock = createSocket({
          ...(version ? { version } : {}),
          logger: this.logger,
          auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, this.logger),
          },
          printQRInTerminal: false,
          syncFullHistory: this.options.syncFullHistory ?? false,
          markOnlineOnConnect: this.options.alwaysOnline ?? false,
          emitOwnEvents: true,
          msgRetryCounterCache: this.msgRetryCounterCache,
          getMessage: async (key) => (key.id ? this.getSentMessage(key.id) : undefined),
        });
      } catch (error) {
        rejectOutcome(error);
        return;
      }

      const context: SocketContext = {
        sock,
        generation,
        opened: false,
        disposed: false,
        dispose: () => {
          if (context.disposed) {
            return;
          }
          context.disposed = true;
          for (const dispose of disposers.splice(0)) {
            dispose();
          }
        },
        settle: (outcome) => {
          if (settled) {
            return;
          }
          settled = true;
          resolveOutcome(outcome);
        },
      };

      this.current = context;
      this.sock = sock;

      const bind: SocketEventEmitter["on"] = (event, listener) => {
        sock.ev.on(event, listener);
        disposers.push(() => sock.ev.off(event, listener));
      };

      bind("creds.update", () => {
        void saveCreds().catch((error: unknown) => {
          this.logger.error({ err: error }, "failed to persist WhatsApp credentials");
        });
      });

      bind("connection.update", (update) => {
        if (context.disposed) {
          return;
        }

        if (update.qr) {
          this.bus.emit("qr", update.qr);
          this.bus.emit("auth.link", {
            sessionId: this.options.sessionId,
            value: update.qr,
          });
          this.bus.emit("auth.qr", {
            sessionId: this.options.sessionId,
            value: update.qr,
          });
          void this.maybeRequestPairingCode(sock);
        }

        if (update.connection === "open") {
          context.opened = true;
          // Release the connect lock synchronously so a close that arrives right
          // after "open" can start a fresh reconnect loop.
          this.connectPromise = undefined;
          this.connected = true;
          this.reconnectAttempts = 0;
          this.bus.emit("connection.open", {
            sessionId: this.options.sessionId,
            connectedAt: new Date().toISOString(),
          });
          context.settle("open");
          return;
        }

        if (update.connection === "close") {
          this.handleSocketClose(context, update.lastDisconnect?.error);
        }
      });

      this.bindMessageEvents(bind);
    });
  }

  private handleSocketClose(context: SocketContext, error: unknown): void {
    const statusCode = getDisconnectStatusCode(error, DisconnectReason.restartRequired);
    const reason: CloseReason =
      statusCode === DisconnectReason.loggedOut
        ? "logged_out"
        : statusCode === DisconnectReason.restartRequired
          ? "restart_required"
          : "connection_closed";

    const wasOpen = context.opened;
    context.dispose();

    if (this.current === context) {
      this.current = undefined;
      this.sock = undefined;
      this.connected = false;
    }

    this.bus.emit("connection.close", {
      sessionId: this.options.sessionId,
      disconnectedAt: new Date().toISOString(),
      reason,
      statusCode,
      willReconnect: this.willReconnectAfter(reason),
    });

    const outcome: ConnectOutcome =
      reason === "logged_out" ? "logged_out" : reason === "restart_required" ? "restart_required" : "closed";

    if (!wasOpen) {
      context.settle(outcome);
      return;
    }

    this.handleCloseAfterOpen(context.generation, outcome);
  }

  private handleCloseAfterOpen(generation: number, outcome: ConnectOutcome): void {
    if (outcome === "logged_out") {
      const intentional = this.manualClose;
      void this.handleLoggedOut().finally(() => {
        if (!intentional) {
          this.bus.emit("protocol.error", {
            sessionId: this.options.sessionId,
            error: "WhatsApp session logged out.",
          });
        }
      });
      return;
    }

    if (!this.isLoopActive(generation) || this.connectPromise) {
      return;
    }

    this.startConnectLoop(outcome !== "restart_required").catch((error: unknown) => {
      if (!this.isLoopActive(generation)) {
        return; // stopped by disconnect()/logout(), not a failure
      }

      this.bus.emit("protocol.error", {
        sessionId: this.options.sessionId,
        error: (error as Error).message,
      });
    });
  }

  private async handleLoggedOut(): Promise<void> {
    this.sentMessages.clear();
    this.retryCounterCache.clear();

    if (this.options.clearAuthOnLogout === false) {
      return;
    }

    await this.clearAuthState();
  }

  private async clearAuthState(): Promise<void> {
    const sessionDir = this.authFolder ?? this.resolveSessionDir();
    try {
      await rm(sessionDir, { recursive: true, force: true });
      this.logger.info({ sessionDir }, "cleared WhatsApp auth state after logout");
    } catch (error) {
      this.logger.warn({ err: error, sessionDir }, "failed to clear WhatsApp auth state");
    }
  }

  private bindMessageEvents(bind: SocketEventEmitter["on"]): void {
    bind("messages.upsert", ({ messages, type }) => {
      for (const message of messages) {
        this.rememberPollCreation(message);
        if (message.key.remoteJid && message.key.id && message.messageTimestamp) {
          this.lastMessageByChat.set(jidNormalizedUser(message.key.remoteJid), {
            key: message.key,
            messageTimestamp: message.messageTimestamp,
          });
        }

        if (type !== "notify") {
          continue;
        }

        if (this.emitProtocolEvents(message)) {
          continue;
        }

        if (message.key.fromMe) {
          continue;
        }

        const normalized = normalizeIncomingMessage(message);
        if (normalized) {
          this.bus.emit("message.received", normalized);
          if (this.options.autoReadMessages) {
            void this.sock?.readMessages([message.key]).catch((error: unknown) => {
              this.logger.debug({ err: error }, "failed to auto-read message");
            });
          }
        }
      }
    });

    bind("call", (calls) => {
      for (const call of calls) {
        const record: CallRecord = {
          id: call.id,
          from: call.from,
          chatId: call.chatId,
          isVideo: Boolean(call.isVideo),
          isGroup: Boolean(call.isGroup),
          groupJid: call.groupJid,
          status: call.status as CallRecord["status"],
          date: (call.date instanceof Date ? call.date : new Date()).toISOString(),
        };

        if (this.options.rejectCalls && call.status === "offer" && !call.offline) {
          record.autoRejected = true;
          void this.sock?.rejectCall(call.id, call.from).catch((error: unknown) => {
            this.logger.warn({ err: error, callId: call.id }, "failed to reject call");
          });
        }

        this.bus.emit("call.received", record);
      }
    });

    bind("group-participants.update", (update) => {
      this.bus.emit("group.participants", {
        groupId: update.id,
        author: update.author || undefined,
        action: update.action as ParticipantAction,
        participants: update.participants.map((participant) =>
          typeof participant === "string" ? participant : String((participant as { id?: string }).id ?? ""),
        ),
      });
    });

    bind("groups.update", (updates) => {
      for (const update of updates) {
        if (!update.id) {
          continue;
        }

        this.bus.emit("group.update", {
          id: update.id,
          subject: update.subject ?? undefined,
          description: update.desc ?? undefined,
          announce: update.announce ?? undefined,
          restrict: update.restrict ?? undefined,
          ephemeralDuration: update.ephemeralDuration ?? undefined,
        });
      }
    });

    bind("messages.update", (updates) => {
      for (const item of updates) {
        // Only status changes are acks; edits, reactions, stub updates etc. are not.
        if (item.update.status === undefined || item.update.status === null) {
          continue;
        }

        const ack: MessageAck = {
          messageId: item.key.id ?? "",
          remoteJid: item.key.remoteJid ?? "",
          ack: ackFromWebMessageStatus(item.update.status),
          updatedAt: new Date().toISOString(),
        };
        this.bus.emit("message.ack", ack);
      }
    });

    bind("message-receipt.update", (receipts) => {
      for (const receipt of receipts) {
        const hasRead = Boolean(receipt.receipt.readTimestamp || receipt.receipt.playedTimestamp);
        const hasDelivery = Boolean(receipt.receipt.receiptTimestamp);
        if (!hasRead && !hasDelivery) {
          continue;
        }

        this.bus.emit("message.ack", {
          messageId: receipt.key.id ?? "",
          remoteJid: receipt.key.remoteJid ?? "",
          ack: hasRead ? "read" : "delivered",
          updatedAt: new Date().toISOString(),
        });
      }
    });

    bind("presence.update", ({ id, presences }) => {
      for (const presence of Object.values(presences)) {
        const payload: PresenceRecord = {
          id,
          status: (presence.lastKnownPresence as PresenceRecord["status"]) ?? "available",
          lastSeenAt:
            typeof presence.lastSeen === "number"
              ? new Date(presence.lastSeen * 1000).toISOString()
              : undefined,
        };
        this.bus.emit("presence.update", payload);
      }
    });

    bind("chats.update", (chats) => {
      this.bus.emit(
        "chats.update",
        chats.map((chat) => toChatRecord(chat as unknown as Record<string, unknown>)),
      );
    });

    bind("contacts.upsert", (contacts) => {
      this.bus.emit(
        "sync.contacts",
        contacts.map((contact) => toContactRecord(contact as unknown as Record<string, unknown>)),
      );
    });

    bind("groups.upsert", (groups) => {
      this.bus.emit(
        "sync.groups",
        groups.map((group) => toGroupRecord(group as unknown as Record<string, unknown>)),
      );
    });

    bind("messaging-history.set", ({ chats, contacts, messages }) => {
      const incomingMessages = messages
        .map((message) => normalizeIncomingMessage(message))
        .filter((message): message is IncomingMessage => !!message);

      const payload: SyncBundle = {
        contacts: contacts.map((contact) =>
          toContactRecord(contact as unknown as Record<string, unknown>),
        ),
        chats: chats.map((chat) => toChatRecord(chat as unknown as Record<string, unknown>)),
        groups: [],
        messages: incomingMessages,
      };

      this.bus.emit("sync.history", payload);
      this.bus.emit("sync.messages", incomingMessages);
    });
  }

  /**
   * Emits message.edited / message.deleted / poll.vote for protocol-level
   * messages. Returns true when the message was fully handled.
   */
  private emitProtocolEvents(message: WAMessage): boolean {
    const remoteJid = message.key.remoteJid ?? "";

    const edit = extractMessageEdit(message);
    if (edit) {
      this.bus.emit("message.edited", {
        messageId: edit.messageId,
        remoteJid,
        from: message.key.participant ?? remoteJid,
        text: edit.text,
        editedAt: new Date().toISOString(),
      });
      return true;
    }

    const revoke = extractMessageRevoke(message);
    if (revoke) {
      this.bus.emit("message.deleted", {
        messageId: revoke.messageId,
        remoteJid,
        deletedBy: message.key.participant ?? remoteJid,
        fromMe: Boolean(message.key.fromMe),
      });
      return true;
    }

    const pollUpdate = normalizeMessageContent(message.message)?.pollUpdateMessage;
    if (pollUpdate) {
      void this.emitPollVote(message, pollUpdate);
      return true;
    }

    return false;
  }

  /** Keeps incoming poll definitions so their (encrypted) votes can be decoded. */
  private rememberPollCreation(message: WAMessage): void {
    const content = normalizeMessageContent(message.message);
    if (!content || !message.key.id || !extractPollPayload(content)) {
      return;
    }

    if (!message.key.fromMe && message.message) {
      this.receivedPolls.set(message.key.id, message.message);
    }
  }

  private ownJids(): string[] {
    const user = this.sock?.user as { id?: string; lid?: string } | undefined;
    return [user?.id, user?.lid]
      .filter((jid): jid is string => Boolean(jid))
      .map((jid) => jidNormalizedUser(jid));
  }

  private async emitPollVote(
    message: WAMessage,
    pollUpdate: proto.Message.IPollUpdateMessage,
  ): Promise<void> {
    const creationKey = pollUpdate.pollCreationMessageKey;
    const vote = pollUpdate.vote;
    if (!creationKey?.id || !vote?.encPayload || !vote.encIv) {
      return;
    }

    const pollMessage =
      (await this.getSentMessage(creationKey.id)) ?? this.receivedPolls.get(creationKey.id);
    const pollContent = normalizeMessageContent(pollMessage);
    const poll = pollContent ? extractPollPayload(pollContent) : null;
    const pollEncKey =
      pollMessage?.messageContextInfo?.messageSecret ?? pollContent?.messageContextInfo?.messageSecret;
    if (!poll || !pollEncKey) {
      this.logger.debug({ pollId: creationKey.id }, "poll vote for unknown poll ignored");
      return;
    }

    const keyAlt = message.key as { participantAlt?: string; remoteJidAlt?: string };
    const creationAlt = creationKey as { participantAlt?: string; remoteJidAlt?: string };
    const voterCandidates = message.key.fromMe
      ? this.ownJids()
      : [message.key.participant ?? message.key.remoteJid, keyAlt.participantAlt ?? keyAlt.remoteJidAlt];
    const creatorCandidates = creationKey.fromMe
      ? this.ownJids()
      : [creationKey.participant ?? creationKey.remoteJid, creationAlt.participantAlt ?? creationAlt.remoteJidAlt];

    const uniq = (values: Array<string | null | undefined>) =>
      [...new Set(values.filter((value): value is string => Boolean(value)).map((jid) => jidNormalizedUser(jid)))];

    for (const voterJid of uniq(voterCandidates)) {
      for (const pollCreatorJid of uniq(creatorCandidates)) {
        try {
          const decrypted = decryptPollVote(
            { encPayload: vote.encPayload, encIv: vote.encIv },
            { pollEncKey, pollCreatorJid, pollMsgId: creationKey.id, voterJid },
          );
          const hashes = new Set(
            (decrypted.selectedOptions ?? []).map((hash) => Buffer.from(hash).toString("hex")),
          );
          const selectedOptions = poll.options.filter((option) =>
            hashes.has(createHash("sha256").update(option).digest("hex")),
          );

          this.bus.emit("poll.vote", {
            pollMessageId: creationKey.id,
            remoteJid: creationKey.remoteJid ?? message.key.remoteJid ?? "",
            voter: voterJid,
            selectedOptions,
            votedAt: new Date().toISOString(),
          });
          return;
        } catch {
          // Wrong jid combination; try the next one.
        }
      }
    }

    this.logger.warn({ pollId: creationKey.id }, "failed to decrypt poll vote");
  }

  private resolveSessionDir(): string {
    const baseFolder = resolve(this.options.authFolder ?? join(process.cwd(), ".berry-sessions"));
    const sessionDir = resolve(baseFolder, this.options.sessionId);

    if (!this.options.sessionId.trim() || !sessionDir.startsWith(baseFolder + sep)) {
      throw new Error(
        `Invalid sessionId "${this.options.sessionId}": it must be a plain folder name inside the auth folder.`,
      );
    }

    return sessionDir;
  }

  private async ensureAuthDir(): Promise<string> {
    const sessionDir = this.resolveSessionDir();
    await mkdir(sessionDir, { recursive: true });
    this.authFolder = sessionDir;
    return sessionDir;
  }

  private async maybeRequestPairingCode(sock: WASocket): Promise<void> {
    if (this.auth.method !== "pairing_code") {
      return;
    }

    if (this.pairingCodeRequested || sock.authState.creds.registered) {
      return;
    }

    if (!this.auth.phoneNumber) {
      this.bus.emit("protocol.error", {
        sessionId: this.options.sessionId,
        error: "phoneNumber is required for pairing_code authentication.",
      });
      return;
    }

    this.pairingCodeRequested = true;

    try {
      const code = await sock.requestPairingCode(
        this.auth.phoneNumber,
        this.auth.customPairingCode,
      );
      this.bus.emit("auth.pairing_code", {
        sessionId: this.options.sessionId,
        phoneNumber: this.auth.phoneNumber,
        code,
      });
    } catch (error) {
      this.pairingCodeRequested = false;
      this.bus.emit("protocol.error", {
        sessionId: this.options.sessionId,
        error: `Unable to request pairing code: ${(error as Error).message}`,
      });
    }
  }

  private resolvePairingCode(customPairingCode?: string): string {
    if (!customPairingCode) {
      return generateNumericPairingCode();
    }

    const normalized = customPairingCode.replace(/\D/g, "");
    if (!/^\d{8}$/.test(normalized)) {
      throw new Error("Pairing code must be exactly 8 numeric digits.");
    }

    return normalized;
  }

  private logOutgoingMessage(kind: string, message: WAMessage): void {
    if (!shouldDebugOutgoingMessages) {
      return;
    }

    this.logger.info(
      {
        kind,
        key: message.key,
        message: JSON.parse(JSON.stringify(message.message, debugJsonReplacer)),
      },
      "berry outgoing message",
    );
  }
}
