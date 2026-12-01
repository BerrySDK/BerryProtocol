// Teste completo de mensagens interativas do BerryProtocol.
//
// Uso:  node scripts/testar-todas-interativas.js <numero> [--novo] [--qr-grande] [--pareamento=<seu numero>]
//
//   <numero>          número que vai RECEBER as mensagens (ex.: 19999999999 ou 5519999999999)
//   --novo            apaga a sessão salva e pede um QR code novo
//   --qr-grande       desenha o QR code maior (use se o QR pequeno não aparecer direito no CMD)
//   --pareamento=N    em vez de QR, gera um código de 8 dígitos para digitar no celular
//                     (N = número do WhatsApp que vai ENVIAR as mensagens)
//   --so=4,6,13       envia só esses passos do roteiro (números da lista)
//   --variantes       envia variantes do botão de copiar (F1..F12), cada uma
//                     mudando uma coisa, para ver quais o WhatsApp mostra
//   --diagnostico     envia 16 mensagens (controles + todos os tipos), acompanha
//                     as confirmações do WhatsApp de cada uma (entregue, lida,
//                     pedido de reenvio, erro), pergunta quais apareceram na tela
//                     e salva um relatório em diagnostico-whatsapp.txt
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import pino from "pino";
import qrcode from "qrcode-terminal";

import { BerryClient } from "../packages/core/dist/index.js";
import { buildTestPlan, buildVariantPlan, normalizeTestNumber } from "./lib/interactive-test-plan.js";
import { buildDiagnosticPlan, createDiagnosticLogStream } from "./lib/diagnostic-plan.js";

// A biblioteca de criptografia (libsignal) imprime as sessões inteiras, com
// chaves privadas, via console.info. Esconde essas linhas do terminal.
const SIGNAL_NOISE = /^(Closing session|Opening session|Removing old closed session|Migrating session)/;
const originalInfo = console.info.bind(console);
console.info = (...values) => {
  if (typeof values[0] === "string" && SIGNAL_NOISE.test(values[0])) {
    return;
  }
  originalInfo(...values);
};

const SESSION_ID = "teste-interativas";
const AUTH_FOLDER = join(process.cwd(), ".berry-sessions");

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")).map((arg) => arg.split("=")[0]));
const flagValue = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.split("=")[1];

const c = {
  ok: (text) => `\x1b[32m${text}\x1b[0m`,
  err: (text) => `\x1b[31m${text}\x1b[0m`,
  warn: (text) => `\x1b[33m${text}\x1b[0m`,
  info: (text) => `\x1b[36m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
};

const askNumber = async () => {
  const fromArgs = args.find((arg) => !arg.startsWith("--")) ?? process.env.BERRY_TEST_NUMBER;
  if (fromArgs) {
    return fromArgs;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("Número que vai receber as mensagens (com DDD): ");
  rl.close();
  return answer;
};

const main = async () => {
  const targetNumber = normalizeTestNumber(await askNumber());
  if (targetNumber.length < 12) {
    throw new Error(`Número inválido: "${targetNumber}". Use DDD + número, ex.: 19999999999.`);
  }

  if (flags.has("--novo")) {
    await rm(join(AUTH_FOLDER, SESSION_ID), { recursive: true, force: true });
    console.log(c.warn("Sessão anterior apagada. Um QR code novo será gerado."));
  }

  const diagnostic = flags.has("--diagnostico");
  const diagnosticLog = createDiagnosticLogStream();
  const client = new BerryClient({
    sessionId: SESSION_ID,
    authFolder: AUTH_FOLDER,
    databasePath: "berry-teste.db",
    printQrInTerminal: false,
    logger: diagnostic
      ? pino({ level: "debug" }, diagnosticLog)
      : pino({ level: process.env.BERRY_LOG_LEVEL ?? "silent" }),
    rateLimit: { minIntervalPerChatMs: 1_500, jitterMs: 500 },
  });

  // ------------------------------------------------------------ autenticação
  client.on("auth.qr", ({ value }) => {
    console.clear();
    console.log(c.bold("🍇 BerryProtocol - teste de mensagens interativas\n"));
    qrcode.generate(value, { small: !flags.has("--qr-grande") });
    console.log("\nNo celular que vai ENVIAR as mensagens:");
    console.log("  WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho");
    console.log(c.info("\nO QR muda a cada ~20s. Se ele aparecer quebrado, feche e rode de novo com --qr-grande."));
  });

  client.on("auth.pairing_code", ({ code }) => {
    console.log(c.bold(`\nCódigo de pareamento: ${code.slice(0, 4)}-${code.slice(4)}`));
    console.log("No celular: Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone");
  });

  client.on("connection.reconnecting", ({ attempt, delayMs }) => {
    console.log(c.warn(`Reconectando (tentativa ${attempt}, em ${Math.round(delayMs / 1000)}s)...`));
  });

  console.log(c.info("Conectando ao WhatsApp..."));
  const pairingNumber = flagValue("--pareamento");
  if (pairingNumber) {
    await client.connectWithPairingCode(normalizeTestNumber(pairingNumber));
  } else {
    await client.connectWithQr();
  }
  await client.waitUntilConnected(5 * 60_000);

  console.clear();
  const ownJid = client.profile.jid();
  console.log(c.ok(`✅ Conectado como ${ownJid}`));

  // ------------------------------------------------------------ destinatário
  const check = await client.checkNumber(targetNumber);
  if (!check.exists || !check.jid) {
    throw new Error(`O número ${targetNumber} não tem WhatsApp (ou não foi encontrado).`);
  }
  const targetJid = check.jid;
  console.log(c.ok(`✅ Destino encontrado: ${targetJid}`));

  if (ownJid && ownJid.split("@")[0] === targetJid.split("@")[0]) {
    console.log(
      c.warn(
        "\n⚠️  Você conectou o MESMO número que vai receber. Mensagens para você mesmo não mostram\n" +
          "   botões/listas direito. Para o teste ficar fiel, conecte OUTRO WhatsApp (rode com --novo).\n",
      ),
    );
  }

  // ------------------------------------------------------------ respostas
  client.on("message.received", async (message) => {
    const chat = message.chatId ?? message.from;
    const choice = message.selectedButtonId ?? message.buttonId;
    const label = "text" in message ? message.text : message.type;

    if (choice) {
      console.log(c.info(`👆 Resposta de ${chat}: "${label}" (id: ${choice})`));
      await client.sendText(chat, `✅ Recebi sua escolha: *${label}*\n\`id: ${choice}\``).catch(() => undefined);
    } else if (!message.fromMe) {
      console.log(c.info(`💬 Mensagem de ${message.pushName ?? chat}: ${label}`));
    }
  });

  client.on("poll.vote", async (vote) => {
    const options = vote.selectedOptions.length ? vote.selectedOptions.join(", ") : "(voto removido)";
    console.log(c.info(`🗳️  Voto de ${vote.voter}: ${options}`));
    await client.sendText(vote.remoteJid, `🗳️ Voto recebido: *${options}*`).catch(() => undefined);
  });

  if (diagnostic) {
    await runDiagnostic(client, targetJid, ownJid, diagnosticLog);
    await client.disconnect().catch(() => undefined);
    process.exit(0);
  }

  // ------------------------------------------------------------ envio
  const only = (flagValue("--so") ?? "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  const fullPlan = flags.has("--variantes") ? buildVariantPlan() : buildTestPlan();
  const plan = only.length ? fullPlan.filter((_, index) => only.includes(index + 1)) : fullPlan;
  if (!plan.length) {
    throw new Error(`Nenhum passo corresponde a --so=${flagValue("--so")}.`);
  }
  const results = [];
  console.log(c.bold(`\nEnviando ${plan.length} mensagens...\n`));

  for (const [index, step] of plan.entries()) {
    const label = `[${String(index + 1).padStart(2, "0")}/${plan.length}] ${step.name}`;
    const started = Date.now();
    try {
      await step.run(client, targetJid);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`${c.ok("✅")} ${label} ${c.info(`(${seconds}s)`)}`);
      results.push({ name: step.name, ok: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`${c.err("❌")} ${label} — ${c.err(reason)}`);
      results.push({ name: step.name, ok: false, reason });
    }
  }

  const failed = results.filter((result) => !result.ok);
  console.log(c.bold(`\nResultado: ${results.length - failed.length}/${results.length} enviadas com sucesso.`));
  for (const result of failed) {
    console.log(c.err(`  • ${result.name}: ${result.reason}`));
  }

  await client
    .sendText(
      targetJid,
      `🏁 *Teste concluído*: ${results.length - failed.length}/${results.length} mensagens enviadas.\n` +
        "Agora toque nos botões, escolha na lista e vote nas enquetes!",
    )
    .catch(() => undefined);

  console.log(c.bold("\n👉 Agora interaja com as mensagens no celular que recebeu."));
  console.log("   Cliques, escolhas de lista e votos aparecem aqui embaixo.");
  console.log(c.info("   Pressione Ctrl+C para encerrar.\n"));

  const shutdown = async () => {
    console.log("\nEncerrando...");
    await client.disconnect().catch(() => undefined);
    process.exit(failed.length ? 1 : 0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

// ------------------------------------------------------------ diagnóstico

const mask = (jid = "") => jid.replace(/^(\d{4})\d+(\d{4})@/, "$1*****$2@");

const runDiagnostic = async (client, targetJid, ownJid, log) => {
  const plan = buildDiagnosticPlan();
  const acks = new Map();
  client.on("message.ack", ({ messageId, ack }) => {
    const state = acks.get(messageId) ?? new Set();
    state.add(ack);
    acks.set(messageId, state);
  });

  console.log(c.bold(`\n🔎 Diagnóstico: enviando ${plan.length} mensagens...\n`));
  const rows = [];
  for (const item of plan) {
    try {
      const messageId = await item.run(client, targetJid);
      rows.push({ ...item, messageId });
      console.log(`${c.ok("➜")} ${item.code} ${item.label}`);
    } catch (error) {
      rows.push({ ...item, error: error instanceof Error ? error.message : String(error) });
      console.log(`${c.err("✖")} ${item.code} ${item.label} — ${c.err(rows.at(-1).error)}`);
    }
  }

  const statusOf = (row) => {
    const state = acks.get(row.messageId) ?? new Set();
    return {
      server: state.has("sent") || state.has("delivered") || state.has("read"),
      delivered: state.has("delivered") || state.has("read"),
      read: state.has("read"),
      failed: state.has("failed"),
      retries: log.retries.get(row.messageId) ?? 0,
    };
  };

  console.log(c.info("\nAguardando as confirmações do WhatsApp (até 60s). Deixe o celular de destino com a internet ligada..."));
  for (let waited = 0; waited < 60; waited += 5) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const sent = rows.filter((row) => row.messageId);
    const delivered = sent.filter((row) => statusOf(row).delivered).length;
    console.log(c.info(`  ${waited + 5}s: ${delivered}/${sent.length} entregues ao aparelho`));
    if (delivered === sent.length) {
      break;
    }
  }

  const yesNo = (value) => (value ? "sim" : "não");
  const table = rows.map((row) => {
    const status = row.messageId ? statusOf(row) : undefined;
    return {
      Código: row.code,
      Tipo: row.label,
      Servidor: row.error ? "ERRO" : status.failed ? "RECUSOU" : status.server ? "sim" : "?",
      Entregue: status ? yesNo(status.delivered) : "-",
      Lida: status ? yesNo(status.read) : "-",
      Reenvios: status ? status.retries : "-",
    };
  });
  console.log(c.bold("\nConfirmações recebidas do WhatsApp:"));
  console.table(table);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    c.bold("\nOlhe o celular de destino. Quais códigos APARECERAM na conversa?\n") +
      "Digite os números separados por vírgula (ex.: 1,2,3,16) ou 'nenhum': ",
  );
  rl.close();
  const visible = new Set(
    answer
      .split(/[^0-9]+/)
      .map(Number)
      .filter((value) => value > 0)
      .map((value) => `D${String(value).padStart(2, "0")}`),
  );

  const lines = [];
  lines.push("Diagnóstico BerryProtocol");
  lines.push(`Data: ${new Date().toISOString()}`);
  lines.push(`Node: ${process.version} | Plataforma: ${process.platform}`);
  lines.push(`Remetente: ${mask(ownJid)} | Destino: ${mask(targetJid)}`);
  lines.push("");
  lines.push("Código | Tipo | Servidor | Entregue | Lida | Reenvios | Apareceu");
  for (const row of rows) {
    const status = row.messageId ? statusOf(row) : undefined;
    lines.push(
      [
        row.code,
        row.label,
        row.error ? `ERRO: ${row.error}` : status.failed ? "RECUSOU" : status.server ? "sim" : "?",
        status ? yesNo(status.delivered) : "-",
        status ? yesNo(status.read) : "-",
        status ? status.retries : "-",
        yesNo(visible.has(row.code)),
      ].join(" | "),
    );
  }
  if (log.errors.length) {
    lines.push("");
    lines.push("Erros do transport:");
    for (const error of log.errors.slice(0, 30)) {
      lines.push(`- ${error.msg}${error.id ? ` (${error.id})` : ""}${error.detail ? `: ${String(error.detail).split("\n")[0]}` : ""}`);
    }
  }

  lines.push("");
  lines.push("Leitura automática:");
  for (const row of rows) {
    if (row.error) {
      lines.push(`- ${row.code}: falhou ao enviar (${row.error}).`);
      continue;
    }
    const status = statusOf(row);
    const shown = visible.has(row.code);
    if (shown) continue;
    if (status.delivered) {
      lines.push(`- ${row.code} (${row.label}): ENTREGUE ao aparelho mas NÃO apareceu -> o WhatsApp recebeu e descartou na exibição (formato ou política).`);
    } else if (status.retries) {
      lines.push(`- ${row.code} (${row.label}): o aparelho pediu reenvio ${status.retries}x e não confirmou -> problema de criptografia/sessão.`);
    } else if (status.failed) {
      lines.push(`- ${row.code} (${row.label}): o servidor do WhatsApp RECUSOU a mensagem.`);
    } else {
      lines.push(`- ${row.code} (${row.label}): o aparelho nunca confirmou o recebimento -> não chegou ao celular.`);
    }
  }

  const report = lines.join("\n");
  const reportPath = join(process.cwd(), "diagnostico-whatsapp.txt");
  await writeFile(reportPath, report, "utf8");
  console.log(`\n${report}\n`);
  console.log(c.ok(`📄 Relatório salvo em ${reportPath}`));
  console.log(c.bold("Copie esse relatório e me mande."));
};

main().catch((error) => {
  console.error(c.err(`\n❌ ${error instanceof Error ? error.message : String(error)}`));
  process.exit(1);
});
