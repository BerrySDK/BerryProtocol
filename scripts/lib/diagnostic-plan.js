// Diagnóstico de entrega de mensagens interativas.
// Envia uma bateria de mensagens (controles + cada tipo interativo + várias
// formas do botão de copiar) e registra, para cada uma, o que o WhatsApp
// respondeu: aceita pelo servidor, entregue ao aparelho, lida, pedido de
// reenvio (o aparelho não conseguiu decifrar) ou erro.
import { makeTestImage } from "./interactive-test-plan.js";

const reply = (title, id) => ({ id, title });
const copy = (code, title = "Copiar cupom") => ({ id: `copy_${code}`, title, kind: "copy_code", code });
const url = { id: "site", title: "Site", kind: "cta_url", url: "https://www.npmjs.com/package/berryprotocol" };

const copyButtonRaw = (code) => ({
  name: "cta_copy",
  buttonParamsJson: JSON.stringify({ display_text: "Copiar cupom", copy_code: code }),
});

/**
 * Cada item: código curto, grupo, descrição e função de envio que devolve o id
 * da mensagem no WhatsApp.
 */
export const buildDiagnosticPlan = () => {
  const image = makeTestImage([124, 58, 237], [236, 72, 153]);
  const png = { buffer: image, mimetype: "image/png" };
  const id = (sent) => sent.id;

  return [
    { code: "D01", group: "controle", label: "texto simples", run: (c, j) => c.sendText(j, "D01 texto simples").then(id) },
    { code: "D02", group: "controle", label: "imagem", run: (c, j) => c.sendImage(j, { ...png, caption: "D02 imagem" }).then(id) },
    {
      code: "D03",
      group: "controle",
      label: "enquete",
      run: (c, j) => c.sendPoll(j, { name: "D03 enquete", options: ["A", "B"], selectableCount: 1 }).then(id),
    },
    {
      code: "D04",
      group: "botões",
      label: "resposta rápida",
      run: (c, j) => c.sendButtons(j, { text: "D04 resposta rápida", buttons: [reply("OK", "d04")] }).then(id),
    },
    {
      code: "D05",
      group: "botões",
      label: "link (cta_url)",
      run: (c, j) => c.sendButtons(j, { text: "D05 link", buttons: [url] }).then(id),
    },
    {
      code: "D06",
      group: "lista",
      label: "lista single_select",
      run: (c, j) =>
        c
          .sendList(j, {
            text: "D06 lista",
            buttonText: "Abrir",
            sections: [{ title: "Opções", rows: [{ id: "d06_a", title: "A" }, { id: "d06_b", title: "B" }] }],
          })
          .then(id),
    },
    {
      code: "D07",
      group: "carrossel",
      label: "carrossel sem copiar",
      run: (c, j) =>
        c
          .sendCarousel(j, {
            text: "D07 carrossel sem copiar",
            cards: [{ title: "Card", body: "resposta", image: png, buttons: [{ id: "d07", title: "OK", kind: "quick_reply" }] }],
          })
          .then(id),
    },
    {
      code: "D08",
      group: "carrossel",
      label: "carrossel com copiar",
      run: (c, j) =>
        c
          .sendCarousel(j, {
            text: "D08 carrossel com copiar",
            cards: [{ title: "Card", body: "copiar", image: png, buttons: [copy("BERRY10")] }],
          })
          .then(id),
    },
    {
      code: "D09",
      group: "copiar",
      label: "copiar sem cabeçalho",
      run: (c, j) =>
        c
          .relayRaw(j, {
            messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
            interactiveMessage: {
              body: { text: "D09 copiar sem cabeçalho" },
              nativeFlowMessage: { buttons: [copyButtonRaw("BERRY10")], messageParamsJson: "", messageVersion: 1 },
            },
          })
          .then(id),
    },
    {
      code: "D10",
      group: "copiar",
      label: "copiar + cabeçalho texto",
      run: (c, j) =>
        c.sendCopyButton(j, { header: { title: "Cupom de desconto" }, text: "D10 copiar + cabeçalho", code: "BERRY10" }).then(id),
    },
    {
      code: "D11",
      group: "copiar",
      label: "copiar + cabeçalho imagem",
      run: (c, j) =>
        c
          .sendButtons(j, { header: { title: "Cupom", image: png }, text: "D11 copiar + imagem", buttons: [copy("BERRY10")] })
          .then(id),
    },
    {
      code: "D12",
      group: "copiar",
      label: "copiar + resposta + cabeçalho",
      run: (c, j) =>
        c
          .sendButtons(j, {
            header: { title: "Cupom de desconto" },
            text: "D12 copiar + resposta",
            buttons: [copy("BERRY10"), reply("Usei", "d12")],
          })
          .then(id),
    },
    {
      code: "D13",
      group: "copiar",
      label: "copiar código numérico + cabeçalho",
      run: (c, j) =>
        c.sendCopyButton(j, { header: { title: "Verificação" }, text: "D13 código numérico", code: "482913" }).then(id),
    },
    {
      code: "D14",
      group: "copiar",
      label: "copiar + cabeçalho + viewOnce",
      run: (c, j) =>
        c
          .relayRaw(j, {
            viewOnceMessage: {
              message: {
                messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
                interactiveMessage: {
                  header: { title: "Cupom de desconto", hasMediaAttachment: false },
                  body: { text: "D14 copiar viewOnce" },
                  nativeFlowMessage: { buttons: [copyButtonRaw("BERRY10")], messageParamsJson: "", messageVersion: 1 },
                },
              },
            },
          })
          .then(id),
    },
    {
      code: "D15",
      group: "legado",
      label: "botões legados",
      run: (c, j) => c.sendLegacyButtons(j, { text: "D15 botões legados", buttons: [reply("L1", "d15")] }).then(id),
    },
    { code: "D16", group: "controle", label: "texto final", run: (c, j) => c.sendText(j, "D16 texto final (fim do diagnóstico)").then(id) },
  ];
};

/**
 * Logger "pino-compatível" que guarda os eventos de reenvio/erro do
 * transport, para o relatório. Não imprime nada.
 */
export const createDiagnosticLogStream = () => {
  const retries = new Map(); // messageId -> número de pedidos de reenvio
  const errors = [];
  return {
    retries,
    errors,
    write(line) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return;
      }
      const msg = String(entry.msg ?? "");
      if (/retry/i.test(msg)) {
        const messageId = entry.attrs?.id ?? entry.key?.id ?? entry.id;
        if (messageId) {
          retries.set(messageId, (retries.get(messageId) ?? 0) + 1);
        }
      }
      if (entry.level >= 50 || /error|failed|not available|too many/i.test(msg)) {
        errors.push({ msg, id: entry.attrs?.id ?? entry.key?.id ?? entry.id, detail: entry.err?.message ?? entry.trace });
      }
    },
  };
};
