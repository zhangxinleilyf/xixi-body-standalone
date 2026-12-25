import test from 'node:test';
import assert from 'node:assert/strict';
import { allowWindowClose } from '../desktop/window-close.mjs';

test('Windows interactive exit cancels by default; only confirm permits exit',()=>{
  let prevented=0,asked=0;
  const run=(answer,options={})=>allowWindowClose({windows:true,quitting:false,exitsApp:true,event:{preventDefault(){prevented++;}},ask(){asked++;return answer;},...options});
  assert.equal(run(0),false);assert.equal(prevented,1);
  assert.equal(run(1),true);assert.equal(prevented,1);
  assert.equal(run(-1),false);assert.equal(prevented,2);
  for(const options of [{windows:false},{quitting:true},{exitsApp:false}])assert.equal(run(0,options),true);
  assert.equal(asked,3);assert.equal(prevented,2);
  assert.equal(run(1,{ask(){throw Error('dialog failed');}}),false);
});
