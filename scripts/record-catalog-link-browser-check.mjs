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
import Dashboard from './web/dashboard';
import './web/styles.css';import './web/shell.css';import './web/journal.css';import './web/record.css';import './web/insights.css';import './web/mobile.css';
const privateFood={id:11,name:'同名食物已更名',catalogKey:'private',image:'/ui/img/fixture.gif',publicFood:false,hasNutrition:true,kcal:123,protein:10,carbs:12,fat:3};
const publicFood={id:22,name:'同名食物',publicFood:true,catalogKey:'public',hasNutrition:true,kcal:456,protein:15,carbs:25,fat:5};
const base={exercise_id:31,public_exercise_id:91,name:'同名动作',muscle:'胸',equipment:'杠铃',met:5,volume:100,burn:20,sets:[{id:101,reps:10,weight_kg:10,effective_kg:10},{id:102,reps:10,weight_kg:10,effective_kg:10}]};
const cardio={exercise_id:32,name:'爬坡',muscle:'有氧',equipment:'跑步机',met:8,image:'/ui/img/fixture.gif',volume:0,burn:250,sets:[{id:201,reps:1,weight_kg:0,effective_kg:0,duration_minutes:30},{id:202,reps:1,weight_kg:0,effective_kg:0,duration_minutes:10}]};
const archive={...base,exercise_id:33,name:'归档动作',sets:[{id:301,reps:1,weight_kg:0,effective_kg:0}]};
const workout={workouts:[{id:7,title:'测试训练',exercises:[base,cardio,archive]}],sets:5,volume:.1,burn:{kcal:270}};
const mealItems=[{id:1,food_name:'同名食物',image:'/ui/img/fixture.gif',amount:100,unit:'g',kcal:123},{id:2,food_name:'同名食物',amount:100,unit:'g',kcal:456},{id:3,food_name:'已归档食物',amount:100,unit:'g',kcal:100},{id:4,food_name:'未关联食物',amount:100,unit:'g',kcal:100}];
const empty={items:[],kcal:0,protein:0,carbs:0,fat:0};
const day={count:4,totals:{kcal:679},target:{kcal:1800},remaining:1121,water:0,meals:{breakfast:{...empty,items:mealItems},lunch:empty,dinner:empty,snack:empty}};
const pubEx={id:400,public_exercise_id:91,name:'同名动作',muscle:'胸',equipment:'杠铃',met:5,primary_muscles:[],secondary_muscles:[],alias:'公共定义'};
const personalEx={id:32,name:'爬坡',muscle:'有氧',equipment:'跑步机',met:8,primary_muscles:[],secondary_muscles:[],alias:'本人定义'};
const decoy={id:91,name:'同名动作',muscle:'背',equipment:'器械',met:6,primary_muscles:[],secondary_muscles:[],alias:'个人干扰项'};
window.deletes=[];window.links=[];
window.fetch=async(path,opts={})=>{
 const u=new URL(path,location.origin);let data={ok:true},status=200;
 if(u.pathname.endsWith('/record-catalog-link')){
  window.links.push(Object.fromEntries(u.searchParams));
  const e=u.searchParams.get('entry'),x=u.searchParams.get('exercise');
  if(e==='1')data={...data,scope:'personal',item:privateFood,renamed:true};
  else if(e==='2')data={...data,scope:'public',item:publicFood};
  else if(e==='3'||x==='33'){data={ok:false,error:'此条目已归档，历史记录仍保留'};status=409;}
  else if(e==='4'){data={ok:false,error:'没有对应的可用食物'};status=404;}
  else if(x==='31')data={...data,scope:'public',targetId:91,name:'同名动作'};
  else if(x==='32')data={...data,scope:'personal',targetId:32,name:'爬坡'};
 } else if(u.pathname.endsWith('/profile')) data={...data,profile:{sex:'male'}};
 else if(u.pathname.endsWith('/day'))data={...data,day,body:null,weighIns:[],recent:[]};
 else if(u.pathname.endsWith('/week'))data={...data,week:null};
 else if(u.pathname.endsWith('/workout'))data={...data,workout};
 else if(u.pathname.endsWith('/stats'))data={...data,parts:[]};
 else if(u.pathname.endsWith('/food-library'))data={...data,foods:u.searchParams.get('scope')==='personal'?[privateFood]:[publicFood],total:1,page:1,pages:1};
 else if(u.pathname.endsWith('/exercises'))data={...data,exercises:u.searchParams.get('scope')==='personal'?[decoy,personalEx]:[pubEx]};
 else if(u.pathname.includes('/sets/')&&opts.method==='DELETE'){
  const id=Number(u.pathname.split('/').at(-1));window.deletes.push(id);
  for(const ex of workout.workouts[0].exercises)ex.sets=ex.sets.filter(s=>s.id!==id);
 } else if(u.pathname.startsWith('/api/desktop')){status=404;data={ok:false,error:'disabled'};}
 return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
};
location.hash='home/2026-12-24';
createRoot(document.getElementById('root')).render(<Dashboard user={{username:'test',displayName:'Test',role:'member',readOnly:false}} setUser={()=>{}}/>);
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const server=createServer((req,res)=>{let k=req.url.split('?')[0].slice(1);if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html)}
 else if(k.endsWith('fixture.gif')){res.setHeader('Content-Type','image/gif');res.end(Buffer.from('R0lGODlhAQABAAAAACw=','base64'));}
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
 const label=x=>"document.querySelector("+JSON.stringify('button[aria-label="'+x+'"]')+")";
 const dialog=()=>evaluate("document.querySelector('dialog')?.innerText||''");
 async function navigate(page){await evaluate("location.hash="+JSON.stringify(page+'/2026-12-24'));}
 await waitFor("document.querySelectorAll('.meal-item .record-catalog-thumb').length===4");
 await evaluate("document.querySelectorAll('.meal-item .record-catalog-thumb')[0].click()");
 await waitFor("document.querySelector('dialog')?.innerText.includes('同名食物已更名')");
 assert.match(await dialog(),/123/);
 assert.match(await dialog(),/编辑食物/);
 await navigate('home');await waitFor("document.querySelectorAll('.meal-item .record-catalog-thumb').length===4");
 await evaluate("document.querySelectorAll('.meal-item .record-catalog-thumb')[1].click()");
 await waitFor("document.querySelector('dialog')?.innerText.includes('同名食物')");
 assert.match(await dialog(),/456/);assert.doesNotMatch(await dialog(),/编辑食物/);
 for(const [i,error] of [[2,'已归档'],[3,'没有对应']]){
  await navigate('home');await waitFor("document.querySelectorAll('.meal-item .record-catalog-thumb').length===4");
  await evaluate("document.querySelectorAll('.meal-item .record-catalog-thumb')["+i+"].click()");
  await waitFor("document.body.innerText.includes("+JSON.stringify(error)+")");
  assert.equal(await evaluate("Boolean(document.querySelector('dialog'))"),false);
 }
 await navigate('training');await waitFor("document.querySelectorAll('.exercise .record-catalog-thumb').length===3");
 await evaluate(label('查看动作库详情：同名动作')+'.click()');
 await waitFor("document.querySelector('dialog')?.innerText.includes('公共定义')");
 assert.doesNotMatch(await dialog(),/个人干扰项/);
 await navigate('training');await waitFor("document.querySelectorAll('.exercise .record-catalog-thumb').length===3");
 await evaluate(label('查看动作库详情：爬坡')+'.click()');
 await waitFor("document.querySelector('dialog')?.innerText.includes('本人定义')");
 await navigate('training');await waitFor("document.querySelectorAll('.exercise .record-catalog-thumb').length===3");
 await evaluate(label('查看动作库详情：归档动作')+'.click()');
 await waitFor("document.body.innerText.includes('已归档')");
 assert.equal(await evaluate("Boolean(document.querySelector('dialog'))"),false);
 await navigate('training');await waitFor("document.querySelectorAll('.exercise .record-catalog-thumb').length===3");
 await evaluate("document.querySelectorAll('.exercise')[0].querySelector('button[aria-label=\"删除第 1 组\"]').click()");
 await waitFor("document.querySelector('dialog')?.innerText.includes('仅删除')");
 await evaluate(label('关闭')+'.click()');assert.deepEqual(await evaluate("window.deletes"),[]);
 await evaluate("document.querySelectorAll('.exercise')[0].querySelector('button[aria-label=\"删除第 1 组\"]').click()");
 await waitFor("document.querySelector('dialog')?.innerText.includes('仅删除')");
 await evaluate("document.querySelector('dialog button[type=submit]').click()");
 await waitFor("window.deletes.length===1");assert.deepEqual(await evaluate("window.deletes"),[101]);
 await waitFor("document.querySelectorAll('.exercise')[0].querySelectorAll('tbody tr').length===1");
 await evaluate("document.querySelectorAll('.exercise')[1].querySelector('button[aria-label=\"删除第 2 段\"]').click()");
 await waitFor("document.querySelector('dialog')?.innerText.includes('仅删除')");
 await evaluate("document.querySelector('dialog button[type=submit]').click()");
 await waitFor("window.deletes.length===2");assert.deepEqual(await evaluate("window.deletes"),[101,202]);
 await waitFor("document.querySelectorAll('.exercise')[1].querySelectorAll('.cardio-log-segment').length===1");
 console.log('Record image deep links, exact scopes, archive/missing, and direct set/segment deletion passed');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
