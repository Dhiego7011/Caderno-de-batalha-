// Servidor multiplayer dedicado do Caderno de Batalha
// Criado por Diego Freitas — feito com a Muse.
//
// Servidor autoritativo de dano, vida, placar, timer, mapa e respawn.
// Movimento dos jogadores humanos é validado de forma leve (limites do
// mapa e velocidade máxima); os bots rodam aqui no servidor.
//
// Rode com: npm install && npm start
// Porta: process.env.PORT (a hospedagem define) ou 3000 localmente.

const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

// ---------- Constantes do jogo (iguais ao jogo atual) ----------
const MAX_PLAYERS = 8;
const GOAL_KILLS = 20;
const MATCH_SECONDS = 10 * 60;
const REMATCH_SECONDS = 5;
const RESPAWN_SECONDS = 3;
const REGEN_DELAY_MS = 4000;   // 4s sem dano começa a regenerar
const REGEN_PER_SECOND = 20;   // 20 pontos por segundo
const MAPS = ['Pátio da Escola', 'Quadra Coberta', 'Biblioteca', 'Telhado'];
const MAP_BOUND = 30;          // mapa de -30..30 nos eixos x/z
const MAX_SPEED = 14;          // unidades/s (validação leve de movimento)

// Dano por zona: cabeça / tronco / membros. minInterval = cadência máxima.
const WEAPONS = {
  caneta:      { head: 100, torso: 50, limb: 25, minIntervalMs: 110 },
  sniper:      { head: 100, torso: 50, limb: 25, minIntervalMs: 1100 },
  metralhadora:{ head: 20,  torso: 10, limb: 5,  minIntervalMs: 45 }, // 20 tiros/s
  escopeta:    { head: 34,  torso: 20, limb: 10, minIntervalMs: 800, pellets: 6 },
};

const BOT_NAMES = ['Bia', 'Léo', 'Gabi', 'Rafa', 'Mila', 'Theo', 'Nina'];
const BOT_COLORS = ['#d64541', '#2e86de', '#27ae60', '#8e44ad', '#e67e22', '#16a085', '#c0392b'];

// Cantos + bordas: pontos de respawn longe uns dos outros.
const SPAWNS = [
  { x: -26, z: -26 }, { x: 26, z: -26 }, { x: -26, z: 26 }, { x: 26, z: 26 },
  { x: 0, z: -27 }, { x: 0, z: 27 }, { x: -27, z: 0 }, { x: 27, z: 0 },
];

// Pontos de "cobertura" genéricos que os bots usam para se esconder.
// (Posições aproximadas de obstáculos; servem para os 4 mapas.)
const COVER_POINTS = [
  { x: -14, z: -10 }, { x: 14, z: -10 }, { x: -14, z: 10 }, { x: 14, z: 10 },
  { x: 0, z: -16 }, { x: 0, z: 16 }, { x: -20, z: 0 }, { x: 20, z: 0 },
  { x: -8, z: 0 }, { x: 8, z: 0 }, { x: 0, z: -6 }, { x: 0, z: 6 },
];

// ---------- HTTP (health check + página simples) ----------
const httpServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, jogo: 'Caderno de Batalha', salas: rooms.size }));
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<h1>Caderno de Batalha — servidor no ar!</h1><p>Criado por Diego Freitas.</p><p>Conecte pelo jogo usando o endereço wss:// deste servidor.</p>');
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

function newPlayer(ws, name) {
  return {
    id: 'p' + (nextId++),
    ws: ws || null,
    name: (name || 'Jogador').toString().slice(0, 16),
    bot: !ws,
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
    crouch: false, weapon: 'caneta',
    hp: 100, alive: true, kills: 0, deaths: 0,
    lastDamageAt: 0, lastShotAt: 0, respawnAt: 0,
    grenades: 2, flashes: 2,
    // estado dos bots
    coverTarget: null, nextThinkAt: 0, blindUntil: 0,
    color: BOT_COLORS[Math.floor(Math.random() * BOT_COLORS.length)],
  };
}

function publicPlayer(p) {
  return {
    id: p.id, name: p.name, bot: p.bot, color: p.color,
    x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
    yaw: +p.yaw.toFixed(3), pitch: +p.pitch.toFixed(3),
    crouch: p.crouch, weapon: p.weapon,
    hp: Math.max(0, Math.round(p.hp)), alive: p.alive,
    kills: p.kills, deaths: p.deaths,
    grenades: p.grenades, flashes: p.flashes,
  };
}

function send(p, msg) {
  if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
}

function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const p of room.players.values()) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(data);
  }
}

function roomState(room) {
  return {
    type: 'room', code: room.code, hostId: room.hostId,
    phase: room.phase, map: MAPS[room.mapIdx],
    players: [...room.players.values()].map(publicPlayer),
  };
}

function pickSpawn(room, player) {
  // Canto mais longe dos adversários vivos.
  let best = SPAWNS[0], bestDist = -1;
  for (const s of SPAWNS) {
    let minD = Infinity;
    for (const p of room.players.values()) {
      if (p === player || !p.alive) continue;
      minD = Math.min(minD, Math.hypot(p.x - s.x, p.z - s.z));
    }
    if (minD > bestDist) { bestDist = minD; best = s; }
  }
  return best;
}

function fillWithBots(room) {
  let i = 0;
  while (room.players.size < MAX_PLAYERS) {
    const used = new Set([...room.players.values()].map(p => p.name));
    while (used.has(BOT_NAMES[i % BOT_NAMES.length] + ' (bot)')) i++;
    const bot = newPlayer(null, BOT_NAMES[i % BOT_NAMES.length] + ' (bot)');
    bot.weapon = ['caneta', 'metralhadora', 'escopeta', 'sniper'][Math.floor(Math.random() * 4)];
    room.players.set(bot.id, bot);
    i++;
  }
}

function startMatch(room) {
  fillWithBots(room);
  room.phase = 'playing';
  room.endsAt = Date.now() + MATCH_SECONDS * 1000;
  let idx = 0;
  for (const p of room.players.values()) {
    const s = SPAWNS[idx % SPAWNS.length]; idx++;
    p.x = s.x; p.z = s.z; p.y = 0;
    p.hp = 100; p.alive = true; p.kills = 0; p.deaths = 0;
    p.grenades = 2; p.flashes = 2; p.blindUntil = 0;
  }
  broadcast(room, {
    type: 'started', map: MAPS[room.mapIdx], goal: GOAL_KILLS,
    seconds: MATCH_SECONDS, players: [...room.players.values()].map(publicPlayer),
  });
  broadcast(room, roomState(room));
}

function endMatch(room, winner) {
  room.phase = 'ended';
  const scores = [...room.players.values()]
    .map(p => ({ id: p.id, name: p.name, kills: p.kills, deaths: p.deaths }))
    .sort((a, b) => b.kills - a.kills);
  const top = scores[0];
  const tied = scores.filter(s => s.kills === top.kills).length > 1;
  room.mapIdx = (room.mapIdx + 1) % MAPS.length; // próximo mapa do rodízio
  broadcast(room, {
    type: 'matchEnd',
    winnerId: winner ? winner.id : (tied ? null : top.id),
    tie: !winner && tied,
    scores, nextMap: MAPS[room.mapIdx], rematchIn: REMATCH_SECONDS,
  });
  room.rematchAt = Date.now() + REMATCH_SECONDS * 1000;
}

function applyDamage(room, attacker, victim, damage, weapon, zone) {
  if (!victim.alive || room.phase !== 'playing') return;
  victim.hp -= damage;
  victim.lastDamageAt = Date.now();
  broadcast(room, {
    type: 'hit', targetId: victim.id, byId: attacker ? attacker.id : null,
    damage, zone, weapon, hp: Math.max(0, Math.round(victim.hp)),
  });
  if (victim.hp <= 0) {
    victim.alive = false;
    victim.deaths++;
    victim.respawnAt = Date.now() + RESPAWN_SECONDS * 1000;
    if (attacker && attacker !== victim) attacker.kills++;
    broadcast(room, {
      type: 'kill', killerId: attacker ? attacker.id : null, victimId: victim.id,
      weapon, headshot: zone === 'head',
      scores: [...room.players.values()].map(p => ({ id: p.id, kills: p.kills })),
    });
    if (attacker && attacker.kills >= GOAL_KILLS) endMatch(room, attacker);
  }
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
    if (p === bot || !p.alive) continue;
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
    if (Math.random() < accuracy) {
      const zone = Math.random() < 0.12 ? 'head' : (Math.random() < 0.65 ? 'torso' : 'limb');
      const pellets = bot.weapon === 'escopeta' ? 1 + Math.floor(Math.random() * 4) : 1;
      applyDamage(room, bot, target, w[zone] * pellets, bot.weapon, zone);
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

// ---------- Loop do servidor (10x por segundo) ----------
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.phase === 'ended' && room.rematchAt && now >= room.rematchAt) {
      room.rematchAt = 0;
      if ([...room.players.values()].some(p => !p.bot)) startMatch(room);
      else { rooms.delete(room.code); continue; }
    }
    if (room.phase !== 'playing') continue;

    if (now >= room.endsAt) { endMatch(room, null); continue; }

    for (const p of room.players.values()) {
      // Regeneração: 4s sem dano -> +20/s até 100.
      if (p.alive && p.hp < 100 && now - p.lastDamageAt > REGEN_DELAY_MS) {
        p.hp = Math.min(100, p.hp + REGEN_PER_SECOND / 10);
      }
      // Respawn após 3s, num canto longe dos adversários.
      if (!p.alive && now >= p.respawnAt) {
        const s = pickSpawn(room, p);
        p.x = s.x; p.z = s.z; p.y = 0; p.hp = 100; p.alive = true;
        p.grenades = 2; p.flashes = 2;
        broadcast(room, { type: 'respawn', id: p.id, x: p.x, z: p.z });
      }
      if (p.bot) botThink(room, p, now);
    }

    // Granadas/flashes em voo.
    for (const g of [...room.projectiles]) {
      g.vy -= 22 * 0.1;
      g.x += g.vx * 0.1; g.y += g.vy * 0.1; g.z += g.vz * 0.1;
      if (g.y <= 0 || now >= g.explodeAt) {
        room.projectiles.delete(g);
        explode(room, g, now);
      }
    }

    broadcast(room, {
      type: 'snapshot',
      timeLeft: Math.max(0, Math.round((room.endsAt - now) / 1000)),
      players: [...room.players.values()].map(publicPlayer),
    });
  }
}, 100);

function explode(room, g, now) {
  broadcast(room, { type: 'explosion', kind: g.kind, x: g.x, y: Math.max(0, g.y), z: g.z, byId: g.ownerId });
  const owner = room.players.get(g.ownerId);
  for (const p of room.players.values()) {
    if (!p.alive) continue;
    const d = Math.hypot(p.x - g.x, p.z - g.z);
    if (g.kind === 'grenade' && d < 7) {
      const damage = Math.round(100 * (1 - d / 7)); // perto elimina, longe machuca pouco
      if (damage > 0) applyDamage(room, owner, p, damage, 'granada', 'torso');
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
const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  let me = null;
  let room = null;

  const fail = (message) => ws.send(JSON.stringify({ type: 'error', message }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return fail('Mensagem inválida.'); }
    const now = Date.now();

    switch (msg.type) {
      case 'create': {
        if (room) return fail('Você já está numa sala.');
        me = newPlayer(ws, msg.name);
        room = {
          code: makeCode(), hostId: me.id, phase: 'lobby',
          mapIdx: 0, endsAt: 0, rematchAt: 0,
          players: new Map([[me.id, me]]), projectiles: new Set(),
        };
        rooms.set(room.code, room);
        send(me, { type: 'welcome', id: me.id, code: room.code });
        broadcast(room, roomState(room));
        break;
      }

      case 'join': {
        if (room) return fail('Você já está numa sala.');
        const code = (msg.code || '').toString().toUpperCase().trim();
        room = rooms.get(code);
        if (!room) return fail('Sala não encontrada. Confira o código.');
        const humans = [...room.players.values()].filter(p => !p.bot);
        if (humans.length >= MAX_PLAYERS) return fail('Sala cheia (8 pessoas).');
        // Se a partida já está rolando com bots, o amigo assume o lugar de um bot.
        if (room.players.size >= MAX_PLAYERS) {
          const bot = [...room.players.values()].find(p => p.bot);
          if (bot) room.players.delete(bot.id);
        }
        me = newPlayer(ws, msg.name);
        const s = pickSpawn(room, me);
        me.x = s.x; me.z = s.z;
        room.players.set(me.id, me);
        send(me, { type: 'welcome', id: me.id, code: room.code });
        if (room.phase === 'playing') {
          send(me, {
            type: 'started', map: MAPS[room.mapIdx], goal: GOAL_KILLS,
            seconds: Math.max(0, Math.round((room.endsAt - now) / 1000)),
            players: [...room.players.values()].map(publicPlayer),
          });
        }
        broadcast(room, roomState(room));
        break;
      }

      case 'start': {
        if (!room || !me) return fail('Entre numa sala primeiro.');
        if (room.hostId !== me.id) return fail('Só quem criou a sala pode começar.');
        if (room.phase === 'playing') return fail('A partida já começou.');
        startMatch(room);
        break;
      }

      case 'state': {
        if (!room || !me || room.phase !== 'playing' || !me.alive) return;
        // Validação leve: dentro do mapa e sem teleporte.
        const nx = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, +msg.x || 0));
        const nz = Math.max(-MAP_BOUND, Math.min(MAP_BOUND, +msg.z || 0));
        const dt = Math.max(0.016, (now - (me.lastStateAt || now)) / 1000);
        const dist = Math.hypot(nx - me.x, nz - me.z);
        if (dist <= MAX_SPEED * dt + 1.5) { me.x = nx; me.z = nz; }
        me.lastStateAt = now;
        me.y = Math.max(0, Math.min(8, +msg.y || 0));
        me.yaw = +msg.yaw || 0;
        me.pitch = Math.max(-1.2, Math.min(1.2, +msg.pitch || 0));
        me.crouch = !!msg.crouch;
        if (WEAPONS[msg.weapon]) me.weapon = msg.weapon;
        break;
      }

      case 'shoot': {
        // O cliente informa quem acertou e em que zona; o servidor confere
        // cadência, distância e aplica o dano da tabela oficial.
        if (!room || !me || room.phase !== 'playing' || !me.alive) return;
        const w = WEAPONS[msg.weapon];
        if (!w) return;
        if (now - me.lastShotAt < w.minIntervalMs) return; // cadência máxima
        me.lastShotAt = now;
        me.weapon = msg.weapon;
        broadcast(room, { type: 'shot', byId: me.id, weapon: msg.weapon, hit: !!msg.targetId });
        const victim = room.players.get(msg.targetId);
        if (!victim || victim === me || !victim.alive) return;
        const dist = Math.hypot(victim.x - me.x, victim.z - me.z);
        if (dist > 70) return; // longe demais: não conta
        const zone = ['head', 'torso', 'limb'].includes(msg.zone) ? msg.zone : 'torso';
        let damage = w[zone];
        if (msg.weapon === 'escopeta') {
          const pellets = Math.max(1, Math.min(w.pellets, msg.pellets | 0 || 1));
          // Escopeta perde força com a distância.
          damage = Math.round(w[zone] * pellets * Math.max(0.25, 1 - dist / 45));
        }
        applyDamage(room, me, victim, damage, msg.weapon, zone);
        break;
      }

      case 'throw': {
        if (!room || !me || room.phase !== 'playing' || !me.alive) return;
        const kind = msg.kind === 'flash' ? 'flash' : 'grenade';
        if (kind === 'grenade' && me.grenades <= 0) return fail('Sem granadas. Elas voltam ao renascer.');
        if (kind === 'flash' && me.flashes <= 0) return fail('Sem bombas de luz. Elas voltam ao renascer.');
        if (kind === 'grenade') me.grenades--; else me.flashes--;
        room.projectiles.add({
          kind, ownerId: me.id,
          x: me.x, y: 1.5, z: me.z,
          vx: Math.max(-25, Math.min(25, +msg.vx || 0)),
          vy: Math.max(-5, Math.min(18, +msg.vy || 6)),
          vz: Math.max(-25, Math.min(25, +msg.vz || 0)),
          explodeAt: now + 2200,
        });
        broadcast(room, { type: 'thrown', kind, byId: me.id });
        break;
      }

      case 'ping': {
        ws.send(JSON.stringify({ type: 'pong', t: msg.t, serverTime: now }));
        break;
      }

      default:
        fail('Tipo de mensagem desconhecido: ' + msg.type);
    }
  });

  ws.on('close', () => {
    if (!room || !me) return;
    const wasHost = room.hostId === me.id;
    room.players.delete(me.id);
    const humans = [...room.players.values()].filter(p => !p.bot);
    if (humans.length === 0) {
      rooms.delete(room.code); // sala vazia some (bots não seguram sala)
      return;
    }
    // Quem caiu durante a partida é substituído por um bot.
    if (room.phase === 'playing') fillWithBots(room);
    // Host saiu: o próximo humano vira host, a partida NÃO cai.
    if (wasHost) room.hostId = humans[0].id;
    broadcast(room, { type: 'playerLeft', id: me.id, name: me.name });
    broadcast(room, roomState(room));
  });
});

httpServer.listen(PORT, () => {
  console.log('Caderno de Batalha — servidor ouvindo na porta ' + PORT);
});
