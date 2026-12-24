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
const exercise={id:1,name:'仰卧起坐',muscle:'核心',equipment:'自重',image:'/ui/img/situp.jpg',primary_muscles:['abs']};
window.requests=[];
window.fetch=async(path,opts={})=>{
  let result={ok:true,exercises:[exercise]};
  if(String(path).endsWith('/image')) {
    if(opts.method==='POST'){window.requests.push(JSON.parse(opts.body));result={ok:true};}
    else result={ok:true,digest:'old-image'};
  }
  return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
};
document.documentElement.dataset.theme='light';
createRoot(document.getElementById('root')).render(<AppContext.Provider value={{user:{role:'admin',readOnly:false},revision:0,go(){},done(){},open(){}}}><Library/></AppContext.Provider>);
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const picture=await readFile(join(root,'data/img/仰卧起坐.jpg'));
const server=createServer((req,res)=>{let k=req.url.split('?')[0].slice(1);if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}
 else if(k.endsWith('situp.jpg')){res.setHeader('Content-Type','image/jpeg');res.end(picture);}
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
 await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 async function waitFor(expression){for(let i=0;i<80;i++){if(await evaluate(expression))return;await sleep(100);}throw Error('Timed out: '+expression);}
 async function openUpload(){
   await waitFor("!!document.querySelector('[aria-label=查看仰卧起坐]')");
   await evaluate("document.querySelector('[aria-label=查看仰卧起坐]').click()");
   await waitFor("[...document.querySelectorAll('dialog button')].some(b=>b.textContent.includes('上传图片/动图'))");
   await evaluate("[...document.querySelectorAll('dialog button')].find(b=>b.textContent.includes('上传图片/动图')).click()");
   await waitFor("!!document.querySelector('.exercise-upload-picker')");
 }
 async function choose(name,type,bytes){
   await evaluate(`(()=>{const f=new File([new Uint8Array(${JSON.stringify(bytes)})],${JSON.stringify(name)},{type:${JSON.stringify(type)}});const t=new DataTransfer();t.items.add(f);const i=document.querySelector('.exercise-upload input[type=file]');i.files=t.files;i.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 }
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await openUpload();
 await waitFor("document.querySelector('.exercise-upload-original img')?.naturalWidth>0");
 const layout=await evaluate(`(()=>{const d=document.querySelector('dialog'),file=d.querySelector('input[type=file]'),p=d.querySelector('.exercise-upload-picker'),r=d.getBoundingClientRect(),b=d.querySelector('footer').getBoundingClientRect();window.fileClicks=0;file.click=()=>window.fileClicks++;p.click();return {hidden:getComputedStyle(file).display==='none',clicks:window.fileClicks,height:r.height,footer:b.bottom<=r.bottom,overflow:d.scrollWidth>d.clientWidth,disabled:d.querySelector('footer .primary').disabled};})()`);
 console.log(layout);assert.ok(layout.hidden);assert.equal(layout.clicks,1);assert.ok(layout.height<480);assert.ok(layout.footer);assert.equal(layout.overflow,false);assert.ok(layout.disabled);
 const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(join(tmpdir(),'loopbody-upload-mobile.png'),Buffer.from(shot.data,'base64'));
 await choose('bad.txt','text/plain',[1]);
 await waitFor("document.querySelector('[role=alert]')?.textContent.includes('仅支持')");
 const gif=Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'));
 await choose('exercise.gif','image/gif',gif);
 await waitFor("!!document.querySelector('.exercise-upload-picker img') && !document.querySelector('footer .primary').disabled");
 assert.equal(await evaluate("document.querySelector('.exercise-upload-filename').textContent"),'exercise.gif');
 assert.equal(await evaluate("window.requests.length"),0);
 await call('Emulation.setDeviceMetricsOverride',{width:1200,height:800,deviceScaleFactor:1,mobile:false});
 await evaluate("document.documentElement.dataset.theme='dark'");await sleep(120);
 const dark=await call('Page.captureScreenshot',{format:'png'});await writeFile(join(tmpdir(),'loopbody-upload-desktop-dark.png'),Buffer.from(dark.data,'base64'));
 await evaluate("document.querySelector('footer .primary').click()");
 await waitFor("window.requests.length===1 && !document.querySelector('.exercise-upload')");
 const posted=await evaluate("window.requests[0]");assert.equal(posted.expectedDigest,'old-image');assert.ok(posted.image.startsWith('data:image/gif;base64,'));
 console.log('Mobile/admin entry, hidden picker, validation, GIF preview, desktop dark scheme, explicit publish and digest passed.');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+ '\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
