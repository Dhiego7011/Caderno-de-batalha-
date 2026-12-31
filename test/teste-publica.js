// Teste V8.1: sala publica/privada + discover + observador.
// Publica aparece no discover, privada nao; setVisibility so do host;
// observador nao ocupa vaga, nao entra em players/placar e recebe
// started/snapshot. Rode com: npm run test:publica
const { spawn } = require('child_process');
const WebSocket = require('ws');
const PORT = 3463;
const server = spawn('node', ['server.js'], {
  cwd: __dirname + '/..',
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const results = [];
function check(name, ok) { results.push([name, ok]); console.log((ok ? 'OK  ' : 'FALHOU  ') + name); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function client() {
  const ws = new WebSocket('ws://localhost:' + PORT);
  const inbox = [];
  ws.on('message', (raw) => inbox.push(JSON.parse(raw)));
  return { ws, inbox,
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
    } };
}
(async () => {
  try {
    await sleep(700);
    const host = client(), priv = client(), look = client(), guest = client(), spec = client();
    await Promise.all([host.opened, priv.opened, look.opened, guest.opened, spec.opened]);

    host.send({ type: 'create', name: 'Diego', visibility: 'public', map: 'piscina', minutes: 3, killTarget: 5 });
    const wPub = await host.waitLast('welcome', m => !!m.code);
    check('welcome ecoa visibility public', wPub.visibility === 'public' && wPub.spectator === false);
    priv.send({ type: 'create', name: 'Amigo' });
    const wPriv = await priv.waitLast('welcome', m => !!m.code);
    check('padrao e privada', wPriv.visibility === 'private');

    look.send({ type: 'discover' });
    const disc = await look.waitLast('rooms', m => Array.isArray(m.rooms));
    check('discover lista so a publica', disc.rooms.length === 1 && disc.rooms[0].code === wPub.code &&
      disc.rooms[0].visibility === 'public' && disc.rooms[0].host === 'Diego' &&
      disc.rooms[0].mapId === 'piscina' && disc.rooms[0].players === 1 && disc.rooms[0].max === 8 &&
      disc.rooms[0].phase === 'lobby');

    guest.send({ type: 'join', code: wPub.code, name: 'Convidado' });
    await guest.waitLast('welcome', m => m.code === wPub.code);
    guest.send({ type: 'setVisibility', visibility: 'private' });
    const err = await guest.waitLast('error', m => /visibilidade/.test(m.message || ''));
    check('convidado nao muda visibilidade', !!err);

    spec.send({ type: 'join', code: wPub.code, name: 'Olho', spectator: true });
    const wSpec = await spec.waitLast('welcome', m => m.code === wPub.code);
    check('welcome do observador marca spectator', wSpec.spectator === true);
    const room = await host.waitLast('room', m => (m.spectators || []).length === 1);
    check('room lista observador fora de players', room.players.length === 2 &&
      !room.players.some(p => p.name === 'Olho') &&
      room.spectators[0].name === 'Olho' && room.spectators[0].spectator === true &&
      room.visibility === 'public');

    host.send({ type: 'start' });
    const started = await spec.waitLast('started', m => m.players.length === 2);
    check('observador recebe started sem vaga/placar', started.spectators.length === 1 &&
      !started.players.some(p => p.name === 'Olho'));
    const snap = await spec.waitLast('snapshot', m => m.players.length === 2);
    check('observador recebe snapshot', snap.visibility === 'public' && snap.spectators.length === 1);
    spec.send({ type: 'shoot', weapon: 'caneta', targetId: started.players[0].id, zone: 'head' });
    spec.send({ type: 'throw', kind: 'grenade', vx: 1, vy: 6, vz: 0 });
    await sleep(300);
    check('observador nao atira nem arremessa',
      !host.inbox.some(m => m.type === 'shot' && m.byId === wSpec.id) &&
      !host.inbox.some(m => m.type === 'thrown' && m.byId === wSpec.id));

    host.send({ type: 'setVisibility', visibility: 'private' });
    await host.waitLast('room', m => m.visibility === 'private');
    look.inbox.length = 0;
    look.send({ type: 'discover' });
    const disc2 = await look.waitLast('rooms', m => Array.isArray(m.rooms));
    check('virar privada sai do discover', disc2.rooms.length === 0);
    host.send({ type: 'setVisibility', visibility: 'public' });
    await host.waitLast('room', m => m.visibility === 'public');
    look.inbox.length = 0;
    look.send({ type: 'discover' });
    const disc3 = await look.waitLast('rooms', m => m.rooms.length === 1);
    check('voltar a publica reaparece (em partida, pra observar)',
      disc3.rooms[0].phase === 'playing' && disc3.rooms[0].spectators === 1);

    spec.send({ type: 'leave' });
    await host.waitLast('room', m => (m.spectators || []).length === 0);
    check('observador sai sem deixar vaga', true);
    [host, priv, look, guest, spec].forEach(c => c.ws.close());
  } catch (e) {
    check('sem erro: ' + e.message, false);
  } finally {
    server.kill();
    const ok = results.filter(r => r[1]).length;
    console.log(`\n${ok}/${results.length} testes de sala publica/observador passaram`);
    process.exit(ok === results.length ? 0 : 1);
  }
})();
