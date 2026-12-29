import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const work=await mkdtemp(join(tmpdir(),'loopbody-member-ai-'));
const {outputFiles}=await build({stdin:{contents:String.raw`
import {createRoot} from 'react-dom/client';
import {ConversationItem} from './web/desktop-record';
import './web/styles.css';import './web/shell.css';import './web/mobile.css';
window.copied=[];window.copyFails=false;
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{if(window.copyFails)throw Error('denied');window.copied.push(t);}}});
document.execCommand=()=>false;
createRoot(document.getElementById('root')).render(<ConversationItem message={{id:'test',status:'done',mode:'member',text:'用户原文',reply:'**助手正文**\n第二行'}}/>);
`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root" style="padding:12px"></div><script src="/app.js"></script>';
const server=createServer((req,res)=>{const k=req.url.slice(1);if(!k){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}else if(contents[k]){res.setHeader('Content-Type',k.endsWith('.css')?'text/css':'text/javascript');res.end(contents[k]);}else{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port,profile=join(work,'profile');
const child=spawn(process.env.EDGE_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,url],{windowsHide:true,stdio:'ignore'});
let ws;
try {
 let port;for(let i=0;i<100;i++){try{port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];break}catch{await sleep(100)}}
 assert.ok(port);let tabs;for(let i=0;i<30;i++){try{tabs=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());if(tabs.some(t=>t.url.startsWith(url)))break;}catch{}await sleep(100)}
 ws=new WebSocket(tabs.find(t=>t.url.startsWith(url)).webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const {r,j}=pending.get(m.id);pending.delete(m.id);m.error?j(m.error):r(m.result);}};
 const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,{r,j});ws.send(JSON.stringify({id,method,params}));});
 const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const wait=async expression=>{for(let i=0;i<100;i++){if(await ev(expression))return;await sleep(100);}throw Error('timeout '+expression+' body '+await ev('document.body.innerText'));};
 const click=async text=>{const query="[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==="+JSON.stringify(text)+")";await wait("!!("+query+")");await ev(query+'.click()');};
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
 await wait("document.querySelectorAll('.record-copy-button').length===2");
 assert.equal(await ev("[...document.querySelectorAll('.record-copy-button')].every(b=>b.type==='button'&&b.title===b.getAttribute('aria-label')&&b.textContent.trim()===''&&!!b.querySelector('svg'))"),true,'Copy actions must be compact icon buttons with accessible names and tooltips');
 assert.equal(await ev("[...document.querySelectorAll('.record-copy-button')].every(b=>{const r=b.getBoundingClientRect();return r.width<=34&&r.height<=34&&r.width>=28&&r.height>=28})"),true,'Desktop copy actions must have compact square targets');
 assert.equal(await ev("document.querySelector('.record-copy-button svg').getBoundingClientRect().width"),16);
 await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
 await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
 assert.equal(await ev("document.activeElement.matches('.record-copy-button:focus-visible')"),true,'Copy action is keyboard focusable');
 assert.equal(await ev("getComputedStyle(document.activeElement).outlineStyle"),'solid');
 await call('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
 await call('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
 await wait("window.copied.length===1");
 assert.equal(await ev("document.querySelector('.record-copy-button svg').classList.contains('lucide-check')"),true,'Success is reflected in the icon');
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 assert.equal(await ev("[...document.querySelectorAll('.record-copy-button')].every(b=>{const r=b.getBoundingClientRect();return r.width>=44&&r.height>=44})"),true,'Touch targets must remain at least 44px square');
 await wait("!!document.querySelector('[aria-label=复制用户消息]')");
 assert.equal(await ev("getComputedStyle(document.querySelector('.desktop-user-message p')).userSelect"),'text');
 assert.equal(await ev("getComputedStyle(document.querySelector('.record-markdown strong')).userSelect"),'text');

 await wait("window.copied.length===1");assert.equal(await ev("window.copied[0]"),'用户原文');
 await ev("[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='复制AI 回复').click()");
 await wait("window.copied.length===2");assert.equal(await ev("window.copied[1]"),'**助手正文**\n第二行');
 await ev("window.copyFails=true;[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='复制AI 回复').click()");
 await wait("!!document.querySelector('.record-copy-manual textarea')");
 assert.equal(await ev("document.querySelector('.record-copy-manual textarea').value"),'**助手正文**\n第二行');
 assert.equal(await ev("document.querySelector('.record-copy-manual textarea').selectionEnd"),'**助手正文**\n第二行'.length);
 console.log('AI chat copy and manual fallback browser checks passed');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
