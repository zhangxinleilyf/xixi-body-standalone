import test from 'node:test';
import assert from 'node:assert/strict';
import {generatedImagePayload,uploadGeneratedImage,IMAGE_UPLOAD_BUDGET,SMALL_IMAGE_UPLOAD_BUDGET} from '../desktop/image-upload.mjs';
function picture(width=1200,height=1200) {
  return {
    isEmpty:()=>false,getSize:()=>({width,height}),
    resize:({width:w,height:h})=>picture(w,h),
    toJPEG:q=>Buffer.alloc(Math.round(width*height*q/130),7)
  };
}
const bytes=x=>Buffer.byteLength(JSON.stringify(x),'utf8');
const tooBig=()=>Object.assign(new Error('413'),{status:413});
test('native JPEG payload is bounded by full JSON bytes and library dimensions',()=>{
  const p=picture();
  assert.equal(IMAGE_UPLOAD_BUDGET,230_000);
  assert.ok(bytes(generatedImagePayload(p))<250_000);
  assert.ok(bytes(generatedImagePayload(p))<=IMAGE_UPLOAD_BUDGET);
  assert.ok(bytes(generatedImagePayload(p,SMALL_IMAGE_UPLOAD_BUDGET))<=SMALL_IMAGE_UPLOAD_BUDGET);
});
test('explicit 413 retries same image once with smaller payload, never resubmits generation',async()=>{
  // Large image simulator with incompressible payloads that shrink with quality/dimensions.
  function large(w=1200,h=1200){return {isEmpty:()=>false,getSize:()=>({width:w,height:h}),resize:({width,height})=>large(width,height),toJPEG:q=>Buffer.alloc(Math.round(w*h*q/200),7)}}
  const p=large(),first=generatedImagePayload(p),sent=[];
  assert.ok(bytes(first)>SMALL_IMAGE_UPLOAD_BUDGET);
  const result=await uploadGeneratedImage(async payload=>{sent.push(payload);if(sent.length===1)throw tooBig();return {ok:true}},first,p);
  assert.equal(result.ok,true);assert.equal(sent.length,2);assert.ok(bytes(sent[1])<=SMALL_IMAGE_UPLOAD_BUDGET);
  let calls=0;await assert.rejects(uploadGeneratedImage(async()=>{calls++;throw tooBig()},first,p),/413/);assert.equal(calls,2);
  calls=0;await assert.rejects(uploadGeneratedImage(async()=>{calls++;throw Object.assign(new Error('auth'),{status:401})},first,p),/auth/);assert.equal(calls,1);
});
