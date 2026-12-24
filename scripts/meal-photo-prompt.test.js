import test from 'node:test';
import assert from 'node:assert/strict';
import {RECORD_INSTRUCTIONS} from './desktop-codex-poc.mjs';
import {draftRequest} from '../desktop/schemas.mjs';
test('meal photo instructions identify ingredients and avoid dish/component double logging',()=>{
 for(const term of ['西兰花','鸡胸肉','用油','不确定营养填0','不得同时入账整道菜','包装成品','取得用户确认','不自动新建食物库']) {
  if(term==='用油')assert.match(RECORD_INSTRUCTIONS,/用户确认使用的油/);else assert.ok(RECORD_INSTRUCTIONS.includes(term),term);
 }
 const instructions=draftRequest({kind:'meals',date:'2026-12-24',text:'拍照记录午餐'}).instruction;
 for(const term of ['actual visible ingredients','cooking oil only when confirmed','never double-count','null draft','packaged item','not zero','Never create food catalogue items']) assert.ok(instructions.includes(term),term);
 assert.match(RECORD_INSTRUCTIONS,/拍照识别出的每种食材先用 search_foods/);
 assert.match(RECORD_INSTRUCTIONS,/是否添加到我的食物库/);
 assert.match(RECORD_INSTRUCTIONS,/用户不要建库时仍可仅记录实际一餐/);
 assert.match(RECORD_INSTRUCTIONS,/createPlanToken 与 confirmed=true 新增个人食物/);
});
