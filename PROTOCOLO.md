# Protocolo do servidor — Caderno de Batalha

Comunicação por **WebSocket**, mensagens em **JSON** com campo `type`.
O servidor é autoritativo em: dano, vida/regeneração, eliminações, placar,
timer (10 min), meta (20 eliminações), mapa/rodízio, respawn (3s) e bots.
O movimento dos humanos é validado de forma leve (limites do mapa e
velocidade máxima, sem teleporte).

Endereço: `wss://SEU-SERVIDOR` (em teste local: `ws://192.168.0.10:8080 (LAN) ou ws://localhost:8080`).
Rota HTTP `GET /health` responde `{"ok":true,...}` para a hospedagem
conferir se o servidor está no ar.

## Cliente → Servidor

| type | campos | o que faz |
|---|---|---|
| `create` | `name`, `skin` | Cria sala, gera código de 4 letras. Quem cria é o host. |
| `join` | `code`, `name`, `skin`, `reconnectToken?` | Entra numa sala pelo código. Com `reconnectToken` do welcome anterior, retoma a vaga guardada (ver Reconexão). Se a partida já roda com bots, assume o lugar de um bot. |
| `reconnect`/`rejoin`/`resume` | `code`, `name`, `reconnectToken` | Volta pra vaga guardada após queda (mesmo id/placar). |
| `leave` | — | Sai de vez, sem guardar vaga. |
| `start` | — | Host inicia a partida. Bots completam até 8 jogadores. Sala: máx. 8 pessoas (local e online); lobby local nunca expira aguardando. |
| `state` | `x,y,z,yaw,pitch,crouch,weapon,skin` | Posição/rotação do jogador (enviar ~10–20x/s). |
| `shoot` | `weapon`, `targetId`, `zone` (`head`/`torso`/`limb`), `pellets` (escopeta) | Avisa o tiro e quem acertou. Servidor confere cadência e distância e aplica o dano oficial. Sem `targetId` = tiro no vazio (só efeito). |
| `throw` | `kind` (`grenade`/`flash`), `vx,vy,vz` | Arremessa granada ou bomba de luz. 2 de cada por vida. Servidor simula o voo e a explosão. |
| `ping` | `t` | Medir latência; servidor responde `pong` com o mesmo `t`. |

## Servidor → Cliente

| type | campos | quando |
|---|---|---|
| `welcome` | `id`, `code`, `reconnectToken`, `reconnectGraceSeconds`, `reconnected` | Ao criar/entrar/voltar: seu id, código e token privado de reconexão (guardar no aparelho). |
| `room` | `code`, `hostId`, `phase` (`lobby`/`playing`/`ended`), `map`, `players[]` | Lista da sala mudou. |
| `started` | `map`, `goal` (20), `seconds` (600), `players[]` | Partida começou (ou você entrou no meio). |
| `snapshot` | `seq`, `serverTime`, `timeLeft`, `players[]` | 20x/s durante a partida: posição, vida, placar de todos. Cliente descarta `seq` velho; ping = RTT do `ping`/`pong` (`t` ecoado + `serverTime`). |
| `shot` | `byId`, `weapon`, `hit`, `reflected?` | Alguém atirou (para som/efeito). `reflected:true` = alvo de katana rebateu. |
| `reflect` | `byId` (quem rebateu), `targetId` (atirador), `weapon`, `hit`, `damage`, `zone` | Katana rebateu a bala: `hit:true` = devolução acertou o atirador (vem `hit` em seguida com `reflected:true`). |
| `hit` | `targetId`, `byId`, `damage`, `zone`, `weapon`, `hp`, `reflected?` | Dano aplicado pelo servidor. `reflected:true` = dano da bala rebatida pela katana (crédito de quem rebateu). |
| `kill` | `killerId`, `victimId`, `weapon`, `headshot`, `scores[]` | Eliminação (kill feed + placar). |
| `respawn` | `id`, `x`, `z` | Jogador renasceu num canto longe dos adversários. |
| `thrown` | `kind`, `byId` | Granada/flash arremessada. |
| `explosion` | `kind`, `x,y,z`, `byId` | Explosão/clarão no ponto. |
| `blind` | `duration` (ms), `x`, `z` | Você foi cegado pela bomba de luz (cliente reduz se estiver de costas). |
| `playerDisconnected` | `id`, `name`, `graceSeconds`, `reconnectUntil` | Alguém caiu; vaga guardada por 2 min, host passa pro próximo humano conectado. |
| `playerReconnected` | `id`, `name` | Quem caiu voltou pra vaga (mesmo id/placar). |
| `playerLeft` | `id`, `name` | Saiu de vez (leave ou vaga vencida); bot completa se ligado, host migra. |
| `matchEnd` | `winnerId` (ou `tie`), `scores[]`, `nextMap`, `rematchIn` (5) | Fim: 20 eliminações ou tempo esgotado. Revanche automática em 5s no próximo mapa. |
| `pong` | `t`, `serverTime` | Resposta ao `ping`. |
| `error` | `message` | Erro em pt-BR (sala não encontrada, sala cheia, sem granadas etc.). |

## Objeto jogador (`players[]`)

```json
{
  "id": "p1", "name": "Diego", "bot": false, "color": "#2e86de",
  "skin": "ninja",
  "x": 0, "y": 0, "z": 0, "yaw": 0, "pitch": 0,
  "crouch": false, "weapon": "caneta",
  "hp": 100, "alive": true, "kills": 0, "deaths": 0,
  "grenades": 2, "flashes": 2,
  "connected": true, "disconnected": false, "reconnectUntil": 0
}
```

## Personagem / skin

O cliente manda o personagem equipado no campo **`skin`** ao criar
(`create`), entrar (`join`) e pode trocar no meio da partida mandando
`skin` no `state` (sem o campo, mantém o atual; `personagem` também é
aceito como apelido). O servidor valida contra os 11 ids do jogo —
`aluno`, `borracha`, `lapis`, `robo`, `ninja`, `pirata`, `astronauta`,
`mago`, `roboflash`, `atleta`, `gigante` — e qualquer valor inválido ou
ausente (cliente antigo) vira `aluno`. A skin de cada jogador vai em
`players[].skin` no `room`, no `started` e em todo `snapshot`, então os
amigos veem o personagem equipado. Bots do servidor vestem
desbloqueáveis variados, sem repetir na mesma sala. É só visual: não
muda dano, vida nem caixa de acerto.

## Regras aplicadas no servidor

- **Arma inicial:** no protocolo ela é `"caneta"`; `"pistola"` (cliente V2.8–V3.0) é alias aceito e canonicalizado.
- **Dano por zona:** caneta/pistola e sniper — cabeça 100 (fatal), tronco 50,
  braços/pernas 25. Metralhadora (20 tiros/s) — 20/10/5. Escopeta —
  34/20/10 por projétil (até 6), perdendo força com a distância.
- **Cadência máxima** por arma é conferida no servidor (tiro rápido demais
  é ignorado).
- **Regeneração:** 4s sem levar dano → +20 de vida por segundo, até 100.
- **Respawn:** 3s após morrer, num canto longe dos adversários, vida e
  bombas restauradas.
- **Granada:** dano em área (perto elimina, longe machuca pouco).
  **Flash:** cegueira de até ~3s conforme a distância.
- **Bots no servidor:** completam até 8, assumem o lugar de quem cair,
  buscam cobertura com vida baixa, agacham pra regenerar, avançam e atiram
  com precisão que cai com a distância. Ficam cegos com flash.
- **Host saiu:** o próximo humano vira host e a partida continua
  (vantagem do servidor sobre o modo direto entre aparelhos).
- **Mapas em rodízio:** Pátio da Escola → Quadra Coberta → Biblioteca →
  Telhado. A revanche de 5s já entra no mapa seguinte.

## Salvamento na nuvem (HTTP, código do jogador)

O jogo gera um código de jogador no formato `ABCD-EFGH-JKLM-NPQR`
(4 grupos de 4 letras/números) e guarda o progresso com ele. Quem tem
o código recupera o progresso em qualquer aparelho — tratar como senha.
CORS liberado (jogo no link e no APK). Limite: dados até 64 KB,
60 pedidos/minuto por IP.

| rota | corpo / parâmetros | resposta |
|---|---|---|
| `POST /salvar` | JSON `{ "codigo": "ABCD-EFGH-JKLM-NPQR", "dados": { ... } }` | `{ "ok": true, "salvamento": "postgres" \| "memoria" }` |
| `POST /carregar` | JSON `{ "codigo": "ABCD-EFGH-JKLM-NPQR" }` (preferido: código fora da query) | `{ "ok": true, "dados": { ... }, "atualizadoEm": "..." }` ou 404 se não houver save |
| `GET /carregar?codigo=ABCD-EFGH-JKLM-NPQR` | — (cliente antigo) | igual ao POST |
| `GET /health` | — | inclui `"salvamento"`, `"versao"` e `"carregarPost": true` |

Erros: 400 código malformado/JSON inválido, 404 sem save com esse
código, 413 dados acima de 64 KB, 429 pedidos demais.
O código é aceito com ou sem traços, maiúsculas ou minúsculas.
Persistência em Postgres via `DATABASE_URL` (tabela `salvamentos`:
`codigo`, `dados` JSONB, `atualizado_em`); sem a variável, salva na
memória do servidor (apaga ao reiniciar).

## Login com Google (HTTP)

O jogo mostra o botão oficial do Google (Google Identity Services) e
recebe um **idToken** (JWT assinado pelo Google). O cliente manda esse
token pro servidor, que confere a assinatura com as chaves públicas
oficiais do Google (JWKS em `https://www.googleapis.com/oauth2/v3/certs`,
com cache), o emissor (`accounts.google.com`), o destinatário (`aud` =
nosso Client ID público) e a validade (`exp`). **Nenhum segredo de
cliente é usado** — só o Client ID, que é público e já vai embutido no
servidor (a variável `GOOGLE_CLIENT_ID` pode sobrescrever).

Conferido o token, o servidor cria uma **sessão própria do jogo**:
token aleatório válido por **180 dias**, guardado no banco só como
hash SHA-256 (tabela `sessoes`; sem `DATABASE_URL`, na memória).
O progresso de quem está logado fica na chave `google:<sub>` da mesma
tabela `salvamentos` — o código do jogador continua valendo em paralelo.

| rota | corpo / cabeçalho | resposta |
|---|---|---|
| `POST /auth/google` | JSON `{ "idToken": "<JWT do Google>" }` | `{ "ok": true, "token": "cb_...", "nome": "...", "foto": "https://..." }` |
| `POST /auth/sair` | `Authorization: Bearer <token da sessão>` | `{ "ok": true }` (revoga a sessão; idempotente) |
| `GET /login` | — | Página simples pt-BR com o botão do Google; ao entrar mostra "toca em Abrir o jogo pra voltar", o botão "Abrir o jogo" aponta pro deep link (toque manual) e a página também tenta abrir sozinha `cadernodebatalha://login?token=...` (pro APK) |
| `POST /salvar` | `Authorization: Bearer <token>` + JSON `{ "dados": { ... } }` (sem código) | igual ao salvar com código |
| `GET /carregar` | `Authorization: Bearer <token>` (sem `?codigo=`) | igual ao carregar com código |
| `GET /health` | — | inclui `"loginGoogle": true` |

Regras:

- Se vier `Authorization`, ele manda: sessão inválida, expirada ou
  cabeçalho malformado responde **401** e **não** cai pro código do
  jogador. Rota desconhecida (ou método errado numa rota conhecida)
  responde **404**; a raiz `/` continua sendo a página "servidor no ar".
- idToken inválido (assinatura, emissor, `aud`, expirado) = **401**
  genérico; sem `idToken` = 400.
- Rate limit: 30 pedidos/minuto por IP nas rotas `/auth/*`
  (salvar/carregar seguem 60/min). CORS liberado, incluindo o
  cabeçalho `Authorization`.
- O jogo guarda o token da sessão no aparelho e manda no
  salvar/carregar. Se receber 401, apaga o token e pede login de novo.
- A URI de redirecionamento cadastrada no Google Cloud
  (`/auth/google/callback`) **não é usada** neste fluxo (é o fluxo de
  idToken, sem segredo); pode ficar cadastrada sem problema.

## Bots opcionais (só contra amigos)
- `create`/`start` aceitam `fillBots` (alias `completarBots`/`bots`): `false`/ausente (padrão) = só humanos, sem bots; só `true` explícito do host = bots completam até 8.
- Host pode trocar no lobby: `{type:"bots", fillBots:false}` (aliases `fillBots`/`config`); servidor responde `room` com `fillBots`.
- Sem bots, quem cai não é substituído por bot e a revanche continua só com humanos.


## Katana (corpo a corpo)
`weapon: "katana"` (alias `"catana"` aceito, canonizado pra `katana`) no `state`/`shoot`: alcance curto **2,8**, dano alto cabeça 100 / tronco 70 / membros 40, cadência mínima 450ms, cone de mira mais aberto. Longe = sem dano (shot hit:false).

**Rebater bala:** alvo com katana equipada **olhando pro atirador** (cone frontal de ~40° pra cada lado) nega o dano de bala (pistola/sniper/metralhadora/escopeta) e devolve o tiro com **precisão reduzida**: chance de acertar quem atirou de 75% (colado e alinhado) caindo com distância/desalinhamento até piso de 25%, zona sorteada de novo (cabeça 8% / tronco 52% / membros 40%, dano pela tabela da arma original), no máximo uma devolução a cada 300ms por defensor (a negação vale sempre). De costas/lado, sem katana, contra katana ou granada: dano normal. Servidor manda `shot` com `reflected:true`, depois `reflect` e, se a devolução acertar, `hit` com `reflected:true` no atirador (eliminação conta pra quem rebateu). Vale também contra tiro de bot.

## Escolha de mapa (multiplayer)
- 9 mapas, ids: `patio`, `sala`, `cantina`, `biblioteca`, `quadra`,
  `corredor`, `telhado`, `farmacia`, `relogio` (Pátio da Escola, Sala
  de Aula, Cantina, Biblioteca, Quadra Coberta, Corredor da Escola,
  Telhado, Farmácia — planta do almoxarifado, alias `almoxarifado`;
  Relógio — mapa grande da torre, alias `torre do relogio`).
  Limite de posição do servidor: -45..45 (mapas maiores).
- Host escolhe em `create`/`start` ou no lobby com
  `{type:"setMap", map:"cantina"}` (aliases `setMapa`/`map`/`mapa`/
  `arena`/`chooseMap`/`escolherMapa`; `config` também aceita mapa).
  Valor: id, nome (com ou sem acento/caixa) ou índice 0–8, nos campos
  `map`/`mapa`/`mapId`/`arena`/`arenaId`/`mapIdx`/`mapIndex`.
  Inválido não troca (setMap responde erro); convidado não troca;
  durante a partida não troca.
- Servidor ecoa `map` (nome), `mapId`, `mapIdx` e `mapChosen` em
  `welcome`, `room`, `started` e `snapshot`; `matchEnd` traz
  `nextMap`/`nextMapId`.
- Mapa escolhido pelo host: a revanche automática mantém o mesmo mapa.
  Sem escolha (padrão Pátio): revanche segue o rodízio dos 9 mapas.

## Reconexão (amigo cai no meio da partida)
- Todo `welcome` traz **`reconnectToken`** (alias `resumeToken`) privado
  do jogador + `reconnectGraceMs`/`reconnectGraceSeconds` (120s).
  Cliente guarda `{code, name, reconnectToken}` no aparelho. O token
  **nunca** vai em `players[]`/broadcast.
- Queda de conexão (sem `leave`): a **vaga fica guardada por 2 min** —
  mesmo `id`, nome, skin e **placar**; nenhum bot ocupa a vaga (conta
  nos 8). Enquanto fora: `players[].connected:false`,
  `disconnected:true`, `reconnectUntil` (epoch ms), `alive:false`,
  intocável (tiro/granada/bot ignoram). Servidor avisa
  `playerDisconnected {id,name,graceMs,graceSeconds,reconnectUntil}` +
  `room`. **Host cai: próximo humano conectado vira host na hora** e
  continua host mesmo quando o antigo volta.
- Voltar: `{type:"join"|"reconnect"|"rejoin"|"resume", code, name,
  reconnectToken}` (aliases do token: `resumeToken`/`token`/`reconnect`/
  `resume`). Resposta: `welcome {reconnected:true, mesmo id, token}`,
  `started` se a partida roda (ou acabou), broadcast
  `playerReconnected {id,name}` + `room`. Volta vivo num spawn seguro
  com o hp/placar de antes (se já estava morto, segue o respawn).
  Token errado/vaga vencida: `error` "Sua vaga expirou. Entre de novo
  pelo código." — aí entra como jogador novo pelo `join` normal.
  Reconectar com o socket velho ainda aberto substitui a conexão.
- Vaga vencida (2 min sem voltar): aí sim `playerLeft`, bot completa
  se `fillBots` ligado, host migra, sala sem humanos some.
- Saída pelo botão: cliente manda `{type:"leave"}` (aliases
  `quit`/`sair`) = sai na hora, **sem** guardar vaga.
- **Heartbeat tolerante com celular:** servidor pinga a cada 20s e só
  derruba sem nenhum sinal (pong ou mensagem) por **90s** — background/
  troca de rede não derruba à toa; derrubando, a vaga de 2 min vale.
- `/health` anuncia `reconexaoSegundos:120`. Vale igual no servidor
  dedicado (Node) e no anfitrião nativo do APK (Java).
