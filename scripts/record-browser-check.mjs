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
import {AppContext} from './web/api';
import {TrainingForm} from './web/record';
import './web/styles.css'; import './web/shell.css'; import './web/journal.css'; import './web/record.css'; import './web/mobile.css';
const rows=Array.from({length:90},(_,i)=>({name:'器械划船变式'+i,muscle:'背',equipment:'器械'}));
rows.push({name:'完整资料划船',image:'data:image/gif;base64,R0lGODlhAQABAAAAACw=',primary_muscles:['lats'],secondary_muscles:['traps'],muscle:'背',equipment:'器械'});
window.fetch=async()=>new Response(JSON.stringify({ok:true,exercises:rows}),{headers:{'Content-Type':'application/json'}});
createRoot(document.getElementById('root')).render(<AppContext.Provider value={{modal:{},date:'2026-12-24',go(){},done(){},close(){window.modalCloseCount=(window.modalCloseCount||0)+1;},revision:0}}><TrainingForm/></AppContext.Provider>);
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const panelHtml = (await readFile(join(root,'desktop/panel.html'),'utf8')).replace('<script src="panel.js"></script>','<script src="panel-fixture.js"></script><script src="panel.js"></script>');
const panelScript = await readFile(join(root,'desktop/panel.js'));
const panelCss = await readFile(join(root,'desktop/panel.css'));
const panelFixture = String.raw`
window.manualCalls=0; window.stopCalls=0;
let listener;
window.emitStatus=(phase,hasBinding=true)=>listener?.({phase,message:'test status '+phase,hasBinding});
window.loopBodyDesktop={
 state:async()=>({site:'https://example.invalid',phase:'reconnecting',status:'test retry',hasBinding:true,candidates:[]}),
 onStatus:cb=>{listener=cb},onCandidates:()=>{},onTheme:()=>{},
 reconnect:async()=>{window.manualCalls++;window.emitStatus('starting');},
 stop:async()=>{window.stopCalls++;window.emitStatus('offline');},
 open:async()=>{},close:async()=>{},detect:async()=>{},start:async()=>{}
};
`;
const server=createServer((req,res)=>{let k=req.url.split('?')[0].slice(1); if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);}
 else if(k==='panel.html'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(panelHtml);}
 else if(k==='panel.js'||k==='panel-fixture.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(k==='panel.js'?panelScript:panelFixture);}
 else if(k==='panel.css'){res.setHeader('Content-Type','text/css');res.end(panelCss);}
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
 await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 for(let i=0;i<80;i++){if(await evaluate("!!document.querySelector('dialog[open] input[role=combobox]')"))break;await sleep(100);}
 const result=await evaluate(`(async()=>{const delay=()=>new Promise(r=>setTimeout(r,150)); const field=document.querySelector('input[role=combobox]');
 field.focus(); await delay(); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(field,'划船');field.dispatchEvent(new Event('input',{bubbles:true}));await delay();
 const first=document.querySelector('[role=option] b')?.textContent;const before=document.querySelectorAll('[role=option]').length;const count=document.querySelector('.suggestions-count')?.textContent;
 for(let i=0;i<3;i++){document.querySelector('.suggestions-more')?.click();await delay();}
 const after=document.querySelectorAll('[role=option]').length; const target=[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('器械划船变式89'));if(!target)throw Error('later matching action missing');target.click();await delay();
 const add=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('再加一组'));
 const initial=document.querySelector('dialog').scrollTop;
 for(let i=0;i<10;i++){add.click();await delay();}
 const dialog=document.querySelector('dialog');const dr=dialog.getBoundingClientRect();const last=[...document.querySelectorAll('.set-fields')].at(-1).getBoundingClientRect();const button=add.getBoundingClientRect();
 return {first,before,count,after,selected:field.value,groups:document.querySelectorAll('.set-fields').length,scroll:dialog.scrollTop,initial,lastVisible:last.top>=dr.top-1 && last.bottom<=dr.bottom+1,buttonVisible:button.bottom<=dr.bottom+1,dialog:[dr.top,dr.bottom],row:[last.top,last.bottom],button:[button.top,button.bottom]};})()`);
 console.log(result);assert.equal(result.first,'完整资料划船');assert.equal(result.before,30);assert.match(result.count,/91/);assert.equal(result.after,91);assert.equal(result.selected,'器械划船变式89');assert.equal(result.groups,11);assert.ok(result.scroll>result.initial);assert.ok(result.lastVisible);assert.ok(result.buttonVisible);
 console.log('Mobile 390px: full search, priority, later selection and automatic row scrolling passed.');

 // Actual desktop pointer events, not just synthetic click handlers.
 await call('Emulation.setDeviceMetricsOverride',{width:1160,height:880,deviceScaleFactor:1,mobile:false});
 await sleep(200);
 const points=await evaluate(`(()=>{const dialog=document.querySelector('dialog');
 dialog.scrollTop=0;window.modalCloseCount=0;const input=document.querySelector('input[name=title]');
 const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
 set.call(input,'尚未提交的训练');input.dispatchEvent(new Event('input',{bubbles:true}));
 const r=input.getBoundingClientRect(),d=dialog.getBoundingClientRect();
 return {inside:{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)},outside:{x:Math.round(d.right+20),y:Math.round(d.top+30)}};})()`);
 const mouse=(type,point,extra={})=>call('Input.dispatchMouseEvent',{type,...point,...extra});
 await mouse('mouseMoved',points.inside);
 await mouse('mousePressed',points.inside,{button:'left',buttons:1,clickCount:1});
 await mouse('mouseMoved',points.outside,{button:'left',buttons:1});
 await mouse('mouseReleased',points.outside,{button:'left',buttons:0,clickCount:1});
 await mouse('mouseWheel',points.inside,{deltaX:0,deltaY:500});
 await mouse('mouseWheel',points.outside,{deltaX:0,deltaY:400});
 await mouse('mousePressed',points.outside,{button:'left',buttons:1,clickCount:1});
 await mouse('mouseReleased',points.outside,{button:'left',buttons:0,clickCount:1});
 await sleep(200);
 const guarded=await evaluate("({open:document.querySelector('dialog').open,closes:window.modalCloseCount,title:document.querySelector('input[name=title]').value,groups:document.querySelectorAll('.set-fields').length})");
 console.log(guarded);assert.equal(guarded.open,true);assert.equal(guarded.closes,0);assert.equal(guarded.title,'尚未提交的训练');assert.equal(guarded.groups,11);
 await evaluate("document.querySelector('dialog header button[aria-label=关闭]').click()");
 assert.equal(await evaluate('window.modalCloseCount'),1);
 await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 assert.equal(await evaluate('window.modalCloseCount'),2);
 console.log('Desktop: mouse drag, wheel and backdrop click preserve the form; explicit close and Escape still work.');
 await call('Page.navigate',{url:url+'/panel.html?setup=embedded'});
 for(let i=0;i<80;i++){try{if(await evaluate("document.querySelector('#status')?.textContent==='自动重连中'"))break;}catch{}await sleep(100);}
 const panelResult=await evaluate(`(async()=>{const tick=()=>new Promise(r=>setTimeout(r,40)); const by=id=>document.getElementById(id);
 const initial={retry:!by('reconnect').hidden,stop:!by('stop').hidden,detectDisabled:by('detect').disabled};
 by('reconnect').click();await tick();const manual=window.manualCalls;
 window.emitStatus('online');await tick();const onlineHidden=by('reconnect').hidden;
 window.emitStatus('reconnecting');await tick();by('stop').click();await tick();
 const stopped=window.stopCalls,stoppedRetryVisible=!by('reconnect').hidden;
 window.emitStatus('error',false);await tick();const noBindingHidden=by('reconnect').hidden;
 return {initial,manual,onlineHidden,stopped,stoppedRetryVisible,noBindingHidden};})()`);
 console.log(panelResult);
 assert.deepEqual(panelResult.initial,{retry:true,stop:true,detectDisabled:true});
 assert.equal(panelResult.manual,1);assert.equal(panelResult.onlineHidden,true);assert.equal(panelResult.stopped,1);
 assert.equal(panelResult.stoppedRetryVisible,true);assert.equal(panelResult.noBindingHidden,true);
 console.log('Trusted connector panel: manual reconnect, stop, and binding-dependent button states passed.');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+ '\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
