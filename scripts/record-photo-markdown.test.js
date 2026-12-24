import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sendRecordWithPhoto, SMALL_REQUEST_BUDGET } from '../web/record-image.js';
import { RecordMarkdown } from '../web/record-markdown.js';
import { request } from '../web/api.js';

test('413 retries exactly once with bounded serialized payload and unchanged request ID', async () => {
  const sent=[];
  const payload={deviceId:'abc',kind:'auto',date:'2026-12-24',text:'午饭😀'.repeat(800),autoSave:true,image:'data:image/jpeg;base64,'+'x'.repeat(160000)};
  const result=await sendRecordWithPhoto({ payload, requestId:'fixed-request-111', post:async p=>{
    sent.push(p);if(sent.length===1)throw Object.assign(new Error('too big'),{status:413});
    assert.ok(new TextEncoder().encode(JSON.stringify(p)).byteLength<=SMALL_REQUEST_BUDGET); return {id:'single-job'};
  },compress:async max=>'data:image/jpeg;base64,'+'a'.repeat(max-23)});
  assert.equal(result.id,'single-job');assert.equal(sent.length,2);
  assert.equal(sent[0].requestId,sent[1].requestId); assert.equal(sent[0].text,sent[1].text);
});
test('ordinary success, network failure, 409 and second 413 are not retried repeatedly', async () => {
  const payload={image:'data:image/jpeg;base64,'+'x'.repeat(160000)};
  for(const status of [undefined,409]) {
    let calls=0;
    await assert.rejects(()=>sendRecordWithPhoto({payload,requestId:'fixed',post:async()=>{calls++;throw Object.assign(new Error('failure'),{status});},compress:()=>{throw new Error('unexpected compression')}}));
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(()=>sendRecordWithPhoto({payload,requestId:'fixed',post:async()=>{calls++;throw Object.assign(new Error('413'),{status:413});},compress:async()=>'smaller-image'}));
  assert.equal(calls,2);
  const result=await sendRecordWithPhoto({payload,requestId:'fixed',post:async()=>({ok:true}),compress:()=>{throw new Error('unexpected compression')}});
  assert.equal(result.ok,true);
});
test('HTML proxy response exposes 413 and actionable message, no HTML injected', async () => {
  const old=globalThis.fetch;
  try{
    globalThis.fetch=async()=>new Response('<html>413 nginx</html>',{status:413,headers:{'Content-Type':'text/html'}});
    await assert.rejects(()=>request('/api/desktop/messages',{method:'POST',data:{}}),error=>error.status===413&&/服务器限制/.test(error.message)&&!error.message.includes('html'));
  }finally{globalThis.fetch=old;}
});
const render=text=>renderToStaticMarkup(React.createElement(RecordMarkdown,{text}));
test('assistant markdown supports bold, headings, ordered lists, inline code, fences and GFM table',()=>{
  const html=render('# 饮食建议\n\n**已经记录**\n\n1. 鸡蛋\n2. 米饭\n\n| 指标 | 数值 |\n| --- | --- |\n| 热量 | 300 |\n\n`代码`\n\n```text\nfoo\n```');
  for(const marker of ['<h1>饮食建议</h1>','<strong>已经记录</strong>','<ol>','<table>','<td>300</td>','<pre><code','<code>代码</code>']) assert.ok(html.includes(marker),html);
  assert.ok(!html.includes('**已经记录**'));
});
test('model-supplied HTML and external image requests are inert; unsafe schemes never become links',()=>{
  const html=render('<script>alert(1)</script>\n\n![跟踪图](https://example.test/track)\n\n[恶意链接](javascript:alert%281%29)\n\n[普通](https://example.test/)');
  assert.ok(!html.includes('<script'));assert.ok(!html.includes('<img'));assert.ok(!html.includes('javascript:'));assert.ok(!html.includes('track'));
  assert.ok(html.includes('noopener noreferrer nofollow'));
});

import { mediaTypeForRequest } from '../desktop/media-policy.mjs';
test('microphone and camera are granted only for the configured main desktop page',()=>{
 const args={permission:'media',requestingUrl:'https://example.test',mainUrl:'https://example.test/loop-body/#ai-record',configuredSite:'https://example.test/loop-body',mediaTypes:['audio'],isMainFrame:true,sameContents:true};
 assert.equal(mediaTypeForRequest(args),'audio');assert.equal(mediaTypeForRequest({...args,mediaTypes:['video']}),'video');
 for(const bad of [{mediaTypes:['audio','video']},{mediaTypes:['screen']},{permission:'geolocation'},{requestingUrl:'https://evil.test'},{mainUrl:'https://example.test/other/'},{isMainFrame:false},{sameContents:false}])assert.equal(mediaTypeForRequest({...args,...bad}),null);
});
