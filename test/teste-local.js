// Teste local: sobe o servidor, conecta 2 clientes, cria sala, entra,
// começa a partida e confere as mensagens principais.
// Rode com: npm test
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3456;
const server = spawn('node', ['server.js'], {
  cwd: __dirname + '/..',
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const results = [];
function check(name, ok) {
  results.push([name, ok]);
  console.log((ok ? 'OK  ' : 'FALHOU  ') + name);
}

function client() {
  const ws = new WebSocket('ws://localhost:' + PORT);
  const waiters = [];
  const inbox = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].type === msg.type && (!waiters[i].pred || waiters[i].pred(msg))) {
        waiters[i].resolve(msg); waiters.splice(i, 1);
      }
    }
  });
  return {
    ws,
    inbox,
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor: (type, ms = 4000, pred = null) => {
      const found = inbox.find(m => m.type === type && (!pred || pred(m)));
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timeout esperando ' + type)), ms);
        waiters.push({ type, pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
      });
    },
    opened: new Promise(r => ws.on('open', r)),
  };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  try {
    await sleep(700); // servidor subir

    // /health
    const health = await (await fetch('http://localhost:' + PORT + '/health')).json();
    check('GET /health responde ok', health.ok === true);

    const diego = client();
    const amigo = client();
    await Promise.all([diego.opened, amigo.opened]);
    check('2 clientes conectaram via WebSocket', true);

    diego.send({ type: 'create', name: 'Diego', fillBots: true });
    const welcome = await diego.waitFor('welcome');
    check('sala criada com código de 4 letras', /^[A-Z0-9]{4}$/.test(welcome.code));

    amigo.send({ type: 'join', code: welcome.code, name: 'Amigo' });
    const welcome2 = await amigo.waitFor('welcome');
    check('amigo entrou na sala com o código', welcome2.code === welcome.code);

    const roomMsg = await diego.waitFor('room');
    check('lista da sala chegou', Array.isArray(roomMsg.players));

    diego.send({ type: 'ping', t: 123 });
    const pong = await diego.waitFor('pong');
    check('ping/pong funciona', pong.t === 123);

    diego.send({ type: 'start' });
    const started = await amigo.waitFor('started');
    check('partida começou nos dois clientes', !!started.map);
    check('bots completaram até 8 jogadores', started.players.length === 8);
    check('meta de 20 eliminações / 600s', started.goal === 20 && started.seconds === 600);

    // Movimento + snapshot (posições reais do spawn: teleporte no
    // state agora anda parcial, então nada de pular pro centro)
    const spawnDiego = started.players.find(p => p.id === welcome.id);
    diego.send({ type: 'state', x: spawnDiego.x, y: 0, z: spawnDiego.z, yaw: 0, pitch: 0, crouch: false, weapon: 'caneta' });
    const snap = await amigo.waitFor('snapshot');
    check('snapshot de estado sincronizado chegou', snap.players.length === 8 && snap.timeLeft > 0);

    // Tiro autoritativo: Diego acerta o amigo no tronco (34 de dano, pistola V7.0),
    // mirando pelas posições reais do snapshot mais recente.
    const snap2 = amigo.inbox.filter(m => m.type === 'snapshot').pop();
    const posD = snap2.players.find(p => p.id === welcome.id);
    const posA = snap2.players.find(p => p.id === welcome2.id);
    const aimYaw = Math.atan2(-(posA.x - posD.x), -(posA.z - posD.z));
    diego.send({ type: 'state', x: posD.x, y: 0, z: posD.z, yaw: aimYaw, pitch: 0, weapon: 'caneta' });
    amigo.send({ type: 'state', x: posA.x, y: 0, z: posA.z, yaw: 0, pitch: 0, weapon: 'caneta' });
    await sleep(250);
    diego.send({ type: 'shoot', weapon: 'caneta', targetId: welcome2.id, zone: 'torso' });
    // Filtra o tiro do Diego: os bots também atiram no amigo durante o
    // teste, e o primeiro 'hit' da caixa pode ser de um bot (flaky).
    const hit = await amigo.waitFor('hit', 4000,
      m => m.byId === welcome.id && m.targetId === welcome2.id);
    check('dano autoritativo no tronco = 34', hit.damage === 34 && hit.hp < 100);

    // Granada
    diego.send({ type: 'throw', kind: 'grenade', vx: 3, vy: 6, vz: 3 });
    const thrown = await amigo.waitFor('thrown');
    check('granada arremessada foi avisada', thrown.kind === 'grenade');
    const explosion = await amigo.waitFor('explosion', 5000);
    check('granada explodiu no servidor', explosion.kind === 'grenade');

    // Código errado
    const perdido = client();
    await perdido.opened;
    perdido.send({ type: 'join', code: 'ZZZZ', name: 'Perdido' });
    const err = await perdido.waitFor('error');
    check('código errado recebe erro claro', /não encontrada/i.test(err.message));

    diego.ws.close(); amigo.ws.close(); perdido.ws.close();
  } catch (e) {
    check('teste completou sem exceção (' + e.message + ')', false);
  } finally {
    server.kill();
    const failed = results.filter(([, ok]) => !ok);
    console.log('\n' + (results.length - failed.length) + '/' + results.length + ' verificações passaram.');
    process.exit(failed.length ? 1 : 0);
  }
})();
