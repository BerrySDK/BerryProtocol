/**
 * @module modulo
 * @description Enhanced message sending capabilities including albums, cards,
 * interactive buttons, and rich media support beyond standard WhatsApp messages.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
import { EventEmitter } from "node:events";

export type AckStatus = "pending" | "sent" | "delivered" | "read" | "failed";

export interface ConnectionState {
  sessionId: string;
  connectedAt?: string;
  disconnectedAt?: string;
  reason?: string;
  /** Raw WhatsApp/transport status code of the disconnect, when known. */
  statusCode?: number;
  /** True when the SDK will try to reconnect on its own after this close. */
  willReconnect?: boolean;
}

export interface AuthStateSnapshot {
  sessionId: string;
  registered: boolean;
  clientId?: string;
  serverToken?: string;
  clientToken?: string;
  qr?: string;
  linkCode?: string;
  pairingCode?: string;
  authMethod?: BerryAuthMethod;
}

export type BerryAuthMethod = "link" | "qr" | "pairing_code";

export interface BerryAuthOptions {
  method?: BerryAuthMethod;
  phoneNumber?: string;
  customPairingCode?: string;
}

export interface ContactRecord {
  id: string;
  name?: string;
  pushName?: string;
  shortName?: string;
}

export interface ChatRecord {
  id: string;
  name?: string;
  unreadCount?: number;
  lastMessageAt?: string;
}

export interface GroupRecord {
  id: string;
  subject: string;
  participants: string[];
}

export interface PresenceRecord {
  id: string;
  status: "available" | "composing" | "recording" | "paused" | "unavailable";
  lastSeenAt?: string;
}

export interface LocationPayload {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

export interface ContactPayload {
  displayName: string;
  vcard: string;
}

export interface ButtonRow {
  id: string;
  title: string;
  kind?: "reply" | "quick_reply" | "copy_code" | "cta_url";
  code?: string;
  url?: string;
  nativeFlowName?: string;
  buttonParamsJson?: string;
}

export interface InteractiveHeader {
  title?: string;
  subtitle?: string;
  hasMediaAttachment?: boolean;
}

export interface InteractiveBody {
  text: string;
}

export interface InteractiveFooter {
  text?: string;
}

export interface InteractiveNativeButton {
  name: string;
  buttonParamsJson: string;
}

export interface InteractiveNativeFlowPayload {
  buttons: InteractiveNativeButton[];
  messageParamsJson?: string;
  messageVersion?: number;
}

export interface InteractivePayload {
  header?: InteractiveHeader;
  body: InteractiveBody;
  footer?: InteractiveFooter;
  nativeFlowMessage?: InteractiveNativeFlowPayload;
}

export interface ButtonsPayload {
  text: string;
  footer?: string;
  buttons: ButtonRow[];
  /** Optional header shown above the text: a title and/or an image. */
  header?: {
    title?: string;
    subtitle?: string;
    image?: MediaPayload;
  };
}

export type CarouselCardType = "image" | "video" | "mixed";

export interface CarouselButton {
  id?: string;
  title?: string;
  kind?: "reply" | "quick_reply" | "copy_code" | "cta_url";
  code?: string;
  url?: string;
  nativeFlowName?: string;
  buttonParamsJson?: string;
  name?: string;
}

export interface CarouselCard {
  title?: string;
  body?: string;
  footer?: string;
  image?: MediaPayload;
  video?: MediaPayload;
  buttons?: CarouselButton[];
}

export interface CarouselMessagePayload {
  text: string;
  footer?: string;
  cards: CarouselCard[];
  carouselCardType?: CarouselCardType;
  ai?: boolean;
}

export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

export interface ListSection {
  title: string;
  rows: ListRow[];
}

export interface ListPayload {
  title?: string;
  text: string;
  footer?: string;
  buttonText: string;
  sections: ListSection[];
}

export interface MediaPayload {
  url?: string;
  path?: string;
  buffer?: Buffer;
  /** Base64 content, with or without a "data:<mime>;base64," prefix. */
  base64?: string;
  fileName?: string;
  mimetype?: string;
  caption?: string;
}

export interface BaseMessage {
  id: string;
  to: string;
  chatId?: string;
  remoteJid?: string;
  from?: string;
  timestamp: string;
  ack: AckStatus;
  buttonId?: string;
  selectedButtonId?: string;
  rawButtonParamsJson?: string;
  /** Display name the sender set on WhatsApp (incoming messages only). */
  pushName?: string;
  /** True when the message was sent by this session (any linked device). */
  fromMe?: boolean;
  /** True for messages in a group chat. */
  isGroup?: boolean;
  /** Id of the message this one replies to, when it is a reply. */
  quotedMessageId?: string;
  /** JIDs mentioned in the message. */
  mentions?: string[];
  type:
    | "text"
    | "image"
    | "video"
    | "sticker"
    | "audio"
    | "document"
    | "poll"
    | "buttons"
    | "list"
    | "carousel"
    | "interactive"
    | "reaction"
    | "location"
    | "contact";
}

export interface TextMessage extends BaseMessage {
  type: "text";
  text: string;
}

export interface ImageMessage extends BaseMessage {
  type: "image";
  media: MediaPayload;
}

export interface VideoMessage extends BaseMessage {
  type: "video";
  media: MediaPayload & { gifPlayback?: boolean; seconds?: number };
}

export interface StickerMessage extends BaseMessage {
  type: "sticker";
  media: MediaPayload & { isAnimated?: boolean };
}

export interface PollPayload {
  name: string;
  options: string[];
  /** How many options a voter may pick. 0 or omitted = any number. */
  selectableCount?: number;
}

export interface PollMessage extends BaseMessage {
  type: "poll";
  poll: PollPayload;
}

export interface AudioMessage extends BaseMessage {
  type: "audio";
  media: MediaPayload & { ptt?: boolean; seconds?: number };
}

export interface DocumentMessage extends BaseMessage {
  type: "document";
  media: MediaPayload;
}

export interface ButtonsMessage extends BaseMessage {
  type: "buttons";
  buttons: ButtonsPayload;
}

export interface ListMessage extends BaseMessage {
  type: "list";
  list: ListPayload;
}

export interface CarouselMessage extends BaseMessage {
  type: "carousel";
  carousel: CarouselMessagePayload;
}

export interface InteractiveMessage extends BaseMessage {
  type: "interactive";
  interactive: InteractivePayload;
}

export interface ReactionMessage extends BaseMessage {
  type: "reaction";
  emoji: string;
  targetMessageId: string;
}

export interface LocationMessage extends BaseMessage {
  type: "location";
  location: LocationPayload;
}

export interface ContactMessage extends BaseMessage {
  type: "contact";
  contact: ContactPayload;
}

export type OutgoingMessage =
  | TextMessage
  | ImageMessage
  | VideoMessage
  | StickerMessage
  | AudioMessage
  | DocumentMessage
  | PollMessage
  | ButtonsMessage
  | ListMessage
  | CarouselMessage
  | InteractiveMessage
  | ReactionMessage
  | LocationMessage
  | ContactMessage;

export type IncomingMessage = OutgoingMessage & {
  from: string;
};

export interface CallRecord {
  id: string;
  /** Who is calling. */
  from: string;
  chatId: string;
  isVideo: boolean;
  isGroup: boolean;
  groupJid?: string;
  status: "offer" | "ringing" | "timeout" | "reject" | "accept" | "terminate";
  date: string;
  /** True when the call was rejected automatically (rejectCalls option). */
  autoRejected?: boolean;
}

export type GroupParticipantAction = "add" | "remove" | "promote" | "demote" | "modify";

export interface GroupParticipantsUpdate {
  groupId: string;
  author?: string;
  action: GroupParticipantAction;
  participants: string[];
}

export interface GroupUpdate {
  id: string;
  subject?: string;
  description?: string;
  announce?: boolean;
  restrict?: boolean;
  ephemeralDuration?: number;
}

export interface MessageDeleted {
  messageId: string;
  remoteJid: string;
  /** Who deleted it (participant in groups). */
  deletedBy?: string;
  fromMe?: boolean;
}

export interface MessageEdited {
  messageId: string;
  remoteJid: string;
  from?: string;
  text: string;
  editedAt: string;
}

export interface PollVote {
  pollMessageId: string;
  remoteJid: string;
  voter: string;
  /** Option names currently selected by this voter (empty = vote removed). */
  selectedOptions: string[];
  votedAt: string;
}

export interface MessageAck {
  messageId: string;
  remoteJid: string;
  ack: AckStatus;
  updatedAt: string;
}

export interface SyncBundle {
  contacts: ContactRecord[];
  chats: ChatRecord[];
  groups: GroupRecord[];
  messages: IncomingMessage[];
}

export interface BerryEventMap {
  qr: string;
  "auth.link": { sessionId: string; value: string };
  "auth.qr": { sessionId: string; value: string };
  "auth.pairing_code": { sessionId: string; phoneNumber: string; code: string };
  "connection.open": ConnectionState;
  "connection.close": ConnectionState;
  "connection.reconnecting": { sessionId: string; attempt: number; delayMs: number };
  /** Emitted when automatic reconnection gave up after `attempts` tries. */
  "connection.failed": { sessionId: string; attempts: number; reason: string };
  "auth.success": AuthStateSnapshot;
  "auth.error": { sessionId: string; error: string };
  "message.received": IncomingMessage;
  "message.sent": OutgoingMessage;
  "message.ack": MessageAck;
  "message.deleted": MessageDeleted;
  "message.edited": MessageEdited;
  "poll.vote": PollVote;
  "call.received": CallRecord;
  "group.participants": GroupParticipantsUpdate;
  "group.update": GroupUpdate;
  "presence.update": PresenceRecord;
  "chats.update": ChatRecord[];
  "sync.history": SyncBundle;
  "sync.contacts": ContactRecord[];
  "sync.groups": GroupRecord[];
  "sync.messages": IncomingMessage[];
  "raw.frame": Buffer;
  "protocol.error": { sessionId: string; error: string };
}

export class BerryEventBus {
  private readonly emitter = new EventEmitter();

  on<EventName extends keyof BerryEventMap>(
    event: EventName,
    listener: (payload: BerryEventMap[EventName]) => void,
  ): this {
    this.emitter.on(event, listener);
    return this;
  }

  once<EventName extends keyof BerryEventMap>(
    event: EventName,
    listener: (payload: BerryEventMap[EventName]) => void,
  ): this {
    this.emitter.once(event, listener);
    return this;
  }

  off<EventName extends keyof BerryEventMap>(
    event: EventName,
    listener: (payload: BerryEventMap[EventName]) => void,
  ): this {
    this.emitter.off(event, listener);
    return this;
  }

  emit<EventName extends keyof BerryEventMap>(
    event: EventName,
    payload: BerryEventMap[EventName],
  ): boolean {
    return this.emitter.emit(event, payload);
  }
}
