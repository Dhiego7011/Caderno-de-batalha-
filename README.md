# Caderno de Batalha — Servidor Multiplayer

Servidor dedicado do jogo **Caderno de Batalha**, criado por **Diego Freitas**
(feito com a Muse). Salas com código de 4 letras, até 8 pessoas
(celular e PC), bots no servidor completando as vagas (no local, o lobby
aguarda jogadores sem limite de tempo e nunca expira), dano/placar/timer
autoritativos no servidor. Protocolo completo em [PROTOCOLO.md](PROTOCOLO.md).
O servidor também repassa o **personagem/skin** de cada jogador
(campo `skin` no criar/entrar/estado; inválido vira `aluno`) e veste os
bots com desbloqueáveis variados — os amigos veem o personagem equipado.

## Rodar local na mesma rede Wi-Fi (PC ou celular)

Guia simples completo em [SERVIDOR-LOCAL.md](SERVIDOR-LOCAL.md) — PC Windows
(`iniciar-local.bat`), Linux/Mac (`./iniciar-local.sh`) e Android Termux.

Precisa do [Node.js](https://nodejs.org) instalado (versão 18 ou mais nova).

```bash
cd caderno-de-batalha-servidor
npm install   # só na primeira vez
npm start
```

O servidor escuta em `0.0.0.0:8080` (aceita conexões da mesma rede) e mostra
no terminal os endereços pra usar no jogo, ex.: `ws://192.168.0.10:8080`
(teste: `http://192.168.0.10:8080/health`). Outra porta: `PORT=9090 npm start`.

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

- `server.js` — o servidor inteiro (HTTP + WebSocket + bots + login Google).
- `package.json` — dependências: `ws` (multiplayer) e `pg` (banco do salvamento).
- `PROTOCOLO.md` — mensagens cliente ⇄ servidor.
- `test/teste-local.js` — teste automático com 2 clientes simulados.
- `test/teste-salvamento.js` — teste do salvamento por código.
- `test/teste-login-google.js` — teste do login Google (chaves locais).
- `test/teste-skin.js` — teste do personagem/skin repassado na sala.
- `test/teste-edge-cases.js` — casos limite/anti-crash (payloads malformados,
  sala cheia, rate limit, nome de bot, arma inválida).

Sem senhas nem segredos no código. A porta vem de `process.env.PORT`
(a hospedagem define sozinha; localmente é 8080).

## Salvamento na nuvem (código do jogador) — ativar

O servidor já sabe salvar o progresso do jogador com um código
(`ABCD-EFGH-JKLM-NPQR`), mas pra não apagar quando ele dorme/reinicia,
precisa de um banco de dados gratuito. Usamos o **Neon** (Postgres
grátis, sem expiração). O banco gratuito do próprio Render expira em
30 dias — não use ele.

1. **Crie a conta no Neon**
   - Entre em [neon.tech](https://neon.tech) e crie conta grátis
     (dá pra entrar com o GitHub).
   - Crie um projeto novo (ex.: `caderno-de-batalha`), região mais
     perto que houver. Plano Free mesmo.

2. **Copie a connection string**
   - Na página do projeto, em **Connection string** (ou *Connect*),
     copie o endereço que começa com `postgresql://...`.
   - **Não mande esse endereço em conversa nenhuma** — ele é a senha
     do banco. Ele vai direto no Render, no passo seguinte.

3. **Cole no Render como variável de ambiente**
   - Abra seu serviço `caderno-de-batalha` em [render.com](https://render.com).
   - Vá em **Environment** (menu lateral) → **Add Environment Variable**.
   - **Key:** `DATABASE_URL` — **Value:** cole a connection string do Neon.
   - Salve. O Render reinicia o servidor sozinho.

4. **Suba os arquivos novos no GitHub**
   - No repositório `Caderno de batalha`, envie os arquivos atualizados
     desta pasta (`server.js`, `package.json`, `package-lock.json`,
     `README.md`, `PROTOCOLO.md` e a pasta `test`), substituindo os antigos.
   - O Render percebe a mudança e publica sozinho (deploy automático).

5. **Confira se ligou**
   - Abra `https://caderno-de-batalha.onrender.com/health`.
   - Tem que aparecer `"salvamento":"postgres"`. Se aparecer
     `"memoria"`, a variável `DATABASE_URL` não chegou ou está errada —
     o jogo continua funcionando, mas o progresso apaga quando o
     servidor reinicia.

Teste local do salvamento (sem banco, na memória):

```bash
npm run test:salvamento
```

## Login com Google — ativar

O servidor já vem com o login Google ligado: o **Client ID público** do
projeto `caderno-de-batalha` no Google Cloud está embutido no código
(ele é público mesmo, aparece no botão de login de qualquer site).
**O segredo do cliente ("client secret") NÃO é usado neste fluxo —
não precisa pegar, colar nem mandar pra ninguém.** Se um dia trocar de
projeto no Google Cloud, dá pra sobrescrever com a variável de
ambiente `GOOGLE_CLIENT_ID` no Render.

Pra ativar em produção, é o mesmo caminho do salvamento:

1. **Suba os arquivos novos no GitHub**
   - No repositório `Caderno de batalha`, envie os arquivos atualizados
     desta pasta (`server.js`, `package.json`, `package-lock.json`,
     `README.md`, `PROTOCOLO.md` e a pasta `test`), substituindo os antigos.
   - O Render percebe a mudança e publica sozinho (deploy automático).

2. **Confira o banco (pra sessão e progresso durarem)**
   - O login funciona mesmo sem banco, mas as sessões e o progresso
     ficam só na memória e **apagam quando o servidor dorme/reinicia**
     (a pessoa precisa entrar de novo e o save da conta some).
   - Com a variável `DATABASE_URL` do Neon configurada (passo a passo
     na seção "Salvamento na nuvem" acima), sessão e progresso duram.
     É a mesma variável — não precisa de outra.

3. **Confira se ligou**
   - Abra `https://caderno-de-batalha.onrender.com/health` — tem que
     aparecer `"loginGoogle":true` (e `"salvamento":"postgres"`).
   - Abra `https://caderno-de-batalha.onrender.com/login` — aparece o
     botão "Entrar com Google". Entrando, mostra "toca em Abrir o jogo pra voltar" — o botão abre o APK já logado.

No Google Cloud, o cliente OAuth (tipo "Aplicativo da Web") já está
criado com as origens autorizadas `https://muse.ai` e
`https://caderno-de-batalha.onrender.com` — é isso que permite o botão
funcionar no link do jogo e na página `/login`. A URI de
redirecionamento cadastrada não é usada neste fluxo; pode deixar.

Teste local do login (sem rede, com chaves de mentira):

```bash
npm run test:login
```

## Novidades da versão 1.4.0 (QA da madrugada, 2026-12-28)

- Granada/flash não atravessa mais o fim da partida pra revanche.
- Anti speed-hack/teleporte/voo no `state` (dt com teto, folga proporcional).
- Tiro só com a arma equipada, dentro do cone de mira e do alcance da arma;
  `hit` só é verdade depois de validar.
- Trava de força-bruta no código da sala (10 erros = espera), limite de
  conexões por IP, heartbeat que derruba conexão morta e lobby ocioso
  expira em 30 min.
- Saves em memória têm teto de 32 MB somados (antes só contagem).
- Nome limpo (sem controle/quebra), `throw` inválido não consome granada,
  login Google rejeita `nbf` no futuro, troca de skin vale mesmo morto.
- Testes: `npm run test:ciclo1` cobre as regressões acima.

## Novidades da versão 1.5.0 (QA da madrugada ciclo 2, 2026-12-28)

- **Pistola online corrigida**: cliente V2.8–V3.0 manda `weapon:"pistola"`
  e o servidor só conhecia `"caneta"` — a pistola não causava dano.
  Agora `"pistola"` é alias aceito (canonicalizado pra `"caneta"`).
  **Publicar esta versão corrige a pistola em produção.**
- Anti-teleporte com balde de crédito e passo parcial: lag de rede e
  gancho não congelam mais o jogador pra sempre; speed-hack segue
  limitado a 14 u/s em média.
- Cone de mira mais folgado (flick honesto), alcance da pistola 90.
- `POST /carregar` com `{ "codigo": "..." }` (código fora da query);
  `GET /carregar?codigo=` segue pra cliente antigo. `/health` mostra
  `versao` e `carregarPost`. Salvar/carregar com `Cache-Control: no-store`.
- Força-bruta no código da sala também conta por IP (reconectar não zera).
- Testes: `npm run test:ciclo2`; teste do ciclo 1 sem bots (flaky morto).


## Servidor local automático

O servidor serve o próprio jogo em `GET /` (arquivo `jogo.html` junto do `server.js`): no mesmo Wi-Fi, o amigo abre `http://IP:8080` e o jogo detecta o servidor pelo endereço da página. Guia: `SERVIDOR-LOCAL.md`.
