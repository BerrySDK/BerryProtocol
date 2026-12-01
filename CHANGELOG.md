# Changelog

All notable changes to this public repository will be documented here.

## Unreleased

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
