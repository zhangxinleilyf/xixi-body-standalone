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
import {AppContext} from './web/api';
import {MemberAiMode,MemberAiAdminPage,MemberAiUsagePage} from './web/member-ai';
import './web/styles.css';import './web/shell.css';import './web/mobile.css';
let mode='codex',active=false,application=null;
const provider={id:'p1',vendor:'openai',name:'OpenAI',baseUrl:'https://api.openai.com/v1',keyMasked:'••••abcd',models:[{id:'model1',capabilities:['text','image','tools'],maxContext:10000,maxOutput:2000}],limits:{period:'month'},enabled:true};
const provider2={...provider,id:'p2',vendor:'qwen',name:'Qwen'};
let routing={global:['p1','p2'],overrides:{}}, providers=[provider,provider2];
const limits={calls:30,tokens:100000,images:2,concurrency:1};
const used={calls:5,inputTokens:123,outputTokens:34,tokens:157,images:1,running:0,unknownTokens:1};
const account={ownerId:'u1',username:'user',displayName:'测试用户',get entitlement(){return {active,limits,used};}};
window.requests=[];
window.fetch=async(path,opts={})=>{const u=new URL(path,location.href),p=u.pathname,b=opts.body?JSON.parse(opts.body):null;window.requests.push({p,b,method:opts.method,contentType:opts.headers?.['Content-Type']});let r={ok:true};
if(p.endsWith('/status'))Object.assign(r,{mode,entitlement:{active,limits,used},application});
else if(p.endsWith('/mode'))mode=b.mode;
else if(p.endsWith('/apply'))application={id:'a1',status:'pending',ownerId:'u1',username:'user',reason:b.reason,createdAt:Date.now()};
else if(p.endsWith('/config'))Object.assign(r,{providers,routing,accounts:[account],applications:application?[application]:[]});
else if(p.endsWith('/probe')){if(!b.confirmed)throw Error('probe missing confirmation');if(b.kind==='text')Object.assign(r,{kind:'text',content:'文字测试响应',elapsedMs:850,usage:{inputTokens:8,outputTokens:4,images:0}});else Object.assign(r,{kind:'image',imageUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBRsAAAAASUVORK5CYII=',elapsedMs:900,usage:{images:1}});}
else if(opts.method==='DELETE'&&p.includes('/admin/providers/')){
 if(opts.headers?.['Content-Type']!=='application/json'||!b||Array.isArray(b)||typeof b!=='object')
  return new Response(JSON.stringify({detail:'请发送 JSON'}),{status:415,headers:{'Content-Type':'application/json'}});
 const id=p.split('/').at(-1);providers=providers.filter(q=>q.id!==id);routing.global=routing.global.filter(q=>q!==id);
}
else if(p.endsWith('/routing'))routing=b;
else if(p.endsWith('/decision')){application={...application,status:b.approve?'approved':'rejected'};active=b.approve;}
else if(p.includes('/usage')){const row={calls:5,inputTokens:123,outputTokens:34,totalTokens:157,images:1,failed:1,success:4,pending:0,unknownTokens:1,unknownImages:0};Object.assign(r,{summary:row,users:[{...row,ownerId:'u1',username:'user',displayName:'测试用户'}],providers:[{...row,providerId:'p1',name:'OpenAI',vendor:'openai'}],daily:[{...row,date:u.searchParams.get('from')}]});}
return new Response(JSON.stringify(r),{headers:{'Content-Type':'application/json'}});};
const root=createRoot(document.getElementById('root'));
window.render=(page,superadmin=false,admin=false)=>root.render(<AppContext.Provider value={{user:{isSuperAdmin:superadmin,role:admin||superadmin?'admin':'user'},revision:0,done:()=>{}}}>{page==='mode'?<MemberAiMode/>:page==='config'?<MemberAiAdminPage/>:<MemberAiUsagePage/>}</AppContext.Provider>);
window.render('mode');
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
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await click('申请开通会员 AI');await click('提交申请');await wait("document.body.innerText.includes('已提交申请')");
 await ev("render('config',true)");await wait("document.body.innerText.includes('OpenAI')");
 await click('配置');await click('测试文字');await wait("document.body.innerText.includes('可能消耗实际额度')");assert.equal(await ev("window.requests.filter(r=>r.p.endsWith('/probe')).length"),0);
 await ev("document.querySelector('.member-ai-probe-confirm .btn.ghost').click()");assert.equal(await ev("window.requests.filter(r=>r.p.endsWith('/probe')).length"),0);
 await click('测试文字');await click('确认测试');await wait("document.body.innerText.includes('文字测试响应')");
 await click('测试生图');await click('确认测试');await wait("!!document.querySelector('.member-ai-probe-result img')");assert.equal(await ev("window.requests.filter(r=>r.p.endsWith('/probe')).length"),2);
 await click('取消');await click('使用顺序');await ev("document.querySelector('[aria-label=上移供应商]:not(:disabled)').click()");await click('保存使用顺序');await wait("window.requests.some(r=>r.p.endsWith('/routing')&&r.b.global[0]==='p2')");
 await wait("!!document.querySelector('.member-ai-notification')");await ev("document.querySelector('.member-ai-notification').parentElement.click()");await click('批准开通');await click('确认批准');await wait("document.body.innerText.includes('已批准')");
 await click('供应商');await wait("!!document.querySelector('[aria-label=\"删除 OpenAI\"]')");await ev("document.querySelector('[aria-label=\"删除 OpenAI\"]').click()");await click('删除');await wait("window.requests.some(r=>r.method==='DELETE'&&r.p.endsWith('/p1')&&r.contentType==='application/json'&&JSON.stringify(r.b)==='{}')");await wait("!document.querySelector('[aria-label=\"删除 OpenAI\"]')");
 await ev("render('mode')");await wait("document.body.innerText.includes('我的会员额度')");await ev("document.querySelectorAll('.member-ai-mode-select')[1].click()");await wait("window.requests.some(r=>r.p.endsWith('/mode')&&r.b.mode==='member')");
 await ev("render('config',false,true)");await wait("document.body.innerText.includes('仅超级管理员')");
 await ev("render('usage',false,true)");await wait("document.body.innerText.includes('全平台 Token 趋势')");await ev("document.querySelector('.member-ai-user-link').click()");await wait("document.body.innerText.includes('用户 Token 趋势')");await click('返回全平台');await wait("document.body.innerText.includes('全平台 Token 趋势')");
 assert.ok(await ev("document.documentElement.scrollWidth<=window.innerWidth+2"),'mobile no page overflow');
 await call('Emulation.setDeviceMetricsOverride',{width:1100,height:900,deviceScaleFactor:1,mobile:false});await sleep(250);
 assert.ok(await ev("document.documentElement.scrollWidth<=window.innerWidth+2"),'desktop no horizontal overflow');
 console.log('Member AI actual Edge checks passed: confirmed text/image probes, cancel does not call provider, mobile apply, superadmin order/approval, user mode, ordinary admin permission and usage chart drilldown/reset, desktop/mobile layout');
} finally {ws?.close();child.kill();await new Promise(r=>server.close(r));await sleep(300);if(resolve(work).startsWith(resolve(tmpdir())+'\\'))await rm(work,{recursive:true,force:true}).catch(()=>{});}
