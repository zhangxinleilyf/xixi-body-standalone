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
import {NoteForm,Review} from './web/insights';
import {AppContext} from './web/api';
import './web/styles.css';import './web/shell.css';import './web/mobile.css';import './web/desktop-record.css';import './web/insights.css';
const root=createRoot(document.getElementById('root'));
window.mountForm=()=>root.render(<AppContext.Provider value={{done:()=>window.saved=true}}><NoteForm range="week" anchor="2026-11-04" facts={{from:'2026-11-02',to:'2026-11-08',hasRecords:true}} close={()=>{window.closed=true}}/></AppContext.Provider>);
window.mountForm();
window.showHistory=()=>root.render(<AppContext.Provider value={{user:{readOnly:true},revision:1}}><Review/></AppContext.Provider>);
`,resolveDir:root,loader:'jsx'},bundle:true,jsx:'automatic',outdir:work,entryNames:'app',loader:{'.svg':'dataurl','.woff2':'dataurl','.png':'dataurl','.webp':'dataurl'},write:false});
const contents=Object.fromEntries(outputFiles.map(f=>[f.path.split(/[\\/]/).at(-1),f.contents]));
const html='<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
let serial=0,savedCalls=[];
const server=createServer(async(req,res)=>{
 const k=req.url.split('?')[0].slice(1);let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};
 if(k===''){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return}
 if(contents[k]){res.setHeader('Content-Type',k.endsWith('.css')?'text/css':'text/javascript');res.end(contents[k]);return}
 let result;
 if(k==='api/desktop/reviews/devices')result={ok:true,devices:[{id:'local',name:'PC',online:true,model:'fake',provider:'official'}]};
 else if(k==='api/desktop/reviews/jobs'&&req.method==='GET')result={ok:true,job:null};
 else if(k==='api/desktop/reviews/jobs'){assert.equal(body.anchor,'2026-11-04');result={ok:true,id:'job'+(++serial),status:'pending',model:'fake',provider:'official'};}
 else if(k.endsWith('/save')){savedCalls.push(body.content);result={ok:true,id:1};}
 else if(k==='api/plugins/xixi-body/assessment')result={ok:true,facts:{from:'2026-11-02',to:'2026-11-08',days:1,intake:2000,balance:null,balanceDays:0,parts:{},burn:0,weight:{latest:null,delta:null}},history:[{id:1,kind:'week',range_from:'2026-11-02',range_to:'2026-11-08',model:'member:fake',content:'## 历史建议\n\n**恢复**\n\n- 补充记录\n\n<script>invalid()</script>\n\n![跟踪](https://example.test/track)'}]};

 else if(k.startsWith('api/desktop/reviews/jobs/'))result={ok:true,id:k.split('/').at(-1),status:'draft',content:serial===1?'x'.repeat(3300):'# 模型草稿2\n\n**训练建议**\n\n1. 第一步\n\n| 指标 | 数值 |\n| --- | --- |\n| RPE | 8 |\n\n<script>invalid()</script>\n\n![跟踪](https://example.test/track)',model:'fake',provider:'official'};
 else {res.writeHead(404);res.end();return}
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));
});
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
 const click=label=>evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes("+JSON.stringify(label)+")&&!b.disabled)?.click()");
 await until("document.querySelector('select')?.value==='local' && [...document.querySelectorAll('button')].some(b=>b.textContent.includes('开始 AI 生成')&&!b.disabled)");
 await click('开始 AI 生成');
 await until("document.querySelector('.review-draft-preview')?.innerText.length===3300");
 assert.equal(await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('确认保存')).disabled"),false);
 assert.ok(!(await evaluate("document.body.innerText.includes('请精简')")));
 await click('确认保存');
 await until('window.saved');
 assert.deepEqual(savedCalls,['x'.repeat(3300)]);
 await evaluate('window.saved=false;window.showHistory()');
 await until("!!document.querySelector('.review-note-markdown h2')");
 await evaluate('window.mountForm()');
 await until("document.querySelector('select')?.value==='local'");
 await click('开始 AI 生成');
 await until("document.querySelector('.review-draft-preview h1')?.textContent==='模型草稿2'");
 assert.ok(await evaluate("document.querySelector('.review-draft-preview strong')?.textContent==='训练建议' && !!document.querySelector('.review-draft-preview table') && !document.querySelector('.review-draft-preview script,.review-draft-preview img')"));
 await click('重新生成');
 await until("document.querySelector('.review-draft-preview h1')?.textContent==='模型草稿2'");
 await click('编辑');
 await until("document.querySelector('textarea')?.value.startsWith('# 模型草稿2')");

 await evaluate("(()=>{const el=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'修改后的草稿');el.dispatchEvent(new Event('input',{bubbles:true}));})()");
 await click('确认保存');
 await until("window.saved");
 assert.deepEqual(savedCalls,['x'.repeat(3300),'修改后的草稿']);
 await evaluate('window.showHistory()');
 await until("!!document.querySelector('.review-note-markdown h2')");
 await evaluate("document.querySelector('.note summary').click()");
 assert.ok(await evaluate("document.querySelector('.review-note-markdown h2').textContent==='历史建议' && document.querySelector('.review-note-markdown strong').textContent==='恢复' && document.querySelector('.review-note-markdown li').textContent==='补充记录' && !document.querySelector('.review-note-markdown script,.review-note-markdown img')"));

 console.log('Review: safe Markdown draft/history, regenerate, edit and explicit save passed.');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+ '\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
