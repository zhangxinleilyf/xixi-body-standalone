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
import {FoodLibrary,Library} from './web/insights';
import './web/styles.css'; import './web/shell.css'; import './web/insights.css'; import './web/mobile.css';
const publicFood={name:'Public food',catalogKey:'public-food',publicFood:true,hasNutrition:true,kcal:170};
const privateFood={id:3,name:'Private food',catalogKey:'private-food',hasNutrition:true,kcal:120};
const publicAction={id:1,name:'Public action',public_exercise_id:1,muscle:'肩',equipment:'哑铃',primary_muscles:['side_delts']};
const privateAction={id:2,name:'Private action',muscle:'肩',equipment:'哑铃',primary_muscles:['side_delts']};
const root=createRoot(document.getElementById('root'));
window.requests=[];window.archived=false;
window.fetch=async(path,opts={})=>{
  path=String(path);let result={ok:true};
  window.requests.push(path);
  const q=new URL(path,location.origin).searchParams;
  if(path.includes('food-library')){
    const food=q.get('scope')==='personal'?privateFood:publicFood;
    result={...result,foods:[food],total:1,page:1,pages:1};
  } else if(path.includes('api/personal/catalog/exercise/2/archive')){window.archived=true;}
  else if(path.includes('exercise-history'))result={...result,sessions:[],summary:{},pages:1,total:0};
  else if(path.includes('exercise-reference'))result={...result,reference:null};
  else if(path.includes('/exercises'))result={...result,exercises:q.get('scope')==='personal'?(window.archived?[]:[privateAction]):q.get('trained')==='true'?[]:[publicAction]};
  return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
};
window.render=(page,role)=>root.render(<AppContext.Provider value={{user:{role,readOnly:false},revision:0,go(){},done(){},open(){}}}>{page==='food'?<FoodLibrary key={role}/>:<Library key={role}/>}</AppContext.Provider>);
document.documentElement.dataset.theme='light';
window.render('exercise','member');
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
 await waitFor("document.body.textContent.includes('Public action')");
 assert.ok(await evaluate("Boolean("+button('我的动作库')+")"));
 assert.ok(!await evaluate("Boolean("+button('新增动作')+")"));
 await evaluate("document.querySelector('input[type=checkbox]').click()");
 await waitFor("window.requests.some(x=>x.includes('trained=true'))");
 await evaluate(button('我的动作库')+".click()");
 await waitFor("document.body.textContent.includes('Private action')");
 assert.ok(await evaluate("Boolean("+button('新增动作')+")"));
 await evaluate("document.querySelector('.exercise-browser__item').click()");
 await waitFor("Boolean("+button('删除动作')+")");
 assert.ok(await evaluate("Boolean("+button('AI 生图')+")"));
 assert.ok(await evaluate("Boolean("+button('上传图片/动图')+")"));
 await evaluate(button('删除动作')+".click()");
 await waitFor("Boolean("+button('确认归档')+")");
 await evaluate(button('确认归档')+".click()");
 await waitFor("window.archived&&!document.body.textContent.includes('Private action')");
 await evaluate("window.render('food','member')");
 await waitFor("document.body.textContent.includes('Public food')");
 assert.ok(!await evaluate("Boolean("+button('营养待补')+") || Boolean("+button('缺配图')+")"));
 await evaluate(button('我的食物库')+".click()");
 await waitFor("document.body.textContent.includes('Private food')");
 assert.ok(await evaluate("Boolean("+button('新增食物')+")"));
 await evaluate("document.querySelector('.library-item').click()");
 await waitFor("Boolean("+button('编辑食物')+")");
 for (const label of ['AI 生图','上传图片/动图','删除食物']) assert.ok(await evaluate("Boolean("+button(label)+")"));
 console.log('Catalogue scope + trained filters verified in mobile browser');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
