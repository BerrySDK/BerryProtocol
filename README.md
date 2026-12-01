<p align="center">
  <img src=".github/assets/banner.png" alt="BerryProtocol" />
</p>

<h1 align="center">BerryProtocol</h1>

<p align="center">
  Native WhatsApp interactive messaging SDK for TypeScript.
</p>

<p align="center">
  Build modern WhatsApp experiences with native lists, buttons, carousels,
  OTP flows, realtime events, and multi-session automation.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/berryprotocol">
    <img alt="npm version" src="https://img.shields.io/npm/v/berryprotocol?color=7C3AED" />
  </a>

  <a href="https://www.npmjs.com/package/berryprotocol">
    <img alt="npm downloads" src="https://img.shields.io/npm/dm/berryprotocol?color=A855F7" />
  </a>

  <a href="https://github.com/BerrySDK/BerryProtocol">
    <img alt="github repo" src="https://img.shields.io/badge/github-BerrySDK%2FBerryProtocol-18181B?logo=github&logoColor=white" />
  </a>

  <img alt="node version" src="https://img.shields.io/badge/node-%3E%3D20.0.0-22C55E" />

  <img alt="typescript" src="https://img.shields.io/badge/language-TypeScript-3178C6" />

  <img alt="focus" src="https://img.shields.io/badge/focus-interactive%20messaging%20%2B%20automation-9333EA" />
</p>

---

## Why BerryProtocol

BerryProtocol is a modern developer-first SDK built for creating rich WhatsApp experiences using TypeScript.

Instead of focusing only on low-level protocol internals, BerryProtocol focuses on:

- interactive messaging
- realtime communication
- multi-session scalability
- developer experience
- automation workflows
- clean npm integration

The project is part of the BerrySDK ecosystem and powers modern WhatsApp automation flows with a simple and scalable API.

---

# Features

## Native Interactive Messages

BerryProtocol includes native support for:

- Lists
- Reply Buttons
- CTA Buttons
- Copy Buttons
- OTP Messages
- Carousels
- Polls
- Reactions
- Presence
- Rich Media
- Realtime Events

---

## Multi-Session Architecture

Designed for scalable applications.

- Multiple WhatsApp sessions
- Independent auth states
- QR authentication
- Pairing code flows
- Session recovery
- Automatic reconnects

Perfect for:

- SaaS platforms
- automation systems
- support tools
- chatbot platforms
- WhatsApp integrations
- API services

---

## Developer Experience

BerryProtocol was designed to feel simple, modern, and production-ready.

### Highlights

- TypeScript-first API
- ESM-first package
- clean public exports
- grouped SDK modules
- strongly typed events
- lightweight integration flow
- npm-first distribution

---

# Installation

```bash
npm install berryprotocol
````

---

# Quick Start

```ts
import BerryProtocol, { makeLogger } from "berryprotocol";

const client = new BerryProtocol({
  sessionId: "default",
  logger: makeLogger(),
  reconnectDelayMs: 1500,
  reconnectMaxAttempts: 12,
  printQrInTerminal: true,
});

client.on("auth.qr", ({ value }) => {
  console.log("qr", value);
});

client.on("connection.open", () => {
  console.log("connected");
});

client.on("message.received", (message) => {
  console.log("incoming", {
    from: message.from,
    type: message.type,
  });
});

await client.connectWithQr();
```

---

# Connection & Reliability

BerryProtocol reconnects on its own and keeps enough state to answer WhatsApp
retry receipts (so interactive messages never get stuck on "Waiting for this message").

```ts
const client = new BerryProtocol({
  sessionId: "default",
  reconnectDelayMs: 3000, // first retry; grows exponentially with jitter
  reconnectMaxDelayMs: 60000, // cap for a single delay
  reconnectMaxAttempts: 10, // then "connection.failed" is emitted
  syncFullHistory: false, // set true to request the whole chat history on first link
  clearAuthOnLogout: true, // delete stale credentials when WhatsApp logs the session out
  persistOutgoingMessages: true, // keep sent messages in SQLite for retry receipts
  outgoingMessageRetentionMs: 7 * 24 * 60 * 60 * 1000,
});

client.on("connection.close", ({ reason, statusCode, willReconnect }) => {
  console.log("closed", reason, statusCode, willReconnect ? "(reconnecting)" : "");
});

client.on("connection.failed", ({ attempts, reason }) => {
  console.error(`gave up after ${attempts} attempts: ${reason}`);
});
```

---

# Interactive Message Examples

## Reply Buttons

```ts
await client.sendButtons(chatId, {
  text: "Choose an option",
  buttons: [
    {
      id: "buy",
      title: "Buy now",
    },
    {
      id: "support",
      title: "Support",
    },
  ],
});
```

---

## Lists

```ts
await client.sendList(chatId, {
  title: "Menu",
  text: "Choose a pizza",
  buttonText: "Open",
  sections: [
    {
      title: "Pizzas",
      rows: [
        {
          id: "calabresa",
          title: "Pizza Calabresa",
        },
      ],
    },
  ],
});
```

---

## Copy Buttons

```ts
await client.sendCopyButton(chatId, {
  text: "Your verification code",
  code: "458921",
  buttonText: "Copy code",
});

await client.sendUrlButton(chatId, {
  text: "Track your order",
  buttonText: "Open",
  url: "https://example.com/orders/123",
});
```

> WhatsApp only shows copy buttons when the message header has an image.
> Berry adds a neutral banner automatically; pass `header: { image: { path: "./logo.png" } }`
> or the `copyButtonHeaderImage` client option to use your own.

---

## Carousel Messages

```ts
await client.sendCarousel(chatId, {
  text: "Featured products",
  cards: [
    {
      title: "Berry Burger",
      body: "Special burger",
      footer: "BerryProtocol",
      image: { url: "https://example.com/burger.jpg" }, // every card needs an image or a video
      buttons: [{ id: "buy_burger", title: "Buy", kind: "quick_reply" }],
    },
  ],
});
```

---

# Polls

```ts
await client.sendPoll(chatId, {
  name: "Which plan do you want?",
  options: ["Basic", "Pro", "Enterprise"],
  selectableCount: 1, // 0 = multiple choice
});

client.on("poll.vote", ({ voter, selectedOptions }) => {
  console.log(voter, "voted", selectedOptions); // option names, already decrypted
});
```

---

# Realtime Events

```ts
client.on("message.received", (message) => {
  // message.type: text | image | video | sticker | audio | document | poll | buttons | list | ...
  // message.selectedButtonId is set when the user taps a button or list row
  console.log(message.pushName, message.type, message.selectedButtonId);
});

client.on("message.ack", ({ messageId, ack }) => {}); // sent | delivered | read | failed
client.on("message.edited", ({ messageId, text }) => {});
client.on("message.deleted", ({ messageId, deletedBy }) => {});
client.on("poll.vote", ({ selectedOptions }) => {});
client.on("call.received", ({ from, isVideo, autoRejected }) => {});
client.on("group.participants", ({ groupId, action, participants }) => {});
client.on("group.update", ({ id, subject, announce }) => {});
client.on("presence.update", ({ id, status }) => {});
client.on("connection.open", () => {});
client.on("connection.close", ({ reason, willReconnect }) => {});
client.on("connection.failed", ({ attempts }) => {});
```

---

# Media Support

Images, videos, GIFs, stickers, audio, voice notes and documents. Media accepts
`url`, `path`, `base64` or `buffer`.

```ts
await client.sendImage(chatId, { path: "./image.png", caption: "BerryProtocol" });
await client.sendVideo(chatId, { url: "https://example.com/clip.mp4", caption: "Video" });
await client.sendVideo(chatId, { path: "./loop.mp4" }, { gifPlayback: true });
await client.sendSticker(chatId, { path: "./sticker.webp" }); // 512x512 WebP
await client.sendVoiceNote(chatId, { path: "./note.ogg" }); // OGG/Opus
await client.sendDocument(chatId, { base64: "JVBERi0...", fileName: "invoice.pdf" });
```

Phone numbers are accepted anywhere a chat id is expected (`"5511999999999"` or
`"5511999999999@s.whatsapp.net"`). Use `client.checkNumber()` to get the exact JID
WhatsApp uses, which matters for Brazilian numbers with or without the extra 9.

---

# Groups, Chats & Profile

```ts
const group = await client.groups.create("Support", ["5511999999999"]);
await client.groups.addParticipants(group.id, ["5511888888888"]);
await client.groups.promoteParticipants(group.id, ["5511888888888"]);
await client.groups.updateSetting(group.id, "announcement"); // only admins send
const link = await client.groups.inviteLink(group.id);
await client.groups.sendInvite(group.id, ["5511777777777"], "Join us!");

await client.chats.markRead(chatId);
await client.chats.archive(chatId);
await client.chats.block(chatId);
await client.chats.deleteMessage(chatId, messageId);
const photo = await client.chats.profilePictureUrl(chatId);

await client.profile.updateName("Berry Bot");
await client.profile.updateStatus("Online 24/7");

// Local history (SQLite), accent-insensitive
const results = client.search.messages({ query: "pedido", chat: chatId });
```

---

# Anti-Ban Pacing

Every send goes through a queue with a per-minute budget, a minimum gap per chat
and random jitter. It is on by default and can be tuned or disabled:

```ts
const client = new BerryProtocol({
  sessionId: "default",
  rateLimit: {
    maxPerMinute: 40,
    minIntervalPerChatMs: 800,
    jitterMs: 300,
    typingSimulation: true, // shows "typing…" before text messages
  },
  rejectCalls: true, // auto-reject incoming calls
  autoReadMessages: false, // blue ticks on arrival
  alwaysOnline: false,
});
```

---

# Interactive Test (Windows)

Sends every interactive message type to a phone so you can check how they render:

```bat
testar-todas-interativas.cmd 11999999999
```

Scan the QR code with the WhatsApp account that will **send**, then tap the
buttons on the phone that **receives**: replies and poll votes show up in the
terminal. Options: `--novo` (new QR), `--qr-grande` (bigger QR),
`--pareamento=<number>` (8-digit pairing code instead of QR).

---

# Ecosystem

BerryProtocol is part of the BerrySDK ecosystem.

## Packages

* `berryprotocol`
* `berryotp`
* `berryapi`

## Future Tools

* BerryStudio
* visual message builder
* realtime flow editor
* webhook inspector
* automation designer

---

# Repository Structure

```txt
src/
 ├── Auth/
 ├── Defaults/
 ├── Media/
 ├── Messages/
 ├── Socket/
 ├── Store/
 ├── Types/
 ├── Utils/
 └── index.ts
```

---

# Requirements

* Node.js >= 20
* npm

---

# Useful Scripts

```bash
npm run build   # compile every package
npm test        # unit tests
npm run lint    # ESLint
npm run check   # lint + build + test
npm run clean   # remove build output
```

---

# Versioning

BerryProtocol uses manual semantic versioning.

Recommended release flow:

```bash
npm version patch
git push origin main --follow-tags
```

---

# Contributing

Before opening a PR:

* run `npm install`
* run `npm run build`
* keep typings stable
* avoid breaking public exports
* keep documentation updated
* validate interactive message flows

---

# Roadmap

* Native Flow Messages
* WhatsApp Forms
* Advanced Carousel Builder
* Better Media Pipeline
* Embedded AI Helpers
* BerryStudio integration
* Flow visual editor
* Webhook replay tools
* Session dashboard

---

# Support

If BerryProtocol helps your project:

* star the repository
* contribute examples
* open issues
* share integrations
* help improve documentation

---

# Contact

Need help with BerryProtocol?

### Email

📧 **berrysdk@gmail.com**

### Discord

💬 **ferronatin**

Feel free to contact us for support, bug reports, feature requests, or partnership inquiries.

---

# Disclaimer

BerryProtocol is an independent engineering project for interoperability and automation purposes.

It is not affiliated with or endorsed by WhatsApp.


---
