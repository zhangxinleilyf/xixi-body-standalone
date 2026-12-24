import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const work=await mkdtemp(join(tmpdir(),'loopbody-record-browser-'));
const root=process.cwd();
const edge=process.env.EDGE_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile=join(work,'profile');
const {outputFiles}=await build({stdin:{contents: String.raw`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AppContext} from './web/api';
import {Training} from './web/journal';
import {RecordDialog} from './web/record';
import './web/styles.css';import './web/shell.css';import './web/journal.css';import './web/record.css';import './web/mobile.css';
const cardio={exercise_id:1,name:'爬坡',muscle:'有氧',equipment:'有氧器械',met:8,isPr:true,volume:25,burn:429,sets:[
  {id:1,reps:1,weight_kg:0,effective_kg:0,duration_minutes:40,cardio_metrics:{incline_percent:15,speed_kmh:5.3},cardio_net_kcal:429},
  {id:2,reps:10,weight_kg:0,effective_kg:0,duration_minutes:null,cardio_metrics:null,note:'原备注：旧记录'}]};
const strength={exercise_id:2,name:'卧推',muscle:'胸',equipment:'杠铃',met:5,volume:800,burn:40,sets:[{id:3,reps:10,weight_kg:80,effective_kg:80}]};
const bike={...cardio,exercise_id:3,name:'单车',sets:[{id:4,duration_minutes:30,cardio_metrics:{power_watts:120,cadence_rpm:55}}]};
const swim={...cardio,exercise_id:4,name:'游泳',sets:[{id:5,duration_minutes:25,cardio_metrics:{distance_km:0.8,pool_length_m:25}}]};
const day={workouts:[{id:7,title:'测试训练',exercises:[cardio,strength,bike,swim]}],sets:3,volume:.825,burn:{kcal:469}};
window.fetch=async(path,opts={})=>new Response(JSON.stringify(String(path).includes('/stats')?{ok:true,parts:[]}:{ok:true,workout:day}),{headers:{'Content-Type':'application/json'}});
const root=createRoot(document.getElementById('root'));
function render(modal=null){root.render(<AppContext.Provider value={{modal,user:{readOnly:false},date:'2026-12-24',page:'training',go(){},done(){},close(){render()},open(type,data){render({type,...data})},revision:0}}><Training/>{modal?.type==='set'&&<RecordDialog/>}</AppContext.Provider>);}
render();
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const server=createServer((req,res)=>{let k=req.url.split('?')[0].slice(1);if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html)}
 else if(contents[k]){res.setHeader('Content-Type',k.endsWith('.css')?'text/css':'text/javascript');res.end(contents[k]);}
 else{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port;
const child=spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,url],{windowsHide:true,stdio:'ignore'});
let ws;
try{
 const portFile=join(profile,'DevToolsActivePort');let port;
 for(let i=0;i<100;i++){try{port=(await readFile(portFile,'utf8')).split(/\r?\n/)[0];break}catch{await sleep(100)}}
 assert.ok(port,'headless Edge debug port');
 let tabs;
 for(let i=0;i<30;i++){try{tabs=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());if(tabs.some(t=>t.url.startsWith(url)))break;}catch{}await sleep(100);}
 const tab=tabs.find(t=>t.url.startsWith(url)); assert.ok(tab);
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map();
 ws.onmessage=event=>{const m=JSON.parse(event.data);if(m.id&&pending.has(m.id)){const {r,j}=pending.get(m.id);pending.delete(m.id);m.error?j(m.error):r(m.result);}};
 const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,{r,j});ws.send(JSON.stringify({id,method,params}));});
 const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 async function waitFor(expression){for(let i=0;i<100;i++){if(await evaluate(expression))return;await sleep(100);}throw Error('timeout '+expression);}
 await waitFor("document.querySelectorAll('.exercise').length===4");
 const cardio=await evaluate("document.querySelectorAll('.exercise')[0].innerText");
 for(const text of ['爬坡','40 分钟','15 %','5.3 km/h','时长未记录','原备注：旧记录']) assert.ok(cardio.includes(text),text+' '+cardio);
 assert.doesNotMatch(cardio,/重量|次数|e1RM|新纪录|10 次|组/);
 const strength=await evaluate("document.querySelectorAll('.exercise')[1].innerText");
 assert.match(strength,/重量/);assert.match(strength,/次数/);assert.match(strength,/e1RM/);
 for(const [i,metric] of [[2,'120 W'],[3,'25 m']]){const content=await evaluate("document.querySelectorAll('.exercise')["+i+"].innerText");assert.ok(content.includes(metric));assert.doesNotMatch(content,/重量|e1RM|组/);}
 await evaluate("document.querySelectorAll('.exercise')[0].querySelectorAll('.cardio-log-segment button[aria-label^=编辑]')[1].click()");
 await waitFor("Boolean(document.querySelector('dialog input[name=cardio_incline_percent]'))");
 assert.equal(await evaluate("document.querySelector('dialog input[name=durationMinutes]').value"),'');
 assert.equal(await evaluate("document.querySelector('dialog input[name=cardio_incline_percent]').value"),'');
 assert.equal(await evaluate("Boolean(document.querySelector('dialog input[name=weight0]'))"),false);
 await evaluate("document.querySelector('dialog button[aria-label=关闭]').click()");
 await evaluate("document.querySelectorAll('.exercise')[0].querySelectorAll('.cardio-log-segment button[aria-label^=编辑]')[0].click()");
 await waitFor("Boolean(document.querySelector('dialog input[name=cardio_speed_kmh]'))");
 assert.equal(await evaluate("document.querySelector('dialog input[name=durationMinutes]').value"),'40');
 assert.equal(await evaluate("document.querySelector('dialog input[name=cardio_incline_percent]').value"),'15');
 assert.equal(await evaluate("document.querySelector('dialog input[name=cardio_speed_kmh]').value"),'5.3');
 console.log('Daily cardio journal mixed and legacy browser checks passed');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
