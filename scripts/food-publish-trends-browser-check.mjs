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
import {FoodLibrary, IntakePlot} from './web/insights';
import './web/styles.css';import './web/shell.css';import './web/insights.css';import './web/mobile.css';
const food={id:2,name:'测试转公共食物',catalogKey:'test',hasNutrition:true,kcal:123,protein:12,carbs:10,fat:3,serving_grams:80};
const imageDigest='a'.repeat(64),definitionDigest='b'.repeat(64);
const root=createRoot(document.getElementById('root'));
window.requests=[];window.published=false;window.jumps=[];
window.fetch=async(path,opts={})=>{
 path=String(path);let result={ok:true};window.requests.push({path,method:opts.method,body:opts.body});
 const q=new URL(path,location.origin).searchParams;
 if(path.includes('/publish')){
  if(opts.method==='POST'){const body=JSON.parse(opts.body);if(!body.confirmed||body.imageDigest!==imageDigest||body.definitionDigest!==definitionDigest)throw Error('bad confirmation');window.published=true;result={...result,name:food.name,foodId:2,catalogKey:'test',imagePublished:true};}
  else result={...result,item:food,hasImage:true,imageDigest,definitionDigest,image:'/preview.jpg'};
 }else if(path.includes('/food-library'))result={...result,foods:q.get('scope')==='personal'?(window.published?[]:[food]):window.published?[{...food,publicFood:true}]:[],total:1,page:1,pages:1};
 return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
};
const days=[{date:'2026-12-22',logged:true,intake:1500,diff:-500,tdee:2000,base:1800,burn:200},{date:'2026-12-23',logged:true,intake:1750,diff:-250,tdee:2000,base:1800,burn:200},{date:'2026-12-24',logged:false,intake:null,diff:null}];
window.render=(role,chart=false)=>root.render(<AppContext.Provider value={{user:{role,readOnly:false},revision:0,go:(...args)=>window.jumps.push(args),done(){},open(){}}}>{chart?<IntakePlot days={days}/>:<FoodLibrary key={role}/>}</AppContext.Provider>);
document.documentElement.dataset.theme='light';window.render('member');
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
 await waitFor("Boolean("+button('我的食物库')+")");
 await evaluate(button('我的食物库')+".click()");
 await waitFor("Boolean(document.querySelector('.library-item'))");
 await evaluate("document.querySelector('.library-item').click()");
 await waitFor("Boolean("+button('编辑食物')+")");
 assert.ok(!await evaluate("Boolean("+button('转入公共食物库')+")"));
 await evaluate("window.render('admin')");
 await waitFor("Boolean("+button('我的食物库')+")");
 await evaluate(button('我的食物库')+".click()");
 await waitFor("Boolean(document.querySelector('.library-item'))");
 await evaluate("document.querySelector('.library-item').click()");
 await waitFor("Boolean("+button('转入公共食物库')+")");
 await evaluate(button('转入公共食物库')+".click()");
 await waitFor("document.body.textContent.includes('我确认公开此食物')");
 assert.ok(await evaluate(button('确认公开')+".disabled"));
 await evaluate("document.querySelector('dialog input[type=checkbox]').click()");
 assert.ok(!(await evaluate(button('确认公开')+".disabled")));
 await evaluate(button('确认公开')+".click()");
 await waitFor("window.published&&!document.querySelector('dialog')&&document.body.textContent.includes('测试转公共食物')");
 const sent=await evaluate("window.requests.find(x=>x.method==='POST'&&x.path.includes('/publish'))");
 assert.equal(JSON.parse(sent.body).confirmed,true);
 await evaluate("window.render('admin',true)");
 await waitFor("document.querySelectorAll('.heat-plot button').length===3");
 await evaluate("document.querySelectorAll('.heat-plot button')[0].querySelector('i').click()");
 await waitFor("document.querySelector('.plot-title').innerText.includes('1,500')");
 assert.deepEqual(await evaluate("window.jumps"),[]);
 await evaluate(button('热量差')+".click()");
 await waitFor("document.querySelector('.plot-title').innerText.includes('-500')");
 await evaluate("document.querySelectorAll('.heat-plot button')[1].querySelector('small').click()");
 await waitFor("document.querySelector('.plot-title').innerText.includes('-250')");
 assert.deepEqual(await evaluate("window.jumps"),[]);
 await evaluate("document.querySelector('.plot-title .text-button').click()");
 assert.deepEqual(await evaluate("window.jumps"),[['home','2026-12-23']]);
 await evaluate("document.querySelectorAll('.heat-plot button')[2].click()");
 await waitFor("document.querySelector('.plot-title').innerText.includes('未记录')");
 assert.deepEqual(await evaluate("window.jumps"),[['home','2026-12-23']]);
 console.log('Food transfer administrator UI and calorie chart click/navigation passed');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
