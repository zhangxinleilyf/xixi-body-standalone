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
import {LocalConnector,DesktopDeviceSettings} from './web/desktop-record';
import './web/styles.css';import './web/shell.css';import './web/mobile.css';
let phase='offline',can=true,deviceId=null;const listeners=new Set();
window.calls={reconnect:0,open:0};
window.emit=(next,value)=>{phase=next;can=value;for(const listener of listeners)listener(next)};
const base={platform:'win32',state:async()=>phase,subscribe:cb=>{listeners.add(cb);return()=>listeners.delete(cb)},open:async()=>{window.calls.open++}};
const connector={...base,reconnectState:async()=>({phase,canReconnect:can,deviceId}),reconnect:async()=>{window.calls.reconnect++;window.emit('starting',false);return true;}};
const root=createRoot(document.getElementById('root'));
window.oldBridge=()=>root.render(<LocalConnector connector={base}/>);
window.deviceRows=()=>{deviceId='local';phase='offline';can=true;root.render(<><LocalConnector key="new" connector={connector}/><DesktopDeviceSettings connector={connector}/></>)};
window.noBridge=()=>root.render(<DesktopDeviceSettings connector={null}/>);
root.render(<LocalConnector connector={connector}/>);
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const server=createServer((req,res)=>{let k=req.url.split('?')[0].slice(1);if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}
 else if(k==='api/desktop/state'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,devices:[{id:'local',name:'ZXL',online:false},{id:'other',name:'Other PC',online:true}]}));}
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
 await call('Emulation.setDeviceMetricsOverride',{width:1200,height:780,deviceScaleFactor:1,mobile:false});
 async function until(expression){for(let i=0;i<100;i++){if(await evaluate(expression))return;await sleep(100);}throw Error('Timed out: '+expression);}
 const manual="[...document.querySelectorAll('button')].some(b=>b.textContent.includes('手动重连'))";
 await until(manual);
 assert.ok(await evaluate("document.querySelector('.connector-caption span').textContent==='未连接'"));
 await evaluate("window.emit('reconnecting',true)");
 await until("document.querySelector('.connector-caption span').textContent==='自动重连中' && "+manual);
 await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('手动重连')).click()");
 await until("document.querySelector('.connector-caption span').textContent==='连接中' && !("+manual+")");
 assert.deepEqual(await evaluate("window.calls"),{reconnect:1,open:0});
 await evaluate("window.emit('online',false)");
 await until("document.querySelector('.connector-caption span').textContent==='已连接' && !("+manual+")");
 await evaluate("window.emit('offline',false)");
 await until("document.querySelector('.connector-caption span').textContent==='未连接' && !("+manual+")");
 assert.ok(await evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent.includes('设置连接器'))"));
 await evaluate("window.oldBridge()");
 await sleep(150);
 assert.equal(await evaluate(manual),false);
 await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('设置连接器')).click()");
 assert.deepEqual(await evaluate("window.calls"),{reconnect:1,open:1});
 await evaluate('window.deviceRows()');
 await until("document.querySelector('.desktop-device-reconnect') && !document.querySelector('.desktop-device-reconnect').disabled");
 assert.equal(await evaluate("document.querySelectorAll('.desktop-device-reconnect').length"),1);
 assert.equal(await evaluate("document.querySelector('.desktop-device-reconnect').getAttribute('aria-label')"),'手动重连 ZXL');
 assert.equal(await evaluate(manual),false);
 await evaluate("document.querySelector('.desktop-device-reconnect').click()");
 await until("document.querySelector('.desktop-device-reconnect').disabled");
 assert.deepEqual(await evaluate('window.calls'),{reconnect:2,open:1});
 await evaluate("window.emit('online',false)");
 await until("document.querySelector('.desktop-device-reconnect').disabled");
 await evaluate('window.noBridge()');
 await until("document.querySelectorAll('.desktop-device').length===2&&!document.querySelector('.desktop-device-reconnect')");
 console.log('设备行右侧：仅当前绑定可重连，其他设备和浏览器无误操作，在线禁用；旧客户端保留外层入口。');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+ '\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
