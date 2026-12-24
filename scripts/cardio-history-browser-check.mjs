import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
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
import {Library} from './web/insights';
import './web/styles.css'; import './web/shell.css'; import './web/insights.css'; import './web/mobile.css';
const cardio={id:1,name:'测试坡走',muscle:'有氧',equipment:'有氧器械',public_exercise_id:1};
const lift={id:2,name:'测试卧推',muscle:'胸',equipment:'杠铃',public_exercise_id:2,primary_muscles:['chest']};
const cardioRow={date:'2026-12-24',workoutId:1,title:'爬坡',sessions:1,recordedMinutes:40,estimatedMinutes:null,
  durationMinutes:40,netKcal:428.8,acsmSessions:1,estimateSources:['acsm_walk'],notes:['实际记录'],parameters:{incline_percent:15,speed_kmh:5.3,distance_km:3.533},segments:[{metrics:{incline_percent:15,speed_kmh:5.3,distance_km:3.533},durationMinutes:40,estimated:false,estimateSource:'acsm_walk'}]};
const liftRow={date:'2026-12-24',workoutId:2,title:'胸训',workingSets:1,volumeKg:500,maxWeightKg:100,e1rmKg:116.7,
 sets:[{index:1,weightKg:100,effectiveKg:100,reps:5,note:''}]};
const root=createRoot(document.getElementById('root'));
window.fetch=async(path,opts={})=>{
  path=String(path);const q=new URL(path,location.origin).searchParams;let result={ok:true};
  if(path.includes('exercise-history')){
    const isCardio=q.get('name')===cardio.name, row=isCardio?cardioRow:liftRow;
    result={...result,exercise:isCardio?cardio:lift,year:'all',years:[2026]};
    if(q.get('view')==='history'){result.rows=[row];result.total=1;result.pages=1;result.page=1;}
    else {result.summary={...row,days:1};result.points=[row];}
  }else if(path.includes('exercise-reference'))result={...result,reference:null};
  else if(path.includes('/exercises'))result={...result,exercises:[cardio,lift]};
  return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
};
window.render=()=>root.render(<AppContext.Provider value={{user:{role:'member',readOnly:false},revision:0,go(){},done(){},open(){}}}><Library/></AppContext.Provider>);
document.documentElement.dataset.theme='light';
window.render();
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const picture=await readFile(join(root,'data/img/food/米饭.jpg'));
const server=createServer((req,res)=>{let k=req.url.split('?')[0].slice(1);if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}
 else if(k.endsWith('preview.jpg')){res.setHeader('Content-Type','image/jpeg');res.end(picture);}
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
 const button=text=>"[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==="+JSON.stringify(text)+")";
 const detail=()=>evaluate("document.querySelector('dialog').innerText");
 await waitFor("document.body.textContent.includes('测试坡走')");
 await evaluate("document.querySelectorAll('.exercise-browser__item')[0].click()");
 await waitFor("Boolean(" + button('训练历史') + ")");
 await evaluate(button('训练历史')+".click()");
 await waitFor("document.body.textContent.includes('速度 5.3 km/h')");
 let content=await detail(); for(const text of ['坡度 15%','速度 5.3 km/h','估算净消耗','ACSM','记录时长']) assert.ok(content.includes(text),text);
 assert.doesNotMatch(content,/容量|最大重量|正式组|有效重量|1RM/);
 await evaluate(button('统计图表')+".click()");
 await waitFor("document.body.textContent.includes('训练次数')");
 content=await detail();for(const text of ['训练次数','累计时长','估算净消耗','坡度','速度','距离'])assert.ok(content.includes(text),text);
 assert.doesNotMatch(content,/容量|组数|最大重量|1RM/);
 await evaluate("document.querySelector('dialog button[aria-label=关闭]').click()");
 await evaluate("document.querySelectorAll('.exercise-browser__item')[1].click()");
 await waitFor("Boolean("+button('训练历史')+")");
 await evaluate(button('训练历史')+".click()");
 await waitFor("document.body.textContent.includes('有效重量')");
 await evaluate(button('统计图表')+".click()");
 await waitFor("document.body.textContent.includes('1RM预测')");
 content=await detail();for(const text of ['容量','组数','最大重量','1RM预测'])assert.ok(content.includes(text),text);
 assert.doesNotMatch(content,/训练次数|估算净消耗/);
 console.log('Cardio and strength history browser checks passed');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
