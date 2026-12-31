// Teste de regeneração (V8.0): vida só volta PARADO. B leva tiro,
// corre por >3,2s sem curar, para e aí sim regenera.
// Rode com: npm run test:regen
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3462;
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
    async waitLast(type, pred, ms = 6000) {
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
    const a = client(), b = client();
    await Promise.all([a.opened, b.opened]);
    a.send({ type: 'create', name: 'Atirador' });
    const welcome = await a.waitLast('welcome', m => !!m.code);
    b.send({ type: 'join', code: welcome.code, name: 'Alvo' });
    await b.waitLast('welcome', m => m.code === welcome.code);
    a.send({ type: 'start' });
    const started = await b.waitLast('started', m => m.players.length === 2);
    const alvo = byName(started, 'Alvo');

    // Mira do spawn real de A pro spawn real de B (sem teleporte).
    const atirador = byName(started, 'Atirador');
    const yaw = Math.atan2(-(alvo.x - atirador.x), -(alvo.z - atirador.z));
    a.send({ type: 'state', x: atirador.x, y: 0, z: atirador.z, yaw, pitch: 0, weapon: 'caneta' });
    b.send({ type: 'state', x: alvo.x, y: 0, z: alvo.z, yaw: 0, pitch: 0, weapon: 'caneta' });
    await sleep(300);
    a.send({ type: 'shoot', weapon: 'caneta', targetId: alvo.id, zone: 'torso' });
    const hurt = await b.waitLast('snapshot', m => byName(m, 'Alvo').hp < 100);
    const hpHurt = byName(hurt, 'Alvo').hp;
    check('B levou dano (hp ' + hpHurt + ')', hpHurt === 66);

    // Correndo (5 u/s) por 5s: passa o delay de 3,2s e NÃO cura.
    let x = alvo.x, dir = 1;
    for (let i = 0; i < 50; i++) {
      x += dir * 0.5;
      if (x > alvo.x + 10 || x < alvo.x - 10) dir *= -1;
      b.send({ type: 'state', x, y: 0, z: alvo.z, yaw: 0, pitch: 0, weapon: 'caneta' });
      await sleep(100);
    }
    const afterRun = b.last('snapshot');
    check('correndo não regenera (hp ' + byName(afterRun, 'Alvo').hp + ')',
      byName(afterRun, 'Alvo').hp === hpHurt);

    // Parado: regenera.
    b.send({ type: 'state', x, y: 0, z: alvo.z, yaw: 0, pitch: 0, weapon: 'caneta' });
    await sleep(2000);
    const afterStop = b.last('snapshot');
    check('parado regenera (hp ' + byName(afterStop, 'Alvo').hp + ')',
      byName(afterStop, 'Alvo').hp > hpHurt);
  } catch (err) {
    check('sem exceção: ' + err.message, false);
  } finally {
    server.kill();
    const passed = results.filter(r => r[1]).length;
    console.log('\n' + passed + '/' + results.length + ' testes de regen passaram');
    process.exit(passed === results.length ? 0 : 1);
  }
})();
