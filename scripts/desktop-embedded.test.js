import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const main=readFileSync(new URL('../desktop/main.mjs',import.meta.url),'utf8');
const bridge=readFileSync(new URL('../desktop/connector-preload.cjs',import.meta.url),'utf8');
test('Windows connector settings use an embedded trusted local view rather than a second window',()=>{
  assert.match(main,/isWindows && !firstRun && bodyWindow[\s\S]*?showEmbeddedPanel\(theme\)/);
  assert.match(main,/new WebContentsView\(/);
  assert.match(main,/contentView\.addChildView\(view\)/);
  assert.match(main,/contentView\.removeChildView\(view\)/);
  assert.match(main,/event\.sender !== contents \|\| event\.senderFrame !== contents\.mainFrame/);
  assert.doesNotMatch(bridge,/detect:|start:|stop:|forget:/);
});
