// Teste de mascote (V7.9): A entra com gato, B vê pet/mascote no
// room/started/snapshot; mascote inválido e cliente antigo viram '';
// troca/tirar mascote no state reflete no snapshot; bots variados.
// Rode com: npm run test:pet
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3461;
const PETS = ['', 'gato', 'cachorro', 'papagaio'];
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

    a.send({ type: 'create', name: 'Diego', pet: 'gato', mascote: 'gato', fillBots: true });
    const welcome = await a.waitLast('welcome', m => !!m.code);
    check('sala criada', /^[A-Z0-9]{4}$/.test(welcome.code));
    check('welcome ecoa pet do dono', welcome.pet === 'gato' && welcome.mascote === 'gato');

    b.send({ type: 'join', code: welcome.code, name: 'Amigo', mascote: 'papagaio' });
    await b.waitLast('welcome', m => m.code === welcome.code);
    c.send({ type: 'join', code: welcome.code, name: 'Antigo', pet: 'dragao' });
    await c.waitLast('welcome', m => m.code === welcome.code);

    const room = await b.waitLast('room', m => m.players.length === 3);
    check('B vê gato do A no room (pet+mascote)',
      byName(room, 'Diego').pet === 'gato' && byName(room, 'Diego').mascote === 'gato');
    check('alias mascote no join vira papagaio', byName(room, 'Amigo').pet === 'papagaio');
    check('mascote inválido vira nenhum', byName(room, 'Antigo').pet === '');

    a.send({ type: 'start' });
    const started = await b.waitLast('started', m => m.players.length === 8);
    check('started traz pet válido de todos',
      started.players.every(p => PETS.includes(p.pet) && p.mascote === p.pet));
    check('started: A continua de gato', byName(started, 'Diego').pet === 'gato');
    const bots = started.players.filter(p => p.bot);
    check('alguns bots com mascote', bots.some(p => p.pet !== ''));

    const snap = await b.waitLast('snapshot', m => m.players.length === 8);
    check('snapshot: B vê gato do A', byName(snap, 'Diego').pet === 'gato');

    const meA = byName(snap, 'Diego');
    a.send({ type: 'state', x: meA.x, y: 0, z: meA.z, yaw: 0, pitch: 0,
      crouch: false, weapon: 'caneta', pet: 'cachorro', mascote: 'cachorro' });
    const snap2 = await b.waitLast('snapshot',
      m => byName(m, 'Diego') && byName(m, 'Diego').pet === 'cachorro');
    check('troca de mascote no state reflete no snapshot', !!snap2);

    a.send({ type: 'state', x: meA.x, y: 0, z: meA.z, yaw: 0, pitch: 0,
      crouch: false, weapon: 'caneta' });
    await sleep(350);
    check('state sem pet mantém o atual',
      byName(b.last('snapshot'), 'Diego').pet === 'cachorro');

    a.send({ type: 'state', x: meA.x, y: 0, z: meA.z, yaw: 0, pitch: 0,
      crouch: false, weapon: 'caneta', pet: '', mascote: '' });
    const snap3 = await b.waitLast('snapshot',
      m => byName(m, 'Diego') && byName(m, 'Diego').pet === '');
    check('pet vazio no state tira o mascote', !!snap3);

    a.ws.close(); b.ws.close(); c.ws.close();
  } catch (e) {
    check('sem erro: ' + e.message, false);
  } finally {
    server.kill();
    const ok = results.filter(r => r[1]).length;
    console.log(`\n${ok}/${results.length} testes de mascote passaram`);
    process.exit(ok === results.length ? 0 : 1);
  }
})();
