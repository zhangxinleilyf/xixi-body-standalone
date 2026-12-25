import test from 'node:test';
import assert from 'node:assert/strict';
import { copyMessageText } from '../web/record-copy.js';

test('copy success, clipboard denied fallback, and no copy support',async()=>{
  let copied;
  assert.equal(await copyMessageText('用户原文\n**回复**',{clipboard:{writeText(t){copied=t;}}}),true);
  assert.equal(copied,'用户原文\n**回复**');
  let input,removed=false,restored=false;
  const document={
    activeElement:{focus(){restored=true;}},
    body:{appendChild(el){input=el;}},
    createElement(){return {style:{},focus(){},select(){},setSelectionRange(){},remove(){removed=true;}}},
    execCommand(command){assert.equal(command,'copy');copied=input.value;return true;}
  };
  assert.equal(await copyMessageText('回退原文',{clipboard:{async writeText(){throw Error('denied')}},document}),true);
  assert.equal(copied,'回退原文');assert.equal(removed,true);assert.equal(restored,true);
  assert.equal(await copyMessageText('手动复制',{clipboard:null,document:null}),false);
});
