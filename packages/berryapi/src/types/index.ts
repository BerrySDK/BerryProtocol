export const BERRY_API_EVENT_NAMES = [
  "connection.update",
  "qrcode.updated",
  "messages.upsert",
  "messages.update",
  "messages.delete",
  "messages.edited",
  "poll.vote",
  "call.received",
  "chats.update",
  "contacts.update",
  "groups.update",
  "group.participants.update",
  "presence.update",
  "send.message",
] as const;

export type BerryApiEventName = (typeof BERRY_API_EVENT_NAMES)[number];

export type InstanceStatus =
  | "created"
  | "connecting"
  | "connected"
  | "disconnected"
  | "qr_pending"
  | "restarting"
  | "logged_out";

export interface InstanceSettings {
  rejectCall?: boolean;
  msgRetryCounterCache?: boolean;
  alwaysOnline?: boolean;
  readMessages?: boolean;
  syncFullHistory?: boolean;
  webhookByEvents?: boolean;
  events?: BerryApiEventName[];
  privacy?: Record<string, unknown>;
}

export interface WebhookConfig {
  enabled: boolean;
  url?: string;
  events: BerryApiEventName[];
  headers?: Record<string, string>;
}

export interface InstanceRecord {
  instanceName: string;
  provider: "berryprotocol";
  status: InstanceStatus;
  connectionState: string;
  authMethod: "qr" | "pairing_code" | "link";
  phoneNumber?: string;
  qrCode?: string;
  pairingCode?: string;
  webhook: WebhookConfig;
  settings: InstanceSettings;
  createdAt: string;
  updatedAt: string;
}
