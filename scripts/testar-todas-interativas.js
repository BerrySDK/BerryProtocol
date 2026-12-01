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
//   --variantes       envia formatos alternativos das mensagens 04, 06, 13 e 15,
//                     cada uma com um código (4A, 4B...) para comparar no celular
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import pino from "pino";
import qrcode from "qrcode-terminal";

import { BerryClient } from "../packages/core/dist/index.js";
import { buildTestPlan, buildVariantPlan, normalizeTestNumber } from "./lib/interactive-test-plan.js";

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

  const client = new BerryClient({
    sessionId: SESSION_ID,
    authFolder: AUTH_FOLDER,
    databasePath: "berry-teste.db",
    printQrInTerminal: false,
    logger: pino({ level: process.env.BERRY_LOG_LEVEL ?? "silent" }),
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

main().catch((error) => {
  console.error(c.err(`\n❌ ${error instanceof Error ? error.message : String(error)}`));
  process.exit(1);
});
