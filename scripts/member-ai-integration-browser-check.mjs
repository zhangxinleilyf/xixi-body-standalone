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
import Dashboard from './web/dashboard';
import './web/styles.css';import './web/shell.css';import './web/journal.css';import './web/record.css';import './web/insights.css';import './web/desktop-record.css';import './web/mobile.css';
const fakeId='m-'+ 'a'.repeat(30);
window.mode='member';window.confirmed=0;window.sent=0;
window.messages=[{id:'a'.repeat(32),device_id:fakeId,mode:'member',auto_save:true,kind:'auto',date:'2026-12-25',text:'午餐米饭150克，哑铃动作10kg做8次，记一下',status:'pending',reply:null}];
window.fetch=async(path,opts={})=>{
 const u=new URL(path,location.origin);let data={ok:true};
 if(u.pathname.endsWith('/profile'))data={...data,profile:{sex:'male'}};
 else if(u.pathname.endsWith('/ai/status'))data={...data,mode:window.mode,entitlement:{active:true,limits:{calls:30,tokens:100000,images:2,concurrency:1},used:{calls:1,inputTokens:100,outputTokens:50,images:0,running:0}},application:null,capabilities:{chat:true},pendingApplications:2};
 else if(u.pathname.endsWith('/ai/mode')){window.mode=JSON.parse(opts.body).mode;}
 else if(u.pathname.endsWith('/desktop/state'))data={...data,mode:window.mode,devices:window.mode==='member'?[{id:fakeId,name:'会员专属 AI',online:true,member:true}]:[{id:'b'.repeat(32),name:'我的电脑',online:false}],messages:window.messages};
 else if(u.pathname.endsWith('/desktop/messages')){window.sent++;}
 else if(u.pathname.endsWith('/member-confirm')){if(!JSON.parse(opts.body).confirmed)throw Error('missing confirmation');window.confirmed++;await new Promise(r=>setTimeout(r,150));window.messages[0]={...window.messages[0],status:'done',reply:'已确认并保存。',receipt:{kind:'auto',tools:['log_meal','log_workout']},memberActions:null};}
 else if(u.pathname.endsWith('/feedback')||u.pathname.endsWith('/admin/feedback'))data={...data,items:[],total:0};
 else if(u.pathname.endsWith('/ai/admin/config'))data={...data,providers:[],routing:{global:[],overrides:{}},accounts:[],applications:[]};
 return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
};
location.hash='ai-record/2026-12-25';
createRoot(document.getElementById('root')).render(<Dashboard user={{username:'body',displayName:'Body',role:'admin',readOnly:false,isSuperAdmin:true,canDeploy:true}} setUser={()=>{}}/>);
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
 await waitFor("document.querySelector('.desktop-presence')?.innerText.includes('会员专属 AI')");
 await waitFor("document.querySelector('.desktop-live-progress')?.innerText.includes('等待平台 AI')");
 assert.ok(!await evaluate("document.querySelector('.desktop-live-progress').innerText.includes('Codex')"));
 await evaluate("window.messages[0]={...window.messages[0],status:'draft',reply:'以下记录尚未入账，请核对后点击确认保存，无需发送确认消息。',memberActions:[{name:'log_meal',arguments:{date:'2026-12-25',meal:'lunch',items:[{name:'米饭',amount:150,unit:'g'}]}},{name:'log_workout',arguments:{date:'2026-12-25',title:'哑铃训练',exercises:[{name:'动作',sets:[{weight:10,reps:8}]}]}}]}");
 await waitFor("Boolean(document.querySelector('.member-record-confirm'))");
 assert.equal(await evaluate("window.confirmed"),0);
 await evaluate("(()=>{const confirm="+button('确认保存')+";confirm.click();confirm.click();return true})()");
 await waitFor("window.confirmed===1&&document.querySelector('.desktop-receipt')?.innerText.includes('饮食、训练')");
 assert.equal(await evaluate("window.sent"),0);
 assert.ok(!await evaluate("Boolean(document.querySelector('.member-record-confirm'))"));
 await waitFor("document.querySelectorAll('.member-ai-quick-options button').length===2");
 await evaluate("document.querySelectorAll('.member-ai-quick-options button')[0].click()");
 await waitFor("window.mode==='codex' && document.querySelector('.desktop-presence')?.innerText.includes('我的电脑')");
 await evaluate("document.querySelectorAll('.member-ai-quick-options button')[1].click()");
 await waitFor("window.mode==='member' && document.querySelector('.desktop-presence')?.innerText.includes('会员专属 AI')");
 assert.equal(await evaluate("window.confirmed"),1);
 assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));
 await evaluate("location.hash='assistants/2026-12-25'");
 await waitFor("document.body.innerText.includes('会员专属 AI')&&document.body.innerText.includes('点击上方模式即时切换')");
 await evaluate("location.hash='feedback/2026-12-25'");
 await waitFor("document.body.innerText.includes('问题反馈')");
 await evaluate("location.hash='feedback-admin/2026-12-25'");
 await waitFor("document.body.innerText.includes('反馈管理')");
 await evaluate("location.hash='ai-admin/2026-12-25'");
 await waitFor("document.body.innerText.includes('会员专属 AI')&&document.body.innerText.includes('供应商')");
 console.log('Member AI chat labels, explicit write confirmation, feedback and admin navigation passed');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
