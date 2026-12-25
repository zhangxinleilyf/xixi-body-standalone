import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { KG_PER_LB } from '../web/workout-weight.js';

const root = process.cwd();
const work = await mkdtemp(join(tmpdir(), 'loopbody-weight-browser-'));
const profile = join(work, 'profile');
const { outputFiles } = await build({
  stdin: { contents: String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppContext } from './web/api';
import { RecordDialog } from './web/record';
import './web/styles.css'; import './web/shell.css'; import './web/journal.css'; import './web/record.css'; import './web/mobile.css';
const bench = {name:'杠铃卧推',muscle:'胸',equipment:'杠铃',sets:[{id:15,weight_kg:75.25,reps:8,rpe:7}]};
const walk = {name:'爬坡',muscle:'有氧',equipment:'有氧器械',sets:[{id:16,weight_kg:0,reps:1,duration_minutes:30}]};
window.requests=[];
window.fetch=async (path,options={})=>{
  if(options.method && options.method !== 'GET') window.requests.push({path,method:options.method,data:JSON.parse(options.body)});
  return new Response(JSON.stringify({ok:true,exercises:[bench,walk],result:{}}),{headers:{'Content-Type':'application/json'}});
};
const root=createRoot(document.getElementById('root'));
window.renderModal=kind=>{
  const ex=kind==='cardio'?walk:bench;
  const modal=kind==='training'?{type:'training',exercise:bench}: {type:'set',workout:{id:10},ex,...(kind==='edit'||kind==='cardio'?{set:ex.sets[0]}:{})};
  root.render(<AppContext.Provider value={{modal,date:'2026-12-25',go(){},done(){},close(){},revision:0}}><RecordDialog key={kind}/></AppContext.Provider>);
};
window.renderModal('training');
`, resolveDir: root, loader: 'jsx' },
  bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false
});
const assets=Object.fromEntries(outputFiles.map(file=>[file.path.split(/[\\/]/).at(-1),file.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const server=createServer((req,res)=>{const key=req.url.slice(1);if(!key){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}else if(assets[key]){res.setHeader('Content-Type',key.endsWith('.css')?'text/css':'text/javascript');res.end(assets[key]);}else{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port;
const edge=process.env.EDGE_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const child=spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,url],{windowsHide:true,stdio:'ignore'});
let ws;
try{
  let port;
  for(let i=0;i<80;i++){try{port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];break;}catch{await sleep(100);}}
  assert.ok(port,'Edge debug port');
  let tab;
  for(let i=0;i<30;i++){try{tab=(await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(t=>t.url.startsWith(url));if(tab)break;}catch{}await sleep(100);}
  assert.ok(tab,'test tab'); ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let seq=0; const pending=new Map(); ws.onmessage=e=>{const msg=JSON.parse(e.data);if(msg.id&&pending.has(msg.id)){const {r,j}=pending.get(msg.id);pending.delete(msg.id);msg.error?j(msg.error):r(msg.result);}};
  const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,{r,j});ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  for(let i=0;i<50;i++){if(await evaluate("!!document.querySelector('dialog[open] input[name=weightInput0]')"))break;await sleep(100);}
  const result=await evaluate(`(async()=>{
    const tick=()=>new Promise(r=>setTimeout(r,150));
    const btn=text=>[...document.querySelectorAll('button')].find(x=>x.textContent.includes(text));
    const set=(name,value)=>{const el=document.querySelector('input[name='+name+']');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));};
    const val=name=>document.querySelector('input[name='+name+']')?.value;
    btn('lb（磅）').click();await tick();set('weightInput0','100');await tick();
    const first=Number(val('weight0'));btn('再加一组').click();await tick();const copied=val('weightInput1');
    set('weightInput1','135');await tick();btn('kg（公斤）').click();await tick();const kg=[val('weightInput0'),val('weightInput1')];
    btn('lb（磅）').click();await tick();const lb=[val('weightInput0'),val('weightInput1')];
    const dialog=document.querySelector('dialog');const overflow=dialog.scrollWidth>dialog.clientWidth+2;
    document.querySelector('form').requestSubmit();await tick();
    const train=window.requests.at(-1);
    window.renderModal('edit');await tick();const old=val('weightInput0');btn('lb（磅）').click();await tick();const editLb=val('weightInput0');
    document.querySelector('form').requestSubmit();await tick();const edit=window.requests.at(-1);
    window.renderModal('add');await tick();btn('lb（磅）').click();await tick();set('weightInput0','60');await tick();document.querySelector('form').requestSubmit();await tick();const add=window.requests.at(-1);
    window.renderModal('cardio');await tick();const cardioHasUnits=!!document.querySelector('[aria-label="训练重量单位"]');
    return {first,copied,kg,lb,overflow,train,old,editLb,edit,add,cardioHasUnits};
  })()`);
  console.log(result);
  assert.equal(result.first,100*KG_PER_LB);
  assert.equal(result.copied,'100');
  assert.deepEqual(result.lb,['100','135']);
  assert.deepEqual(result.kg,['45.359','61.235']);
  assert.equal(result.overflow,false);
  assert.equal(result.train.method,'POST');
  assert.deepEqual(result.train.data.exercises[0].sets.map(s=>s.weight),[100*KG_PER_LB,135*KG_PER_LB]);
  assert.equal(result.old,'75.25');
  assert.equal(result.edit.method,'PATCH');
  assert.equal(result.edit.data.weight,75.25);
  assert.equal(result.add.method,'POST');
  assert.equal(result.add.data.weight,60*KG_PER_LB);
  assert.equal(result.cardioHasUnits,false);
  console.log('Mobile 390px: lb input, add/copy, kg/lb toggling, canonical save/edit, and cardio exclusion passed.');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+sep))await rm(work,{recursive:true,force:true}).catch(()=>{});}
