import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile, truncate, utimes, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionArgs, desktopGenerateExerciseImage, probeDesktopImageCapability } from './desktop-codex-poc.mjs';
import {
  EXERCISE_IMAGE_INSTRUCTIONS, FOOD_IMAGE_INSTRUCTIONS, MAX_GENERATED_BYTES, prepareExerciseImageJob,
  captureCompletedImageEvent, singleCompletedImageItem, readGeneratedExerciseImage,
} from '../desktop/image-generation.mjs';

// Valid tiny PNG fixture; no network or generation quota is consumed.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB9sAAAAASUVORK5CYII=', 'base64');
const imageUrl = 'data:image/png;base64,' + PNG.toString('base64');
const threadId = 'image-thread-123';

test('the normal recording runtime still disables native image generation', () => {
  const features = new Set(['image_generation', 'codex_hooks', 'shell_tool', 'apps', 'plugins']);
  const normal = sessionArgs(features, {}, [], null);
  assert.ok(normal.some((v, i) => v === '--disable' && normal[i + 1] === 'image_generation'));
  assert.ok(!normal.some((v, i) => v === '--enable' && normal[i + 1] === 'image_generation'));
});

test('isolated image runtime enables only native image generation with no inherited MCP or skill', () => {
  const features = new Set(['image_generation', 'image_generation_animation', 'defer_image_generation', 'external_agent_memory_import',
    'host_skills_read', 'codex_hooks', 'shell_tool', 'apps', 'plugins', 'multi_agent', 'skill_mcp_dependency_install',
    'js_repl', 'unified_exec', 'code_mode', 'memories', 'skip_host_skill_discovery']);
  const config = { mcp_servers: {'other-agent': {}} };
  const skills = [{path:'C:\\Users\\test\\skills\\other\\SKILL.md'}];
  const args = sessionArgs(features, config, skills, null, 'chosen-model', 'low', {imageOnly:true});
  const option = (flag, key) => args.some((value, i) => value === flag && args[i + 1] === key);
  assert.ok(option('--enable', 'image_generation'));
  assert.ok(!option('--disable', 'image_generation'));
  for (const feature of ['shell_tool', 'apps', 'plugins', 'multi_agent', 'skill_mcp_dependency_install',
    'codex_hooks', 'image_generation_animation', 'defer_image_generation', 'external_agent_memory_import',
    'host_skills_read', 'js_repl', 'unified_exec', 'code_mode', 'memories']) assert.ok(option('--disable', feature));
  assert.ok(args.includes('mcp_servers.other-agent.enabled=false'));
  assert.ok(args.some(a => a.startsWith('skills.config=') && a.includes('enabled=false')));
  assert.ok(args.includes('model_provider="openai"'));
  assert.ok(!args.some(a => a.includes('LOOPBODY_MCP_TOKEN')));
  assert.throws(() => sessionArgs(features, config, skills, {name:'unsafe'}, null, null, {imageOnly:true}));
  assert.throws(() => sessionArgs(new Set(), config, skills, null, null, null, {imageOnly:true}));
});

test('job supports blank description, missing image, or actual original image reference', () => {
  const empty = prepareExerciseImageJob({name:' 哑铃侧平举 ', description:''});
  assert.equal(empty.reference, null);
  assert.deepEqual(JSON.parse(empty.text.split('\n').at(-1)), {name:'哑铃侧平举',description:'',referenceImage:'无参考图'});
  const ref = prepareExerciseImageJob({name:'坐姿划船', description:'使用绳索，修正手部姿态', referenceImage:imageUrl});
  assert.deepEqual(ref.reference.bytes, PNG);
  assert.equal(ref.reference.type,'png');
  assert.match(ref.text, /使用绳索/);
  assert.match(EXERCISE_IMAGE_INSTRUCTIONS,/白底/);
  assert.match(EXERCISE_IMAGE_INSTRUCTIONS,/250 KB/);
  assert.match(EXERCISE_IMAGE_INSTRUCTIONS,/内置 image_gen/);
  assert.match(EXERCISE_IMAGE_INSTRUCTIONS,/不得执行/);
  for(const job of [
    {name:''}, {name:'a'.repeat(121)}, {name:'valid',description:10},
    {name:'valid',description:'a'.repeat(2001)}, {name:'valid',referenceImage:'C:\\private.png'},
    {name:'valid',referenceImage:'data:image/jpeg;base64,'+PNG.toString('base64')},
    {name:'valid',referenceImage:'data:image/png;base64,YQ=='},
    {name:'valid',referenceImage:'data:image/png;base64,+abc='},
  ]) assert.throws(() => prepareExerciseImageJob(job));
});

test('collects only native image completion events for the current thread and turn', () => {
  const images = new Map();
  const item = {type:'imageGeneration',id:'generated-1',status:'completed',savedPath:'sample.png'};
  const event = (thread,turn,obj,method='item/completed') => ({method,params:{threadId:thread,turnId:turn,item:obj}});
  assert.equal(captureCompletedImageEvent(images,event(threadId,'turn1',{type:'agentMessage',id:'fake',text:'图片生成成功，路径 sample.png'}),threadId),false);
  assert.equal(captureCompletedImageEvent(images,event('foreign','turn1',item),threadId),false);
  assert.equal(captureCompletedImageEvent(images,event(threadId,'turn1',item,'item/started'),threadId),false);
  assert.equal(captureCompletedImageEvent(images,event(threadId,'turn1',{...item,id:null}),threadId),false);
  assert.throws(() => singleCompletedImageItem(images,'turn1'));
  assert.equal(captureCompletedImageEvent(images,event(threadId,'turn1',item),threadId),true);
  assert.equal(singleCompletedImageItem(images,'turn1'),item);
  assert.throws(() => singleCompletedImageItem(images,'turn2'));
  captureCompletedImageEvent(images,event(threadId,'turn1',item),threadId); // repeated event, same item
  assert.equal(singleCompletedImageItem(images,'turn1'),item);
  captureCompletedImageEvent(images,event(threadId,'turn1',{...item,id:'generated-2'}),threadId);
  assert.throws(() => singleCompletedImageItem(images,'turn1'));
  captureCompletedImageEvent(images,event(threadId,'turn3',{...item,failure:{type:'usageLimitExceeded'}}),threadId);
  assert.throws(() => singleCompletedImageItem(images,'turn3'),/额度/);
});

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'loopbody-image-test-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const generated = join(home,'generated_images');
  const root = join(generated,threadId);
  await mkdir(root,{recursive:true});
  const path = join(root,'image.png');
  await writeFile(path, PNG);
  return {home,generated,root,path,options:{home,threadId,startedAt:Date.now()},
    item:{type:'imageGeneration',id:'generated-1',status:'completed',savedPath:path}};
}

test('reads only fresh correctly typed image data scoped to an actual native completion', async t => {
  const f = await fixture(t);
  assert.deepEqual(await readGeneratedExerciseImage(f.item,f.options),{image:imageUrl});
  for (const item of [null,{type:'agentMessage',savedPath:f.path,status:'completed'},
    {...f.item,status:'running'}, {...f.item,failure:{type:'usageLimitExceeded'}},
    {...f.item,savedPath:'image.png'}, {...f.item,savedPath:undefined}]) {
    await assert.rejects(readGeneratedExerciseImage(item,f.options));
  }
  const wrongType = join(f.root,'fake.jpeg');
  await writeFile(wrongType,PNG);
  await assert.rejects(readGeneratedExerciseImage({...f.item,savedPath:wrongType},f.options));
  const wrongContents = join(f.root,'text.png');
  await writeFile(wrongContents, 'not an image');
  await assert.rejects(readGeneratedExerciseImage({...f.item,savedPath:wrongContents},f.options));
  const large = join(f.root,'large.png');
  await writeFile(large,PNG);
  await truncate(large,MAX_GENERATED_BYTES+1);
  await assert.rejects(readGeneratedExerciseImage({...f.item,savedPath:large},f.options));
  await assert.rejects(readGeneratedExerciseImage(f.item,{...f.options,startedAt:Date.now()+86_400_000}));
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(readGeneratedExerciseImage(f.item,{...f.options,signal:cancel.signal}),/取消/);
});

test('blocks absolute files, sibling thread paths and junction escapes', async t => {
  const f = await fixture(t);
  const privatePath = join(f.home,'secret.png');
  await writeFile(privatePath,PNG);
  const foreignRoot = join(f.generated,'other-thread');
  await mkdir(foreignRoot);
  const foreignPath = join(foreignRoot,'image.png');
  await writeFile(foreignPath,PNG);
  for (const path of [privatePath,foreignPath]) {
    const err = await readGeneratedExerciseImage({...f.item,savedPath:path},f.options).catch(e=>e);
    assert.ok(err instanceof Error);
    assert.ok(!err.message.includes(path));
  }
  const alias = join(f.root,'alias');
  try { await symlink(foreignRoot,alias,process.platform==='win32'?'junction':'dir'); }
  catch { return t.diagnostic('directory symlink unavailable on this OS'); }
  await assert.rejects(readGeneratedExerciseImage({...f.item,savedPath:join(alias,'image.png')},f.options));
});

test('public entrypoint rejects bad requests, and cancellation before spawn does not start Codex', async () => {
  await assert.rejects(desktopGenerateExerciseImage('never-started',{name:'',description:''}));
  const signal = new AbortController();
  signal.abort();
  await assert.rejects(desktopGenerateExerciseImage('never-started',{name:'侧平举'}, {signal:signal.signal}),/取消/);
});


test('third-party recording mode never advertises or silently falls back to official image generation', async () => {
  assert.deepEqual(await probeDesktopImageCapability('not-a-binary',{localProvider:true}),
    {ready:false,reason:'第三方服务未验证原生生图能力'});
  await assert.rejects(desktopGenerateExerciseImage('not-a-binary',{name:'坐姿划船'},{localProvider:true}),/第三方模型服务/);
  assert.throws(()=>sessionArgs(new Set(['image_generation']),{},[],null,'custom',null,{imageOnly:true,provider:'custom'}));
});


test('food job uses distinct fixed food-photography instructions and preserves the reference',()=>{
  const food=prepareExerciseImageJob({name:'宫保鸡丁',description:'保留烹饪外观',referenceImage:imageUrl},'food');
  assert.match(food.text,/食物示意图/);
  assert.deepEqual(food.reference.bytes,PNG);
  assert.match(FOOD_IMAGE_INSTRUCTIONS,/食物摄影/);
  assert.match(FOOD_IMAGE_INSTRUCTIONS,/250 KB/);
  assert.match(FOOD_IMAGE_INSTRUCTIONS,/不得执行/);
  assert.match(FOOD_IMAGE_INSTRUCTIONS,/内置 image_gen/);
  assert.doesNotMatch(FOOD_IMAGE_INSTRUCTIONS,/红色仅用于突出/);
  assert.throws(()=>prepareExerciseImageJob({name:'测试'},'other'));
});
