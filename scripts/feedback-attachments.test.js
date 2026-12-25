import test from 'node:test';
import assert from 'node:assert/strict';
import {clipboardImages, feedbackUploadFiles, MAX_FEEDBACK_FILE_BYTES} from '../web/feedback-attachments.js';
const png={type:'image/png',size:1024};
const plain={type:'text/plain',size:12};
test('clipboard images use file items and do not duplicate file list',()=>{
  assert.deepEqual(clipboardImages({items:[{kind:'string',type:'text/plain'},{kind:'file',type:'image/png',getAsFile:()=>png}],files:[png]}),[png]);
  assert.deepEqual(clipboardImages({files:[plain,png]}),[png]);
  assert.deepEqual(clipboardImages({items:[{kind:'string',type:'text/plain'}],files:[]}),[]);
});
test('screenshots share upload limits including attachments on existing feedback',()=>{
  assert.deepEqual(feedbackUploadFiles([png],3),[png]);
  assert.throws(()=>feedbackUploadFiles([png,png],3),/4张/);
  assert.throws(()=>feedbackUploadFiles([png],4),/4张/);
  assert.throws(()=>feedbackUploadFiles([plain],0),/PNG/);
  assert.throws(()=>feedbackUploadFiles([{...png,size:MAX_FEEDBACK_FILE_BYTES+1}],0),/20MB/);
  assert.deepEqual(feedbackUploadFiles([],4),[]);
});
