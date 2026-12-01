/**
 * @module modulo
 * @description Enhanced message sending capabilities including albums, cards,
 * interactive buttons, and rich media support beyond standard WhatsApp messages.
 * @license Apache-2.0
 * @author Lipe Devv and Berry Protocol
 */
import { randomUUID } from "node:crypto";
import {
  type ButtonsPayload,
  type CarouselButton,
  type CarouselMessagePayload,
  type IncomingMessage,
  type InteractivePayload,
  type ListPayload,
  type MessageAck,
  type PollPayload,
} from "@berrysdk/events";
import {
  normalizeMessageContent,
  proto,
  type BinaryNode,
  type WAMessage,
} from "@berrysdk/transport";

type NativeFlowCapableButton = {
  id?: string;
  title?: string;
  kind?: "reply" | "quick_reply" | "copy_code" | "cta_url";
  code?: string;
  url?: string;
  nativeFlowName?: string;
  buttonParamsJson?: string;
  name?: string;
};

type CarouselInteractiveCard = proto.Message.IInteractiveMessage;

const TRANSPORT_ONLY_FIELDS = new Set([
  "messageContextInfo",
  "senderKeyDistributionMessage",
  "fastRatchetKeySenderKeyDistributionMessage",
]);

const parseJsonObject = (value?: string | null): Record<string, unknown> | null => {
  if (!value) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const extractButtonSelection = (
  message: NonNullable<WAMessage["message"]>,
): {
  buttonId?: string;
  selectedButtonId?: string;
  rawButtonParamsJson?: string;
} => {
  const buttonsResponseId = message.buttonsResponseMessage?.selectedButtonId;
  if (buttonsResponseId) {
    return {
      buttonId: buttonsResponseId,
      selectedButtonId: buttonsResponseId,
    };
  }

  const templateButtonId = message.templateButtonReplyMessage?.selectedId;
  if (templateButtonId) {
    return {
      buttonId: templateButtonId,
      selectedButtonId: templateButtonId,
    };
  }

  const listRowId = message.listResponseMessage?.singleSelectReply?.selectedRowId;
  if (listRowId) {
    return {
      buttonId: listRowId,
      selectedButtonId: listRowId,
    };
  }

  const paramsJson = message.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  const parsedParams = parseJsonObject(paramsJson);
  if (parsedParams) {
    const selectedId = [parsedParams.id, parsedParams.button_id, parsedParams.selected_id].find(
      (candidate) => typeof candidate === "string" && candidate.length > 0,
    ) as string | undefined;

    return {
      buttonId: selectedId,
      selectedButtonId: selectedId,
      rawButtonParamsJson: paramsJson ?? undefined,
    };
  }

  return {};
};

export const ackFromWebMessageStatus = (status?: number | null): MessageAck["ack"] => {
  switch (status) {
    case proto.WebMessageInfo.Status.SERVER_ACK:
      return "sent";
    case proto.WebMessageInfo.Status.DELIVERY_ACK:
      return "delivered";
    case proto.WebMessageInfo.Status.READ:
    case proto.WebMessageInfo.Status.PLAYED:
      return "read";
    case proto.WebMessageInfo.Status.ERROR:
      return "failed";
    default:
      return "pending";
  }
};

export const normalizeMessageText = (message: WAMessage["message"]): string | undefined => {
  const content = normalizeMessageContent(message);
  return (
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.imageMessage?.caption ??
    content?.videoMessage?.caption ??
    content?.documentMessage?.caption ??
    // Replies to buttons / lists carry the label the user tapped.
    content?.buttonsResponseMessage?.selectedDisplayText ??
    content?.templateButtonReplyMessage?.selectedDisplayText ??
    content?.listResponseMessage?.title ??
    content?.interactiveResponseMessage?.body?.text ??
    undefined
  );
};

/**
 * Converts a WhatsApp message timestamp (seconds, possibly a protobuf Long) into
 * an ISO string, falling back to "now" when it is missing.
 */
export const messageTimestampToIso = (timestamp: WAMessage["messageTimestamp"]): string => {
  const seconds = timestamp === null || timestamp === undefined ? NaN : Number(timestamp);
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : new Date().toISOString();
};

export const listToInteractivePayload = (list: ListPayload): InteractivePayload => ({
  header: list.title
    ? {
        title: list.title,
        hasMediaAttachment: false,
      }
    : undefined,
  body: {
    text: list.text,
  },
  footer: list.footer
    ? {
        text: list.footer,
      }
    : undefined,
  nativeFlowMessage: {
    buttons: [
      {
        name: "single_select",
        buttonParamsJson: JSON.stringify({
          title: list.buttonText,
          sections: list.sections.map((section) => ({
            title: section.title,
            rows: section.rows.map((row) => ({
              id: row.id,
              title: row.title,
              description: row.description ?? "",
            })),
          })),
        }),
      },
    ],
    messageParamsJson: "",
    messageVersion: 1,
  },
});

export const interactivePayloadToMessageContent = (
  interactive: InteractivePayload,
): Record<string, unknown> => {
  const payload = proto.Message.InteractiveMessage.create({
    header: interactive.header,
    body: interactive.body,
    footer: interactive.footer,
    nativeFlowMessage: interactive.nativeFlowMessage
      ? {
          buttons: interactive.nativeFlowMessage.buttons,
          messageParamsJson: interactive.nativeFlowMessage.messageParamsJson ?? "",
          messageVersion: interactive.nativeFlowMessage.messageVersion ?? 1,
        }
      : undefined,
  });

  return {
    messageContextInfo: {
      deviceListMetadata: {},
      deviceListMetadataVersion: 2,
    },
    interactiveMessage: payload,
  };
};

export const interactiveNativeFlowAdditionalNodes = (): BinaryNode[] => [
  {
    tag: "biz",
    attrs: {},
    content: [
      {
        tag: "interactive",
        attrs: {
          type: "native_flow",
          v: "1",
        },
        content: [
          {
            tag: "native_flow",
            attrs: {
              v: "9",
              name: "mixed",
            },
          },
        ],
      },
    ],
  },
];

export const buttonsPayloadToTemplateMessageContent = (
  buttons: ButtonsPayload,
): Record<string, unknown> => ({
  templateMessage: {
    hydratedTemplate: {
      hydratedContentText: buttons.text,
      hydratedFooterText: buttons.footer ?? "",
      hydratedButtons: buttons.buttons.map((button, index) => ({
        index,
        quickReplyButton: {
          displayText: button.title,
          id: button.id,
        },
      })),
    },
  },
});

export const carouselButtonToNativeFlowButton = (
  button: NativeFlowCapableButton,
  fallbackIndex = 0,
): { name: string; buttonParamsJson: string } => {
  if (button.nativeFlowName && button.buttonParamsJson) {
    return {
      name: button.nativeFlowName,
      buttonParamsJson: button.buttonParamsJson,
    };
  }

  if (button.name && button.buttonParamsJson) {
    return {
      name: button.name,
      buttonParamsJson: button.buttonParamsJson,
    };
  }

  if (button.kind === "copy_code") {
    return {
      name: "cta_copy",
      buttonParamsJson: JSON.stringify({
        display_text: button.title ?? `Copiar ${fallbackIndex + 1}`,
        copy_code: button.code ?? button.id ?? "",
      }),
    };
  }

  if (button.kind === "cta_url") {
    const url = button.url ?? "";
    return {
      name: "cta_url",
      buttonParamsJson: JSON.stringify({
        display_text: button.title ?? `Abrir ${fallbackIndex + 1}`,
        url,
        merchant_url: url,
      }),
    };
  }

  return {
    name: "quick_reply",
    buttonParamsJson: JSON.stringify({
      display_text: button.title ?? `Opcao ${fallbackIndex + 1}`,
      id: button.id ?? `quick_${fallbackIndex + 1}`,
    }),
  };
};

/**
 * Wraps message content in viewOnceMessage, the container WhatsApp clients
 * expect for some native-flow buttons (lists, carousels, cta_copy).
 */
export const wrapInViewOnce = (content: Record<string, unknown>): Record<string, unknown> => ({
  viewOnceMessage: {
    message: content,
  },
});

const MAX_HEADER_TEXT_LENGTH = 60;

/**
 * Header text of interactive messages must be plain: WhatsApp drops the whole
 * message when the header title has emoji (validated on devices: "3️⃣ Código"
 * was dropped, "Cupom de desconto" rendered), markdown or line breaks.
 * Removes those and caps the length at 60 characters.
 */
export const sanitizeHeaderText = (text: string): string =>
  text
    .replace(/[0-9#*]\u{FE0F}?\u{20E3}/gu, "") // keycap emoji like 3️⃣ (before markdown, * is a keycap base)
    .replace(/[*_~`]/g, "")
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u{FE0F}|\u{20E3}|\u{200D}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_HEADER_TEXT_LENGTH)
    .trim();

/** True when any of the buttons is a copy-code (cta_copy) button. */
export const hasCopyButton = (buttons: ButtonsPayload): boolean =>
  buttons.buttons.some((button, index) => carouselButtonToNativeFlowButton(button, index).name === "cta_copy");

/**
 * WhatsApp only renders `cta_copy` in messages whose header has an IMAGE
 * (validated on a device in one diagnostic run: copy + image header and copy
 * inside a carousel card rendered; no header or a text-only header were
 * dropped). The socket adds the image; this adds the header title shown with
 * it: the first line of a multi-line text, otherwise the footer or label.
 */
export const ensureHeaderForCopyButtons = (buttons: ButtonsPayload): ButtonsPayload => {
  if (!hasCopyButton(buttons) || buttons.header?.title || buttons.header?.subtitle) {
    return buttons;
  }

  const [firstLine, ...rest] = buttons.text.split("\n");
  const body = rest.join("\n").trim();
  const firstLineTitle = sanitizeHeaderText(firstLine);
  if (body && firstLineTitle) {
    return { ...buttons, header: { title: firstLineTitle }, text: body };
  }

  const copyButton = buttons.buttons.find((button) => button.kind === "copy_code");
  const title =
    [buttons.footer, copyButton?.title].map((value) => sanitizeHeaderText(value ?? "")).find(Boolean) ?? "Código";
  return { ...buttons, header: { title } };
};

/**
 * Native-flow buttons (quick_reply, cta_url, cta_copy), sent unwrapped — the
 * format validated on real devices. Messages with a copy button get a header
 * (see {@link ensureHeaderForCopyButtons}).
 */
export const buttonsPayloadToNativeFlowInteractiveContent = (
  buttons: ButtonsPayload,
): Record<string, unknown> => buttonsPayloadToUnwrappedNativeFlowContent(ensureHeaderForCopyButtons(buttons));

const buttonsPayloadToUnwrappedNativeFlowContent = (
  buttons: ButtonsPayload,
): Record<string, unknown> =>
  interactivePayloadToMessageContent({
    header:
      buttons.header && (buttons.header.title || buttons.header.subtitle)
        ? {
            title: sanitizeHeaderText(buttons.header.title ?? ""),
            subtitle: buttons.header.subtitle ? sanitizeHeaderText(buttons.header.subtitle) : undefined,
            hasMediaAttachment: false,
          }
        : undefined,
    body: {
      text: buttons.text,
    },
    footer: buttons.footer
      ? {
          text: buttons.footer,
        }
      : undefined,
    nativeFlowMessage: {
      buttons: buttons.buttons.map((button, index) => carouselButtonToNativeFlowButton(button, index)),
      messageParamsJson: "",
      messageVersion: 1,
    },
  });

export const carouselPayloadToMessageContent = (
  carousel: Pick<CarouselMessagePayload, "text" | "footer"> & {
    cards: CarouselInteractiveCard[];
  },
): Record<string, unknown> => ({
  viewOnceMessage: {
    message: {
      messageContextInfo: {
        deviceListMetadata: {},
        deviceListMetadataVersion: 2,
      },
      interactiveMessage: proto.Message.InteractiveMessage.create({
        body: {
          text: carousel.text,
        },
        footer: carousel.footer
          ? {
              text: carousel.footer,
            }
          : undefined,
        carouselMessage: {
          cards: carousel.cards,
          messageVersion: 1,
        },
      }),
    },
  },
});

export const buttonsPayloadToLegacyButtonsMessageContent = (
  buttons: ButtonsPayload,
): Record<string, unknown> => ({
  buttonsMessage: proto.Message.ButtonsMessage.fromObject({
    contentText: buttons.text,
    footerText: buttons.footer ?? "",
    buttons: buttons.buttons.map((button) => ({
      buttonId: button.id,
      buttonText: {
        displayText: button.title,
      },
      type: proto.Message.ButtonsMessage.Button.Type.RESPONSE,
    })),
    headerType: proto.Message.ButtonsMessage.HeaderType.EMPTY,
  }),
});

export const listToLegacyListMessageContent = (list: ListPayload): Record<string, unknown> => ({
  listMessage: proto.Message.ListMessage.fromObject({
    title: list.title ?? "",
    description: list.text,
    buttonText: list.buttonText,
    listType: proto.Message.ListMessage.ListType.SINGLE_SELECT,
    footerText: list.footer ?? "",
    sections: list.sections.map((section) => ({
      title: section.title,
      rows: section.rows.map((row) => ({
        rowId: row.id,
        title: row.title,
        description: row.description ?? "",
      })),
    })),
  }),
});

export const legacyListAdditionalNodes = (): BinaryNode[] => [
  {
    tag: "biz",
    attrs: {},
    content: [
      {
        tag: "list",
        attrs: {
          type: "product_list",
          v: "2",
        },
      },
    ],
  },
];

export const listToInteractiveMessageContent = (list: ListPayload): Record<string, unknown> => ({
  viewOnceMessage: {
    message: interactivePayloadToMessageContent(listToInteractivePayload(list)),
  },
});

export const extractInteractivePayload = (
  message: NonNullable<WAMessage["message"]>,
): InteractivePayload | null => {
  const interactive = message.interactiveMessage;
  if (!interactive) {
    return null;
  }

  return {
    header: interactive.header
      ? {
          title: interactive.header.title ?? undefined,
          subtitle: interactive.header.subtitle ?? undefined,
          hasMediaAttachment: interactive.header.hasMediaAttachment ?? undefined,
        }
      : undefined,
    body: {
      text: interactive.body?.text ?? "",
    },
    footer: interactive.footer
      ? {
          text: interactive.footer.text ?? undefined,
        }
      : undefined,
    nativeFlowMessage: interactive.nativeFlowMessage
      ? {
          buttons:
            interactive.nativeFlowMessage.buttons?.map((button) => ({
              name: button.name ?? "",
              buttonParamsJson: button.buttonParamsJson ?? "",
            })) ?? [],
          messageParamsJson: interactive.nativeFlowMessage.messageParamsJson ?? undefined,
          messageVersion: interactive.nativeFlowMessage.messageVersion ?? undefined,
        }
      : undefined,
  };
};

export const extractCarouselPayload = (
  message: NonNullable<WAMessage["message"]>,
): CarouselMessagePayload | null => {
  const interactive = message.interactiveMessage;
  const carousel = interactive?.carouselMessage;
  if (!interactive || !carousel) {
    return null;
  }

  return {
    text: interactive.body?.text ?? "",
    footer: interactive.footer?.text ?? undefined,
    cards:
      carousel.cards?.map((card) => ({
        title: card.header?.title ?? undefined,
        body: card.body?.text ?? undefined,
        footer: card.footer?.text ?? undefined,
        image: card.header?.imageMessage ? {} : undefined,
        video: card.header?.videoMessage ? {} : undefined,
        buttons:
          card.nativeFlowMessage?.buttons?.map(
            (button): CarouselButton => ({
              name: button.name ?? undefined,
              buttonParamsJson: button.buttonParamsJson ?? undefined,
            }),
          ) ?? [],
      })) ?? [],
    carouselCardType: "mixed",
  };
};

export const extractButtonsPayload = (
  message: NonNullable<WAMessage["message"]>,
): ButtonsPayload | null => {
  if (message.buttonsMessage) {
    return {
      text: message.buttonsMessage.contentText ?? "",
      footer: message.buttonsMessage.footerText ?? undefined,
      buttons:
        message.buttonsMessage.buttons?.map((button, index) => ({
          id: button.buttonId ?? `button-${index}`,
          title: button.buttonText?.displayText ?? button.buttonId ?? `Button ${index + 1}`,
        })) ?? [],
    };
  }

  const hydratedTemplate = message.templateMessage?.hydratedTemplate;
  if (!hydratedTemplate) {
    return null;
  }

  return {
    text: hydratedTemplate.hydratedContentText ?? "",
    footer: hydratedTemplate.hydratedFooterText ?? undefined,
    buttons:
      hydratedTemplate.hydratedButtons?.map((button, index) => ({
        id: button.quickReplyButton?.id ?? `button-${index}`,
        title:
          button.quickReplyButton?.displayText ??
          button.urlButton?.displayText ??
          button.callButton?.displayText ??
          `Button ${index + 1}`,
      })) ?? [],
  };
};

/** Returns the poll definition of a poll creation message (any version). */
export const extractPollPayload = (
  message: NonNullable<WAMessage["message"]>,
): PollPayload | null => {
  const poll =
    message.pollCreationMessage ??
    message.pollCreationMessageV2 ??
    message.pollCreationMessageV3 ??
    message.pollCreationMessageV5;
  if (!poll) {
    return null;
  }

  return {
    name: poll.name ?? "",
    options: (poll.options ?? []).map((option) => option.optionName ?? ""),
    selectableCount: poll.selectableOptionsCount ?? undefined,
  };
};

/** Finds the contextInfo of whatever content field the message carries. */
const extractContextInfo = (
  message: NonNullable<WAMessage["message"]>,
): proto.IContextInfo | undefined => {
  for (const value of Object.values(message)) {
    if (value && typeof value === "object" && "contextInfo" in value) {
      const contextInfo = (value as { contextInfo?: proto.IContextInfo | null }).contextInfo;
      if (contextInfo) {
        return contextInfo;
      }
    }
  }
  return undefined;
};

/**
 * Detects an edit ("message edited") protocol message and returns the edited
 * message id and its new text.
 */
export const extractMessageEdit = (
  waMessage: WAMessage,
): { messageId: string; text: string } | null => {
  const protocol = normalizeMessageContent(waMessage.message)?.protocolMessage;
  if (protocol?.type !== proto.Message.ProtocolMessage.Type.MESSAGE_EDIT || !protocol.key?.id) {
    return null;
  }

  return {
    messageId: protocol.key.id,
    text: normalizeMessageText(protocol.editedMessage) ?? "",
  };
};

/** Detects a "deleted for everyone" protocol message and returns the deleted id. */
export const extractMessageRevoke = (waMessage: WAMessage): { messageId: string } | null => {
  const protocol = normalizeMessageContent(waMessage.message)?.protocolMessage;
  if (protocol?.type !== proto.Message.ProtocolMessage.Type.REVOKE || !protocol.key?.id) {
    return null;
  }

  return { messageId: protocol.key.id };
};

export const normalizeIncomingMessage = (waMessage: WAMessage): IncomingMessage | null => {
  const key = waMessage.key;
  // Unwrap ephemeral / view-once / edited / document-with-caption containers so
  // disappearing-message chats are parsed like regular ones.
  const message = normalizeMessageContent(waMessage.message);
  if (!message) {
    return null;
  }

  // Protocol-only payloads (revokes, ephemeral settings, history sync notices,
  // bare sender-key distributions) are not user messages.
  const hasOnlyTransportPayload = Object.keys(message).every((field) =>
    TRANSPORT_ONLY_FIELDS.has(field),
  );
  if (message.protocolMessage || hasOnlyTransportPayload) {
    return null;
  }

  const selection = extractButtonSelection(message);
  const remoteJid = key.remoteJid ?? "";
  const contextInfo = extractContextInfo(message);
  const base = {
    id: key.id ?? randomUUID(),
    to: remoteJid,
    chatId: remoteJid,
    remoteJid,
    from: key.participant ?? remoteJid,
    timestamp: messageTimestampToIso(waMessage.messageTimestamp),
    ack: ackFromWebMessageStatus(waMessage.status),
    fromMe: Boolean(key.fromMe),
    isGroup: remoteJid.endsWith("@g.us"),
    ...(waMessage.pushName ? { pushName: waMessage.pushName } : {}),
    ...(contextInfo?.stanzaId ? { quotedMessageId: contextInfo.stanzaId } : {}),
    ...(contextInfo?.mentionedJid?.length ? { mentions: [...contextInfo.mentionedJid] } : {}),
    ...selection,
  } as const;

  if (message.conversation || message.extendedTextMessage?.text) {
    return {
      ...base,
      type: "text",
      text: normalizeMessageText(message) ?? "",
    };
  }

  if (message.imageMessage) {
    return {
      ...base,
      type: "image",
      media: {
        mimetype: message.imageMessage.mimetype ?? undefined,
        caption: message.imageMessage.caption ?? undefined,
      },
    };
  }

  if (message.videoMessage) {
    return {
      ...base,
      type: "video",
      media: {
        mimetype: message.videoMessage.mimetype ?? undefined,
        caption: message.videoMessage.caption ?? undefined,
        gifPlayback: message.videoMessage.gifPlayback ?? undefined,
        seconds: message.videoMessage.seconds ?? undefined,
      },
    };
  }

  if (message.stickerMessage) {
    return {
      ...base,
      type: "sticker",
      media: {
        mimetype: message.stickerMessage.mimetype ?? undefined,
        isAnimated: message.stickerMessage.isAnimated ?? undefined,
      },
    };
  }

  const poll = extractPollPayload(message);
  if (poll) {
    return {
      ...base,
      type: "poll",
      poll,
    };
  }

  if (message.audioMessage) {
    return {
      ...base,
      type: "audio",
      media: {
        mimetype: message.audioMessage.mimetype ?? undefined,
        ptt: message.audioMessage.ptt ?? undefined,
        seconds: message.audioMessage.seconds ?? undefined,
      },
    };
  }

  if (message.documentMessage) {
    return {
      ...base,
      type: "document",
      media: {
        mimetype: message.documentMessage.mimetype ?? undefined,
        fileName: message.documentMessage.fileName ?? undefined,
        caption: message.documentMessage.caption ?? undefined,
      },
    };
  }

  const buttons = extractButtonsPayload(message);
  if (buttons) {
    return {
      ...base,
      type: "buttons",
      buttons,
    };
  }

  if (message.listMessage) {
    return {
      ...base,
      type: "list",
      list: {
        title: message.listMessage.title ?? undefined,
        text: message.listMessage.description ?? "",
        footer: message.listMessage.footerText ?? undefined,
        buttonText: message.listMessage.buttonText ?? "",
        sections:
          message.listMessage.sections?.map((section) => ({
            title: section.title ?? "",
            rows:
              section.rows?.map((row) => ({
                id: row.rowId ?? "",
                title: row.title ?? "",
                description: row.description ?? undefined,
              })) ?? [],
          })) ?? [],
      },
    };
  }

  const carousel = extractCarouselPayload(message);
  if (carousel) {
    return {
      ...base,
      type: "carousel",
      carousel,
    };
  }

  const interactive = extractInteractivePayload(message);
  if (interactive) {
    return {
      ...base,
      type: "interactive",
      interactive,
    };
  }

  if (message.reactionMessage) {
    return {
      ...base,
      type: "reaction",
      emoji: message.reactionMessage.text ?? "",
      targetMessageId: message.reactionMessage.key?.id ?? "",
    };
  }

  if (message.locationMessage) {
    return {
      ...base,
      type: "location",
      location: {
        latitude: message.locationMessage.degreesLatitude ?? 0,
        longitude: message.locationMessage.degreesLongitude ?? 0,
        name: message.locationMessage.name ?? undefined,
        address: message.locationMessage.address ?? undefined,
      },
    };
  }

  if (message.contactMessage) {
    return {
      ...base,
      type: "contact",
      contact: {
        displayName: message.contactMessage.displayName ?? "",
        vcard: message.contactMessage.vcard ?? "",
      },
    };
  }

  return {
    ...base,
    type: "text",
    text: normalizeMessageText(message) ?? "[unsupported message]",
  };
};
