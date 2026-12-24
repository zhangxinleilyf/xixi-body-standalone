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
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ReviewPeriodNavigation,reviewBounds} from './web/insights';
import {Heading,Segments,Button} from './web/ui';
import {today} from './web/api';
import {NotebookPen} from 'lucide-react';
import './web/styles.css';import './web/shell.css';import './web/insights.css';import './web/mobile.css';
function Fixture(){
 const [range,setRange]=useState('week'),[anchor,setAnchor]=useState(today());
 window.bounds=reviewBounds(range,anchor);window.anchor=anchor;window.range=range;
 return <div style={{padding:'16px'}}><Heading title="周期评估"><Segments label="评估周期" options={{week:'按周',month:'按月'}} selected={range} onChange={setRange}/><ReviewPeriodNavigation range={range} anchor={anchor} onChange={setAnchor}/><Button icon={NotebookPen}>生成 AI 复盘</Button></Heading><section className="card"><h2>{window.bounds.from} 至 {window.bounds.to}</h2><p>训练、饮食及体型周期数据</p></section></div>;
}
document.documentElement.dataset.theme='light';
createRoot(document.getElementById('root')).render(<Fixture/>);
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
 else if(k.startsWith('api/desktop/reviews/jobs/'))result={ok:true,id:k.split('/').at(-1),status:'draft',content:'模型草稿'+serial,model:'fake',provider:'official'};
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
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 async function until(expression){for(let i=0;i<100;i++){if(await evaluate(expression))return;await sleep(100);}throw Error('Timed out: '+expression);}
 await until("window.bounds?.current===true && !!document.querySelector('.review-period-nav')");
 assert.ok(await evaluate("document.querySelector('[aria-label=下一周]').disabled"));
 await evaluate("document.querySelector('[aria-label=上一周]').click()");
 await until("window.bounds?.current===false");
 assert.ok(await evaluate("document.querySelector('[aria-label=下一周]')&&!document.querySelector('[aria-label=下一周]').disabled"));
 const shot=await call('Page.captureScreenshot',{format:'png'});
 if(process.env.REVIEW_SCREENSHOT)await writeFile(process.env.REVIEW_SCREENSHOT,Buffer.from(shot.data,'base64'));
 await evaluate("[...document.querySelectorAll('button')].find(x=>x.textContent==='回本周').click()");
 await until("window.bounds?.current===true");
 await evaluate("[...document.querySelectorAll('button')].find(x=>x.textContent==='按月').click()");
 await until("window.range==='month' && window.bounds.current");
 assert.ok(await evaluate("document.querySelector('[aria-label=下一月]').disabled"));
 await evaluate("document.querySelector('[aria-label=上一月]').click()");
 await until("window.range==='month'&&!window.bounds.current");
 assert.ok(await evaluate("window.bounds.from.endsWith('-01')"));
 await call('Emulation.setDeviceMetricsOverride',{width:320,height:780,deviceScaleFactor:1,mobile:true});
 assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
 await call('Emulation.setDeviceMetricsOverride',{width:1200,height:780,deviceScaleFactor:1,mobile:false});
 assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
 console.log('Review period: prev/next/current, week/month, 320/390/1200 layouts verified.');
}finally{ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+ '\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
