// Servidor multiplayer dedicado do Caderno de Batalha
// Criado por Diego Freitas — feito com a Muse.
//
// Servidor autoritativo de dano, vida, placar, timer, mapa e respawn.
// Movimento dos jogadores humanos é validado de forma leve (limites do
// mapa e velocidade máxima); os bots rodam aqui no servidor.
//
// Rode com: npm install && npm start
// Porta: process.env.PORT (a hospedagem define) ou 8080 localmente (LAN).
// Host: process.env.HOST ou 0.0.0.0 (aceita conexões da mesma rede Wi-Fi).

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const SERVER_VERSION = '1.64.0'; // V14.2 votacao do proximo mapa (10s) + fonte unica + resolucao
// Máximo de 8 jogadores por sala, local e online. O "sem limite" do
// local é o TEMPO de espera: no modo LOCAL (mesma rede Wi-Fi) o lobby
// NUNCA expira — fica aguardando jogadores até o host começar ou sair.
// No ONLINE (Render) o lobby esquecido expira em 30 min (anti-DoS).
// Detecção: CADERNO_LOCAL=1 força local, =0 força online; sem a
// variável, ambiente do Render ou DATABASE_URL = online, senão local.
const LOCAL_MODE = process.env.CADERNO_LOCAL === '1' ? true
  : process.env.CADERNO_LOCAL === '0' ? false
  : !(process.env.RENDER || process.env.RENDER_SERVICE_ID ||
      process.env.RENDER_EXTERNAL_URL || process.env.DATABASE_URL);
const JOGO_HTML = path.join(__dirname, 'jogo.html'); // jogo servido em GET / (amigo abre http://IP:8080)

// ---------- Constantes do jogo (iguais ao jogo atual) ----------
const MAX_PLAYERS = 8;         // teto de humanos/sala (local e online)
const BOT_FILL_TARGET = 8;     // bots completam até 8 se há poucos
// Expiração do lobby esquecido: só online. Local aguarda sem limite
// de tempo. LOBBY_EXPIRA_MS existe pra teste encurtar o prazo online.
const LOBBY_EXPIRA_MS = Math.max(1, +process.env.LOBBY_EXPIRA_MS || 30 * 60 * 1000);
const GOAL_KILLS = 20;         // padrao; host escolhe killTarget
const MATCH_SECONDS = 10 * 60; // padrao; host escolhe minutes
const MINUTES_OPTS = [3, 5, 10, 12];
const KILL_OPTS = [5, 10, 15, 20, 30];
const REMATCH_SECONDS = 5;
const MAP_VOTE_MS = Math.max(1, +process.env.MAP_VOTE_MS || 10000); // V14.2 votacao (env encurta p/ teste)
const RESPAWN_SECONDS = 3;
const REGEN_DELAY_MS = 650;    // V9.6: logo ao parar (igual ao cliente)
const REGEN_MAX_SPEED = 0.6;   // V8.0: acima disso (correndo/andando) não regenera
const REGEN_STILL_MS = 300;    // precisa estar parado há 300ms (bot anda a cada 200ms)
const REGEN_PER_SECOND = 16;   // V9.6: gradual, 16 pontos por segundo
const GRENADE_RADIUS = 5.2;    // V9.6: igual ao cliente
const GRENADE_DMG_MAX = 50;    // V9.6: metade da vida, no maximo
const C4_RADIUS = 6.5, C4_DMG_MAX = 85; // V10.6 igual cliente
// V14.1: 6 mapas (5A Cross removido; mesma ordem/ids das ARENAS do cliente).
const MAPS = ['Praça do Relógio', 'Piscina', 'Dust II — Lado A', 'Poseidon', 'Nuke FFA', 'AIM Map'];
const MAP_IDS = ['relogio', 'piscina', 'dust', 'poseidon', 'nuke', 'aim'];
const MAP_ALIASES = { relogio:0, 'praca do relogio':0, 'torre do relogio':0, piscina:1,
  dust:2, 'dust ii':2, 'dust ii lado a':2, 'dust ii - lado a':2, 'dust ii — lado a':2, 'dust a':2, 'lado a':2, dust2:2,
  poseidon:3, nuke:4, 'nuke ffa':4, aim:5, 'aim map':5, aim_map:5 };
const MAP_BOUND = 45;          // mapas maiores: -45..45 nos eixos x/z
const MAX_SPEED = 14;          // unidades/s (validação leve de movimento)
// Tetos anti-DoS simples: sem eles, um script abre centenas de salas
// com bots (cada uma gera snapshot 10x/s) e derruba o plano gratuito.
// O jogo real usa ~15 state/s + até 20 shoot/s por cliente, então
// 120 mensagens/s por conexão é folga de sobra. Ajustável por env.
const MAX_ROOMS = Math.max(1, +process.env.MAX_ROOMS || 100);
const MAX_WS_CONNECTIONS = Math.max(1, +process.env.MAX_WS_CONNECTIONS || 500);
const WS_MAX_MSGS_PER_SECOND = 120;
const WS_MAX_BUFFERED_BYTES = 1024 * 1024; // cliente lento demais: corta
// Reconexão (amigo cai no meio da partida): a vaga fica guardada por
// 2 min — mesmo id/placar ao voltar com código+nome+token do welcome.
// Heartbeat tolerante com celular: ping a cada 20s, só derruba sem
// NENHUM sinal (pong ou mensagem) por 90s (troca de rede/background).
// Env encurta os prazos só pra teste automatizado.
const RECONNECT_GRACE_MS = Math.max(1, +process.env.RECONNECT_GRACE_MS || 2 * 60 * 1000);
const HEARTBEAT_MS = Math.max(1, +process.env.HEARTBEAT_MS || 20000);
const HEARTBEAT_TIMEOUT_MS = Math.max(1, +process.env.HEARTBEAT_TIMEOUT_MS || 90000);

// Dano por zona: cabeça / tronco / membros. minInterval = cadência máxima.
const WEAPONS = {
  caneta:      { head: 100, torso: 34, limb: 17, minIntervalMs: 260, range: 26, fallStart: 10, fallEnd: 22, fallMin: 0.32 }, // V8.8 pistola de perto: alem de 26 nao chega, dano cai de 10 a 22 ate 32%
  sniper:      { head: 100, torso: 50, limb: 25, minIntervalMs: 1100, range: 95, magazine: 10 },
  metralhadora:{ head: 20,  torso: 10, limb: 5,  minIntervalMs: 45, range: 65 }, // 20 tiros/s
  escopeta:    { head: 34,  torso: 20, limb: 10, minIntervalMs: 800, pellets: 6, range: 45 },
  katana:      { head: 100, torso: 70, limb: 40, minIntervalMs: 450, range: 2.8 }, // corpo a corpo: perto e forte
  ak47:        { head: 54,  torso: 18, limb: 9,  minIntervalMs: 90, range: 70, magazine: 50 }, // V7.7 rajada forte 10/s
  p90:         { head: 36,  torso: 12, limb: 6,  minIntervalMs: 60, range: 65, magazine: 50 }, // V8.4 FN P90 5,7x28mm ~15/s
};

// V10.2 maletinhas: 4 fixas por mapa (cura +40, volta em 18s) e
// drop de adrenalina de quem morre (+40, some em 25s, max 8).
// Cliente manda {type:'pickup',kitId,kind,x,z} e ja aplicou local;
// servidor valida (posicao/vida/disponibilidade), cura oficial e
// devolve {type:'kit',action:'taken'} pros OUTROS (quem pegou ja
// aplicou: eco pra ele curaria dobrado).
const KIT_HEAL = 40, KIT_RESPAWN_MS = 18000, KIT_DROP_LIFE_MS = 25000;
const KIT_PICK_R = 2.6, KIT_MAX_DROPS = 8; // folga de latencia (cliente: 1,2)
const KIT_DROP_CHANCE = 0.15; // V10.3 drop raro (igual cliente)
// Mesmo sorteio deterministico do cliente (FNV-1a de id#mortes):
// todo cliente via servidor e o servidor chegam no mesmo 15%.
function kitDropRoll(victim) {
  const key = String(victim.id) + '#' + victim.deaths;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) { hash ^= key.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return ((hash >>> 0) % 1000) / 1000 < KIT_DROP_CHANCE;
}
const KIT_SPOTS = {
  relogio: [[-16,10],[16,-10],[-10,-16],[10,16]],
  piscina: [[-16,8],[16,-8],[0,21],[0,-21]],
  dust: [[0,12],[13,2],[-8,-4],[0,-14]],
  poseidon: [[0,20],[-14,14],[14,14],[0,-8]],
  nuke: [[0,18],[-14,8],[24,2],[0,-8]],
  aim: [[0,14],[0,-14],[-14,0],[14,0]],
};
function resetKits(room) {
  // V10.7 maletinha SO nas Ondas (modo local do cliente):
  // multiplayer/servidor nao nasce maletinha fixa.
  room.kits = new Map();
}
function ensureKits(room) { if (!room.kits) resetKits(room); return room.kits; }
function dropKit(room, victim) {
  return; // V10.7 sem drop de maletinha no multiplayer (so Ondas)
  if (!kitDropRoll(victim)) return; // V10.3 raro: 15% das mortes
  const kits = ensureKits(room);
  const drops = [...kits.values()].filter(k => k.kind === 'drop');
  if (drops.length >= KIT_MAX_DROPS) {
    kits.delete(drops[0].id);
    broadcast(room, { type: 'kit', action: 'expire', kitId: drops[0].id });
  }
  const id = 'drop-' + victim.id + '-' + victim.deaths;
  kits.set(id, { id, kind: 'drop', x: victim.x, z: victim.z, y: victim.y || 0,
    available: true, respawnAt: 0, expireAt: Date.now() + KIT_DROP_LIFE_MS });
}
function takeKit(room, player, kit, now, exceptPicker) {
  const healed = Math.min(KIT_HEAL, 100 - player.hp);
  if (healed <= 0) return false;
  player.hp = Math.min(100, player.hp + healed);
  if (kit.kind === 'fix') { kit.available = false; kit.respawnAt = now + KIT_RESPAWN_MS; }
  else room.kits.delete(kit.id);
  const msg = { type: 'kit', action: 'taken', kitId: kit.id, byId: player.id,
    healed: Math.round(healed * 10) / 10, adrenaline: kit.kind === 'drop' ? 1 : 0 };
  if (exceptPicker) {
    const data = JSON.stringify(msg);
    for (const p of [...room.players.values(), ...spectatorsOf(room).values()])
      if (p !== player) wsSend(p.ws, data);
  } else broadcast(room, msg);
  return true;
}

// Só arma da tabela oficial: WEAPONS['constructor']/'toString'/etc.
// são herdados do protótipo do objeto e passariam num teste simples
// de verdade — o dano viraria undefined, o hp da vítima NaN (null no
// snapshot) e ela nunca mais morreria. Nome fora da tabela = sem arma.
// Cliente V2.8-V3.0 chama a arma inicial de "pistola" (nome na tela),
// mas a tabela nasceu "caneta": sem o alias, a pistola online não
// causava dano nenhum (provado no QA do ciclo 2, inclusive em
// produção). Canonicaliza pra "caneta" em todo o servidor; cliente
// novo também já manda "caneta", e os dois lados aceitam os dois.
function canonicalWeapon(name) {
  return name === 'pistola' ? 'caneta' : name === 'catana' ? 'katana' : (name === 'ak-47' || name === 'ak') ? 'ak47' : (name === 'fn-p90' || name === 'fnp90' || name === 'fn p90') ? 'p90' : name;
}
function weaponDef(name) {
  const canonical = canonicalWeapon(name);
  return (typeof canonical === 'string' &&
    Object.prototype.hasOwnProperty.call(WEAPONS, canonical)) ? WEAPONS[canonical] : null;
}

// V8.8: queda de dano com a distancia (espelho do cliente):
// cheio ate fallStart, linear ate fallMin em fallEnd.
function weaponFalloff(w, dist) {
  if (!w || w.fallStart == null || !Number.isFinite(dist)) return 1;
  if (dist <= w.fallStart) return 1;
  if (dist >= w.fallEnd) return w.fallMin;
  return 1 - (1 - w.fallMin) * (dist - w.fallStart) / (w.fallEnd - w.fallStart);
}

// Katana rebate bala: alvo de katana equipada OLHANDO pro atirador
// (cone frontal) nega o dano e devolve o tiro com precisão reduzida:
// chance de acertar quem atirou cai com a distância e com o
// desalinhamento, e a zona é sorteada de novo (cabeça rara). De
// costas/lado, sem katana ou contra corpo a corpo/granada: dano normal.
const KATANA_REFLECT_CONE = 0.7; // ~40° pra cada lado da mira do alvo
const KATANA_REFLECT_RETURN_MS = 300; // entre devoluções (nega sempre)

const BOT_NAMES = ['Bia', 'Léo', 'Gabi', 'Rafa', 'Mila', 'Theo', 'Nina'];
const BOT_COLORS = ['#d64541', '#2e86de', '#27ae60', '#8e44ad', '#e67e22', '#16a085', '#c0392b'];

// Personagens (V2.1): ids iguais aos do cliente. O cliente manda o
// equipado no campo `skin` (create/join/state) e lê `skin` de cada
// jogador em room/started/snapshot. Inválido/ausente (cliente antigo)
// vira 'aluno'. Cosmético: não muda dano, vida nem caixa de acerto.
const SKINS = ['aluno', 'borracha', 'lapis', 'robo', 'ninja', 'pirata',
  'astronauta', 'mago', 'roboflash', 'atleta', 'gigante', 'alien',
  'miguel', 'yan', 'diego', 'rodrigo', 'joalysson', 'rose', 'robert']; // V10.6 Rose/Robert
const BOT_SKINS = SKINS.slice(1); // desbloqueáveis: sala mais viva

function sanitizeSkin(raw) {
  // Só texto: String() num array aninhado milhares de níveis estoura
  // a pilha (RangeError) — skin que não é texto é inválida = 'aluno'.
  const s = (typeof raw === 'string' ? raw : '').toLowerCase().trim();
  return SKINS.includes(s) ? s : 'aluno';
}

// Mascotes (V7.9): gato, cachorro e papagaio desbloqueáveis. O cliente
// manda `pet` (alias `mascote`) em create/join/reconnect/state e lê
// `pet`/`mascote` de cada jogador em room/started/snapshot pra desenhar
// o mascote do outro. Só visual: sem caixa de acerto, sem vantagem.
// Inválido/ausente/'' (nenhum) vira ''.
const PETS = ['gato', 'cachorro', 'papagaio'];
function sanitizePet(raw) {
  const s = (typeof raw === 'string' ? raw : '').toLowerCase().trim();
  return PETS.includes(s) ? s : '';
}
function petOf(msg) {
  if (!msg || typeof msg !== 'object') return undefined;
  if (typeof msg.pet === 'string') return msg.pet;
  if (typeof msg.mascote === 'string') return msg.mascote;
  return undefined;
}

// V8.1: sala publica aparece no discover; privada (padrao) so entra
// com codigo/link. Observador nao ocupa vaga, nao tem corpo/dano e
// nao conta no placar — fica fora de room.players, em room.spectators.
const MAX_SPECTATORS = 16;
function parseVisibility(msg, fallback) {
  const raw = msg && (msg.visibility !== undefined ? msg.visibility : msg.visibilidade);
  if (typeof raw !== 'string') return fallback || 'private';
  const v = raw.toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (v === 'public' || v === 'publica' || v === 'publico') return 'public';
  if (v === 'private' || v === 'privada' || v === 'privado') return 'private';
  return fallback || 'private';
}
function visibilityOf(room) { return room && room.visibility === 'public' ? 'public' : 'private'; }
function spectatorsOf(room) {
  if (!room.spectators) room.spectators = new Map();
  return room.spectators;
}
function publicSpectator(p) { return { id: p.id, name: p.name, spectator: true }; }
function spectatorFields(room) {
  return { visibility: visibilityOf(room),
    spectators: [...spectatorsOf(room).values()].map(publicSpectator) };
}
function publicRoomInfo(room) {
  const host = room.players.get(room.hostId);
  const humans = [...room.players.values()].filter(p => !p.bot).length;
  return { code: room.code, host: host ? host.name : 'Host', hostId: room.hostId,
    map: MAPS[room.mapIdx], mapId: MAP_IDS[room.mapIdx], mapIdx: room.mapIdx,
    players: humans, playerCount: humans, max: MAX_PLAYERS,
    spectators: spectatorsOf(room).size, phase: room.phase,
    inMatch: room.phase === 'playing', fillBots: room.fillBots === true,
    minutes: room.minutes ?? 10, killTarget: room.killTarget ?? GOAL_KILLS,
    visibility: visibilityOf(room) };
}

// Pontos de surgimento: cantos/bordas clássicos + grade espalhada pelo
// mapa, pra ninguém nascer
// em cima do outro. pickSpawn escolhe o ponto mais longe dos vivos.
const SPAWNS = [
  { x: -26, z: -26 }, { x: 26, z: -26 }, { x: -26, z: 26 }, { x: 26, z: 26 },
  { x: 0, z: -27 }, { x: 0, z: 27 }, { x: -27, z: 0 }, { x: 27, z: 0 },
];
for (const gx of [-21, -14, -7, 0, 7, 14, 21]) {
  for (const gz of [-21, -14, -7, 0, 7, 14, 21]) {
    if (gx === 0 && gz === 0) continue; // centro livre
    SPAWNS.push({ x: gx, z: gz, y: 0 });
  }
}
// V12.0 Nuke dois andares: mesmos 8 pontos do cliente
// [x,z,altura do piso], x/z na escala do servidor (30/22),
// y direto (principal 3,34 / CT-garagem 3,95 / B embaixo 0).
const NUKE_SPAWNS = [
  [-20.3,1.5,3.34],[23.0,-4.6,3.95],[-7.7,-11.5,3.34],
  [4.3,-0.5,3.34],[-5.8,8.6,3.34],[2.9,2.4,0],
  [22.6,1.4,3.95],[0,13.9,3.34],
].map(([x,z,y]) => ({ x: x*30/22, z: z*30/22, y }));

// Pontos de "cobertura" genéricos que os bots usam para se esconder.
// (Posições aproximadas de obstáculos; servem para os 4 mapas.)
const COVER_POINTS = [
  { x: -14, z: -10 }, { x: 14, z: -10 }, { x: -14, z: 10 }, { x: 14, z: 10 },
  { x: 0, z: -16 }, { x: 0, z: 16 }, { x: -20, z: 0 }, { x: 20, z: 0 },
  { x: -8, z: 0 }, { x: 8, z: 0 }, { x: 0, z: -6 }, { x: 0, z: 6 },
];

// ---------- Salvamento na nuvem (código do jogador) ----------
// O jogo gera um código tipo ABCD-EFGH-JKLM-NPQR (4 grupos de 4
// letras/números) e salva o progresso com ele. Quem tem o código
// recupera o progresso em qualquer aparelho — guarde como senha.
//
// Persistência: Postgres via variável DATABASE_URL (Neon gratuito).
// Sem DATABASE_URL (ou se o banco falhar), salva na memória do servidor:
// funciona pra testar, mas apaga quando o servidor reinicia/dorme.
// O /health mostra "salvamento":"postgres" ou "memoria".
const SAVE_MAX_BYTES = 64 * 1024; // dados do jogador: no máximo 64 KB
const memorySaves = new Map();    // código normalizado -> { dados, atualizadoEm }
const MEMORY_SAVES_MAX = 5000;    // teto do modo memória (anti-DoS)
const MEMORY_SAVES_MAX_BYTES = 32 * 1024 * 1024; // teto em BYTES somados
let memorySavesBytes = 0;         // soma aproximada dos dados guardados
let pgPool = null;
let saveMode = 'memoria';
// Promessa da inicialização do banco: salvar/carregar esperam ela
// terminar. Sem isso, um pedido que chega enquanto o CREATE TABLE
// ainda roda cai na memória e "some" quando o modo vira postgres.
let dbReady = Promise.resolve();

if (process.env.DATABASE_URL) {
  try {
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)
        ? false
        : { rejectUnauthorized: false }, // Neon exige SSL
      max: 3,
      connectionTimeoutMillis: 10000,
      query_timeout: 10000,
    });
    // Sem este ouvinte, um erro numa conexão ociosa do pool (ex.: o
    // Neon derruba a conexão) vira 'error' não tratado e DERRUBA o
    // processo inteiro. Com ele, só registra e o pool se recupera.
    pgPool.on('error', (err) => {
      console.error('Postgres: erro em conexão ociosa (pool segue).', err.message);
    });
    dbReady = pgPool.query(
      'CREATE TABLE IF NOT EXISTS salvamentos (' +
      ' codigo TEXT PRIMARY KEY,' +
      ' dados JSONB NOT NULL,' +
      ' atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now())'
    ).then(() => pgPool.query(
      // Sessões do login Google: guardamos só o HASH do token de sessão,
      // nunca o token em si. Se o banco vazar, ninguém entra com o hash.
      'CREATE TABLE IF NOT EXISTS sessoes (' +
      ' token_hash TEXT PRIMARY KEY,' +
      ' google_sub TEXT NOT NULL,' +
      ' nome TEXT,' +
      ' foto TEXT,' +
      ' criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),' +
      ' expira_em TIMESTAMPTZ NOT NULL)'
    )).then(() => {
      saveMode = 'postgres';
      console.log('Salvamento na nuvem: Postgres conectado.');
    }).catch((err) => {
      console.error('Salvamento: Postgres falhou, usando memória.', err.message);
      pgPool = null;
      saveMode = 'memoria';
    });
  } catch (err) {
    console.error('Salvamento: pacote pg indisponível, usando memória.', err.message);
    pgPool = null;
  }
}

// Aceita com ou sem traços, maiúsculas ou minúsculas.
// Formato válido: 16 letras/números (4 grupos de 4). Símbolos ou
// espaços no meio não são aceitos (só os traços do formato).
function normalizeSaveCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  if (/^[A-Z0-9]{16}$/.test(code)) return code;
  if (/^([A-Z0-9]{4}-){3}[A-Z0-9]{4}$/.test(code)) return code.replace(/-/g, '');
  return null;
}

async function saveProgress(code, dados) {
  await dbReady;
  if (pgPool && saveMode === 'postgres') {
    await pgPool.query(
      'INSERT INTO salvamentos (codigo, dados, atualizado_em) VALUES ($1, $2, now()) ' +
      'ON CONFLICT (codigo) DO UPDATE SET dados = EXCLUDED.dados, atualizado_em = now()',
      [code, JSON.stringify(dados)]
    );
  } else {
    const bytes = Buffer.byteLength(JSON.stringify(dados) || '');
    const anterior = memorySaves.get(code);
    if (anterior) memorySavesBytes -= anterior.bytes || 0;
    memorySaves.delete(code); // reinsere no fim (ordem de uso)
    memorySaves.set(code, { dados, atualizadoEm: new Date().toISOString(), bytes });
    memorySavesBytes += bytes;
    // Evicção do mais antigo até caber nos dois tetos (contagem e bytes):
    // sem o teto de bytes, 5.000 saves de 64 KB = ~320 MB e o plano
    // gratuito morre sem Postgres.
    while (memorySaves.size > MEMORY_SAVES_MAX ||
           (memorySavesBytes > MEMORY_SAVES_MAX_BYTES && memorySaves.size > 1)) {
      const oldestKey = memorySaves.keys().next().value;
      memorySavesBytes -= memorySaves.get(oldestKey).bytes || 0;
      memorySaves.delete(oldestKey);
    }
  }
}

async function loadProgress(code) {
  await dbReady;
  if (pgPool && saveMode === 'postgres') {
    const r = await pgPool.query(
      'SELECT dados, atualizado_em FROM salvamentos WHERE codigo = $1', [code]);
    if (!r.rows.length) return null;
    return { dados: r.rows[0].dados, atualizadoEm: r.rows[0].atualizado_em };
  }
  return memorySaves.get(code) || null;
}

// ---------- Login com Google ----------
// O jogo usa o Google Identity Services (botão "Entrar com Google") e
// manda pra cá o idToken (JWT assinado pelo Google). O servidor confere
// a assinatura de verdade com as chaves públicas oficiais do Google
// (JWKS), o emissor, o destinatário (nosso Client ID) e a validade.
// NENHUM segredo de cliente é usado neste fluxo — só o Client ID, que
// é público. Nunca peça nem cole o "client secret" em lugar nenhum.
//
// Depois de conferir, criamos uma sessão própria do jogo: token
// aleatório de 180 dias, guardado só como hash (Postgres ou memória).
// O progresso de quem loga fica na chave "google:<sub>" da mesma tabela
// de salvamentos. O código do jogador continua funcionando em paralelo.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID ||
  '1092003779898-vb63337gsi2v7uqiml0a3biqlehrtrb6.apps.googleusercontent.com';
// URL das chaves públicas do Google. A variável de ambiente só é aceita
// em modo de teste (GOOGLE_AUTH_TEST_MODE=1), pra testar com chaves
// locais; em produção vale sempre o endereço oficial.
const GOOGLE_JWKS_URL = (process.env.GOOGLE_AUTH_TEST_MODE === '1' &&
  process.env.GOOGLE_JWKS_URL) ||
  'https://www.googleapis.com/oauth2/v3/certs';
const SESSION_DAYS = 180;
const memorySessions = new Map(); // hash do token -> { sub, nome, foto, expiraEm }

let jwksCache = { keys: new Map(), expiresAt: 0, lastFetchAt: 0 };
let jwksFetchPromise = null;

async function fetchGoogleKeys() {
  if (jwksFetchPromise) return jwksFetchPromise;
  jwksFetchPromise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(GOOGLE_JWKS_URL, { signal: controller.signal });
      if (!resp.ok) throw new Error('JWKS respondeu ' + resp.status);
      const body = await resp.json();
      const keys = new Map();
      for (const jwk of (body.keys || [])) {
        if (jwk.kid && jwk.kty === 'RSA') {
          keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
        }
      }
      if (!keys.size) throw new Error('JWKS sem chaves RSA');
      // Respeita o Cache-Control do Google; sem ele, 1 hora.
      const cc = resp.headers.get('cache-control') || '';
      const m = /max-age=(\d+)/.exec(cc);
      const maxAgeMs = m ? Math.min(+m[1], 86400) * 1000 : 3600 * 1000;
      jwksCache = { keys, expiresAt: Date.now() + maxAgeMs, lastFetchAt: Date.now() };
      return keys;
    } finally {
      clearTimeout(timer);
      jwksFetchPromise = null;
    }
  })();
  return jwksFetchPromise;
}

async function googleKeyFor(kid) {
  if (jwksCache.keys.has(kid) && Date.now() < jwksCache.expiresAt) {
    return jwksCache.keys.get(kid);
  }
  // Chave desconhecida pode ser rotação de chaves do Google: busca de
  // novo, mas no máximo uma busca forçada a cada 30s (anti-abuso).
  const cacheFresh = Date.now() < jwksCache.expiresAt;
  if (!cacheFresh || Date.now() - jwksCache.lastFetchAt > 30000) {
    await fetchGoogleKeys();
  }
  return jwksCache.keys.get(kid) || null;
}

function base64UrlDecode(segment) {
  return Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

// Confere o idToken do Google. Retorna { sub, nome, foto } ou lança
// erro com a razão (pra log do servidor; pro cliente vai só 401 genérico).
async function verifyGoogleIdToken(idToken) {
  if (typeof idToken !== 'string' || idToken.length > 8192) {
    throw new Error('idToken ausente ou grande demais');
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('idToken não é um JWT');
  let header, payload;
  try {
    header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  } catch { throw new Error('idToken ilegível'); }

  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') {
    throw new Error('idToken ilegível');
  }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('alg/kid inesperado');
  const key = await googleKeyFor(header.kid);
  if (!key) throw new Error('chave do Google não encontrada (kid)');
  const signatureOk = crypto.verify(
    'RSA-SHA256',
    Buffer.from(parts[0] + '.' + parts[1]),
    key,
    base64UrlDecode(parts[2])
  );
  if (!signatureOk) throw new Error('assinatura inválida');

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.iss !== 'accounts.google.com' &&
      payload.iss !== 'https://accounts.google.com') {
    throw new Error('emissor não é o Google');
  }
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(GOOGLE_CLIENT_ID)) throw new Error('token não é pra este jogo (aud)');
  if (typeof payload.exp !== 'number' || payload.exp < nowSec - 60) {
    throw new Error('token expirado');
  }
  if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) {
    throw new Error('token com data no futuro');
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) {
    throw new Error('token ainda não vale (nbf)');
  }
  if (typeof payload.sub !== 'string' || !/^[^\s:]{1,128}$/.test(payload.sub)) {
    throw new Error('token sem sub válido');
  }
  return {
    sub: payload.sub,
    nome: typeof payload.name === 'string' ? payload.name.slice(0, 200) : null,
    foto: (typeof payload.picture === 'string' &&
      payload.picture.startsWith('https://'))
      ? payload.picture.slice(0, 500) : null,
  };
}

function sessionTokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function createSession(user) {
  await dbReady;
  const token = 'cb_' + crypto.randomBytes(32).toString('base64url');
  const hash = sessionTokenHash(token);
  const expiraEm = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  if (pgPool && saveMode === 'postgres') {
    try {
      await pgPool.query(
        'INSERT INTO sessoes (token_hash, google_sub, nome, foto, expira_em) ' +
        'VALUES ($1, $2, $3, $4, $5)',
        [hash, user.sub, user.nome, user.foto, expiraEm.toISOString()]);
      // Limpeza ocasional das sessões vencidas (sem travar o login).
      pgPool.query('DELETE FROM sessoes WHERE expira_em < now()').catch(() => {});
      return token;
    } catch (err) {
      console.error('Sessão: Postgres falhou, usando memória.', err.message);
    }
  }
  memorySessions.set(hash, { ...user, expiraEm: expiraEm.getTime() });
  while (memorySessions.size > 5000) {
    memorySessions.delete(memorySessions.keys().next().value);
  }
  return token;
}

// Retorna { sub, nome, foto } da sessão ou null (inválida/expirada).
async function findSession(token) {
  if (typeof token !== 'string' || !/^cb_[A-Za-z0-9_-]{20,200}$/.test(token)) {
    return null;
  }
  await dbReady;
  const hash = sessionTokenHash(token);
  const inMemory = memorySessions.get(hash);
  if (inMemory) {
    if (inMemory.expiraEm > Date.now()) return inMemory;
    memorySessions.delete(hash);
    return null;
  }
  if (pgPool && saveMode === 'postgres') {
    const r = await pgPool.query(
      'SELECT google_sub, nome, foto, expira_em FROM sessoes WHERE token_hash = $1',
      [hash]);
    if (!r.rows.length) return null;
    const row = r.rows[0];
    if (new Date(row.expira_em).getTime() <= Date.now()) {
      pgPool.query('DELETE FROM sessoes WHERE token_hash = $1', [hash]).catch(() => {});
      return null;
    }
    return { sub: row.google_sub, nome: row.nome, foto: row.foto };
  }
  return null;
}

async function revokeSession(token) {
  if (typeof token !== 'string') return;
  await dbReady;
  const hash = sessionTokenHash(token);
  memorySessions.delete(hash);
  if (pgPool && saveMode === 'postgres') {
    await pgPool.query('DELETE FROM sessoes WHERE token_hash = $1', [hash]);
  }
}

// Extrai o token de "Authorization: Bearer <token>", ou null.
function bearerToken(req) {
  const header = req.headers.authorization || '';
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m ? m[1] : null;
}

// Veio algum cabeçalho Authorization (mesmo malformado)? Se veio, ele
// manda: malformado = 401, sem cair pro código do jogador.
function hasAuthorization(req) {
  return !!(req.headers.authorization || '').trim();
}

// IP do cliente pra rate limit. No Render, o socket é o proxy da
// plataforma (igual pra todo mundo): limitar por ele vira limite
// GLOBAL — 60 salvamentos/min de todos os jogadores somados. O IP
// real vem nos cabeçalhos do proxy: CF-Connecting-IP (Cloudflare
// sobrescreve) ou o X-Forwarded-For, onde só as entradas da direita
// são confiáveis (a esquerda o cliente pode inventar; a cadeia no
// Render é [inventado?, visitante, cloudflare], então o visitante é
// o segundo da direita). Sem cabeçalho válido, usa o socket.
// É só rate limit (não autenticação): no pior caso, um abusador
// rotacionando cabeçalho escapa do limite, mas jogador honesto não
// fica bloqueado pelo uso dos outros.
function clientIp(req) {
  const cf = (req.headers['cf-connecting-ip'] || '').trim();
  if (net.isIP(cf)) return cf;
  const parts = (req.headers['x-forwarded-for'] || '')
    .split(',').map(s => s.trim()).filter(s => net.isIP(s));
  if (parts.length >= 2) return parts[parts.length - 2];
  return req.socket.remoteAddress || '?';
}

// Rate limit simples por IP (janela fixa de 1 minuto, só contador:
// guardar todos os timestamps deixava um flood crescer a lista e o
// custo de filtrar ela a cada pedido).
function makeRateLimiter(limitPerMinute) {
  const byIp = new Map(); // ip -> { count, resetAt }
  return (ip) => {
    const now = Date.now();
    let entry = byIp.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + 60000 };
      byIp.set(ip, entry);
      if (byIp.size > 5000) { // não crescer sem fim: fora os vencidos
        for (const [k, v] of byIp) if (now >= v.resetAt) byIp.delete(k);
        while (byIp.size > 5000) byIp.delete(byIp.keys().next().value);
      }
    }
    entry.count++;
    return entry.count > limitPerMinute;
  };
}
const saveRateLimited = makeRateLimiter(60); // salvar/carregar: 60/min
const authRateLimited = makeRateLimiter(30); // login/sair: 30/min

// Página GET /login: botão oficial do Google (Google Identity
// Services). Ao entrar, troca o idToken por uma sessão do jogo em
// POST /auth/google, mostra "toca em Abrir o jogo pra voltar" e aponta
// o botão "Abrir o jogo" pro deep link cadernodebatalha://login?token=...
// (clique manual é o caminho confiável no Android; a tentativa automática
// abaixo é só um atalho e pode ser bloqueada pelo navegador). O token vai
// só no link, nunca em log.
function loginPageHtml() {
  const clientIdJson = JSON.stringify(GOOGLE_CLIENT_ID);
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Entrar — Caderno de Batalha</title>
<style>
  body { font-family: system-ui, sans-serif; background: #fdf6e3; color: #1a2a6c;
         margin: 0; min-height: 100vh; display: flex; align-items: center;
         justify-content: center; padding: 24px; box-sizing: border-box; }
  main { background: #fffdf5; border: 2px solid #1a2a6c; border-radius: 12px;
         box-shadow: 6px 6px 0 #1a2a6c; padding: 28px 24px; max-width: 360px;
         width: 100%; text-align: center; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  p { margin: 8px 0 20px; color: #444; }
  #botao-google { display: flex; justify-content: center; min-height: 44px; }
  #status { margin-top: 18px; font-weight: 600; min-height: 24px; }
  #abrir-jogo { display: none; margin-top: 14px; background: #1a2a6c; color: #fff;
                text-decoration: none; padding: 12px 20px; border-radius: 8px;
                font-weight: 700; }
  small { display: block; margin-top: 20px; color: #777; }
</style>
<script src="https://accounts.google.com/gsi/client" async defer></script>
</head>
<body>
<main>
  <h1>Caderno de Batalha</h1>
  <p>Entre com sua conta Google pra guardar seu progresso na nuvem.</p>
  <div id="botao-google"></div>
  <div id="status"></div>
  <a id="abrir-jogo" href="#">Abrir o jogo</a>
  <small>Criado por Diego Freitas</small>
</main>
<script>
  var statusEl = document.getElementById('status');
  function aoReceberCredencial(resposta) {
    statusEl.textContent = 'Entrando...';
    fetch('/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: resposta.credential })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.erro || 'falhou');
      var nome = j.nome ? ', ' + j.nome.split(' ')[0] : '';
      statusEl.textContent = 'Pronto' + nome + '! Toca em Abrir o jogo pra voltar.';
      var link = 'cadernodebatalha://login?token=' + encodeURIComponent(j.token);
      var botao = document.getElementById('abrir-jogo');
      // Botão aponta pro deep link: o toque manual abre o APK já logado.
      botao.href = link;
      botao.style.display = 'inline-block';
      // Atalho: tenta abrir sozinho também (o navegador pode bloquear;
      // nesse caso o botão acima resolve).
      setTimeout(function () { window.location.href = link; }, 600);
    }).catch(function () {
      statusEl.textContent = 'Não deu pra entrar agora. Tente de novo.';
    });
  }
  window.addEventListener('load', function () {
    if (!window.google || !google.accounts) {
      statusEl.textContent = 'O botão do Google não carregou. Confira sua internet e recarregue.';
      return;
    }
    google.accounts.id.initialize({
      client_id: ${clientIdJson},
      callback: aoReceberCredencial
    });
    google.accounts.id.renderButton(
      document.getElementById('botao-google'),
      { theme: 'outline', size: 'large', text: 'signin_with', locale: 'pt-BR' }
    );
  });
</script>
</body>
</html>`;
}

// ---------- HTTP (health check, salvamento e página simples) ----------
const httpServer = http.createServer((req, res) => {
  // CORS liberado: o jogo roda no link compartilhado e no APK (file://).
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const json = (status, obj) => {
    if (res.writableEnded) return;
    let body;
    try {
      body = JSON.stringify(obj);
    } catch {
      // Ex.: progresso antigo salvo com aninhamento absurdo: responde
      // 500 em vez de derrubar o servidor com RangeError de pilha.
      status = 500;
      body = '{"ok":false,"erro":"Erro no servidor. Tente de novo."}';
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
  };
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return json(400, { ok: false, erro: 'Endereço inválido.' });
  }

  // Lê o corpo JSON com limite de tamanho. Chama cb(parsed) ou já
  // responde o erro (400 JSON inválido / 413 grande demais).
  // Junta os pedaços como Buffer: converter pedaço a pedaço corrompe
  // acento (UTF-8) que cai bem na fronteira entre dois pedaços.
  const readJson = (limitBytes, cb, tooBigMessage) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return; // descarta o resto, mas deixa terminar pra responder 413
      size += chunk.length;
      if (size > limitBytes) { tooBig = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return json(413, { ok: false, erro: tooBigMessage || 'Dados grandes demais.' });
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {
        return json(400, { ok: false, erro: 'JSON inválido.' });
      }
      // cb pode ser async: rejeição não tratada derrubaria o processo.
      Promise.resolve().then(() => cb(parsed)).catch((err) => {
        console.error('Erro ao processar pedido:', err.message);
        json(500, { ok: false, erro: 'Erro no servidor. Tente de novo.' });
      });
    });
    req.on('error', () => {
      if (!res.headersSent) json(400, { ok: false, erro: 'Erro ao ler o pedido.' });
    });
  };

  if (url.pathname === '/health') {
    return json(200, {
      ok: true, jogo: 'Caderno de Batalha', salas: rooms.size,
      salvamento: saveMode, loginGoogle: true,
      versao: SERVER_VERSION, carregarPost: true, jogoServido: fs.existsSync(JOGO_HTML),
      local: LOCAL_MODE, limiteJogadores: MAX_PLAYERS, lobbyExpira: !LOCAL_MODE,
      reconexaoSegundos: Math.round(RECONNECT_GRACE_MS / 1000),
    });
  }

  // POST /auth/google  { "idToken": "<JWT do Google>" }
  // Confere o token no Google (JWKS) e devolve uma sessão do jogo:
  // { ok, token, nome, foto } — o jogo guarda o token e usa como
  // "Authorization: Bearer <token>" no salvar/carregar.
  if (url.pathname === '/auth/google' && req.method === 'POST') {
    if (authRateLimited(clientIp(req))) {
      return json(429, { ok: false, erro: 'Muitos pedidos. Espere um minuto.' });
    }
    readJson(16 * 1024, async (parsed) => {
      if (!parsed || typeof parsed.idToken !== 'string' || !parsed.idToken) {
        return json(400, { ok: false, erro: 'Falta o idToken do Google.' });
      }
      let user;
      try {
        user = await verifyGoogleIdToken(parsed.idToken);
      } catch (err) {
        console.error('Login Google recusado:', err.message);
        return json(401, { ok: false, erro: 'Login Google inválido ou expirado. Tente de novo.' });
      }
      try {
        const token = await createSession(user);
        return json(200, { ok: true, token, nome: user.nome, foto: user.foto });
      } catch (err) {
        console.error('Erro ao criar sessão:', err.message);
        return json(500, { ok: false, erro: 'Erro no servidor ao entrar. Tente de novo.' });
      }
    });
    return;
  }

  // POST /auth/sair  (Authorization: Bearer <token da sessão>)
  // Revoga a sessão. Idempotente: token já inválido também responde ok.
  if (url.pathname === '/auth/sair' && req.method === 'POST') {
    if (authRateLimited(clientIp(req))) {
      return json(429, { ok: false, erro: 'Muitos pedidos. Espere um minuto.' });
    }
    const token = bearerToken(req);
    if (!token) return json(401, { ok: false, erro: 'Sessão não informada.' });
    revokeSession(token)
      .then(() => json(200, { ok: true }))
      .catch((err) => {
        console.error('Erro ao revogar sessão:', err.message);
        json(500, { ok: false, erro: 'Erro no servidor ao sair. Tente de novo.' });
      });
    return;
  }

  // GET /login — página simples com o botão do Google, pra entrar pelo
  // navegador (e, no futuro, voltar pro APK via deep link).
  if (url.pathname === '/login' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(loginPageHtml());
  }

  // POST /salvar
  //   com código:  { "codigo": "ABCD-EFGH-JKLM-NPQR", "dados": { ... } }
  //   com Google:  Authorization: Bearer <token da sessão> + { "dados": { ... } }
  // Se vier Bearer, ele manda: sessão inválida = 401 (não cai pro código).
  if (url.pathname === '/salvar' && req.method === 'POST') {
    res.setHeader('Cache-Control', 'no-store');
    if (saveRateLimited(clientIp(req))) {
      return json(429, { ok: false, erro: 'Muitos pedidos. Espere um minuto.' });
    }
    readJson(SAVE_MAX_BYTES + 4096, async (parsed) => {
      const dados = parsed && parsed.dados;
      if (!dados || typeof dados !== 'object' || Array.isArray(dados)) {
        return json(400, { ok: false, erro: 'Campo "dados" precisa ser um objeto.' });
      }
      let dadosBytes;
      try {
        dadosBytes = Buffer.byteLength(JSON.stringify(dados));
      } catch {
        // JSON aninhado milhares de níveis (cabe em 64 KB) estoura a
        // pilha do JSON.stringify com RangeError: sem este try, um
        // único POST derrubava o servidor inteiro.
        return json(400, { ok: false, erro: 'Dados inválidos (aninhamento exagerado).' });
      }
      if (dadosBytes > SAVE_MAX_BYTES) {
        return json(413, { ok: false, erro: 'Dados grandes demais (máx. 64 KB).' });
      }
      let key;
      const token = bearerToken(req);
      if (token) {
        let session;
        try { session = await findSession(token); } catch (err) {
          console.error('Erro ao conferir sessão:', err.message);
          return json(500, { ok: false, erro: 'Erro no servidor ao salvar. Tente de novo.' });
        }
        if (!session) {
          return json(401, { ok: false, erro: 'Sessão inválida ou expirada. Entre com o Google de novo.' });
        }
        key = 'google:' + session.sub;
      } else if (hasAuthorization(req)) {
        return json(401, { ok: false, erro: 'Sessão inválida ou expirada. Entre com o Google de novo.' });
      } else {
        key = normalizeSaveCode(parsed.codigo);
        if (!key) return json(400, { ok: false, erro: 'Código inválido. Use o formato ABCD-EFGH-JKLM-NPQR.' });
      }
      try {
        await saveProgress(key, dados);
        return json(200, { ok: true, salvamento: saveMode });
      } catch (err) {
        console.error('Erro ao salvar:', err.message);
        return json(500, { ok: false, erro: 'Erro no servidor ao salvar. Tente de novo.' });
      }
    }, 'Dados grandes demais (máx. 64 KB).');
    return;
  }

  // Carregar progresso: POST /carregar { "codigo": "..." } (código
  // fora da query, longe de log de proxy/histórico) ou Bearer.
  // GET /carregar?codigo=... segue aceito pra cliente antigo.
  const handleCarregar = async (codigoRaw) => {
    res.setHeader('Cache-Control', 'no-store');
    let key;
    const token = bearerToken(req);
    if (token) {
      let session;
      try { session = await findSession(token); } catch (err) {
        console.error('Erro ao conferir sessão:', err.message);
        return json(500, { ok: false, erro: 'Erro no servidor ao carregar. Tente de novo.' });
      }
      if (!session) {
        return json(401, { ok: false, erro: 'Sessão inválida ou expirada. Entre com o Google de novo.' });
      }
      key = 'google:' + session.sub;
    } else if (hasAuthorization(req)) {
      return json(401, { ok: false, erro: 'Sessão inválida ou expirada. Entre com o Google de novo.' });
    } else {
      key = normalizeSaveCode(codigoRaw || '');
      if (!key) return json(400, { ok: false, erro: 'Código inválido. Use o formato ABCD-EFGH-JKLM-NPQR.' });
    }
    try {
      const found = await loadProgress(key);
      if (!found) {
        return json(404, { ok: false, erro: token
          ? 'Nenhum progresso salvo nesta conta ainda.'
          : 'Nenhum progresso salvo com esse código.' });
      }
      return json(200, { ok: true, dados: found.dados, atualizadoEm: found.atualizadoEm });
    } catch (err) {
      console.error('Erro ao carregar:', err.message);
      return json(500, { ok: false, erro: 'Erro no servidor ao carregar. Tente de novo.' });
    }
  };
  if (url.pathname === '/carregar' && req.method === 'GET') {
    if (saveRateLimited(clientIp(req))) {
      return json(429, { ok: false, erro: 'Muitos pedidos. Espere um minuto.' });
    }
    handleCarregar(url.searchParams.get('codigo') || '');
    return;
  }
  if (url.pathname === '/carregar' && req.method === 'POST') {
    if (saveRateLimited(clientIp(req))) {
      return json(429, { ok: false, erro: 'Muitos pedidos. Espere um minuto.' });
    }
    readJson(4096, async (parsed) => {
      await handleCarregar(parsed && typeof parsed.codigo === 'string' ? parsed.codigo : '');
    });
    return;
  }

  // GET / (e /jogo.html) serve o próprio jogo: o amigo abre
  // http://IP:8080 no navegador e o jogo detecta este servidor
  // sozinho pelo endereço da página — sem digitar IP nenhum.
  if ((url.pathname === '/' || url.pathname === '/jogo.html' || url.pathname === '/index.html') && (req.method === 'GET' || req.method === 'HEAD')) {
    fs.stat(JOGO_HTML, (err, st) => {
      if (err) {
        const pagina = '<h1>Caderno de Batalha — servidor no ar!</h1><p>Criado por Diego Freitas.</p>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(pagina) });
        return res.end(req.method === 'HEAD' ? undefined : pagina);
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': st.size,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(JOGO_HTML).pipe(res);
    });
    return;
  }
  if (url.pathname === '/favicon.ico' && (req.method === 'GET' || req.method === 'HEAD')) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#fff8dc"/><text x="32" y="44" font-size="36" text-anchor="middle">✏️</text></svg>';
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Content-Length': Buffer.byteLength(svg), 'Cache-Control': 'public, max-age=86400' });
    return res.end(req.method === 'HEAD' ? undefined : svg);
  }
  return json(404, { ok: false, erro: 'Rota não encontrada.' });
});

// ---------- Estado ----------
const rooms = new Map(); // código -> sala
let nextId = 1;

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function newPlayer(ws, name, skin, pet) {
  return {
    id: 'p' + (nextId++),
    ws: ws || null,
    // Só texto/número: nome em array aninhado milhares de níveis
    // estourava a pilha no toString() e prendia a conexão no join.
    name: sanitizeName(name),
    bot: !ws, spectator: false,
    skin: sanitizeSkin(skin),
    pet: sanitizePet(pet),
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
    crouch: false, wj: 0, weapon: 'caneta',
    hp: 100, alive: true, kills: 0, deaths: 0, ready: false, // V9.5 PRONTO do lobby
    lastDamageAt: 0, lastShotAt: 0, respawnAt: 0, lastReflectAt: 0,
    moveCredit: 4, yCredit: 2, // baldes anti-teleporte (ciclo 2)
    grenades: 6, flashes: 2, c4: 4, c4Planted: null, roseSpeedUntil: 0,
    // estado dos bots
    coverTarget: null, nextThinkAt: 0, blindUntil: 0,
    color: BOT_COLORS[Math.floor(Math.random() * BOT_COLORS.length)],
    // Reconexão: token privado (só no welcome do dono, nunca no
    // players[]) + vaga guardada enquanto disconnectedAt > 0.
    reconnectToken: ws ? 'rc_' + crypto.randomBytes(24).toString('base64url') : null,
    connected: !!ws, disconnectedAt: 0, reconnectUntil: 0, wasAliveOnDrop: false,
  };
}

// Nome exibido pros outros: tira caracteres de controle/quebra de
// linha e surrogates soltos (quebram JSONB e o desenho no cliente),
// colapsa espaços e nunca deixa em branco.
function sanitizeName(name) {
  const raw = (typeof name === 'string' || typeof name === 'number')
    ? String(name) : '';
  const clean = raw
    .replace(/[\uD800-\uDFFF]/g, (c, i, str) => {
      const code = c.charCodeAt(0);
      const next = str.charCodeAt(i + 1);
      const prev = str.charCodeAt(i - 1);
      const pair = (code >= 0xD800 && code <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) ||
        (code >= 0xDC00 && code <= 0xDFFF && prev >= 0xD800 && prev <= 0xDBFF);
      return pair ? c : '';
    })
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
    .trim();
  return clean || 'Jogador';
}

function finiteRounded(value, digits) {
  return Number.isFinite(value) ? +value.toFixed(digits) : 0;
}

function publicPlayer(p) {
  return {
    id: p.id, name: p.name, bot: p.bot, color: p.color, skin: p.skin || 'aluno',
    pet: p.pet || '', mascote: p.pet || '',
    x: finiteRounded(p.x, 2), y: finiteRounded(p.y, 2), z: finiteRounded(p.z, 2),
    yaw: finiteRounded(p.yaw, 3), pitch: finiteRounded(p.pitch, 3),
    crouch: p.crouch, wj: p.wj || 0, weapon: p.weapon,
    hp: Number.isFinite(p.hp) ? Math.max(0, Math.round(p.hp)) : 0,
    alive: p.alive,
    kills: p.kills, deaths: p.deaths, ready: p.ready === true,
    grenades: p.grenades, flashes: p.flashes, c4: p.c4 ?? 4,
    c4Planted: p.c4Planted ? { id:p.c4Planted.id, x:finiteRounded(p.c4Planted.x,2), y:finiteRounded(p.c4Planted.y,2), z:finiteRounded(p.c4Planted.z,2), yaw:finiteRounded(p.c4Planted.yaw||0,3), nx:finiteRounded(p.c4Planted.nx??0,3), ny:finiteRounded(p.c4Planted.ny??1,3), nz:finiteRounded(p.c4Planted.nz??0,3) } : null,
    connected: p.bot || p.connected === true,
    // Campos só quando caiu (snapshot enxuto = menos bytes/ping).
    ...((!p.bot && p.connected !== true)
      ? { disconnected: true, reconnectUntil: p.reconnectUntil } : {}),
  };
}

function wsSend(ws, data) {
  if (!ws || ws.readyState !== 1) return;
  // Cliente que não lê (rede travada/script): a fila de saída não pode
  // crescer sem fim na memória do servidor. Corta só essa conexão.
  if (ws.bufferedAmount > WS_MAX_BUFFERED_BYTES) { ws.terminate(); return; }
  try { ws.send(data); } catch { /* socket fechando: ignora */ }
}

function send(p, msg) {
  wsSend(p.ws, JSON.stringify(msg));
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const p of [...room.players.values(), ...spectatorsOf(room).values()]) {
    // Snapshot velho na fila só atrasa: pula pro próximo (fresco).
    if (msg.type === 'snapshot' && p.ws && p.ws.bufferedAmount > 64 * 1024) continue;
    wsSend(p.ws, data);
  }
}

function parseFillBots(msg, fallback=false){ for(const k of ['fillBots','completarBots','bots']) if(typeof msg?.[k]==='boolean') return msg[k]; return fallback; }
// Escolha de mapa do host: aceita id ('cantina'), nome ('Cantina',
// 'Pátio da Escola', sem acento/caixa também) ou índice 0..6, nos
// campos map/mapa/mapId/arena/arenaId/mapIdx/mapIndex. Ausente = null
// (mantém o atual); presente mas inválido = -1 (não troca).
function parseMapIdx(msg){
  for(const k of ['map','mapa','mapId','arena','arenaId','mapIdx','mapIndex','indiceMapa']){
    const v = msg?.[k];
    if(v===undefined || v===null || v==='') continue;
    if(typeof v==='number') return (Number.isInteger(v) && v>=0 && v<MAPS.length) ? v : -1;
    if(typeof v==='string'){
      const norm = v.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
      if(norm in MAP_ALIASES) return MAP_ALIASES[norm];
      if(/^\d+$/.test(norm)){ const n=+norm; return n<MAPS.length ? n : -1; }
      return -1;
    }
    return -1;
  }
  return null;
}
function applyMapChoice(room, msg){
  const idx = parseMapIdx(msg);
  if(idx===null || idx<0) return false;
  room.mapIdx = idx; room.mapChosen = true;
  return true;
}
// V7.5: regras do host (minutes/killTarget). Ausente mantem;
// presente fora das opcoes = invalido (nao troca nada).
function parseRules(msg){
  const hasM = msg?.minutes!==undefined && msg?.minutes!==null;
  const hasK = msg?.killTarget!==undefined && msg?.killTarget!==null;
  if(!hasM && !hasK) return null;
  const minutes = hasM ? +msg.minutes : null;
  const killTarget = hasK ? +msg.killTarget : null;
  if(hasM && !MINUTES_OPTS.includes(minutes)) return -1;
  if(hasK && !KILL_OPTS.includes(killTarget)) return -1;
  return { minutes, killTarget };
}
function applyRules(room, msg){
  const r = parseRules(msg);
  if(r===null || r<0) return false;
  if(r.minutes!==null) room.minutes = r.minutes;
  if(r.killTarget!==null) room.killTarget = r.killTarget;
  return true;
}
function ruleFields(room){
  return { minutes: room.minutes ?? 10, killTarget: room.killTarget ?? GOAL_KILLS,
    goal: room.killTarget ?? GOAL_KILLS };
}
function mapFields(room){
  return { map: MAPS[room.mapIdx], mapa: MAPS[room.mapIdx],
    mapId: MAP_IDS[room.mapIdx], arena: MAP_IDS[room.mapIdx],
    mapIdx: room.mapIdx, mapChosen: room.mapChosen===true, ...ruleFields(room) };
}
function roomState(room) {
  return {
    type: 'room', code: room.code, hostId: room.hostId, fillBots: room.fillBots===true, completarBots: room.fillBots===true,
    phase: room.phase, ...mapFields(room), ...spectatorFields(room),
    players: [...room.players.values()].map(publicPlayer),
  };
}

// Welcome privado: leva o token de reconexão (guardar no aparelho) e
// o prazo da vaga. Nunca vai em broadcast/players[].
function welcomeMsg(room, player, reconnected) {
  return {
    type: 'welcome', id: player.id, code: room.code,
    hostId: room.hostId, phase: room.phase,
    skin: player.skin || 'aluno', pet: player.pet || '', mascote: player.pet || '',
    fillBots: room.fillBots===true, completarBots: room.fillBots===true,
    spectator: player.spectator === true,
    ...mapFields(room), ...spectatorFields(room),
    reconnectToken: player.reconnectToken,
    resumeToken: player.reconnectToken,
    reconnectGraceMs: RECONNECT_GRACE_MS,
    reconnectGraceSeconds: Math.round(RECONNECT_GRACE_MS / 1000),
    reconnected: reconnected === true,
  };
}
function startedMsg(room, now) {
  return {
    type: 'started', ...mapFields(room), ...spectatorFields(room),
    fillBots: room.fillBots===true, completarBots: room.fillBots===true,
    seconds: Math.max(0, Math.round((room.endsAt - now) / 1000)),
    players: [...room.players.values()].map(publicPlayer),
  };
}
function connectedHumans(room) {
  return [...room.players.values()].filter(p => !p.bot && p.connected === true);
}
// Host cai/sai: próximo humano CONECTADO vira host na hora (partida
// não espera a vaga). Sem ninguém conectado, host fica quem era até
// alguém voltar/entrar ou a vaga expirar.
function migrateHost(room) {
  const host = room.players.get(room.hostId);
  if (host && (host.bot || host.connected === true)) return;
  const next = connectedHumans(room)[0];
  if (next) room.hostId = next.id;
}
// Saída definitiva (vaga expirou ou 'leave' explícito): remove, bot
// completa se ligado, host migra, sala sem humanos (nem vaga) some.
function removePlayer(room, player, now) {
  if (player.spectator) {
    if (!spectatorsOf(room).delete(player.id)) return false;
    broadcast(room, roomState(room));
    return true;
  }
  clearC4(room, player);
  dropMapVote(room, player); // V14.2 quem sai perde o voto
  if (!room.players.delete(player.id)) return false;
  // V9.5 reentrada: saiu no meio (leave/vaga vencida) e volta pelo
  // codigo na MESMA partida — placar guardado pelo nome ate a revanche.
  if (!player.bot && (room.phase === 'playing' || room.phase === 'ended')) {
    if (!room.departed) room.departed = new Map();
    room.departed.set(player.name.toLowerCase(),
      { kills: player.kills, deaths: player.deaths });
  }
  const humans = [...room.players.values()].filter(p => !p.bot);
  if (humans.length === 0) {
    for (const sp of spectatorsOf(room).values())
      if (sp.ws) { try { sp.ws.close(1001, 'A sala fechou.'); } catch {} }
    rooms.delete(room.code); return true;
  }
  if (room.phase === 'playing' && room.fillBots===true) fillWithBots(room);
  migrateHost(room);
  broadcast(room, { type: 'playerLeft', id: player.id, name: player.name });
  broadcast(room, roomState(room));
  return true;
}
// Queda de conexão: NÃO remove. Guarda a vaga por RECONNECT_GRACE_MS
// (placar/id/nome intactos), sai de jogo (alive=false, ninguém acerta
// nem bot mira), host migra já e os outros são avisados.
function dropPlayer(room, player, now) {
  if (player.spectator) { removePlayer(room, player, now); return; }
  clearC4(room, player);
  dropMapVote(room, player); // V14.2 quem cai perde o voto
  player.connected = false;
  player.ready = false; // caiu no lobby: nao conta como pronto
  player.ws = null;
  player.wasAliveOnDrop = player.alive === true;
  player.alive = false;
  player.disconnectedAt = now;
  player.reconnectUntil = now + RECONNECT_GRACE_MS;
  migrateHost(room);
  broadcast(room, {
    type: 'playerDisconnected', id: player.id, name: player.name,
    graceMs: RECONNECT_GRACE_MS,
    graceSeconds: Math.round(RECONNECT_GRACE_MS / 1000),
    reconnectUntil: player.reconnectUntil,
  });
  broadcast(room, roomState(room));
}

function pickSpawn(room, player) {
  // Canto mais longe dos adversários vivos. No Nuke (dois
  // andares) só os 8 pontos do mapa, com a altura do piso.
  const pontos = room.mapIdx === 4 ? NUKE_SPAWNS : SPAWNS;
  let best = pontos[0], bestDist = -1;
  for (const s of pontos) {
    let minD = Infinity;
    for (const p of room.players.values()) {
      if (p === player || !p.alive || (!p.bot && p.connected !== true)) continue;
      minD = Math.min(minD, Math.hypot(p.x - s.x, p.z - s.z));
    }
    if (minD > bestDist) { bestDist = minD; best = s; }
  }
  return best;
}

function fillWithBots(room) {
  let i = 0;
  // Bots vestem desbloqueáveis variados, sem repetir na mesma sala
  // (nem repetir a skin de um humano, se der pra evitar).
  const skinsLivres = BOT_SKINS
    .filter(s => ![...room.players.values()].some(p => p.skin === s))
    .sort(() => Math.random() - 0.5);
  while (room.players.size < BOT_FILL_TARGET) {
    const used = new Set([...room.players.values()].map(p => p.name));
    // Nome de bot livre, com busca LIMITADA: se um humano entrar com
    // nome igual ao de bot (ex.: "Bia (bot)"), os 7 nomes podem acabar
    // antes de encher a sala — busca sem limite travaria o servidor
    // inteiro num loop infinito. Sem nome livre, usa "Bot N (bot)".
    let botName = null;
    for (let k = 0; k < BOT_NAMES.length; k++) {
      const candidate = BOT_NAMES[(i + k) % BOT_NAMES.length] + ' (bot)';
      if (!used.has(candidate)) { botName = candidate; i += k; break; }
    }
    if (!botName) {
      let n = 2;
      while (used.has('Bot ' + n + ' (bot)')) n++;
      botName = 'Bot ' + n + ' (bot)';
    }
    const bot = newPlayer(null, botName,
      skinsLivres.length ? skinsLivres.pop()
        : BOT_SKINS[Math.floor(Math.random() * BOT_SKINS.length)]);
    bot.weapon = ['caneta', 'metralhadora', 'escopeta', 'sniper'][Math.floor(Math.random() * 4)];
    // Alguns bots levam mascote (sala mais viva), ciclando os três.
    const botsNaSala = [...room.players.values()].filter(p => p.bot).length;
    bot.pet = botsNaSala % 2 === 1 ? PETS[Math.floor(botsNaSala / 2) % PETS.length] : '';
    room.players.set(bot.id, bot);
    i++;
  }
}

function startMatch(room) {
  room.mapVote = null; room.rematchAt = 0; // V14.2 votacao encerrada
  if(room.fillBots!==true){ for(const [id,p] of room.players) if(p.bot) room.players.delete(id); } else fillWithBots(room);
  // Granada da partida anterior NÃO atravessa pra revanche: sem isto,
  // o projétil congelava no fim e explodia no spawn da partida nova.
  room.projectiles.clear();
  resetKits(room); // V10.2 maletinhas frescas da partida
  room.phase = 'playing';
  if (room.departed) room.departed.clear();
  for (const p of room.players.values()) p.ready = false; // V9.5 pronto zera no start
  room.endsAt = Date.now() + (room.minutes ?? 10) * 60 * 1000;
  // Nasce espalhado: marca todos mortos e posiciona um a um no ponto
  // mais longe de quem já nasceu.
  for (const p of room.players.values()) p.alive = false;
  for (const p of room.players.values()) {
    const s = pickSpawn(room, p);
    p.x = s.x; p.z = s.z; p.y = s.y || 0;
    p.hp = 100; p.alive = p.bot || p.connected === true; p.kills = 0; p.deaths = 0;
    p.grenades = 6; p.flashes = 2; p.c4 = p.skin==='rose'?5:4; p.c4Planted=null; p.roseSpeedUntil=0; p.blindUntil = 0;
    p.lastStateAt = Date.now(); p.lastShotAt = 0; p.lastDamageAt = 0; p.lastReflectAt = 0;
    p.prevX = p.x; p.prevZ = p.z; p.lastMoveAt = 0;
  }
  broadcast(room, {
    type: 'started', ...mapFields(room), ...spectatorFields(room), fillBots: room.fillBots===true, completarBots: room.fillBots===true,
    seconds: (room.minutes ?? 10) * 60, players: [...room.players.values()].map(publicPlayer),
  });
  broadcast(room, roomState(room));
}

// V14.2 votacao do proximo mapa: servidor abre no matchEnd, ecoa
// votos ao vivo, segura a revanche 10s e comeca no vencedor.
function mapVoteMsg(room, now) {
  return { type: 'mapVote', voteId: room.mapVote.id,
    votes: { ...room.mapVote.votes },
    msLeft: Math.max(0, room.mapVote.endsAt - now),
    rotationMapId: MAP_IDS[room.mapVote.rotationIdx] };
}
function closeMapVote(room, now) {
  const vote = room.mapVote; room.mapVote = null;
  const counts = MAP_IDS.map(() => 0);
  for (const id of Object.keys(vote.votes)) {
    const idx = MAP_IDS.indexOf(vote.votes[id]);
    if (idx >= 0) counts[idx]++;
  }
  const max = Math.max(...counts);
  let winnerIdx = vote.rotationIdx; // sem voto: rotacao
  if (max > 0) {
    const tied = counts.map((c, i) => c === max ? i : -1).filter(i => i >= 0);
    winnerIdx = tied[Math.floor(Math.random() * tied.length)]; // empate sorteia
  }
  room.mapIdx = winnerIdx; room.mapChosen = true;
  broadcast(room, { type: 'mapVoteResult', voteId: vote.id,
    winnerMapId: MAP_IDS[winnerIdx], winnerMap: MAPS[winnerIdx],
    votes: { ...vote.votes }, ...mapFields(room) });
}
function dropMapVote(room, player) {
  if (room.mapVote && room.mapVote.votes[player.id] !== undefined) {
    delete room.mapVote.votes[player.id];
    broadcast(room, mapVoteMsg(room, Date.now()));
  }
}
function endMatch(room, winner) {
  room.phase = 'ended';
  for (const p of room.players.values()) p.ready = false; // V9.5 pronto zera no fim
  room.projectiles.clear(); // nada em voo sobrevive ao fim da partida
  for (const p of room.players.values()) p.c4Planted=null;
  if (room.kits) room.kits.clear();
  const scores = [...room.players.values()]
    .map(p => ({ id: p.id, name: p.name, kills: p.kills, deaths: p.deaths }))
    .sort((a, b) => b.kills - a.kills);
  const top = scores[0];
  const tied = scores.filter(s => s.kills === top.kills).length > 1;
  const now = Date.now();
  const rotationIdx = (room.mapIdx + 1) % MAPS.length; // sem voto: proximo da rotacao
  room.mapVote = { id: room.code + '-' + now.toString(36), votes: {},
    endsAt: now + MAP_VOTE_MS, rotationIdx };
  broadcast(room, {
    type: 'matchEnd',
    winnerId: winner ? winner.id : (tied ? null : top.id),
    tie: !winner && tied,
    scores, nextMap: MAPS[rotationIdx], nextMapId: MAP_IDS[rotationIdx],
    rotationMapId: MAP_IDS[rotationIdx],
    voteId: room.mapVote.id, voteMs: MAP_VOTE_MS, votes: {},
    ...mapFields(room), ...spectatorFields(room),
    rematchIn: Math.ceil(MAP_VOTE_MS / 1000),
  });
  room.rematchAt = room.mapVote.endsAt; // segura a revanche ate fechar a votacao
}

function applyDamage(room, attacker, victim, damage, weapon, zone, reflected, knock) {
  if (!victim.alive || room.phase !== 'playing') return;
  if (!victim.bot && victim.connected !== true) return; // vaga guardada: intocável
  if (!Number.isFinite(damage)) return; // dano NaN deixaria a vítima imortal
  victim.hp -= damage;
  victim.lastDamageAt = Date.now();
  if (weapon==='escopeta' && victim.skin==='rose' && victim.hp>0) victim.roseSpeedUntil=Date.now()+4000; // V10.6 +5% corrida
  broadcast(room, {
    type: 'hit', targetId: victim.id, byId: attacker ? attacker.id : null,
    damage, zone, weapon, hp: Math.max(0, Math.round(victim.hp)),
    ...(reflected ? { reflected: true } : {}),
    ...(knock ? { knock } : {}),
  });
  if (victim.hp <= 0) {
    victim.alive = false;
    if (victim.c4Planted) { victim.c4Planted=null; broadcast(room,{type:'c4Clear',ownerId:victim.id,byId:victim.id,id:victim.id}); }
    victim.deaths++;
    victim.respawnAt = Date.now() + RESPAWN_SECONDS * 1000;
    if (attacker && attacker !== victim) attacker.kills++;
    dropKit(room, victim); // V10.2 morto deixa adrenalina
    broadcast(room, {
      type: 'kill', killerId: attacker ? attacker.id : null, victimId: victim.id,
      weapon, headshot: zone === 'head',
      scores: [...room.players.values()].map(p => ({ id: p.id, kills: p.kills })),
    });
    if (attacker && attacker.kills >= (room.killTarget ?? GOAL_KILLS)) endMatch(room, attacker);
  }
}

// Alvo de katana de frente pro atirador? Devolve o desalinhamento
// (rad) ou null. Yaw humano: frente = (-sin,-cos), igual ao cone de
// mira do shoot. Yaw de bot nasce na convenção oposta (botThink),
// então o desejado do bot é o inverso.
function katanaFacingGap(attacker, victim) {
  if (!attacker || !victim || attacker === victim) return null;
  if (victim.weapon !== 'katana' || !victim.alive || !attacker.alive) return null;
  const desired = victim.bot
    ? Math.atan2(attacker.x - victim.x, attacker.z - victim.z)
    : Math.atan2(-(attacker.x - victim.x), -(attacker.z - victim.z));
  let gap = Math.abs(desired - victim.yaw) % (Math.PI * 2);
  if (gap > Math.PI) gap = Math.PI * 2 - gap;
  return gap <= KATANA_REFLECT_CONE ? gap : null;
}

// Tenta rebater um tiro de bala já validado. true = bala negada no
// alvo (com ou sem devolução acertando o atirador).
function tryKatanaReflect(room, attacker, victim, weaponName, zone, damage, dist) {
  if (weaponName === 'katana' || weaponName === 'granada') return false;
  const gap = katanaFacingGap(attacker, victim);
  if (gap === null) return false;
  const now = Date.now();
  let reflectedHit = false, reflectedZone = null, reflectedDamage = 0;
  if (now - (victim.lastReflectAt || 0) >= KATANA_REFLECT_RETURN_MS) {
    victim.lastReflectAt = now;
    // Precisão reduzida: 75% colado e alinhado, caindo com distância
    // e desalinhamento, piso de 25%.
    const chance = Math.max(0.25, Math.min(0.75,
      (0.75 - dist * 0.012) * (1 - (gap / KATANA_REFLECT_CONE) * 0.35)));
    if (Math.random() < chance) {
      reflectedHit = true;
      const roll = Math.random();
      reflectedZone = roll < 0.08 ? 'head' : roll < 0.6 ? 'torso' : 'limb';
      const w = WEAPONS[weaponName];
      reflectedDamage = Math.max(1, Math.round(damage * w[reflectedZone] / w[zone]));
    }
  }
  broadcast(room, {
    type: 'reflect', byId: victim.id, targetId: attacker.id,
    weapon: weaponName, hit: reflectedHit,
    damage: reflectedDamage, zone: reflectedZone,
  });
  if (reflectedHit) {
    applyDamage(room, victim, attacker, reflectedDamage, weaponName, reflectedZone, true);
  }
  return true;
}

// ---------- Bots (versão enxuta, com cobertura) ----------
function botThink(room, bot, now) {
  if (!bot.alive || now < bot.nextThinkAt) return;
  bot.nextThinkAt = now + 200; // pensa 5x por segundo
  const blind = now < bot.blindUntil;

  // Alvo visível mais próximo (sem parede no modelo simplificado do servidor:
  // distância máxima de visão + chance de errar conforme a distância).
  let target = null, targetDist = Infinity;
  for (const p of room.players.values()) {
    if (p === bot || !p.alive || (!p.bot && p.connected !== true)) continue;
    const d = Math.hypot(p.x - bot.x, p.z - bot.z);
    if (d < targetDist) { targetDist = d; target = p; }
  }
  if (!target) return;

  bot.yaw = Math.atan2(target.x - bot.x, target.z - bot.z);

  // Vida baixa ou levou dano recente: corre pra cobertura mais próxima
  // do lado oposto ao inimigo e agacha pra regenerar.
  const hurt = bot.hp < 45 || now - bot.lastDamageAt < 1500;
  if (hurt && !blind) {
    if (!bot.coverTarget || Math.hypot(bot.coverTarget.x - bot.x, bot.coverTarget.z - bot.z) < 1.2) {
      let best = null, bestScore = -Infinity;
      for (const c of COVER_POINTS) {
        const score = Math.hypot(c.x - target.x, c.z - target.z) - Math.hypot(c.x - bot.x, c.z - bot.z);
        if (score > bestScore) { bestScore = score; best = c; }
      }
      bot.coverTarget = best;
    }
    moveToward(bot, bot.coverTarget, 5.2, 0.2);
    bot.crouch = Math.hypot(bot.coverTarget.x - bot.x, bot.coverTarget.z - bot.z) < 1.6;
  } else {
    bot.crouch = false;
    bot.coverTarget = null;
    // Avança até uma distância boa de tiro, com leve zigue-zague.
    if (targetDist > 11) moveToward(bot, target, 4.6, 0.2);
    else if (targetDist < 5) moveToward(bot, { x: bot.x * 2 - target.x, z: bot.z * 2 - target.z }, 3.4, 0.2);
    else { bot.x += Math.sin(now / 700 + bot.id.length) * 0.12; bot.z += Math.cos(now / 900) * 0.12; }
  }

  // Atira se o alvo está ao alcance e o bot não está cego.
  const w = WEAPONS[bot.weapon];
  if (!blind && targetDist < 34 && now - bot.lastShotAt >= Math.max(w.minIntervalMs, 420)) {
    bot.lastShotAt = now;
    const accuracy = Math.max(0.12, 0.55 - targetDist / 70); // longe = erra mais
    if (targetDist <= w.range && Math.random() < accuracy) {
      // V10.2 agachado atras da caixa: cabeca baixa, bot nao acerta head
      const zone = (!target.crouch && Math.random() < 0.12) ? 'head' : (Math.random() < 0.65 ? 'torso' : 'limb');
      const pellets = bot.weapon === 'escopeta' ? 1 + Math.floor(Math.random() * 4) : 1;
      const botDamage = Math.max(1, Math.round(w[zone] * pellets * weaponFalloff(w, targetDist)));
      if (!tryKatanaReflect(room, bot, target, bot.weapon, zone, botDamage, targetDist)) {
        applyDamage(room, bot, target, botDamage, bot.weapon, zone);
      }
    } else {
      broadcast(room, { type: 'shot', byId: bot.id, weapon: bot.weapon, hit: false });
    }
  }
}

function moveToward(p, dest, speed, dt) {
  const dx = dest.x - p.x, dz = dest.z - p.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.05) return;
  const step = Math.min(d, speed * dt);
  p.x += (dx / d) * step;
  p.z += (dz / d) * step;
  p.x = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, p.x));
  p.z = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, p.z));
}

// ---------- Loop do servidor (20x por segundo: menos atraso) ----------
const TICK_MS = 50;
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    // Vaga de reconexão vencida: aí sim o jogador sai de vez.
    for (const p of [...room.players.values()]) {
      if (!p.bot && p.connected !== true && p.reconnectUntil &&
          now >= p.reconnectUntil) removePlayer(room, p, now);
    }
    if (!rooms.has(room.code)) continue;
    // Lobby esquecido ONLINE expira (30 min). No LOCAL nunca expira:
    // fica aguardando jogadores até o host começar ou sair.
    if (!LOCAL_MODE && room.phase === 'lobby' &&
        now - (room.createdAt || now) > LOBBY_EXPIRA_MS) {
      for (const p of room.players.values()) {
        if (p.ws) { try { p.ws.close(1001, 'Sala expirada por inatividade.'); } catch {} }
      }
      rooms.delete(room.code);
      continue;
    }
    if (room.phase === 'ended' && room.rematchAt && now >= room.rematchAt) {
      if (connectedHumans(room).length) {
        if (room.mapVote) closeMapVote(room, now); // V14.2 apura e avisa vencedor
        startMatch(room);
      } else if ([...room.players.values()].some(p => !p.bot)) {
        room.rematchAt = now + 1000; // só vaga guardada: espera voltar
        if (room.mapVote) room.mapVote.endsAt = room.rematchAt;
      } else { rooms.delete(room.code); continue; }
    }
    if (room.phase !== 'playing') continue;

    if (now >= room.endsAt) { endMatch(room, null); continue; }

    for (const p of room.players.values()) {
      if (!p.bot && p.connected !== true) continue; // caiu: congelado na vaga
      // V8.0: detecta movimento pela posição entre ticks (humano via
      // state, bot via botThink) — correndo/andando não regenera.
      if (p.prevX === undefined) { p.prevX = p.x; p.prevZ = p.z; p.lastMoveAt = 0; }
      if (Math.hypot(p.x - p.prevX, p.z - p.prevZ) > REGEN_MAX_SPEED * TICK_MS / 1000) {
        p.lastMoveAt = now;
      }
      p.prevX = p.x; p.prevZ = p.z;
      // Regeneração V9.6: 650ms sem dano E parado -> +16/s até 100.
      if (p.alive && p.hp < 100 && now - p.lastDamageAt > REGEN_DELAY_MS &&
          now - (p.lastMoveAt || 0) >= REGEN_STILL_MS) {
        p.hp = Math.min(100, p.hp + REGEN_PER_SECOND * TICK_MS / 1000);
      }
      // Respawn após 3s, num canto longe dos adversários.
      if (!p.alive && now >= p.respawnAt) {
        const s = pickSpawn(room, p);
        p.x = s.x; p.z = s.z; p.y = s.y || 0; p.hp = 100; p.alive = true;
        p.grenades = 6; p.flashes = 2; p.c4 = p.skin==='rose'?5:4; p.c4Planted=null; p.roseSpeedUntil=0; p.lastStateAt = now;
        p.prevX = p.x; p.prevZ = p.z; p.lastMoveAt = 0;
        broadcast(room, { type: 'respawn', id: p.id, x: p.x, y: p.y, z: p.z });
      }
      if (p.bot && p.knockUntil && now < p.knockUntil) {
        p.x = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, p.x + (p.knockVx || 0) * TICK_MS / 1000));
        p.z = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, p.z + (p.knockVz || 0) * TICK_MS / 1000));
        p.knockVx *= 0.82; p.knockVz *= 0.82;
      }
      if (p.bot) botThink(room, p, now);
    }

    // Granadas/flashes em voo.
    for (const g of [...room.projectiles]) {
      const dt = TICK_MS / 1000;
      g.vy -= 22 * dt;
      g.x += g.vx * dt; g.y += g.vy * dt; g.z += g.vz * dt;
      if (g.y <= 0 || now >= g.explodeAt) {
        room.projectiles.delete(g);
        explode(room, g, now);
      }
    }

    // V10.2 maletinhas: fixa volta, drop expira, bot ferido pega.
    for (const kit of [...ensureKits(room).values()]) {
      if (kit.kind === 'fix' && !kit.available && now >= kit.respawnAt) {
        kit.available = true;
        broadcast(room, { type: 'kit', action: 'respawn', kitId: kit.id });
      } else if (kit.kind === 'drop' && now >= kit.expireAt) {
        room.kits.delete(kit.id);
        broadcast(room, { type: 'kit', action: 'expire', kitId: kit.id });
      }
    }
    for (const p of room.players.values()) {
      if (!p.bot || !p.alive || p.hp >= 100) continue;
      for (const kit of [...room.kits.values()]) {
        if (kit.available && Math.hypot(p.x - kit.x, p.z - kit.z) <= 1.2 &&
            Math.abs((p.y || 0) - kit.y) <= 2.1) { takeKit(room, p, kit, now, false); break; }
      }
    }

    room.snapshotSeq = (room.snapshotSeq || 0) + 1;
    broadcast(room, {
      type: 'snapshot', seq: room.snapshotSeq, serverTime: now, ...mapFields(room), ...spectatorFields(room),
      timeLeft: Math.max(0, Math.round((room.endsAt - now) / 1000)),
      players: [...room.players.values()].map(publicPlayer),
    });
  }
}, TICK_MS);


function clearC4(room, player) {
  if (!player.c4Planted) return;
  player.c4Planted = null;
  broadcast(room, { type:'c4Clear', ownerId:player.id, byId:player.id, id:player.id });
}
// V10.8: valida ponto/normal da C4 grudada (espelho do host P2P).
// x/z vem na escala do servidor (cliente x30/22), y cru, normal
// unitaria. Invalido/ausente (cliente antigo) = chao no jogador.
function validC4Spot(me, msg) {
  const fallback = { x:me.x, y:me.y||0, z:me.z, yaw:me.yaw||0, nx:0, ny:1, nz:0 };
  const x=+msg.x, y=+msg.y, z=+msg.z, nx=+msg.nx, ny=+msg.ny, nz=+msg.nz;
  if (![x,y,z,nx,ny,nz].every(Number.isFinite)) return fallback;
  if (Math.abs(x)>MAP_BOUND || Math.abs(z)>MAP_BOUND || y<-0.6 || y>20) return fallback;
  if (y < (me.y||0)-3 || y > (me.y||0)+6) return fallback;
  const nLen=Math.hypot(nx,ny,nz);
  if (nLen<0.7 || nLen>1.4) return fallback;
  const ux=nx/nLen, uy=ny/nLen, uz=nz/nLen;
  // distancia na escala do cliente (x/z servidor -> cliente x22/30)
  const dx=(x-me.x)*22/30, dy=y-((me.y||0)+(me.crouch?0.8:1.7)), dz=(z-me.z)*22/30;
  const dist=Math.hypot(dx,dy,dz);
  if (dist>5.2) return fallback;
  if (dist>0.3 && (ux*-dx+uy*-dy+uz*-dz)/dist < -0.35) return fallback;
  const yaw=Number.isFinite(+msg.yaw) ? +msg.yaw : (me.yaw||0);
  return { x:+x.toFixed(2), y:+y.toFixed(2), z:+z.toFixed(2), yaw:+yaw.toFixed(3),
    nx:+ux.toFixed(3), ny:+uy.toFixed(3), nz:+uz.toFixed(3) };
}
function explodeC4(room, owner, charge, now) {
  const rose = owner.skin === 'rose';
  const radius = C4_RADIUS * (rose ? 1.2 : 1);
  const dmgMax = Math.round(C4_DMG_MAX * (rose ? 1.2 : 1));
  const cnx=charge.nx??0, cny=charge.ny??1, cnz=charge.nz??0;
  // explosao nasce 0,25 pra fora da superficie (x/z na escala servidor)
  const ex=charge.x+cnx*0.25*30/22, ey=charge.y+cny*0.25, ez=charge.z+cnz*0.25*30/22;
  broadcast(room, { type:'c4Explode', ownerId:owner.id, byId:owner.id, id:owner.id,
    chargeId:charge.id, c4Id:charge.id, x:charge.x, y:charge.y, z:charge.z,
    nx:cnx, ny:cny, nz:cnz, yaw:charge.yaw||0,
    ownerSkin:owner.skin, left:owner.c4, c4:owner.c4 });
  broadcast(room, { type:'explosion', kind:'c4', x:ex, y:ey, z:ez, nx:cnx, ny:cny, nz:cnz, byId:owner.id });
  for (const p of [...room.players.values()]) {
    if (!p.alive || (!p.bot && p.connected !== true)) continue;
    const dist3 = Math.hypot(p.x-ex, (p.y+0.6)-ey, p.z-ez);
    if (dist3 >= radius) continue;
    const damage = Math.max(1, Math.round(dmgMax * Math.pow(1-dist3/radius, 1.05)));
    let dx=p.x-ex, dz=p.z-ez, horiz=Math.hypot(dx,dz);
    if (horiz<0.05){dx=Math.random()*2-1;dz=Math.random()*2-1;horiz=Math.hypot(dx,dz)||1;}
    const k=Math.max(0,Math.min(1,1-dist3/radius)), push=2.5+9.5*k;
    const knock={x:Math.round(dx/horiz*push*100)/100,z:Math.round(dz/horiz*push*100)/100,
      up:Math.round(Math.max(0.6,Math.min(7.5,1.2+4.6*k+((p.y+1)-ey)*0.9))*100)/100};
    if (p.bot){p.knockVx=knock.x;p.knockVz=knock.z;p.knockUntil=now+480;}
    applyDamage(room, owner, p, damage, 'c4', 'torso', false, knock);
  }
}

function explode(room, g, now) {
  broadcast(room, { type: 'explosion', kind: g.kind, x: g.x, y: Math.max(0, g.y), z: g.z, byId: g.ownerId });
  const owner = room.players.get(g.ownerId);
  const robert = g.kind==='grenade' && owner && owner.skin==='robert';
  const gRadius = GRENADE_RADIUS*(robert?1.2:1), gDmg = Math.round(GRENADE_DMG_MAX*(robert?1.2:1));
  for (const p of room.players.values()) {
    if (!p.alive || (!p.bot && p.connected !== true)) continue;
    const d = Math.hypot(p.x - g.x, p.z - g.z);
    if (g.kind === 'grenade') {
      // V9.6 igual ao cliente: raio 5,2, dano max 50 (metade da
      // vida) caindo com a distancia 3D, empurrao conforme a
      // posicao da explosao (longe do centro, pra cima).
      const dist3 = Math.hypot(p.x - g.x, (p.y + 1) - Math.max(0, g.y), p.z - g.z);
      if (dist3 < gRadius) {
        const damage = Math.max(1, Math.round(gDmg * Math.pow(1 - dist3 / gRadius, 1.1)));
        let dx = p.x - g.x, dz = p.z - g.z;
        let horiz = Math.hypot(dx, dz);
        if (horiz < 0.05) { dx = Math.random() * 2 - 1; dz = Math.random() * 2 - 1; horiz = Math.hypot(dx, dz) || 1; }
        const k = Math.max(0, Math.min(1, 1 - dist3 / gRadius));
        const push = 2.5 + 9.5 * k;
        const dy = (p.y + 1) - Math.max(0, g.y);
        const up = Math.max(0.6, Math.min(7.5, 1.2 + 4.6 * k + dy * 0.9));
        const knock = { x: Math.round(dx / horiz * push * 100) / 100,
          z: Math.round(dz / horiz * push * 100) / 100,
          up: Math.round(up * 100) / 100 };
        if (p.bot) { p.knockVx = knock.x; p.knockVz = knock.z; p.knockUntil = now + 480; }
        applyDamage(room, owner, p, damage, 'granada', 'torso', false, knock);
      }
    }
    if (g.kind === 'flash' && d < 18) {
      // Cega mais quem está perto (o cliente reduz se estiver de costas).
      const duration = Math.round(3000 * (1 - d / 18));
      if (duration > 300) {
        p.blindUntil = now + duration;
        send(p, { type: 'blind', duration, x: g.x, z: g.z });
      }
    }
  }
}

// ---------- WebSocket ----------
// maxPayload: mensagem do jogo é pequena; sem limite, um cliente
// poderia mandar dezenas de MB e pesar na memória do servidor.
const wss = new WebSocketServer({ server: httpServer, maxPayload: 16 * 1024,
  perMessageDeflate: { threshold: 512, zlibDeflateOptions: { level: 1 } } });

wss.on('error', (err) => console.error('WebSocket: erro do servidor.', err.message));

// Conexões por IP: um script sozinho não ocupa o servidor inteiro.
// Generoso (casa com vários amigos no mesmo Wi-Fi cabe fácil).
const MAX_WS_PER_IP = Math.max(1, +process.env.MAX_WS_PER_IP || 24);
const wsPerIp = new Map(); // ip -> nº de conexões abertas
// Falhas de join também por IP: reconectar não zera a força-bruta.
// Limiar maior que o da conexão (10) porque amigos no mesmo Wi-Fi
// compartilham IP; 30 erros é muito além de erro honesto.
const joinFailsByIp = new Map(); // ip -> { fails, lockedUntil, lastAt }

wss.on('connection', (ws, req) => {
  try { ws._socket && ws._socket.setNoDelay(true); } catch {} // TCP_NODELAY: sem esperar juntar pacote
  if (wss.clients.size > MAX_WS_CONNECTIONS) {
    ws.close(1013, 'Servidor lotado. Tente de novo já já.');
    return;
  }
  const ip = clientIp(req);
  const ipCount = (wsPerIp.get(ip) || 0) + 1;
  if (ipCount > MAX_WS_PER_IP) {
    ws.close(1013, 'Muitas conexões deste endereço. Tente de novo já já.');
    return;
  }
  wsPerIp.set(ip, ipCount);
  let me = null;
  let room = null;
  let msgWindowStart = Date.now();
  let msgCount = 0;
  let joinFails = 0;      // tentativas de código errado nesta conexão
  let joinLockedUntil = 0;
  // Heartbeat tolerante: celular em background/trocando de rede pode
  // ficar sem responder um tempo. Só cai sem NENHUM sinal por
  // HEARTBEAT_TIMEOUT_MS (90s); aí a vaga fica guardada por 2 min.
  ws.isAlive = true;
  ws.lastSeenAt = Date.now();
  ws.on('pong', () => { ws.isAlive = true; ws.lastSeenAt = Date.now(); });

  // Erro num socket (ex.: mensagem acima do maxPayload) fecha só
  // aquela conexão; sem este ouvinte, o 'error' derruba o servidor.
  // A limpeza da sala acontece no 'close' abaixo.
  ws.on('error', () => {});

  const fail = (message) => wsSend(ws, JSON.stringify({ type: 'error', message }));

  ws.on('message', (raw) => {
    // Teto de mensagens por conexão: flood de ping/state não pode
    // consumir o servidor nem gerar resposta infinita.
    const arrivedAt = Date.now();
    if (arrivedAt - msgWindowStart >= 1000) { msgWindowStart = arrivedAt; msgCount = 0; }
    if (++msgCount > WS_MAX_MSGS_PER_SECOND) {
      ws.close(1008, 'Muitas mensagens. Reconecte.');
      return;
    }
    let msg;
    try { msg = JSON.parse(raw); } catch { return fail('Mensagem inválida.'); }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return fail('Mensagem inválida.');
    }
    const now = Date.now();
    ws.isAlive = true; ws.lastSeenAt = now;
    // Socket antigo substituído numa reconexão não manda mais nada.
    if (me && me.ws !== ws) return;

    try {
    switch (msg.type) {
      case 'create': {
        if (room) return fail('Você já está numa sala.');
        if (rooms.size >= MAX_ROOMS) {
          return fail('Servidor lotado de salas agora. Tente de novo já já.');
        }
        me = newPlayer(ws, msg.name, msg.skin || msg.personagem, petOf(msg));
        const chosenIdx = parseMapIdx(msg);
        room = {
          code: makeCode(), hostId: me.id, phase: 'lobby', createdAt: now, fillBots: parseFillBots(msg,false),
          mapIdx: (chosenIdx!==null && chosenIdx>=0) ? chosenIdx : 0,
          mapChosen: chosenIdx!==null && chosenIdx>=0,
          minutes: 10, killTarget: GOAL_KILLS,
          visibility: parseVisibility(msg, 'private'),
          endsAt: 0, rematchAt: 0, mapVote: null,
          players: new Map([[me.id, me]]), spectators: new Map(), projectiles: new Set(), departed: new Map(),
        };
        applyRules(room, msg);
        rooms.set(room.code, room);
        send(me, welcomeMsg(room, me, false));
        broadcast(room, roomState(room));
        break;
      }

      case 'join': case 'reconnect': case 'rejoin': case 'resume': {
        if (room) return fail('Você já está numa sala.');
        // Força-bruta no código de 4 letras: 10 erros e a conexão
        // espera 1 minuto (cresce a cada novo bloqueio). Jogador
        // honesto errando o código do amigo não chega perto disso.
        const ipFails = joinFailsByIp.get(ip);
        if (now < joinLockedUntil ||
            (ipFails && now < ipFails.lockedUntil)) {
          return fail('Muitas tentativas de código. Espere um pouco e tente de novo.');
        }
        const code = (typeof msg.code === 'string' ? msg.code : '')
          .toUpperCase().trim();
        // Só vira "minha sala" depois de passar nas conferências: se a
        // sala está cheia, o jogador precisa poder tentar outra.
        const target = rooms.get(code);
        if (!target) {
          joinFails++;
          if (joinFails >= 10) {
            joinLockedUntil = now + Math.min(5 * 60 * 1000,
              60 * 1000 * Math.pow(2, Math.floor((joinFails - 10) / 10)));
          }
          if (joinFailsByIp.size > 10000) joinFailsByIp.clear();
          const rec = joinFailsByIp.get(ip) || { fails: 0, lockedUntil: 0, lastAt: now };
          if (now - rec.lastAt > 10 * 60 * 1000) rec.fails = 0;
          rec.fails++; rec.lastAt = now;
          if (rec.fails >= 30) {
            rec.lockedUntil = now + Math.min(5 * 60 * 1000,
              60 * 1000 * Math.pow(2, Math.floor((rec.fails - 30) / 30)));
          }
          joinFailsByIp.set(ip, rec);
          return fail('Sala não encontrada. Confira o código.');
        }
        // Reconexão: mesmo código + token do welcome (nome confere
        // com o guardado; token é a prova). Volta o MESMO jogador:
        // id, placar, skin e vaga — mesmo com a sala 'cheia'.
        const resumeToken = [msg.reconnectToken, msg.resumeToken, msg.token,
          msg.reconnect, msg.resume].find(v => typeof v === 'string' && v);
        if (resumeToken) {
          const back = [...target.players.values()].find(p =>
            !p.bot && p.reconnectToken === resumeToken);
          if (!back) return fail('Sua vaga expirou. Entre de novo pelo código.');
          const oldWs = back.ws;
          room = target; me = back;
          me.ws = ws; me.connected = true;
          me.disconnectedAt = 0; me.reconnectUntil = 0;
          const rawSkin = msg.skin || msg.personagem;
          if (typeof rawSkin === 'string' && rawSkin.trim() !== '')
            me.skin = sanitizeSkin(rawSkin);
          const rawPet = petOf(msg);
          if (rawPet !== undefined) me.pet = sanitizePet(rawPet);
          if (oldWs && oldWs !== ws) { try { oldWs.close(1001, 'Reconectado em outra conexão.'); } catch {} }
          migrateHost(room); // host caiu e ninguém assumiu: quem voltou assume
          if (room.phase === 'playing') {
            // Volta vivo num spawn seguro, placar mantido. Quem já
            // estava morto na queda segue morto até o respawn.
            if (me.wasAliveOnDrop || me.hp > 0) {
              const s = pickSpawn(room, me);
              me.x = s.x; me.z = s.z; me.y = s.y || 0;
              me.hp = Math.max(1, me.hp || 100); me.alive = true;
              me.lastStateAt = now; me.moveCredit = 4; me.yCredit = 2;
            } else if (!me.respawnAt || me.respawnAt < now) {
              me.respawnAt = now + RESPAWN_SECONDS * 1000;
            }
          } else {
            me.alive = true;
          }
          send(me, welcomeMsg(room, me, true));
          if (room.phase === 'playing' || room.phase === 'ended')
            send(me, startedMsg(room, now));
          if (room.mapVote) send(me, mapVoteMsg(room, now)); // V14.2 entra no meio da votacao
          broadcast(room, { type: 'playerReconnected', id: me.id, name: me.name });
          broadcast(room, roomState(room));
          break;
        }
        if (msg.type !== 'join')
          return fail('Falta o token de reconexão. Entre de novo pelo código.');
        const asSpectator = msg.spectator === true || msg.observador === true;
        const humans = [...target.players.values()].filter(p => !p.bot);
        if (!asSpectator && humans.length >= MAX_PLAYERS) return fail('Sala cheia (8 pessoas).');
        if (asSpectator && spectatorsOf(target).size >= MAX_SPECTATORS)
          return fail('Muitos observadores nesta sala agora.');
        // Monta o jogador ANTES de marcar a sala como minha: se algo
        // aqui lançasse erro, a conexão ficava presa em "já está numa
        // sala" sem estar em sala nenhuma.
        const player = newPlayer(ws, msg.name, msg.skin || msg.personagem, petOf(msg));
        room = target;
        me = player;
        if (asSpectator) {
          me.spectator = true; me.alive = false; me.hp = 100;
          spectatorsOf(room).set(me.id, me);
          send(me, welcomeMsg(room, me, false));
          if (room.phase === 'playing' || room.phase === 'ended')
            send(me, startedMsg(room, now));
          if (room.mapVote) send(me, mapVoteMsg(room, now)); // V14.2 entra no meio da votacao
          broadcast(room, roomState(room));
          break;
        }
        const s = pickSpawn(room, me);
        me.x = s.x; me.z = s.z; me.y = s.y || 0;
        me.hp = 100; me.alive = true; me.ready = false;
        // V9.5: entrou pelo codigo com partida rolando = entra NELA
        // (welcome phase playing + started abaixo), com o placar de
        // quem tinha saido dela com o mesmo nome.
        if ((room.phase === 'playing' || room.phase === 'ended') && room.departed) {
          const old = room.departed.get(me.name.toLowerCase());
          if (old) { me.kills = old.kills; me.deaths = old.deaths;
            room.departed.delete(me.name.toLowerCase()); }
        }
        room.players.set(me.id, me);
        // Bots só completam até 8: entrou humano, um bot sai pra cada
        // um (total da partida continua no máximo 8).
        if (room.phase === 'playing' && room.fillBots===true) {
          const totalHumans = [...room.players.values()].filter(p => !p.bot).length;
          while (room.players.size > Math.max(BOT_FILL_TARGET, totalHumans)) {
            const bot = [...room.players.values()].find(p => p.bot);
            if (!bot) break;
            room.players.delete(bot.id);
          }
        }
        migrateHost(room); // host caiu e vaga espera: quem entrou assume
        send(me, welcomeMsg(room, me, false));
        if (room.phase === 'playing' || room.phase === 'ended') {
          send(me, startedMsg(room, now));
        }
        if (room.mapVote) send(me, mapVoteMsg(room, now)); // V14.2 entra no meio da votacao
        broadcast(room, roomState(room));
        break;
      }

      case 'discover': case 'listRooms': case 'salasPublicas': case 'publicRooms': {
        // So salas publicas: privada nunca aparece na procura.
        const list = [...rooms.values()]
          .filter(r => visibilityOf(r) === 'public')
          .map(publicRoomInfo);
        wsSend(ws, JSON.stringify({ type: 'rooms', rooms: list }));
        break;
      }
      case 'setVisibility': case 'visibility': case 'visibilidade': {
        if (!room || !me) return fail('Entre numa sala primeiro.');
        if (room.hostId !== me.id) return fail('Só quem criou a sala pode mudar a visibilidade.');
        room.visibility = parseVisibility(msg, visibilityOf(room));
        broadcast(room, roomState(room));
        break;
      }
      case 'setFillBots': case 'bots': case 'fillBots': case 'config': {
        if (!room || !me) return fail('Entre numa sala primeiro.');
        if (room.hostId !== me.id) return fail('Só quem criou a sala pode mudar os bots.');
        room.fillBots = parseFillBots(msg, room.fillBots===true);
        if (room.fillBots===false) for (const [id,p] of room.players) if (p.bot) room.players.delete(id);
        if (room.phase !== 'playing'){ applyMapChoice(room, msg); applyRules(room, msg); }
        broadcast(room, roomState(room));
        break;
      }
      case 'setRules': case 'rules': case 'regras': {
        if (!room || !me) return fail('Entre numa sala primeiro.');
        if (room.hostId !== me.id) return fail('Só quem criou a sala pode mudar as regras.');
        if (room.phase === 'playing') return fail('Troque as regras no lobby, antes de começar.');
        if (!applyRules(room, msg)) return fail('Regra inválida. Tempo 3/5/10/12 min, meta 5/10/15/20/30.');
        broadcast(room, roomState(room));
        break;
      }
      case 'setMap': case 'setMapa': case 'map': case 'mapa':
      case 'arena': case 'chooseMap': case 'escolherMapa': {
        if (!room || !me) return fail('Entre numa sala primeiro.');
        if (room.hostId !== me.id) return fail('Só quem criou a sala pode escolher o mapa.');
        if (room.phase === 'playing') return fail('Troque o mapa no lobby, antes de começar.');
        if (room.mapVote) return; // V14.2 votacao aberta decide o proximo mapa
        if (!applyMapChoice(room, msg)) return fail('Mapa inválido. Escolha Praça do Relógio, Piscina, Dust II — Lado A, Poseidon, Nuke FFA ou AIM Map.');
        broadcast(room, roomState(room));
        break;
      }
      case 'start': {
        if (!room || !me) return fail('Entre numa sala primeiro.');
        if (room.hostId !== me.id) return fail('Só quem criou a sala pode começar.');
        if (room.phase === 'playing') return fail('A partida já começou.');
        if (room.mapVote) return; // V14.2 espera fechar a votacao
        room.fillBots = parseFillBots(msg, room.fillBots===true);
        applyMapChoice(room, msg); applyRules(room, msg);
        startMatch(room);
        break;
      }

      case 'mapVote': {
        // V14.2: so jogador da sala, votacao aberta, mapa da lista.
        if (!room || !me || me.spectator || me.bot) return;
        if (room.phase !== 'ended' || !room.mapVote) return;
        if (msg.voteId !== undefined && msg.voteId !== room.mapVote.id) return;
        const idx = parseMapIdx(msg);
        if (idx === null || idx < 0) return;
        room.mapVote.votes[me.id] = MAP_IDS[idx]; // trocar o voto vale
        broadcast(room, mapVoteMsg(room, now));
        break;
      }
      case 'ready': case 'pronto': {
        // V9.5 PRONTO/NAO PRONTO: guarda e ecoa players[].ready no
        // room; todos prontos, o cliente conta 5s e o host da start.
        if (!room || !me || me.spectator) return;
        const v = msg.ready !== undefined ? msg.ready : msg.pronto;
        if (typeof v !== 'boolean') return;
        me.ready = v;
        broadcast(room, roomState(room));
        break;
      }

      case 'state': {
        if (!room || !me || me.spectator || room.phase !== 'playing') return;
        // Troca de personagem é cosmética: vale mesmo morto (senão a
        // troca se perdia se o jogador morresse bem na hora).
        const rawSkinEarly = msg.skin || msg.personagem;
        if (typeof rawSkinEarly === 'string' && rawSkinEarly.trim() !== '')
          me.skin = sanitizeSkin(rawSkinEarly);
        // Mascote idem: '' tira o mascote, inválido vira ''.
        const rawPetEarly = petOf(msg);
        if (rawPetEarly !== undefined) me.pet = sanitizePet(rawPetEarly);
        if (!me.alive) return;
        // Validação leve: dentro do mapa e sem teleporte/voo, com
        // BALDE DE CRÉDITO (ciclo 2): crédito enche a MAX_SPEED/s até
        // o teto de 4u (parado não acumula teleporte) e cada passo
        // gasta a distância. Passo maior que o crédito anda PARCIAL
        // na direção do alvo (rubber-band) em vez de rejeitar tudo:
        // rejeitar congelava o jogador honesto pra sempre depois de
        // um soluço de rede (600ms correndo) ou do gancho (31 u/s na
        // escala do servidor) — provado no QA do ciclo 2. Speed-hack
        // segue limitado a MAX_SPEED em média + rajada de 4u, e
        // mandar state a 120/s não multiplica folga fixa.
        const nx = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, +msg.x || 0));
        const nz = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, +msg.z || 0));
        const elapsed = Math.max(0, (now - (me.lastStateAt || now)) / 1000);
        me.moveCredit = Math.min(4, (me.moveCredit ?? 4) + MAX_SPEED * (me.skin==='rose' && now<(me.roseSpeedUntil||0)?1.05:1) * elapsed);
        me.yCredit = Math.min(2, (me.yCredit ?? 2) + 14 * elapsed);
        me.lastStateAt = now;
        const dist = Math.hypot(nx - me.x, nz - me.z);
        if (dist <= me.moveCredit) {
          me.x = nx; me.z = nz; me.moveCredit -= dist;
        } else if (dist > 0) {
          const step = me.moveCredit / dist;
          me.x += (nx - me.x) * step;
          me.z += (nz - me.z) * step;
          me.moveCredit = 0;
        }
        // Altura: subir gasta crédito igual (pulo duplo/gancho sobem
        // rápido por pouco tempo; voo sustentado não). Descer é livre.
        const ny = Math.max(0, Math.min(8, +msg.y || 0));
        if (ny <= me.y) {
          me.y = ny;
        } else {
          const rise = Math.min(ny - me.y, me.yCredit);
          me.y += rise; me.yCredit -= rise;
        }
        // yaw=1e999 vira Infinity e vazava como null no snapshot.
        const yawRaw = +msg.yaw;
        me.yaw = Number.isFinite(yawRaw) ? yawRaw % (Math.PI * 2) : 0;
        me.pitch = Math.max(-1.2, Math.min(1.2, +msg.pitch || 0));
        me.crouch = !!msg.crouch;
        me.wj = (msg.wj === 1 || msg.wj === -1) ? msg.wj : 0;
        if (weaponDef(msg.weapon)) me.weapon = canonicalWeapon(msg.weapon);
        break;
      }

      case 'shoot': {
        // O cliente informa quem acertou e em que zona; o servidor confere
        // cadência, distância e aplica o dano da tabela oficial.
        if (!room || !me || me.spectator || room.phase !== 'playing' || !me.alive) return;
        const w = weaponDef(msg.weapon);
        if (!w) return;
        const weaponName = canonicalWeapon(msg.weapon);
        // Só atira com a arma EQUIPADA (state informa a atual): sem
        // isto, script disparava sniper sem nunca equipá-la.
        if (weaponName !== me.weapon) return;
        if (now - me.lastShotAt < w.minIntervalMs) return; // cadência máxima
        me.lastShotAt = now;
        const victim = room.players.get(msg.targetId);
        let validHit = false;
        let dist = Infinity;
        if (victim && victim !== me && victim.alive && (victim.bot || victim.connected === true)) {
          dist = Math.hypot(victim.x - me.x, victim.z - me.z);
          // Cone de mira: o alvo precisa estar mais ou menos pra onde
          // o jogador está olhando (yaw do state). Sem isto, script
          // acertava headshot de costas, sem mirar. Folga generosa
          // (~29° + tamanho do alvo; escopeta ~37°) pra latência e
          // flick honesto — o yaw do servidor tem até 66ms+latência
          // de idade e 20° rejeitava tiro honesto a longa distância.
          const desiredYaw = Math.atan2(-(victim.x - me.x), -(victim.z - me.z));
          let dyaw = Math.abs(desiredYaw - me.yaw) % (Math.PI * 2);
          if (dyaw > Math.PI) dyaw = Math.PI * 2 - dyaw;
          const cone = (weaponName === 'katana' ? 0.9 : weaponName === 'escopeta' ? 0.65 : 0.5) +
            Math.atan2(1.2, Math.max(1, dist));
          validHit = dist <= w.range && dyaw <= cone;
        }
        // V10.2 cabeca agachada baixa (atras da caixa some): claim de
        // head em alvo agachado vira torso, sem headshot gratis.
        const zone = (['head', 'torso', 'limb'].includes(msg.zone) ? msg.zone : 'torso')
          === 'head' && victim && victim.crouch ? 'torso'
          : (['head', 'torso', 'limb'].includes(msg.zone) ? msg.zone : 'torso');
        let damage = w[zone];
        if (weaponName === 'caneta') {
          // V8.8: pistola longe perde forca (ate a cabeca nao e fatal)
          damage = Math.max(1, Math.round(w[zone] * weaponFalloff(w, dist)));
        }
        if (weaponName === 'escopeta') {
          const pellets = Math.max(1, Math.min(w.pellets, msg.pellets | 0 || 1));
          // Escopeta perde força com a distância.
          damage = Math.round(w[zone] * pellets * Math.max(0.25, 1 - dist / 45));
        }
        // Katana de frente rebate: shot sai com reflected:true e o
        // dano não entra no alvo (reflect/hit contam a devolução).
        const willReflect = validHit && weaponName !== 'katana' &&
          katanaFacingGap(me, victim) !== null;
        // hit só é verdade depois de validar vítima/alcance/mira.
        broadcast(room, { type: 'shot', byId: me.id, weapon: weaponName, hit: validHit,
          ...(willReflect ? { reflected: true } : {}) });
        if (!validHit) return;
        if (tryKatanaReflect(room, me, victim, weaponName, zone, damage, dist)) return;
        applyDamage(room, me, victim, damage, weaponName, zone);
        break;
      }

      case 'pickup': {
        // V10.7 maletinha so nas Ondas: pickup recusado no multiplayer.
        return;
        // V10.2 maletinha: valida sala/vida/posicao/disponibilidade.
        if (!room || !me || me.spectator || room.phase !== 'playing' || !me.alive) return;
        if (me.hp >= 100) return; // vida cheia nao consome
        const kitId = typeof msg.kitId === 'string' ? msg.kitId.slice(0, 40) : '';
        const kit = ensureKits(room).get(kitId);
        if (!kit || !kit.available) return;
        if (msg.kind && msg.kind !== kit.kind) return;
        if (kit.kind === 'drop' && now >= kit.expireAt) { room.kits.delete(kitId); return; }
        if (Math.hypot(me.x - kit.x, me.z - kit.z) > KIT_PICK_R) return;
        if (Math.abs((me.y || 0) - kit.y) > 2.6) return;
        takeKit(room, me, kit, now, true);
        break;
      }

      case 'throw': {
        if (!room || !me || me.spectator || room.phase !== 'playing' || !me.alive) return;
        if (msg.kind !== 'grenade' && msg.kind !== 'flash') {
          return fail('Arremesso inválido.');
        }
        const kind = msg.kind;
        if (kind === 'grenade' && me.grenades <= 0) return fail('Sem granadas. Elas voltam ao renascer.');
        if (kind === 'flash' && me.flashes <= 0) return fail('Sem bombas de luz. Elas voltam ao renascer.');
        if (kind === 'grenade') me.grenades--; else me.flashes--;
        // vy=0 é arremesso reto válido: só usa o padrão 6 quando o
        // campo falta ou não é número (com `+msg.vy || 6`, o 0 virava 6).
        const vyRaw = (msg.vy == null || msg.vy === '') ? 6 : +msg.vy;
        // V9.2 pavio na mao: cliente manda fuseMs (tempo que falta,
        // 50..2000) e hand=true se estourou na mao. Servidor honra
        // com clamp; sem fuseMs vale o voo padrao de 2200ms.
        const hand = kind === 'grenade' && msg.hand === true;
        const fuseRaw = +msg.fuseMs;
        const fuseMs = kind === 'grenade' && Number.isFinite(fuseRaw)
          ? Math.max(hand ? 1 : 50, Math.min(2000, Math.round(fuseRaw))) : null;
        room.projectiles.add({
          kind, ownerId: me.id,
          x: me.x, y: 1.5, z: me.z,
          vx: hand ? 0 : Math.max(-25, Math.min(25, +msg.vx || 0)),
          vy: hand ? 0 : Math.max(-5, Math.min(24, Number.isFinite(vyRaw) ? vyRaw : 6)),
          vz: hand ? 0 : Math.max(-25, Math.min(25, +msg.vz || 0)),
          explodeAt: now + (fuseMs != null ? fuseMs : 2200),
        });
        broadcast(room, { type: 'thrown', kind, byId: me.id,
          ...(fuseMs != null ? { fuseMs } : {}), ...(hand ? { hand: true } : {}) });
        break;
      }


      case 'c4': {
        if (!room || !me || me.spectator || room.phase !== 'playing' || !me.alive) return;
        if (msg.action === 'plant') {
          if (me.c4Planted || (me.c4 ?? 4) <= 0) return;
          me.c4--;
          const charge={id:me.id+':c4srv:'+Date.now(),...validC4Spot(me,msg)};
          me.c4Planted=charge;
          broadcast(room,{type:'c4Plant',ownerId:me.id,byId:me.id,id:me.id,chargeId:charge.id,c4Id:charge.id,
            x:charge.x,y:charge.y,z:charge.z,yaw:charge.yaw,nx:charge.nx,ny:charge.ny,nz:charge.nz,ownerName:me.name,ownerSkin:me.skin,left:me.c4,c4:me.c4});
        } else if (msg.action === 'detonate') {
          if (!me.c4Planted) return;
          const charge=me.c4Planted; me.c4Planted=null;
          explodeC4(room, me, charge, now);
        }
        break;
      }

      case 'chat': case 'voiceState': case 'voiceSignal': {
        // V10.3 chat + voz: servidor so repassa pros outros da sala
        // (audio e WebRTC direto entre jogadores, nunca passa aqui).
        // from/name oficiais do servidor: cliente nao finge ser outro.
        if (!room || !me) return;
        const others = [...room.players.values(), ...spectatorsOf(room).values()]
          .filter(p => p !== me && !p.bot);
        if (msg.type === 'chat') {
          if (typeof msg.text !== 'string') return;
          const text = msg.text.slice(0, 240).trim();
          if (!text) return;
          const data = JSON.stringify({ type: 'chat', from: me.id, name: me.name, text });
          for (const p of others) wsSend(p.ws, data);
        } else if (msg.type === 'voiceState') {
          if (typeof msg.talking !== 'boolean') return;
          const data = JSON.stringify({ type: 'voiceState', from: me.id, talking: msg.talking });
          for (const p of others) wsSend(p.ws, data);
        } else {
          // Sinalizacao WebRTC (offer/answer/ICE): so pro destinatario
          // da mesma sala, tamanho limitado pelo maxPayload (16KB).
          if (typeof msg.to !== 'string' || !msg.data || typeof msg.data !== 'object') return;
          const target = others.find(p => p.id === msg.to);
          if (!target) return;
          wsSend(target.ws, JSON.stringify({ type: 'voiceSignal', from: me.id, to: target.id, data: msg.data }));
        }
        break;
      }

      case 'leave': case 'quit': case 'sair': {
        // Saída explícita (botão sair): sem guardar vaga.
        if (room && me && me.ws === ws) {
          const r = room, p = me;
          room = null; me = null;
          removePlayer(r, p, now);
        }
        break;
      }

      case 'ping': {
        // Só ecoa número/texto curto: ecoar o objeto cru permitia um
        // t aninhado milhares de níveis estourar a pilha do
        // JSON.stringify e derrubar o servidor com um único ping.
        const t = (typeof msg.t === 'number' && Number.isFinite(msg.t)) ? msg.t
          : (typeof msg.t === 'string' ? msg.t.slice(0, 64) : null);
        wsSend(ws, JSON.stringify({ type: 'pong', t, serverTime: now }));
        break;
      }

      default:
        fail('Tipo de mensagem desconhecido.');
    }
    } catch (err) {
      // Última linha de defesa: nenhum campo malformado de um cliente
      // pode derrubar o servidor pros outros jogadores.
      console.error('Erro ao processar mensagem WS:', err.message);
      fail('Mensagem inválida.');
    }
  });

  ws.on('close', () => {
    const left = (wsPerIp.get(ip) || 1) - 1;
    if (left <= 0) wsPerIp.delete(ip); else wsPerIp.set(ip, left);
    if (!room || !me) return;
    if (me.ws !== ws) return; // socket velho de uma reconexão
    // Queda ≠ saída: guarda a vaga por 2 min (placar intacto, sem
    // bot ocupando). Só 'leave' explícito ou vaga vencida remove.
    dropPlayer(room, me, Date.now());
  });
});

const heartbeatTimer = setInterval(() => {
  const now = Date.now();
  for (const ws of wss.clients) {
    // Tolerante com celular: só derruba sem nenhum sinal (pong ou
    // mensagem) por HEARTBEAT_TIMEOUT_MS. A vaga segue guardada.
    if (now - (ws.lastSeenAt || now) > HEARTBEAT_TIMEOUT_MS) {
      ws.terminate(); continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* socket fechando */ }
  }
}, HEARTBEAT_MS);
heartbeatTimer.unref();

// Pedido HTTP que nunca termina (slowloris) não segura socket pra sempre.
httpServer.headersTimeout = 10000;
httpServer.requestTimeout = 30000;

function enderecosLAN() {
  const ips = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const rede of lista || []) {
      if (rede.family === 'IPv4' && !rede.internal) ips.push(rede.address);
    }
  }
  return [...new Set(ips)];
}

httpServer.listen(PORT, HOST, () => {
  console.log('Caderno de Batalha — servidor v' + SERVER_VERSION + ' ouvindo em ' + HOST + ':' + PORT);
  console.log(LOCAL_MODE
    ? '  Modo LOCAL: até ' + MAX_PLAYERS + ' pessoas por sala; lobby aguardando sem expirar.'
    : '  Modo ONLINE: até ' + MAX_PLAYERS + ' pessoas por sala.');
  console.log('  Neste aparelho:  http://localhost:' + PORT + '  (abre o jogo)');
  const ips = enderecosLAN();
  if (ips.length) {
    console.log('  Mesma rede Wi-Fi — amigo abre este link no navegador e já joga:');
    for (const ip of ips) {
      console.log('    http://' + ip + ':' + PORT + '   (servidor ws://' + ip + ':' + PORT + ')');
    }
  } else {
    console.log('  Nenhum IP de rede local encontrado — confira o Wi-Fi/cabo.');
  }
});
