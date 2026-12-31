// V7.5: so Relogio/Piscina + minutes/killTarget do host.
const {spawn}=require('child_process'); const WebSocket=require('ws');
const PORT=18101, URL=process.env.TEST_WS_URL||`ws://127.0.0.1:${PORT}`;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function client(){const ws=new WebSocket(URL);ws.msgs=[];ws.on('message',d=>ws.msgs.push(JSON.parse(d)));
 ws.ready=new Promise(r=>ws.on('open',r));
 ws.wait=async(type,from=0,loops=100)=>{for(let i=0;i<loops;i++){const m=ws.msgs.slice(from).find(x=>x.type===type);if(m)return m;await sleep(50);}throw new Error('timeout '+type);};
 const raw=ws.send.bind(ws); ws.send=o=>raw(JSON.stringify(o)); return ws;}
(async()=>{
 const srv=process.env.TEST_WS_URL?null:spawn('node',['server.js'],{cwd:__dirname+'/..',env:{...process.env,PORT:String(PORT),CADERNO_LOCAL:'1'},stdio:'ignore'});
 let pass=0,total=0; const ok=(c,n)=>{total++;console.log((c?'ok':'FALHOU')+' - '+n);if(c)pass++;else process.exitCode=1;};
 try{ await sleep(800);
  const a=client(),b=client(); await Promise.all([a.ready,b.ready]);
  a.send({type:'create',name:'Diego',map:'piscina',minutes:3,killTarget:5});
  const w=await a.wait('welcome');
  ok(w.mapId==='piscina'&&w.mapIdx===1&&w.minutes===3&&w.killTarget===5,'create piscina+3min+meta5 ecoa welcome');
  b.send({type:'join',name:'Amigo',code:w.code});
  const wb=await b.wait('welcome');
  ok(wb.mapId==='piscina'&&wb.minutes===3&&wb.killTarget===5,'convidado recebe mapa/regras');
  let mark=b.msgs.length; b.send({type:'setRules',minutes:12,killTarget:30});
  ok(/criou a sala/.test((await b.wait('error',mark)).message),'convidado nao muda regras');
  mark=a.msgs.length; a.send({type:'setMap',map:'cantina'});
  ok(/Relógio ou Piscina/.test((await a.wait('error',mark)).message),'mapa antigo recusado');
  mark=a.msgs.length; a.send({type:'setMap',mapIdx:0});
  let room=await a.wait('room',mark);
  ok(room.mapId==='relogio'&&room.mapIdx===0,'setMap 0 = Relogio');
  mark=a.msgs.length; a.send({type:'setRules',minutes:5,killTarget:10});
  room=await a.wait('room',mark);
  ok(room.minutes===5&&room.killTarget===10&&room.goal===10,'setRules 5min/meta10 ecoa room');
  mark=a.msgs.length; a.send({type:'setRules',minutes:7,killTarget:10});
  await a.wait('error',mark); ok(true,'regra invalida recusada');
  a.send({type:'start',map:'piscina',minutes:3,killTarget:5,fillBots:true});
  const st=await a.wait('started');
  ok(st.mapId==='piscina'&&st.seconds===180&&st.goal===5&&st.minutes===3&&st.killTarget===5,'start piscina 180s meta5');
  const endP=a.wait('matchEnd',0,600);
  for(let i=0;i<160;i++){
    if(a.msgs.some(m=>m.type==='matchEnd')) break;
    const snap=[...a.msgs].reverse().find(m=>m.type==='snapshot');
    const me=snap&&snap.players.find(p=>p.id===w.id);
    const alvo=snap&&snap.players.find(p=>p.bot&&p.alive);
    if(me&&me.alive&&alvo){
      a.send({type:'state',x:me.x,y:0,z:me.z,yaw:Math.atan2(-(alvo.x-me.x),-(alvo.z-me.z)),pitch:0,weapon:'caneta'});
      await sleep(30); a.send({type:'shoot',weapon:'caneta',targetId:alvo.id,zone:'head'});
    }
    await sleep(150);
  }
  const end=await endP;
  ok(end.winnerId===w.id,'meta 5 encerra partida');
  const st2=await a.wait('started',a.msgs.length,200);
  ok(st2.mapId==='piscina'&&st2.seconds===180,'revanche mantem regras');
  a.close();b.close(); await sleep(300);
  const c=client(); await c.ready; c.send({type:'create',name:'Solo'});
  const wc=await c.wait('welcome');
  ok(wc.mapId==='relogio'&&wc.minutes===10&&wc.killTarget===20,'padrao Relogio 10min meta20');
  c.close(); console.log(pass+'/'+total);
 } finally { if(srv) srv.kill(); }
})();
