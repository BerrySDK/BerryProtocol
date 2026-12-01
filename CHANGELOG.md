# Changelog

All notable changes to this public repository will be documented here.

## Unreleased

### Fixed (validated on a real device)

- when the recipient asks for a re-send (retry receipt), the transport re-sent interactive messages (buttons, lists, carousels) without the `<biz>` node WhatsApp requires, so they could vanish. The vendored `relayMessage` now adds that node from the message content, so retries carry it too

- copy-code (`cta_copy`) buttons are only shown by WhatsApp when the message header has an image (confirmed by a 16-message diagnostic run). Messages with a copy button and no header image now get one automatically (`copyButtonHeaderImage`: neutral banner by default, your own image, or `false`). Button messages accept an explicit `header` with title and/or image; header titles are sanitized (no emoji, markdown or line breaks, max 60 characters)
- reactions to this session's own messages were ignored because `fromMe` was missing; it is now detected automatically
- legacy `buttonsMessage` is relayed with the `biz` node current clients require

### Added (messaging)

- new events: `call.received`, `group.participants`, `group.update`, `message.edited`, `message.deleted` and `poll.vote` (votes are decrypted and mapped back to option names)
- incoming `video`, `sticker` and `poll` message types; incoming messages now carry `pushName`, `fromMe`, `isGroup`, `quotedMessageId` and `mentions`
- `sendVideo` (with `gifPlayback`), `sendSticker`, `sendVoiceNote`, `sendPoll`, `sendCopyButton` and `sendUrlButton`
- `client.groups` (create, members, admins, settings, disappearing messages, invite links/cards, join requests, leave), `client.chats` (read/unread, archive, pin, mute, block, delete, profile picture) and `client.profile`
- `client.search` over the local SQLite history (contacts, chats, messages, statuses), accent-insensitive
- `client.checkNumber()` returns the JID WhatsApp really uses for a phone number; phone numbers are accepted wherever a chat id is expected
- options `rejectCalls`, `autoReadMessages`, `alwaysOnline`, toggleable at runtime with `client.setBehavior()`
- anti-ban pacing queue (`rateLimit`): per-minute budget, per-chat gap, jitter and optional "typing…" simulation, on by default
- media can be given as `base64`; downloads now fail on HTTP errors instead of sending an error page as media
- `testar-todas-interativas.cmd`: QR login + every interactive message type sent to a test number, with replies and poll votes printed live; `--diagnostico` records delivery/read/retry receipts per message and writes a report

### Added (BerryAPI)

- all 25 routes that answered `501 Not Implemented` now work: groups, chats, profile and search
- new route `POST /group/acceptInvite/:instanceName`; `/group/sendInvite` now takes the `numbers` that receive the invite
- instance settings `rejectCall`, `readMessages` and `alwaysOnline` are applied (immediately, without restart)
- new webhook events: `messages.edited`, `poll.vote`, `call.received`, `group.participants.update`

### Security

- the `path` media field of BerryAPI is restricted to `BERRY_MEDIA_DIR` (default `./media`); it used to read any file on the server, including `.env`

### Tooling

- ESLint 10 with typescript-eslint (`npm run lint`), run in CI


### Fixed

- fixed WhatsApp `single_select` lists being relayed without the required native-flow metadata
- lists, reply buttons, legacy buttons, interactive messages and carousels are now remembered after sending, so WhatsApp retry receipts can be answered instead of the recipient seeing "Waiting for this message"
- a connection that closed before opening (expired QR, network error) no longer leaves `connect()` hanging forever
- listeners of dead transport sockets are removed on close/disconnect, preventing duplicated events
- `waitUntilConnected()` and the auth flows no longer fail on transient closes that the SDK will reconnect from
- a logout after the session was open is now reported (`protocol.error`/`auth.error`) and stale credentials are removed
- `connect()` while already connected no longer opens a second socket
- incoming disappearing / view-once / edited messages are unwrapped instead of arriving as `[unsupported message]`
- button and list replies now carry the tapped label as `text`
- protocol-only payloads (revokes, sender-key distributions) are no longer emitted as `message.received`
- missing message timestamps no longer produce dates far in the future
- `messages.update` events that are not status changes (edits, reactions) no longer emit a bogus `pending` ack

### Added

- exponential reconnect backoff with jitter (`reconnectMaxDelayMs`) and a `connection.failed` event when attempts are exhausted
- `connection.close` now includes `statusCode` and `willReconnect`
- bounded LRU/TTL caches for sent messages and retry counters (previously unbounded maps)
- optional persistence of sent messages in SQLite (`persistOutgoingMessages`, `outgoingMessageRetentionMs`) so retries work across restarts
- new options: `syncFullHistory` (now **off** by default), `version`, `clearAuthOnLogout`
- the WhatsApp Web version lookup is cached for 6h and times out after 10s, falling back to the bundled version
- unit tests (`npm test`) for message builders, incoming normalization, socket caches and the connection lifecycle; CI runs them on Node 20 and 22

### Security

- BerryAPI refuses to start in production with the default or a short `API_KEY`, and warns when the dev key is in use
- API keys are compared in constant time
- pairing codes are generated with `crypto.randomInt`
- session ids that would escape the auth folder are rejected

### Changed

- `syncFullHistory` defaults to `false` (it used to be always on)
- `npm run clean` is cross-platform (no PowerShell needed)
- removed the unused `node-hid` dependency and stale lockfile entries

## 0.1.10

- reshaped the repository into a public SDK layout inspired by Baileys
- switched root documentation to English
- added `README_PORTUGUESE.md`
- grouped exports into `Defaults`, `Socket`, `Utils`, `Types`, `Store`, `Auth`, `Media`, and `Messages`
- added public examples and community templates
