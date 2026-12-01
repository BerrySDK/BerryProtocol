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
import type { AnyMessageContent } from "@berrysdk/transport";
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
import { BerrySocket, createEncodedMessageStore, type SocketOptions } from "@berrysdk/socket";
import { SQLiteStore } from "@berrysdk/store";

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
  printQrInTerminal?: boolean;
  qrSmall?: boolean;
}

export interface ConnectFlowOptions {
  waitForConnection?: boolean;
}

type BerryMediaSource = Buffer | { url: string | URL };
const MAX_CAROUSEL_CARDS = 10;
const DEFAULT_OUTGOING_MESSAGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const assertWhatsAppJid = (jid: string): string => {
  const normalized = jid.trim();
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

  async sendAudio(to: string, media: MediaPayload): Promise<OutgoingMessage> {
    const loaded = await this.media.load(media);
    return this.sendMessage(to, {
      audio: loaded.buffer,
      mimetype: media.mimetype ?? loaded.metadata.mimetype,
      ptt: false,
    });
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

  async sendReaction(
    to: string,
    emoji: string,
    targetMessageId: string,
  ): Promise<OutgoingMessage> {
    return this.sendMessage(to, {
      react: {
        text: emoji,
        key: {
          id: targetMessageId,
          remoteJid: to,
        },
      },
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
      const normalized = await this.normalizeOutgoingMessage(to, content);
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

      return {
        message,
        dispatch: (recipientJid) => this.socket.sendReplyButtonsMessage(recipientJid, content.buttonsMessage!),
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
      "Unsupported message content. Use text, image, audio, document, buttonsMessage, list/listMessage, cards, interactiveMessage, react, location or contacts.",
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
