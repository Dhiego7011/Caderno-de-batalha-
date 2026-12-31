// Teste de skin/personagem: A entra com skin, B vê no room/snapshot;
// skin inválida e cliente antigo (sem campo) viram 'aluno'; bots com
// desbloqueáveis variados; troca de skin no state reflete no snapshot.
// Rode com: npm run test:skin
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3459;
const SKINS = ['aluno', 'borracha', 'lapis', 'robo', 'ninja', 'pirata',
  'astronauta', 'mago', 'roboflash', 'atleta', 'gigante', 'alien',
  'miguel', 'yan', 'diego', 'rodrigo'];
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
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function client() {
  const ws = new WebSocket('ws://localhost:' + PORT);
  const inbox = [];
  ws.on('message', (raw) => inbox.push(JSON.parse(raw)));
  return {
    ws, inbox,
    send: (m) => ws.send(JSON.stringify(m)),
    opened: new Promise(r => ws.on('open', r)),
    // última mensagem do tipo (snapshots chegam 10x/s)
    last: (type) => [...inbox].reverse().find(m => m.type === type),
    async waitLast(type, pred, ms = 5000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const m = this.last(type);
        if (m && pred(m)) return m;
        await sleep(60);
      }
      throw new Error('timeout esperando ' + type);
    },
  };
}
const byName = (msg, name) => (msg.players || []).find(p => p.name === name);

(async () => {
  try {
    await sleep(700);
    const a = client(), b = client(), c = client();
    await Promise.all([a.opened, b.opened, c.opened]);

    a.send({ type: 'create', name: 'Diego', skin: 'rodrigo', fillBots: true });
    const welcome = await a.waitLast('welcome', m => !!m.code);
    check('sala criada', /^[A-Z0-9]{4}$/.test(welcome.code));

    b.send({ type: 'join', code: welcome.code, name: 'Amigo', skin: 'hacker-invalida' });
    await b.waitLast('welcome', m => m.code === welcome.code);
    c.send({ type: 'join', code: welcome.code, name: 'Antigo' }); // sem skin
    await c.waitLast('welcome', m => m.code === welcome.code);

    const room = await b.waitLast('room', m => m.players.length === 3);
    check('B vê a skin do A na lista da sala (rodrigo)',
      byName(room, 'Diego').skin === 'rodrigo');
    check('skin inválida vira aluno', byName(room, 'Amigo').skin === 'aluno');
    check('cliente antigo sem skin vira aluno', byName(room, 'Antigo').skin === 'aluno');

    a.send({ type: 'start' });
    const started = await b.waitLast('started', m => m.players.length === 8);
    check('started traz skin de todos (8 jogadores)',
      started.players.every(p => SKINS.includes(p.skin)));
    check('started: A continua rodrigo', byName(started, 'Diego').skin === 'rodrigo');
    const bots = started.players.filter(p => p.bot);
    check('bots com skins desbloqueáveis variadas (sem repetir)',
      bots.length === 5 && bots.every(p => p.skin !== 'aluno') &&
      new Set(bots.map(p => p.skin)).size === bots.length);

    const snap = await b.waitLast('snapshot', m => m.players.length === 8);
    check('snapshot: B vê A de rodrigo', byName(snap, 'Diego').skin === 'rodrigo');

    // Troca de personagem no meio da partida via state.
    const meA = byName(snap, 'Diego');
    a.send({ type: 'state', x: meA.x, y: 0, z: meA.z, yaw: 0, pitch: 0,
      crouch: false, weapon: 'caneta', skin: 'pirata' });
    const snap2 = await b.waitLast('snapshot',
      m => byName(m, 'Diego') && byName(m, 'Diego').skin === 'pirata');
    check('troca de skin no state reflete no snapshot', !!snap2);

    // State sem skin não apaga a atual; skin inválida no state vira aluno.
    a.send({ type: 'state', x: meA.x, y: 0, z: meA.z, yaw: 0, pitch: 0,
      crouch: false, weapon: 'caneta' });
    await sleep(350);
    check('state sem skin mantém a atual',
      byName(b.last('snapshot'), 'Diego').skin === 'pirata');
    a.send({ type: 'state', x: meA.x, y: 0, z: meA.z, yaw: 0, pitch: 0,
      crouch: false, weapon: 'caneta', skin: 'qualquer-coisa' });
    const snap3 = await b.waitLast('snapshot',
      m => byName(m, 'Diego') && byName(m, 'Diego').skin === 'aluno');
    check('skin inválida no state vira aluno', !!snap3);

    a.ws.close(); b.ws.close(); c.ws.close();
  } catch (e) {
    check('sem erro: ' + e.message, false);
  } finally {
    server.kill();
    const ok = results.filter(r => r[1]).length;
    console.log(`\n${ok}/${results.length} testes de skin passaram`);
    process.exit(ok === results.length ? 0 : 1);
  }
})();
