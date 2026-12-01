<p align="center">
  <img src=".github/assets/banner.png" alt="BerryProtocol" />
</p>

<h1 align="center">BerryProtocol</h1>

<p align="center">
  SDK nativa de mensagens interativas do WhatsApp para TypeScript.
</p>

<p align="center">
  Crie experiências modernas no WhatsApp com listas nativas, botões,
  carrosséis, fluxos OTP, eventos em tempo real e automação multi-sessão.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/berryprotocol">
    <img alt="versão npm" src="https://img.shields.io/npm/v/berryprotocol?color=7C3AED" />
  </a>

  <a href="https://www.npmjs.com/package/berryprotocol">
    <img alt="downloads npm" src="https://img.shields.io/npm/dm/berryprotocol?color=A855F7" />
  </a>

  <a href="https://github.com/BerrySDK/BerryProtocol">
    <img alt="repositório github" src="https://img.shields.io/badge/github-BerrySDK%2FBerryProtocol-18181B?logo=github&logoColor=white" />
  </a>

  <img alt="versão node" src="https://img.shields.io/badge/node-%3E%3D20.0.0-22C55E" />

  <img alt="typescript" src="https://img.shields.io/badge/language-TypeScript-3178C6" />

  <img alt="foco" src="https://img.shields.io/badge/focus-interactive%20messaging%20%2B%20automation-9333EA" />
</p>

---

# Por que BerryProtocol

BerryProtocol é uma SDK moderna focada em desenvolvedores, criada para construir experiências avançadas no WhatsApp usando TypeScript.

Ao invés de focar apenas nos detalhes internos do protocolo, o BerryProtocol prioriza:

- mensagens interativas
- comunicação em tempo real
- escalabilidade multi-sessão
- experiência do desenvolvedor
- fluxos de automação
- integração simples via npm

O projeto faz parte do ecossistema BerrySDK e impulsiona fluxos modernos de automação no WhatsApp com uma API simples e escalável.

---

# Funcionalidades

## Mensagens Interativas Nativas

BerryProtocol possui suporte nativo para:

- Listas
- Botões de Resposta
- Botões CTA
- Botões de Copiar
- Mensagens OTP
- Carrosséis
- Enquetes
- Reações
- Presence
- Mídia Rica
- Eventos em Tempo Real

---

## Arquitetura Multi-Sessão

Projetado para aplicações escaláveis.

- Múltiplas sessões do WhatsApp
- Estados de autenticação independentes
- Autenticação via QR Code
- Fluxos de código de pareamento
- Recuperação de sessão
- Reconexão automática

Perfeito para:

- plataformas SaaS
- sistemas de automação
- ferramentas de suporte
- plataformas de chatbot
- integrações com WhatsApp
- serviços de API

---

## Experiência do Desenvolvedor

BerryProtocol foi desenvolvido para ser simples, moderno e pronto para produção.

## Destaques

- API TypeScript-first
- Pacote ESM-first
- exports públicos organizados
- módulos agrupados da SDK
- eventos fortemente tipados
- integração leve
- distribuição via npm

---

# Instalação

```bash
npm install berryprotocol
````

---

# Início Rápido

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

# Conexão e Confiabilidade

O BerryProtocol reconecta sozinho e guarda o necessário para responder aos pedidos de
reenvio do WhatsApp (assim mensagens interativas não ficam presas em "Aguardando mensagem").

```ts
const client = new BerryProtocol({
  sessionId: "default",
  reconnectDelayMs: 3000, // primeira tentativa; cresce exponencialmente com jitter
  reconnectMaxDelayMs: 60000, // limite de uma única espera
  reconnectMaxAttempts: 10, // depois disso emite "connection.failed"
  syncFullHistory: false, // true para pedir todo o histórico ao conectar
  clearAuthOnLogout: true, // apaga credenciais inválidas quando o WhatsApp desloga a sessão
  persistOutgoingMessages: true, // guarda mensagens enviadas no SQLite para reenvios
  outgoingMessageRetentionMs: 7 * 24 * 60 * 60 * 1000,
});

client.on("connection.close", ({ reason, statusCode, willReconnect }) => {
  console.log("closed", reason, statusCode, willReconnect ? "(reconectando)" : "");
});

client.on("connection.failed", ({ attempts, reason }) => {
  console.error(`desistiu após ${attempts} tentativas: ${reason}`);
});
```

---

# Exemplos de Mensagens Interativas

## Botões de Resposta

```ts
await client.sendButtons(chatId, {
  text: "Escolha uma opção",
  buttons: [
    {
      id: "buy",
      title: "Comprar agora",
    },
    {
      id: "support",
      title: "Suporte",
    },
  ],
});
```

---

## Listas

```ts
await client.sendList(chatId, {
  title: "Menu",
  text: "Escolha uma pizza",
  buttonText: "Abrir",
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

## Botões de Copiar

```ts
await client.sendCopyButton(chatId, {
  text: "Seu código de verificação",
  code: "458921",
  buttonText: "Copiar código",
});

await client.sendUrlButton(chatId, {
  text: "Acompanhe seu pedido",
  buttonText: "Abrir",
  url: "https://example.com/orders/123",
});
```

> O WhatsApp só mostra botões de copiar quando o cabeçalho da mensagem tem imagem.
> O Berry coloca um banner neutro automaticamente; passe `header: { image: { path: "./logo.png" } }`
> ou a opção `copyButtonHeaderImage` do client para usar a sua.

---

## Mensagens em Carrossel

```ts
await client.sendCarousel(chatId, {
  text: "Produtos em destaque",
  cards: [
    {
      title: "Berry Burger",
      body: "Hambúrguer especial",
      footer: "BerryProtocol",
      image: { url: "https://example.com/burger.jpg" }, // todo card precisa de imagem ou vídeo
      buttons: [{ id: "buy_burger", title: "Comprar", kind: "quick_reply" }],
    },
  ],
});
```

---

# Enquetes

```ts
await client.sendPoll(chatId, {
  name: "Qual plano você quer?",
  options: ["Básico", "Pro", "Empresa"],
  selectableCount: 1, // 0 = múltipla escolha
});

client.on("poll.vote", ({ voter, selectedOptions }) => {
  console.log(voter, "voted", selectedOptions); // nomes das opções, já decifrados
});
```

---

# Eventos em Tempo Real

```ts
client.on("message.received", (message) => {
  // message.type: text | image | video | sticker | audio | document | poll | buttons | list | ...
  // message.selectedButtonId vem preenchido quando a pessoa toca num botão ou item de lista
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

# Suporte a Mídia

Imagens, vídeos, GIFs, figurinhas, áudios, mensagens de voz e documentos. A mídia
aceita `url`, `path`, `base64` ou `buffer`.

```ts
await client.sendImage(chatId, { path: "./image.png", caption: "BerryProtocol" });
await client.sendVideo(chatId, { url: "https://example.com/clip.mp4", caption: "Video" });
await client.sendVideo(chatId, { path: "./loop.mp4" }, { gifPlayback: true });
await client.sendSticker(chatId, { path: "./sticker.webp" }); // 512x512 WebP
await client.sendVoiceNote(chatId, { path: "./note.ogg" }); // OGG/Opus
await client.sendDocument(chatId, { base64: "JVBERi0...", fileName: "invoice.pdf" });
```

Números de telefone são aceitos em qualquer lugar que pede um chat (`"5511999999999"` ou
`"5511999999999@s.whatsapp.net"`). Use `client.checkNumber()` para descobrir o JID exato
que o WhatsApp usa, o que importa para números brasileiros com ou sem o 9 extra.

---

# Grupos, Chats e Perfil

```ts
const group = await client.groups.create("Support", ["5511999999999"]);
await client.groups.addParticipants(group.id, ["5511888888888"]);
await client.groups.promoteParticipants(group.id, ["5511888888888"]);
await client.groups.updateSetting(group.id, "announcement"); // só admins enviam
const link = await client.groups.inviteLink(group.id);
await client.groups.sendInvite(group.id, ["5511777777777"], "Entre no grupo!");

await client.chats.markRead(chatId);
await client.chats.archive(chatId);
await client.chats.block(chatId);
await client.chats.deleteMessage(chatId, messageId);
const photo = await client.chats.profilePictureUrl(chatId);

await client.profile.updateName("Berry Bot");
await client.profile.updateStatus("Online 24/7");

// Histórico local (SQLite), ignora acentos
const results = client.search.messages({ query: "pedido", chat: chatId });
```

---

# Proteção Contra Banimento

Todo envio passa por uma fila com limite por minuto, intervalo mínimo por conversa
e uma variação aleatória. Vem ligada por padrão e pode ser ajustada ou desligada:

```ts
const client = new BerryProtocol({
  sessionId: "default",
  rateLimit: {
    maxPerMinute: 40,
    minIntervalPerChatMs: 800,
    jitterMs: 300,
    typingSimulation: true, // mostra "digitando…" antes de mensagens de texto
  },
  rejectCalls: true, // recusa ligações automaticamente
  autoReadMessages: false, // marca como lida ao chegar
  alwaysOnline: false,
});
```

---

# Teste Interativo (Windows)

Envia todos os tipos de mensagem interativa para um número, para você conferir como aparecem:

```bat
testar-todas-interativas.cmd 11999999999
```

Escaneie o QR code com o WhatsApp que vai **enviar** e toque nos botões no celular
que **recebe**: as respostas e os votos aparecem no terminal. Opções: `--novo`
(QR novo), `--qr-grande` (QR maior), `--pareamento=<número>` (código de 8 dígitos no
lugar do QR).

---

# Ecossistema

BerryProtocol faz parte do ecossistema BerrySDK.

## Pacotes

* `berryprotocol`
* `berryotp`
* `berryapi`

## Ferramentas Futuras

* BerryStudio
* construtor visual de mensagens
* editor de fluxos em tempo real
* inspetor de webhooks
* designer de automações

---

# Estrutura do Repositório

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

# Requisitos

* Node.js >= 20
* npm

---

# Scripts Úteis

```bash
npm run build   # compila todos os pacotes
npm test        # testes
npm run lint    # ESLint
npm run check   # lint + build + test
npm run clean   # apaga os arquivos compilados
```

---

# Versionamento

BerryProtocol utiliza versionamento semântico manual.

Fluxo recomendado para releases:

```bash
npm version patch
git push origin main --follow-tags
```

---

# Contribuindo

Antes de abrir um PR:

* execute `npm install`
* execute `npm run build`
* mantenha as typings estáveis
* evite quebrar exports públicos
* mantenha a documentação atualizada
* valide os fluxos de mensagens interativas

---

# Roadmap

* Native Flow Messages
* Formulários do WhatsApp
* Advanced Carousel Builder
* Melhor pipeline de mídia
* Helpers de IA embarcados
* Integração com BerryStudio
* Editor visual de fluxos
* Ferramentas de replay de webhook
* Dashboard de sessões

---

# Suporte

Se o BerryProtocol ajuda o seu projeto:

* dê uma estrela no repositório
* contribua com exemplos
* abra issues
* compartilhe integrações
* ajude a melhorar a documentação

---

# Aviso Legal

BerryProtocol é um projeto independente de engenharia voltado para interoperabilidade e automação.

Não possui afiliação nem é endossado pelo WhatsApp.

```
