import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const work=await mkdtemp(join(tmpdir(),'loopbody-feedback-browser-'));
const {outputFiles}=await build({stdin:{contents:String.raw`
import {createRoot} from 'react-dom/client';
import {AppContext} from './web/api';
import {FeedbackPage} from './web/feedback';
import './web/styles.css';import './web/shell.css';import './web/mobile.css';
let count=0;
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBRsAAAAASUVORK5CYII=';
window.requests=[];
window.fetch=async(path,opts={})=>{
 const p=new URL(path,location.href).pathname,b=opts.body?JSON.parse(opts.body):null;
 window.requests.push({p,b,method:opts.method});let r={ok:true,items:[],total:0};
 if(p.endsWith('/uploads'))r={ok:true,attachment:{id:'shot'+(++count),url:png}};
 return new Response(JSON.stringify(r),{headers:{'Content-Type':'application/json'}});
};
createRoot(document.getElementById('root')).render(<AppContext.Provider value={{user:{username:'test'},revision:0}}><FeedbackPage/></AppContext.Provider>);
window.pasteShots=async n=>{
 const c=document.createElement('canvas');c.width=120;c.height=180;c.getContext('2d').fillRect(0,0,120,180);
 const blob=await new Promise(r=>c.toBlob(r,'image/png')),dt=new DataTransfer();
 for(let i=0;i<n;i++)dt.items.add(new File([blob],'shot'+i+'.png',{type:'image/png'}));
 const input=document.querySelector('#feedback-text');
 input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
};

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
 let chooser;
 let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Page.fileChooserOpened')chooser=m.params;if(m.id&&pending.has(m.id)){const {r,j}=pending.get(m.id);pending.delete(m.id);m.error?j(m.error):r(m.result);}};
 const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,{r,j});ws.send(JSON.stringify({id,method,params}));});
 const ev=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const wait=async expression=>{for(let i=0;i<100;i++){if(await ev(expression))return;await sleep(100);}throw Error('timeout '+expression+' body '+await ev('document.body.innerText'));};
 const click=async text=>{const query="[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==="+JSON.stringify(text)+")";await wait("!!("+query+")");await ev(query+'.click()');};
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await call('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 13; Phone; wv) AppleWebKit/537.36 Version/4.0 Chrome/125.0 Mobile Safari/537.36'});
 await click('提交反馈');
 await wait("!!document.querySelector('#feedback-text')");
 assert.equal(await ev("getComputedStyle(document.querySelector('.feedback-file-input')).display"),'none');
 // The installed Android wrapper accepts only MODE_OPEN (single file), not MODE_OPEN_MULTIPLE.
 assert.equal(await ev("document.querySelector('.feedback-file-input').multiple"),false);
 await call('Page.enable');
 await call('Page.setInterceptFileChooserDialog',{enabled:true});
 async function selectScreenshot() {
  chooser=null;
  const {x,y}=await ev("(()=>{const el=document.querySelector('.feedback-upload-tile');el.scrollIntoView();const rect=el.getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()");
  await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
  for(let i=0;i<50&&!chooser;i++)await sleep(100);
  assert.equal(chooser?.mode,'selectSingle');
  await call('DOM.setFileInputFiles',{backendNodeId:chooser.backendNodeId,files:[join(process.cwd(),'data','img','food','米饭.jpg')]});
 }
 await selectScreenshot();
 await wait("document.querySelectorAll('.feedback-shot').length===1&&!document.querySelector('.feedback-upload-tile').disabled");
 await selectScreenshot();
 await wait("document.querySelectorAll('.feedback-shot').length===2");
 await wait("document.querySelectorAll('.feedback-shot').length===2");
 assert.equal(await ev("window.requests.filter(r=>r.p.endsWith('/uploads')).length"),2);
 await ev("window.pasteShots(3)");
 await wait("document.querySelector('.feedback-error')?.textContent.includes('4张')");
 assert.equal(await ev("window.requests.filter(r=>r.p.endsWith('/uploads')).length"),2);
 await ev("document.querySelector('.feedback-shot-remove').click()");
 await wait("document.querySelectorAll('.feedback-shot').length===1");
 await ev("window.pasteShots(3)");
 await wait("document.querySelectorAll('.feedback-shot').length===4");
 assert.equal(await ev("!!document.querySelector('.feedback-upload-tile')"),false);
 assert.ok(await ev("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+2"),'mobile no overflowing dialog');
 await call('Emulation.setDeviceMetricsOverride',{width:1100,height:900,deviceScaleFactor:1,mobile:false});
 await sleep(250);
 assert.ok(await ev("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth+2"),'desktop no overflowing dialog');
 await call('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36'});
 await call('Page.reload');
 await click('提交反馈');
 await wait("!!document.querySelector('.feedback-file-input')");
 assert.equal(await ev("document.querySelector('.feedback-file-input').multiple"),true);
 console.log('Feedback actual Edge checks passed: two real single-file chooser uploads, desktop multi-select,  pasted screenshots, shared max four, removal and repaste, hidden native input, mobile/desktop layout');
} finally {ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
