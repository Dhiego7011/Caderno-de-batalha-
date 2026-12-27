# Caderno de Batalha — Servidor Multiplayer

Servidor dedicado do jogo **Caderno de Batalha**, criado por **Diego Freitas**
(feito com a Muse). Salas com código de 4 letras, até 8 pessoas
(celular e PC), bots no servidor completando as vagas, dano/placar/timer
autoritativos no servidor. Protocolo completo em [PROTOCOLO.md](PROTOCOLO.md).

## Rodar no seu computador (teste local)

Precisa do [Node.js](https://nodejs.org) instalado (versão 18 ou mais nova).

```bash
cd caderno-de-batalha-servidor
npm install
npm start
```

O servidor sobe em `http://localhost:3000` (teste abrindo esse endereço no
navegador ou `http://localhost:3000/health`).

Para rodar o teste automático (2 clientes simulados criando sala, entrando,
jogando e atirando):

```bash
npm test
```

## Publicar de graça (Render) — passo a passo

O Render tem plano gratuito que serve bem pra começar. Você vai precisar de
uma conta gratuita lá e de uma conta no GitHub (também gratuita) pra guardar
o código. Nada disso custa dinheiro no plano free.

1. **Guarde o código no GitHub**
   - Crie conta em [github.com](https://github.com) se ainda não tiver.
   - Crie um repositório novo (ex.: `caderno-de-batalha-servidor`), pode ser público.
   - Envie os arquivos desta pasta pra ele (pelo site: *Add file → Upload files*,
     arraste `server.js`, `package.json`, `README.md`, `PROTOCOLO.md` e a pasta `test`).
     Não envie a pasta `node_modules` — ela é recriada na publicação.

2. **Crie o serviço no Render**
   - Crie conta em [render.com](https://render.com) (dá pra entrar com o GitHub).
   - Clique em **New + → Web Service**.
   - Conecte o repositório `caderno-de-batalha-servidor` que você criou.
   - Preencha:
     - **Name:** `caderno-de-batalha` (vira parte do endereço)
     - **Region:** a mais perto de você que houver
     - **Branch:** `main`
     - **Runtime:** Node
     - **Build Command:** `npm install`
     - **Start Command:** `npm start`
     - **Instance Type:** Free
   - Clique em **Create Web Service** e espere o deploy terminar
     (alguns minutos na primeira vez).

3. **Pegue o endereço do servidor**
   - O Render mostra uma URL tipo `https://caderno-de-batalha.onrender.com`.
   - Teste abrindo `https://caderno-de-batalha.onrender.com/health` —
     deve responder `{"ok":true,...}`.
   - O endereço que o jogo usa é o mesmo, trocando `https://` por `wss://`:
     **`wss://caderno-de-batalha.onrender.com`**

4. **Ligue o jogo no servidor**
   - Me mande esse endereço `wss://...` aqui na conversa que eu conecto o
     Caderno de Batalha nele: o multiplayer passa a rodar pelo seu servidor
     (sala não cai se o anfitrião sair, conexão melhor em rede móvel).
   - Depois é só sincronizar o link compartilhado do jogo pros amigos
     pegarem a versão nova.

## Limitações do plano gratuito (Render)

- **O servidor dorme** depois de ~15 minutos sem ninguém usando. A primeira
  pessoa a entrar depois disso espera uns 30–60 segundos ele "acordar"
  (cold start). Depois disso fica rápido.
- Tem limite mensal de horas gratuitas — pra jogar com amigos, sobra.
- Se um dia o jogo crescer e o plano free apertar, dá pra migrar o mesmo
  código pra um plano pago barato ou outra hospedagem sem mudar nada no jogo,
  só o endereço.

## Arquivos

- `server.js` — o servidor inteiro (HTTP + WebSocket + bots).
- `package.json` — dependência única: `ws`.
- `PROTOCOLO.md` — mensagens cliente ⇄ servidor.
- `test/teste-local.js` — teste automático com 2 clientes simulados.

Sem senhas nem segredos no código. A porta vem de `process.env.PORT`
(a hospedagem define sozinha; localmente é 3000).
