// Escolha de mapa no multiplayer: create/setMap/start (host), 10 mapas
// validados, eco em welcome/room/started e revanche mantém o escolhido.
// Sem TEST_WS_URL, sobe o server.js local; com TEST_WS_URL, testa um
// servidor já no ar (ex.: anfitrião nativo Java na 8080).
const {spawn}=require('child_process'); const WebSocket=require('ws');
const PORT=18101, URL=process.env.TEST_WS_URL||`ws://127.0.0.1:${PORT}`;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function client(){const ws=new WebSocket(URL);ws.msgs=[];ws.on('message',d=>ws.msgs.push(JSON.parse(d)));
 ws.ready=new Promise(r=>ws.on('open',r));
 ws.wait=async(type,from=0,loops=100)=>{for(let i=0;i<loops;i++){const m=ws.msgs.slice(from).find(x=>x.type===type);if(m)return m;await sleep(50);}throw new Error('timeout '+type+' '+JSON.stringify(ws.msgs.slice(-6)));};
 const raw=ws.send.bind(ws); ws.send=o=>raw(JSON.stringify(o)); return ws;}
(async()=>{
 const srv=process.env.TEST_WS_URL?null:spawn('node',['server.js'],{cwd:__dirname+'/..',env:{...process.env,PORT:String(PORT),CADERNO_LOCAL:'1'},stdio:'ignore'});
 let pass=0; const ok=(c,n)=>{console.log((c?'ok':'FALHOU')+' - '+n);if(c)pass++;else process.exitCode=1;};
 try{ await sleep(800);
  const a=client(),b=client(); await Promise.all([a.ready,b.ready]);
  a.send({type:'create',name:'Diego',map:'cantina'});
  const w=await a.wait('welcome');
  ok(w.map==='Cantina'&&w.mapId==='cantina'&&w.mapIdx===2&&w.mapChosen===true,'create map=cantina ecoa no welcome');
  b.send({type:'join',name:'Amigo',code:w.code});
  const wb=await b.wait('welcome');
  ok(wb.mapId==='cantina','convidado recebe o mapa escolhido no welcome');
  // convidado não troca
  let mark=b.msgs.length; b.send({type:'setMap',map:'telhado'});
  const err=await b.wait('error',mark);
  ok(/criou a sala/.test(err.message),'convidado não pode escolher mapa');
  // host troca por nome com acento; inválido não muda
  mark=a.msgs.length; a.send({type:'setMap',map:'Corredor da Escola'});
  let room=await a.wait('room',mark);
  ok(room.map==='Corredor da Escola'&&room.mapId==='corredor','host setMap por nome ecoa no room');
  mark=a.msgs.length; a.send({type:'setMap',map:'mapa-que-nao-existe'});
  await a.wait('error',mark);
  mark=a.msgs.length; a.send({type:'setMap',mapIdx:7});
  room=await a.wait('room',mark);
  ok(room.map==='Farmácia'&&room.mapId==='farmacia'&&room.mapIdx===7,'inválido ignorado; setMap índice 7 = Farmácia');
  mark=a.msgs.length; a.send({type:'setMap',mapIdx:8});
  room=await a.wait('room',mark);
  ok(room.map==='Relógio'&&room.mapId==='relogio'&&room.mapIdx===8,'setMap índice 8 = Relógio');
  mark=a.msgs.length; a.send({type:'setMap',map:'piscina'});
  room=await a.wait('room',mark);
  ok(room.map==='Piscina'&&room.mapId==='piscina'&&room.mapIdx===9,'setMap piscina = índice 9');
  // start pode trocar e ecoa no started
  a.send({type:'start',mapIdx:9,fillBots:true});
  const st=await a.wait('started');
  ok(st.map==='Piscina'&&st.mapId==='piscina'&&st.mapIdx===9&&st.players.length===8,'start mapIdx=9 Piscina ecoa no started');
  // revanche mantém: host elimina 20 (headshot caneta nos bots) e o
  // matchEnd anuncia o MESMO mapa; a revanche automática idem.
  const endP=a.wait('matchEnd',0,900);
  for(let i=0;i<240;i++){
    if(a.msgs.some(m=>m.type==='matchEnd')) break;
    const snap=[...a.msgs].reverse().find(m=>m.type==='snapshot');
    const me=snap&&snap.players.find(p=>p.id===w.id);
    const alvo=snap&&snap.players.find(p=>p.bot&&p.alive);
    if(me&&me.alive&&alvo){
      const yaw=Math.atan2(-(alvo.x-me.x),-(alvo.z-me.z));
      a.send({type:'state',x:me.x,y:0,z:me.z,yaw,pitch:0,weapon:'caneta'});
      await sleep(30);
      a.send({type:'shoot',weapon:'caneta',targetId:alvo.id,zone:'head'});
    }
    await sleep(150);
  }
  const end=await endP;
  ok(end.nextMap==='Piscina'&&end.nextMapId==='piscina','matchEnd: revanche mantém o mapa escolhido');
  const mark2=a.msgs.length;
  const st2=await a.wait('started',mark2,200);
  ok(st2.mapId==='piscina','revanche automática começa no mesmo mapa');
  a.close();b.close(); await sleep(300);
  // sem escolha: padrão Pátio, mapChosen=false (rodízio segue)
  const c=client(); await c.ready;
  c.send({type:'create',name:'Solo'});
  const wc=await c.wait('welcome');
  ok(wc.mapId==='patio'&&wc.mapChosen===false,'create sem mapa: Pátio padrão, sem escolha');
  c.close();
  console.log(pass+'/11');
 } finally { if(srv) srv.kill(); }
})();
