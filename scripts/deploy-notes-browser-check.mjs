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
import notes from './data/release-notes.json';
import './web/styles.css';import './web/shell.css';import './web/journal.css';import './web/record.css';import './web/insights.css';import './web/desktop-record.css';import './web/mobile.css';
const tags=['1.1.5','1.1.4','1.1.3','1.1.2','1.1.1'];
const now=Date.parse('2026-12-25T01:30:00Z');
window.releaseRequests=0;
window.fetch=async(path,opts={})=>{
 const url=new URL(path,location.href);let result={ok:true};
 if(url.pathname.endsWith('/deploy/state'))result={...result,currentDeployment:{tag:'1.1.3',action:'release'},publishedTags:['1.1.1','1.1.2','1.1.3'],agents:[{agentId:'preview',online:true}],tasks:[
 {id:3,tag:'1.1.3',status:'success',action:'release',createdAt:now-3600000},
 {id:2,tag:'1.1.2',status:'success',action:'release',createdAt:now-36000000},
 {id:1,tag:'1.1.1',status:'success',action:'release',createdAt:now-72000000}]};
 else if(url.pathname.endsWith('/deploy/tags'))result={...result,tags,updatedAt:now,refreshing:false};
 else if(url.pathname.endsWith('/deploy/tag-notes'))result={...result,note:notes[url.searchParams.get('tag')]};
 else if(url.pathname.endsWith('/deploy/release')){window.releaseRequests++;result={...result,task:{id:4}};}
 else if(url.pathname.endsWith('/profile'))result={...result,profile:{sex:'male'}};
 return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
};
location.hash='deploy/2026-12-25';
document.documentElement.dataset.theme='light';
createRoot(document.getElementById('root')).render(<Dashboard user={{username:'admin',displayName:'管理员',role:'admin',readOnly:false,canDeploy:true}} setUser={()=>{}}/>);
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
 await waitFor("document.querySelector('.deploy-notes-body')?.innerText.includes('问题反馈')");
 assert.equal(await evaluate("document.querySelector('.deploy-version').textContent.trim()"),'1.1.5');
 await evaluate("(()=>{const el=document.querySelector('.deploy-tag-box select');el.value='1.1.4';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await waitFor("document.querySelector('.deploy-version')?.textContent.trim()==='1.1.4'&&document.querySelector('.deploy-notes-body')?.innerText.includes('我的食物库')");
 await evaluate("(()=>{const el=document.querySelector('.deploy-tag-box select');el.value='1.1.5';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await waitFor("document.querySelector('.deploy-version')?.textContent.trim()==='1.1.5'&&document.querySelector('.deploy-notes-body')?.innerText.includes('问题反馈')");
 const shot=async(path)=>{const data=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true});await writeFile(path,Buffer.from(data.data,'base64'));};
 const desktop=join(tmpdir(),'LoopBody-发版说明-电脑.png'),mobile=join(tmpdir(),'LoopBody-发版说明-手机.png');
 await call('Emulation.setDeviceMetricsOverride',{width:1080,height:950,deviceScaleFactor:1,mobile:false});
 await sleep(300);await shot(desktop);
 await call('Emulation.setDeviceMetricsOverride',{width:430,height:1050,deviceScaleFactor:2,mobile:true});
 await sleep(300);await shot(mobile);
 await evaluate("(()=>{const el=document.querySelector('.deploy-tag-box select');el.value='1.1.1';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await waitFor("document.querySelector('.deploy-version')?.textContent.trim()==='1.1.1'&&document.querySelector('.deploy-notes-body')?.innerText.includes('有氧')");
 assert.ok(await evaluate("Boolean(document.querySelector('.deploy-notes-toggle'))"));
 await evaluate("document.querySelector('.deploy-notes-toggle').click()");
 assert.equal(await evaluate("document.querySelector('.deploy-notes-toggle').getAttribute('aria-expanded')"),'true');
 assert.ok(await evaluate("document.querySelector('.deploy-form button[type=submit]').disabled"));
 assert.ok(await evaluate("document.querySelector('.deploy-hint[role=status]').textContent.includes('已发布')"));
 await evaluate("document.querySelector('.deploy-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
 assert.equal(await evaluate("window.releaseRequests"),0);
 await evaluate("(()=>{const el=document.querySelector('.deploy-tag-box select');el.value='1.1.3';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await waitFor("document.querySelector('.deploy-hint[role=status]')?.innerText.includes('当前已部署')");
 assert.ok(await evaluate("document.querySelector('.deploy-form button[type=submit]').disabled"));
 await evaluate("(()=>{const el=document.querySelector('.deploy-tag-box select');el.value='1.1.5';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await waitFor("!document.querySelector('.deploy-form button[type=submit]').disabled");
 assert.equal(await evaluate("window.releaseRequests"),0);
 console.log('Tag changelog selection, expansion and no deployment passed');console.log(desktop);console.log(mobile);
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
