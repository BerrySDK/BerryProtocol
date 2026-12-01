/**
 * @module modulo
 * @description Enhanced message sending capabilities including albums, cards,
 * interactive buttons, and rich media support beyond standard WhatsApp messages.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
export {
  default,
  DisconnectReason,
  decryptPollVote,
  jidNormalizedUser,
  downloadMediaMessage,
  fetchLatestBaileysVersion as fetchLatestBerryWebVersion,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  proto,
  prepareWAMessageMedia,
  useMultiFileAuthState,
} from "../vendor/lib/index.js";

export type {
  AnyMessageContent,
  GroupMetadata,
  ParticipantAction,
  WACallEvent,
  BinaryNode,
  WAMessage,
  WASocket,
} from "../vendor/lib/index.js";
