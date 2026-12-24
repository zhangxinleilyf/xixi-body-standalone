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
import {FoodLibrary} from './web/insights';
import './web/styles.css'; import './web/shell.css'; import './web/insights.css'; import './web/mobile.css';
const food={name:'宫保鸡丁',catalogKey:'宫保鸡丁',publicFood:true,hasNutrition:true,kcal:170,publicImage:null,image:null};
const personal={name:'私人食物',catalogKey:'私人食物',hasNutrition:false};
const root=createRoot(document.getElementById('root'));
window.requests=[];
window.phase='generating';window.pollFailure=false;
window.fetch=async(path,opts={})=>{
  path=String(path);let result={ok:true};
  if(path.includes('food-library'))result={...result,foods:[food,personal],total:2,page:1,pages:1};
  else if(path.endsWith('/devices'))result={...result,devices:[{id:'dev',name:'ZXL',online:true,imageGenerationSupported:true}]};
  else if(path.includes('/jobs?'))result={...result,job:null};
  else if(path.endsWith('/jobs')&&opts.method==='POST'){window.requests.push(JSON.parse(opts.body));result={...result,id:'job1',status:'running',stage:'preparing',elapsedSeconds:0};}
  else if(path.endsWith('/jobs/job1')){
    if(window.pollFailure)return new Response(JSON.stringify({ok:false,error:'网络异常'}),{status:503});
    result={...result,id:'job1',status:window.phase==='draft'?'draft':'running',stage:window.phase,elapsedSeconds:65,previewUrl:window.phase==='draft'?'/preview.jpg':null};
  }else if(path.endsWith('/publish')){window.requests.push('published');}
  return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
};
window.renderRole=role=>root.render(<AppContext.Provider value={{user:{role,readOnly:false},revision:0,go(){},done(){},open(){}}}><FoodLibrary key={role}/></AppContext.Provider>);
document.documentElement.dataset.theme='light';
window.renderRole('admin');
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
 await waitFor("document.querySelectorAll('.library-item').length===2");
 await evaluate("document.querySelectorAll('.library-item')[1].click()");
 await waitFor("document.body.textContent.includes('私人食物')");
 assert.ok(!await evaluate("Boolean("+button('AI 生图')+")"));
 await evaluate("window.renderRole('member')");
 await waitFor("document.querySelectorAll('.library-item').length===2");
 await evaluate("document.querySelectorAll('.library-item')[0].click()");
 await waitFor("document.body.textContent.includes('营养参考值 · 每 100 g')");
 assert.ok(!await evaluate("Boolean("+button('AI 生图')+")"));
 await evaluate("window.renderRole('admin')");
 await waitFor("document.querySelectorAll('.library-item').length===2");
 await evaluate("document.querySelectorAll('.library-item')[0].click()");
 await waitFor("Boolean("+button('AI 生图')+")");
 await evaluate(button('AI 生图')+".click()");
 await waitFor("Boolean("+button('开始 AI 生图')+")&&!"+button('开始 AI 生图')+".disabled");
 await evaluate(button('开始 AI 生图')+".click()");
 await waitFor("document.body.textContent.includes('Codex 正在生图')");
 const data=await evaluate("window.requests[0]");
 assert.equal(data.foodKey,'宫保鸡丁');assert.equal(data.description,'');assert.equal(data.exerciseId,undefined);
 await evaluate("window.pollFailure=true");
 await waitFor("document.body.textContent.includes('状态暂不可用')");
 await evaluate("window.pollFailure=false;window.phase='uploading'");
 await waitFor("document.body.textContent.includes('正在上传到 NAS')");
 await evaluate("window.phase='draft'");
 await waitFor("Boolean("+button('确认应用新图')+")");
 assert.equal(await evaluate("window.requests.length"),1);
 await evaluate(button('确认应用新图')+".click()");
 await waitFor("window.requests.includes('published')");
 console.log('真实食物库移动端：仅公共食物管理员可生图，状态包括故障恢复、上传、预览、显式发布。');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
