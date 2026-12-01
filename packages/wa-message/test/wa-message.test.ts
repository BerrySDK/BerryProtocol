import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { proto } from "@berrysdk/transport";
import {
  ackFromWebMessageStatus,
  buttonsPayloadToNativeFlowInteractiveContent,
  carouselButtonToNativeFlowButton,
  carouselPayloadToMessageContent,
  interactiveNativeFlowAdditionalNodes,
  listToInteractiveMessageContent,
  extractMessageEdit,
  extractMessageRevoke,
  messageTimestampToIso,
  sanitizeHeaderText,
  normalizeIncomingMessage,
  normalizeMessageText,
} from "../src/index.js";

const list = {
  title: "Menu",
  text: "Escolha uma opção",
  footer: "Berry",
  buttonText: "Ver opções",
  sections: [
    {
      title: "Planos",
      rows: [
        { id: "basic", title: "Básico", description: "R$ 10" },
        { id: "pro", title: "Pro" },
      ],
    },
  ],
};

const incoming = (message: proto.IMessage, extra: Partial<proto.IWebMessageInfo> = {}) =>
  ({
    key: { id: "MSG1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
    messageTimestamp: 1_700_000_000,
    message,
    ...extra,
  }) as never;

describe("list builder", () => {
  it("produces a single_select native flow wrapped in viewOnce", () => {
    const content = listToInteractiveMessageContent(list) as {
      viewOnceMessage: { message: { interactiveMessage: proto.Message.IInteractiveMessage } };
    };
    const interactive = content.viewOnceMessage.message.interactiveMessage;
    const [button] = interactive.nativeFlowMessage!.buttons!;

    assert.equal(interactive.body?.text, list.text);
    assert.equal(interactive.footer?.text, list.footer);
    assert.equal(interactive.header?.title, list.title);
    assert.equal(button.name, "single_select");

    const params = JSON.parse(button.buttonParamsJson!);
    assert.equal(params.title, list.buttonText);
    assert.deepEqual(params.sections[0].rows[1], { id: "pro", title: "Pro", description: "" });
  });

  it("encodes into a valid protobuf message", () => {
    const content = listToInteractiveMessageContent(list) as proto.IMessage;
    const bytes = proto.Message.encode(proto.Message.fromObject(content)).finish();
    const decoded = proto.Message.decode(bytes);
    assert.equal(
      decoded.viewOnceMessage?.message?.interactiveMessage?.nativeFlowMessage?.buttons?.[0]?.name,
      "single_select",
    );
  });

  it("ships the biz/native_flow relay node required by WhatsApp", () => {
    const [biz] = interactiveNativeFlowAdditionalNodes();
    assert.equal(biz.tag, "biz");
    const [interactive] = biz.content as Array<{ tag: string; attrs: Record<string, string> }>;
    assert.equal(interactive.tag, "interactive");
    assert.equal(interactive.attrs.type, "native_flow");
  });
});

describe("button builders", () => {
  it("maps reply buttons to quick_reply", () => {
    const content = buttonsPayloadToNativeFlowInteractiveContent({
      text: "Confirma?",
      buttons: [
        { id: "yes", title: "Sim" },
        { id: "no", title: "Não" },
      ],
    }) as { interactiveMessage: proto.Message.IInteractiveMessage };

    const buttons = content.interactiveMessage.nativeFlowMessage!.buttons!;
    assert.deepEqual(
      buttons.map((button) => [button.name, JSON.parse(button.buttonParamsJson!).id]),
      [
        ["quick_reply", "yes"],
        ["quick_reply", "no"],
      ],
    );
  });

  it("adds a header to messages with a copy button (required by WhatsApp)", () => {
    type Content = { viewOnceMessage?: unknown; interactiveMessage: proto.Message.IInteractiveMessage };
    const copy = { id: "c", title: "Copiar", kind: "copy_code" as const, code: "482913" };

    const multiLine = buttonsPayloadToNativeFlowInteractiveContent({
      text: "*Código de verificação*\nSeu código é 482913.",
      buttons: [copy],
    }) as Content;
    assert.equal(multiLine.viewOnceMessage, undefined);
    assert.equal(multiLine.interactiveMessage.header?.title, "Código de verificação");
    assert.equal(multiLine.interactiveMessage.body?.text, "Seu código é 482913.");

    const singleLine = buttonsPayloadToNativeFlowInteractiveContent({ text: "Seu código", footer: "Berry", buttons: [copy] }) as Content;
    assert.equal(singleLine.interactiveMessage.header?.title, "Berry");
    assert.equal(singleLine.interactiveMessage.body?.text, "Seu código");

    const explicit = buttonsPayloadToNativeFlowInteractiveContent({ header: { title: "Meu título" }, text: "a\nb", buttons: [copy] }) as Content;
    assert.equal(explicit.interactiveMessage.header?.title, "Meu título");
    assert.equal(explicit.interactiveMessage.body?.text, "a\nb");

    const replyOnly = buttonsPayloadToNativeFlowInteractiveContent({ text: "a\nb", buttons: [{ id: "r", title: "R" }] }) as Content;
    assert.equal(replyOnly.interactiveMessage.header, null);
  });

  it("keeps header titles plain: no emoji, markdown or line breaks (WhatsApp drops them)", () => {
    assert.equal(sanitizeHeaderText("3️⃣ *Código de verificação*"), "Código de verificação");
    assert.equal(sanitizeHeaderText("1️⃣1️⃣ Passo #2"), "Passo #2");
    assert.equal(sanitizeHeaderText("🍇 Berry 👍🏽 🇧🇷 👨‍👩‍👧"), "Berry");
    assert.equal(sanitizeHeaderText("linha 1\nlinha 2"), "linha 1 linha 2");
    assert.equal(sanitizeHeaderText("x".repeat(80)).length, 60);

    const content = buttonsPayloadToNativeFlowInteractiveContent({
      text: "5️⃣ *Botões mistos*\nTrês tipos.",
      buttons: [{ id: "c", title: "Copiar", kind: "copy_code", code: "x" }],
    }) as { interactiveMessage: proto.Message.IInteractiveMessage };
    assert.equal(content.interactiveMessage.header?.title, "Botões mistos");

    const explicit = buttonsPayloadToNativeFlowInteractiveContent({
      header: { title: "🔥 Oferta" },
      text: "a",
      buttons: [{ id: "r", title: "R" }],
    }) as { interactiveMessage: proto.Message.IInteractiveMessage };
    assert.equal(explicit.interactiveMessage.header?.title, "Oferta");
  });

  it("adds an optional title header to native flow buttons", () => {
    const content = buttonsPayloadToNativeFlowInteractiveContent({
      header: { title: "Cupom" },
      text: "Oi",
      buttons: [{ id: "c", title: "Copiar", kind: "copy_code", code: "BERRY10" }],
    }) as { interactiveMessage: proto.Message.IInteractiveMessage };
    assert.equal(content.interactiveMessage.header?.title, "Cupom");
    assert.equal(content.interactiveMessage.header?.hasMediaAttachment, false);
  });

  it("maps copy and url buttons", () => {
    const copy = carouselButtonToNativeFlowButton({ kind: "copy_code", title: "Copiar", code: "123" });
    assert.equal(copy.name, "cta_copy");
    assert.equal(JSON.parse(copy.buttonParamsJson).copy_code, "123");

    const url = carouselButtonToNativeFlowButton({ kind: "cta_url", title: "Site", url: "https://x.dev" });
    assert.equal(url.name, "cta_url");
    assert.equal(JSON.parse(url.buttonParamsJson).merchant_url, "https://x.dev");
  });

  it("passes raw native flow buttons through", () => {
    const raw = carouselButtonToNativeFlowButton({ nativeFlowName: "send_location", buttonParamsJson: "{}" });
    assert.deepEqual(raw, { name: "send_location", buttonParamsJson: "{}" });
  });
});

describe("carousel builder", () => {
  it("wraps cards in a viewOnce interactive carousel", () => {
    const content = carouselPayloadToMessageContent({
      text: "Produtos",
      cards: [{ body: { text: "Card 1" } }, { body: { text: "Card 2" } }],
    }) as { viewOnceMessage: { message: { interactiveMessage: proto.Message.IInteractiveMessage } } };

    const carousel = content.viewOnceMessage.message.interactiveMessage.carouselMessage;
    assert.equal(carousel?.cards?.length, 2);
  });
});

describe("incoming normalization", () => {
  it("parses plain text", () => {
    const message = normalizeIncomingMessage(incoming({ conversation: "olá" }));
    assert.equal(message?.type, "text");
    assert.equal((message as { text: string }).text, "olá");
    assert.equal(message?.timestamp, new Date(1_700_000_000_000).toISOString());
  });

  it("unwraps disappearing (ephemeral) messages", () => {
    const message = normalizeIncomingMessage(
      incoming({ ephemeralMessage: { message: { extendedTextMessage: { text: "some" } } } }),
    );
    assert.equal(message?.type, "text");
    assert.equal((message as { text: string }).text, "some");
  });

  it("unwraps view-once images", () => {
    const message = normalizeIncomingMessage(
      incoming({ viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg", caption: "foto" } } } }),
    );
    assert.equal(message?.type, "image");
  });

  it("extracts the selected row and label from list replies", () => {
    const message = normalizeIncomingMessage(
      incoming({
        listResponseMessage: {
          title: "Pro",
          singleSelectReply: { selectedRowId: "pro" },
        },
      }),
    );
    assert.equal(message?.selectedButtonId, "pro");
    assert.equal((message as { text: string }).text, "Pro");
  });

  it("extracts ids from native flow (interactive) replies", () => {
    const message = normalizeIncomingMessage(
      incoming({
        interactiveResponseMessage: {
          body: { text: "Sim" },
          nativeFlowResponseMessage: { name: "quick_reply", paramsJson: JSON.stringify({ id: "yes" }) },
        },
      }),
    );
    assert.equal(message?.buttonId, "yes");
    assert.equal(normalizeMessageText({ interactiveResponseMessage: { body: { text: "Sim" } } }), "Sim");
  });

  it("ignores protocol and sender-key only messages", () => {
    assert.equal(normalizeIncomingMessage(incoming({ protocolMessage: { type: 0 } })), null);
    assert.equal(
      normalizeIncomingMessage(
        incoming({ senderKeyDistributionMessage: { groupId: "g@g.us" }, messageContextInfo: {} }),
      ),
      null,
    );
    assert.equal(normalizeIncomingMessage(incoming(null as never)), null);
  });
});

describe("new incoming types", () => {
  it("parses video, sticker and voice notes", () => {
    const video = normalizeIncomingMessage(incoming({ videoMessage: { mimetype: "video/mp4", caption: "olha", seconds: 12 } }));
    assert.equal(video?.type, "video");
    assert.equal((video as { media: { seconds: number } }).media.seconds, 12);

    const sticker = normalizeIncomingMessage(incoming({ stickerMessage: { mimetype: "image/webp", isAnimated: true } }));
    assert.equal(sticker?.type, "sticker");

    const voice = normalizeIncomingMessage(incoming({ audioMessage: { mimetype: "audio/ogg", ptt: true } }));
    assert.equal((voice as { media: { ptt: boolean } }).media.ptt, true);
  });

  it("parses polls of any version", () => {
    for (const field of ["pollCreationMessage", "pollCreationMessageV2", "pollCreationMessageV3"] as const) {
      const poll = normalizeIncomingMessage(
        incoming({ [field]: { name: "Qual?", options: [{ optionName: "A" }, { optionName: "B" }], selectableOptionsCount: 1 } }),
      );
      assert.equal(poll?.type, "poll");
      assert.deepEqual((poll as { poll: unknown }).poll, { name: "Qual?", options: ["A", "B"], selectableCount: 1 });
    }
  });

  it("exposes pushName, group flag, reply and mentions", () => {
    const message = normalizeIncomingMessage(
      incoming(
        {
          extendedTextMessage: {
            text: "@fulano oi",
            contextInfo: { stanzaId: "QUOTED", mentionedJid: ["5511888888888@s.whatsapp.net"] },
          },
        },
        {
          key: { id: "G1", remoteJid: "123@g.us", participant: "5511777777777@s.whatsapp.net", fromMe: false },
          pushName: "Ana",
        },
      ),
    );
    assert.equal(message?.isGroup, true);
    assert.equal(message?.pushName, "Ana");
    assert.equal(message?.from, "5511777777777@s.whatsapp.net");
    assert.equal(message?.quotedMessageId, "QUOTED");
    assert.deepEqual(message?.mentions, ["5511888888888@s.whatsapp.net"]);
  });

  it("detects edits and revokes", () => {
    const edit = extractMessageEdit(
      incoming({
        protocolMessage: {
          type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
          key: { id: "X" },
          editedMessage: { extendedTextMessage: { text: "corrigido" } },
        },
      }),
    );
    assert.deepEqual(edit, { messageId: "X", text: "corrigido" });

    const revoke = extractMessageRevoke(
      incoming({ protocolMessage: { type: proto.Message.ProtocolMessage.Type.REVOKE, key: { id: "Y" } } }),
    );
    assert.deepEqual(revoke, { messageId: "Y" });
    assert.equal(extractMessageRevoke(incoming({ conversation: "oi" })), null);
  });
});

describe("helpers", () => {
  it("maps web message status to acks", () => {
    const { Status } = proto.WebMessageInfo;
    assert.equal(ackFromWebMessageStatus(Status.SERVER_ACK), "sent");
    assert.equal(ackFromWebMessageStatus(Status.DELIVERY_ACK), "delivered");
    assert.equal(ackFromWebMessageStatus(Status.READ), "read");
    assert.equal(ackFromWebMessageStatus(Status.PLAYED), "read");
    assert.equal(ackFromWebMessageStatus(Status.ERROR), "failed");
    assert.equal(ackFromWebMessageStatus(undefined), "pending");
  });

  it("falls back to now for missing timestamps instead of a far-future date", () => {
    const iso = messageTimestampToIso(undefined);
    assert.ok(Math.abs(Date.parse(iso) - Date.now()) < 5_000);
  });
});
