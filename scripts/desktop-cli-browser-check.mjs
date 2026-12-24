import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCliDetector } from '../desktop/cli-detection.mjs';

// Real panel, real scan controller, fake CLI probes. No model quota or account binding.
const panel = (await readFile(new URL('../desktop/panel.html',import.meta.url),'utf8'))
  .replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
  .replace('<script src="panel.js"></script>','<script src="fixture.js"></script><script src="panel.js"></script>');
const js = await readFile(new URL('../desktop/panel.js',import.meta.url));
const css = await readFile(new URL('../desktop/panel.css',import.meta.url));
const calls = [];
const detector = createCliDetector({
  discover: async function* (signal) {
    for (const path of ['cli-a','cli-b','cli-c']) { if(signal.aborted)return;yield {path,source:path}; }
  },
  probe: async (row,options,signal,update)=>{
    calls.push(row.path);
    update({version:'v1'});
    if(row.path==='cli-b') await sleep(3000,undefined,{signal});
    return {...options,home:'test'};
  },
});
let lastChoice;
const fixture = `
let cb, statusCb, timer;
async function call(action,data){const r=await fetch('/rpc/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data??{})});return r.json();}
async function poll(){const s=await call('snapshot'); cb?.(s);}
window.loopBodyDesktop = {
  state:async()=>({site:'https://example.invalid',phase:'offline',status:'offline',detection:await call('snapshot'),hasBinding:false}),
  onStatus:fn=>{statusCb=fn},onCandidates:fn=>{cb=fn;timer=setInterval(poll,50)},onTheme:()=>{},
  detect:async options=>{await call('detect',options);await poll()},
  stopDetect:async()=>{await call('stop');await poll()},resetDetect:async()=>{await call('reset');await poll()},
  start:async id=>{statusCb?.({phase:'starting',message:'正在连接'});await call('start',id);statusCb?.({phase:'online',message:'在线',hasBinding:true})},
  open:async()=>{},close:async()=>{},stop:async()=>{},reconnect:async()=>{}
};
`;
const server = createServer(async (req,res)=>{
  const key=req.url.split('?')[0];
  if(key.startsWith('/rpc/')){
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');
    const action=key.slice(5);
    let result;
    try {
      if(action==='snapshot')result=detector.snapshot();
      else if(action==='detect')await detector.run(body);
      else if(action==='stop')await detector.stop();
      else if(action==='reset'){await detector.stop();detector.clear();}
      else if(action==='start'){await detector.stop();lastChoice=detector.choice(body);assert.ok(lastChoice);detector.clear();}
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result??{}));
    } catch(e){res.writeHead(500).end(JSON.stringify({error:e.message}));}
    return;
  }
  if(key==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(panel);}
  else if(key==='/panel.js'||key==='/fixture.js'){res.setHeader('Content-Type','application/javascript');res.end(key==='/panel.js'?js:fixture);}
  else if(key==='/panel.css'){res.setHeader('Content-Type','text/css');res.end(css);}
  else res.writeHead(404).end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port+'/?setup=embedded';
const profile=await mkdtemp(join(tmpdir(),'loopbody-cli-browser-'));
const browser=process.env.EDGE_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const child=spawn(browser,['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,url],{windowsHide:true,stdio:'ignore'});
let ws;
try {
  let port;
  for(let i=0;i<100&&!port;i++){try{port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];}catch{await sleep(100);}}
  assert.ok(port);
  let tab;
  for(let i=0;i<40&&!tab;i++){try{tab=(await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(t=>t.url===url);}catch{}if(!tab)await sleep(100);}
  assert.ok(tab);ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let seq=0;const pending=new Map();
  ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.id&&pending.has(m.id)){const {r,j}=pending.get(m.id);pending.delete(m.id);m.error?j(m.error):r(m.result);}};
  const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,{r,j});ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  async function until(expression){for(let i=0;i<120;i++){if(await evaluate(expression))return;await sleep(50);}throw Error('State not reached: '+expression);}
  const click=id=>evaluate("document.getElementById('"+id+"').click()");
  await until("!!document.getElementById('detect')&&!document.getElementById('detect').disabled");
  await click('detect');
  await until("document.getElementById('detect').textContent==='继续检测其他 CLI'&&!document.getElementById('start').disabled");
  assert.deepEqual(calls,['cli-a']);assert.ok(await evaluate("document.querySelector('input[name=cli]').checked"));
  await click('detect');
  await until("!!document.querySelector('.cli-candidate[data-state=checking]')");
  assert.equal(await evaluate("document.getElementById('start').disabled"),false);
  assert.equal(await evaluate("document.getElementById('stopDetect').hidden"),false);
  await click('stopDetect');
  await until("document.getElementById('stopDetect').hidden&&!document.getElementById('start').disabled");
  assert.deepEqual(calls,['cli-a','cli-b']);
  assert.ok(await evaluate("document.querySelector('input[name=cli]:checked').closest('label').dataset.state==='ready'"));
  await click('detect');
  await until("!!document.querySelector('.cli-candidate[data-state=checking]')");
  await click('start');
  await until("document.getElementById('status').textContent==='已连接'");
  assert.equal(lastChoice.path,'cli-a');assert.deepEqual(calls,['cli-a','cli-b','cli-b']);
  assert.equal(detector.running,false);
  console.log('真实连接器面板：首个成功自动暂停、继续扫描、手动停止、扫描中选择已通过 CLI 并连接，全部通过。');
} finally {
  await detector.stop();ws?.close();child.kill();server.closeAllConnections();await new Promise(r=>server.close(r));
  await sleep(300);await rm(profile,{recursive:true,force:true}).catch(()=>{});
}
