// Roteiro do teste de mensagens interativas do BerryProtocol.
// Cada passo envia um tipo de mensagem para o número de teste e devolve o
// resultado, para o script principal montar o resumo final.
import { deflateSync } from "node:zlib";

// --------------------------------------------------------------- imagens PNG

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
};

/**
 * Gera um PNG simples (degradê + faixa central) sem nenhuma dependência,
 * para o teste não depender de sites externos.
 */
export const makeTestImage = (from, to, width = 800, height = 500) => {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0; // filtro "none"
    const band = Math.abs(y - height / 2) < height / 10;
    for (let x = 0; x < width; x += 1) {
      const t = (x + y) / (width + height);
      const offset = row + 1 + x * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = Math.round(from[channel] + (to[channel] - from[channel]) * t);
        raw[offset + channel] = band ? 255 - Math.round((255 - value) * 0.15) : value;
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits por canal
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};

// --------------------------------------------------------------- número

/**
 * Normaliza o número de teste. Números brasileiros sem DDI (10 ou 11 dígitos)
 * recebem o 55 na frente: 11987654321 -> 5511987654321.
 */
export const normalizeTestNumber = (value) => {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
};

// --------------------------------------------------------------- roteiro

/**
 * Lista de passos do teste. Cada passo tem um nome e uma função que recebe o
 * client e o JID de destino e envia a mensagem.
 */
export const buildTestPlan = () => {
  const purple = makeTestImage([124, 58, 237], [236, 72, 153]);
  const green = makeTestImage([16, 185, 129], [59, 130, 246]);
  const orange = makeTestImage([249, 115, 22], [234, 179, 8]);
  const state = { introId: undefined, editableId: undefined };

  return [
    {
      name: "Texto de abertura",
      run: async (client, jid) => {
        const sent = await client.sendText(
          jid,
          "🍇 *Teste do BerryProtocol*\n\nVou enviar agora todos os tipos de mensagem interativa. " +
            "Toque nos botões, escolha itens da lista e vote na enquete: cada resposta aparece no terminal e eu confirmo aqui.",
        );
        state.introId = sent.id;
        return sent;
      },
    },
    {
      name: "Botões de resposta rápida",
      run: (client, jid) =>
        client.sendButtons(jid, {
          text: "1️⃣ *Botões de resposta rápida*\nToque em uma opção:",
          footer: "BerryProtocol • quick_reply",
          buttons: [
            { id: "teste_sim", title: "👍 Funcionou" },
            { id: "teste_nao", title: "👎 Não funcionou" },
            { id: "teste_talvez", title: "🤔 Mais ou menos" },
          ],
        }),
    },
    {
      name: "Lista (single_select)",
      run: (client, jid) =>
        client.sendList(jid, {
          title: "2️⃣ Lista de opções",
          text: "Abra a lista e escolha um plano.",
          footer: "BerryProtocol • single_select",
          buttonText: "Ver planos",
          sections: [
            {
              title: "Planos",
              rows: [
                { id: "plano_basico", title: "Básico", description: "R$ 19,90/mês" },
                { id: "plano_pro", title: "Pro", description: "R$ 49,90/mês" },
                { id: "plano_empresa", title: "Empresa", description: "Fale com a gente" },
              ],
            },
            {
              title: "Outros",
              rows: [{ id: "plano_duvida", title: "Tenho uma dúvida", description: "Atendimento humano" }],
            },
          ],
        }),
    },
    {
      name: "Botão copiar código (OTP)",
      run: (client, jid) =>
        client.sendCopyButton(jid, {
          text: "3️⃣ *Código de verificação*\nSeu código é *482 913*. Toque no botão para copiar.",
          footer: "BerryProtocol • cta_copy",
          code: "482913",
          buttonText: "Copiar código",
        }),
    },
    {
      name: "Botão de link (URL)",
      run: (client, jid) =>
        client.sendButtons(jid, {
          text: "4️⃣ *Botão de link*\nAbre o repositório do BerryProtocol.",
          footer: "BerryProtocol • cta_url",
          buttons: [
            { id: "abrir_github", title: "Abrir no GitHub", kind: "cta_url", url: "https://github.com/BerrySDK/BerryProtocol" },
          ],
        }),
    },
    {
      name: "Botões mistos (resposta + link + copiar)",
      run: (client, jid) =>
        client.sendButtons(jid, {
          text: "5️⃣ *Botões mistos*\nTrês tipos de botão na mesma mensagem.",
          footer: "BerryProtocol • native flow",
          buttons: [
            { id: "misto_ok", title: "✅ Recebi" },
            { id: "misto_site", title: "Site", kind: "cta_url", url: "https://www.npmjs.com/package/berryprotocol" },
            { id: "misto_pix", title: "Copiar PIX", kind: "copy_code", code: "berry@pix.exemplo" },
          ],
        }),
    },
    {
      name: "Carrossel com imagens e botões",
      run: (client, jid) =>
        client.sendCarousel(jid, {
          text: "6️⃣ *Carrossel*\nArraste para o lado para ver os cards.",
          footer: "BerryProtocol • carousel",
          cards: [
            {
              title: "Berry Roxo",
              body: "Card 1 com botão de resposta e de link.",
              footer: "Card 1/3",
              image: { buffer: purple, mimetype: "image/png", fileName: "berry-roxo.png" },
              buttons: [
                { id: "card_1", title: "Quero esse", kind: "quick_reply" },
                { id: "card_1_link", title: "Ver mais", kind: "cta_url", url: "https://github.com/BerrySDK/BerryProtocol" },
              ],
            },
            {
              title: "Berry Verde",
              body: "Card 2 com botão de copiar.",
              footer: "Card 2/3",
              image: { buffer: green, mimetype: "image/png", fileName: "berry-verde.png" },
              buttons: [
                { id: "card_2", title: "Quero esse", kind: "quick_reply" },
                { id: "card_2_cupom", title: "Copiar cupom", kind: "copy_code", code: "BERRY10" },
              ],
            },
            {
              title: "Berry Laranja",
              body: "Card 3 só com resposta.",
              footer: "Card 3/3",
              image: { buffer: orange, mimetype: "image/png", fileName: "berry-laranja.png" },
              buttons: [{ id: "card_3", title: "Quero esse", kind: "quick_reply" }],
            },
          ],
        }),
    },
    {
      name: "Enquete (uma escolha)",
      run: (client, jid) =>
        client.sendPoll(jid, {
          name: "7️⃣ Enquete: qual tipo de mensagem você mais gostou?",
          options: ["Botões", "Lista", "Carrossel", "Enquete"],
          selectableCount: 1,
        }),
    },
    {
      name: "Enquete (múltipla escolha)",
      run: (client, jid) =>
        client.sendPoll(jid, {
          name: "8️⃣ Enquete múltipla: o que você usaria no seu bot?",
          options: ["Atendimento", "Vendas", "Cobrança", "Agendamento", "Suporte"],
          selectableCount: 0,
        }),
    },
    {
      name: "Imagem com legenda",
      run: (client, jid) =>
        client.sendImage(jid, {
          buffer: purple,
          mimetype: "image/png",
          fileName: "berryprotocol.png",
          caption: "9️⃣ *Imagem com legenda* gerada pelo próprio teste.",
        }),
    },
    {
      name: "Localização",
      run: (client, jid) =>
        client.sendLocation(jid, {
          latitude: -22.9056,
          longitude: -47.0608,
          name: "🔟 Localização de teste",
          address: "Campinas - SP",
        }),
    },
    {
      name: "Contato (vCard)",
      run: (client, jid) =>
        client.sendContact(jid, {
          displayName: "Berry Suporte",
          vcard: [
            "BEGIN:VCARD",
            "VERSION:3.0",
            "FN:Berry Suporte",
            "ORG:BerryProtocol",
            "TEL;type=CELL;type=VOICE;waid=5511999999999:+55 11 99999-9999",
            "END:VCARD",
          ].join("\n"),
        }),
    },
    {
      name: "Reação na mensagem de abertura",
      run: async (client, jid) => {
        if (!state.introId) {
          // Rodando só este passo (--so): cria uma mensagem para receber a reação.
          state.introId = (await client.sendText(jid, "1️⃣0️⃣ Esta mensagem vai receber uma reação 🍇")).id;
        }
        return client.sendReaction(jid, "🍇", state.introId);
      },
    },
    {
      name: "Mensagem editada",
      run: async (client, jid) => {
        const sent = await client.sendText(jid, "1️⃣1️⃣ Esta mensagem vai ser editada em instantes…");
        state.editableId = sent.id;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return client.editMessage(jid, sent.id, "1️⃣1️⃣ ✏️ *Mensagem editada* pelo BerryProtocol!");
      },
    },
    {
      name: "Botões legados (podem não aparecer)",
      run: (client, jid) =>
        client.sendLegacyButtons(jid, {
          text: "1️⃣2️⃣ *Botões legados* (formato antigo). Em versões novas do WhatsApp eles podem não aparecer — é esperado.",
          footer: "BerryProtocol • buttonsMessage",
          buttons: [
            { id: "legado_1", title: "Legado 1" },
            { id: "legado_2", title: "Legado 2" },
          ],
        }),
    },
  ];
};

// --------------------------------------------------------------- variantes

const bizNode = (name = "mixed") => [
  {
    tag: "biz",
    attrs: {},
    content: [
      {
        tag: "interactive",
        attrs: { type: "native_flow", v: "1" },
        content: [{ tag: "native_flow", attrs: { v: "9", name } }],
      },
    ],
  },
];

const interactive = (text, buttons, extra = {}) => ({
  messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
  interactiveMessage: {
    body: { text },
    footer: { text: "BerryProtocol • variante" },
    nativeFlowMessage: { buttons, messageParamsJson: "", messageVersion: 1 },
    ...extra,
  },
});

const viewOnce = (message) => ({ viewOnceMessage: { message } });

const copyButton = (withId = false) => ({
  name: "cta_copy",
  buttonParamsJson: JSON.stringify({
    display_text: "Copiar código",
    ...(withId ? { id: "copiar_codigo" } : {}),
    copy_code: "482913",
  }),
});

const mixedButtons = [
  { name: "quick_reply", buttonParamsJson: JSON.stringify({ display_text: "✅ Recebi", id: "misto_ok" }) },
  {
    name: "cta_url",
    buttonParamsJson: JSON.stringify({
      display_text: "Site",
      url: "https://www.npmjs.com/package/berryprotocol",
      merchant_url: "https://www.npmjs.com/package/berryprotocol",
    }),
  },
  { name: "cta_copy", buttonParamsJson: JSON.stringify({ display_text: "Copiar PIX", copy_code: "berry@pix.exemplo" }) },
];

const legacyButtons = (code) => ({
  buttonsMessage: {
    contentText: `Variante ${code}: botões legados`,
    footerText: "BerryProtocol • variante",
    buttons: [
      { buttonId: `legado_${code}_1`, buttonText: { displayText: "Legado 1" }, type: 1 },
      { buttonId: `legado_${code}_2`, buttonText: { displayText: "Legado 2" }, type: 1 },
    ],
    headerType: 1,
  },
});

/**
 * Formatos alternativos das mensagens que falharam (04, 06, 13 e 15). Cada
 * mensagem traz um código (4A, 4B...) para dizer qual apareceu no celular.
 * A = formato antigo (falhou), B = nova correção padrão, C/D = alternativas.
 */
export const buildVariantPlan = () => [
  {
    name: "4A copiar, sem embrulho (formato antigo)",
    run: (client, jid) => client.relayRaw(jid, interactive("Variante 4A: copiar código", [copyButton()]), { additionalNodes: bizNode() }),
  },
  {
    name: "4B copiar, viewOnce (nova correção)",
    run: (client, jid) =>
      client.sendCopyButton(jid, { text: "Variante 4B: copiar código", code: "482913", buttonText: "Copiar código" }),
  },
  {
    name: "4C copiar, viewOnce + id + cabeçalho",
    run: (client, jid) =>
      client.relayRaw(
        jid,
        viewOnce(interactive("Variante 4C: copiar código", [copyButton(true)], { header: { title: "Código", hasMediaAttachment: false } })),
        { additionalNodes: bizNode() },
      ),
  },
  {
    name: "4D copiar, sem embrulho + id",
    run: (client, jid) => client.relayRaw(jid, interactive("Variante 4D: copiar código", [copyButton(true)]), { additionalNodes: bizNode() }),
  },
  {
    name: "6A mistos, sem embrulho (formato antigo)",
    run: (client, jid) => client.relayRaw(jid, interactive("Variante 6A: botões mistos", mixedButtons), { additionalNodes: bizNode() }),
  },
  {
    name: "6B mistos, viewOnce (nova correção)",
    run: (client, jid) =>
      client.sendButtons(jid, {
        text: "Variante 6B: botões mistos",
        footer: "BerryProtocol • variante",
        buttons: [
          { id: "misto_ok", title: "✅ Recebi" },
          { id: "misto_site", title: "Site", kind: "cta_url", url: "https://www.npmjs.com/package/berryprotocol" },
          { id: "misto_pix", title: "Copiar PIX", kind: "copy_code", code: "berry@pix.exemplo" },
        ],
      }),
  },
  {
    name: "13 reação (correção: fromMe automático)",
    run: async (client, jid) => {
      const target = await client.sendText(jid, "Variante 13: esta mensagem deve ganhar uma reação 🍇");
      return client.sendReaction(jid, "🍇", target.id);
    },
  },
  {
    name: "15A legados, sem nó biz (formato antigo)",
    run: (client, jid) => client.relayRaw(jid, legacyButtons("15A")),
  },
  {
    name: "15B legados + nó biz (nova correção)",
    run: (client, jid) =>
      client.sendLegacyButtons(jid, {
        text: "Variante 15B: botões legados",
        footer: "BerryProtocol • variante",
        buttons: [
          { id: "legado_15B_1", title: "Legado 1" },
          { id: "legado_15B_2", title: "Legado 2" },
        ],
      }),
  },
  {
    name: "15C legados, viewOnce + nó biz",
    run: (client, jid) => client.relayRaw(jid, viewOnce(legacyButtons("15C")), { additionalNodes: bizNode() }),
  },
];
