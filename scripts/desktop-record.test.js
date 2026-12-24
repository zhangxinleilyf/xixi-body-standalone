import assert from 'node:assert/strict';
import test from 'node:test';
import { draftRequest, shapeResult } from '../desktop/schemas.mjs';

const job = { kind: 'auto', date: '2027-01-01', text: '昨天喝了 300 毫升水' };
const water = { ml: 300, mode: 'add' };
const modelReply = date => ({ reply: '饮水 300 毫升', draft: { kind: 'water', data: water, date } });

test('chat supplies the local reference date to Codex and accepts a resolved date', () => {
  const input = draftRequest(job);
  assert.match(input.instruction, /2027-01-01/);
  assert.match(input.instruction, /2026-12-31/);
  assert.equal(input.job.text, job.text);
  const variant = input.schema.properties.draft.anyOf.find(item => item.properties?.kind.enum.includes('water'));
  assert.ok(variant.required.includes('date'));
  assert.deepEqual(shapeResult(job, modelReply('2026-12-31')).draft, { ...water, date: '2026-12-31' });
});

test('undated messages default to today, not the previous saved entry', () => {
  const next = { ...job, text: '又喝了 300 毫升水', history: [{ date: '2026-12-31', saved: true }] };
  assert.equal(shapeResult(next, modelReply(null)).draft.date, next.date);
  assert.equal(shapeResult(next, { reply: '哪一天？', draft: null }).draft, undefined);
});

test('impossible dates cannot be saved, and explicit non-chat jobs keep their date', () => {
  for (const date of ['2026-02-29', '2026-13-01', '昨天', '']) {
    assert.equal(shapeResult(job, modelReply(date)).draft, undefined);
  }
  assert.equal(shapeResult(job, modelReply('2024-02-29')).draft.date, '2024-02-29');
  assert.equal(shapeResult({ ...job, kind: 'water' }, { reply: '', draft: water }).draft.date, job.date);
});


import { sessionArgs, chooseModel, publicProgress } from '../scripts/desktop-codex-poc.mjs';
test('runtime MCP injection disables inherited servers and skills without copying credentials', () => {
  const args = sessionArgs(new Set(['image_generation', 'codex_hooks']), { mcp_servers: { 'existing-agent': {} } },
    [{ path: 'C:\\Users\\test\\skills\\example\\SKILL.md' }],
    { name: 'loopbody_session', url: 'https://example.test/loop-body/mcp/desktop' });
  assert.ok(args.includes('mcp_servers.existing-agent.enabled=false'));
  assert.ok(args.includes('mcp_servers.loopbody_session.bearer_token_env_var="LOOPBODY_MCP_TOKEN"'));
  assert.ok(args.includes('mcp_servers.loopbody_session.url="https://example.test/loop-body/mcp/desktop"'));
  assert.ok(args.some(arg => arg.startsWith('skills.config=') && arg.includes('enabled=false')));
  assert.ok(args.includes('codex_hooks'));
  assert.ok(args.includes('project_doc_max_bytes=0'));
  assert.throws(() => sessionArgs(new Set(), { mcp_servers: { 'unsafe.name': {} } }, []));
});


test('reuse the configured model only when it appears in the accessible CLI catalog', () => {
  const catalog = [{ model: 'gpt-5.3-codex', isDefault: true }, { model: 'gpt-5.4' }, { model: 'hidden', hidden: true }];
  assert.equal(chooseModel('gpt-6.3-astra', catalog), 'gpt-5.3-codex');
  assert.equal(chooseModel('gpt-5.4', catalog), 'gpt-5.4');
  assert.equal(chooseModel('hidden', catalog), 'gpt-5.3-codex');
  assert.equal(chooseModel('missing', []), undefined);
});


test('only public reasoning summaries and tool status cross the live progress boundary', () => {
  const params = { itemId: 'reasoning1', delta: 'raw private reasoning' };
  assert.equal(publicProgress({method: 'item/reasoning/textDelta', params}), null);
  assert.equal(publicProgress({method: 'item/reasoning/summaryTextDelta', params: {...params, delta: '公开摘要'}}).text, '公开摘要');
  const item = {type: 'mcpToolCall', id: '1', tool: 'get_day', arguments: { token: 'never forward' }};
  assert.deepEqual(publicProgress({method:'item/started',params:{item}}),
    {kind:'tool',key:'tool:1',text:'正在查询当天记录'});
  assert.equal(publicProgress({method:'item/completed',params:{item:{...item,status:'failed'}}}).text, '查询当天记录 · 失败');
});


import { createMcpRelay } from '../desktop/mcp-relay.mjs';
test('persistent MCP relay binds each tool call to exactly the active job', async () => {
  const passed = [];
  const relay = await createMcpRelay({site:'https://example.test/loop-body',token:'server-token',
    fetchImpl: async (url, options) => {
      passed.push({job:url.searchParams.get('job'),path:url.pathname,auth:options.headers.Authorization,
        method:JSON.parse(options.body.toString()).method});
      return new Response(JSON.stringify({jsonrpc:'2.0',id:1,result:{}}),{headers:{'Content-Type':'application/json'}});
    }});
  const call = (method, token=relay.secret) => fetch(relay.url,{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method})});
  try {
    assert.equal((await call('tools/call')).status,409);
    assert.equal((await call('tools/list','bad-secret')).status,401);
    assert.equal((await call('tools/list')).status,200);
    const endA = relay.activate('a'.repeat(32));
    assert.throws(() => relay.activate('b'.repeat(32)));
    assert.equal((await call('tools/call')).status,200);
    endA();
    assert.equal((await call('tools/call')).status,409);
    const controller = new AbortController();
    const endB = relay.activate('b'.repeat(32), controller.signal);
    assert.equal((await call('tools/call')).status,200);
    controller.abort();
    assert.equal((await call('tools/call')).status,409);
    endB();
    assert.deepEqual(passed.map(x=>x.job),[null,'a'.repeat(32),'b'.repeat(32)]);
    assert.ok(passed.every(x=>x.path==='/loop-body/mcp/desktop'&&x.auth==='Bearer server-token'));
  } finally { await relay.close(); }
});


import { providerEnvironment, providerFingerprint, isOfficialProvider, codexEnvironment } from '../scripts/desktop-codex-poc.mjs';
test('proxy mode preserves exact model provider and restricts credential environment', () => {
  const config = { model_provider:'my-proxy', model_providers: {'my-proxy': {base_url:'https://proxy.example.test/v1', env_key:'CUSTOM_API_KEY', wire_api:'responses'}} };
  const env = providerEnvironment(config, {CODEX_HOME:'test'}, {CUSTOM_API_KEY:'test-key',OPENAI_API_KEY:'other-key',LOOPBODY_MCP_TOKEN:'private',NODE_OPTIONS:'bad',HTTPS_PROXY:'http://127.0.0.1:7890'});
  assert.deepEqual(env, {CODEX_HOME:'test',CUSTOM_API_KEY:'test-key',HTTPS_PROXY:'http://127.0.0.1:7890'});
  assert.ok(sessionArgs(new Set(),config,[],null,'my-model',null,{provider:'my-proxy'}).includes('model_provider="my-proxy"'));
  assert.ok(sessionArgs(new Set(),{},[],null,null,null).includes('model_provider="openai"'));
  assert.notEqual(providerFingerprint(config,env),providerFingerprint({...config,model_provider:'openai'},env));
  assert.notEqual(providerFingerprint(config,env),providerFingerprint(config,{...env,HTTPS_PROXY:'http://127.0.0.1:8888'}));
  const unsafe = {...config,model_providers:{'my-proxy':{env_key:'LOOPBODY_MCP_TOKEN'}}};
  assert.equal(providerEnvironment(unsafe,{}, {LOOPBODY_MCP_TOKEN:'private'}).LOOPBODY_MCP_TOKEN,undefined);
  assert.equal(codexEnvironment('test').OPENAI_API_KEY, undefined);
});
test('official mode refuses custom provider or endpoints unless explicitly selected',()=>{
  assert.equal(isOfficialProvider({model_provider:'openai'},{}),true);
  assert.equal(isOfficialProvider({model_provider:'OpenAI'},{}),false);
  assert.equal(isOfficialProvider({model_provider:'openai',openai_base_url:'https://proxy.example.test'},{}),false);
  assert.equal(isOfficialProvider({model_provider:'openai'},{OPENAI_BASE_URL:'https://api.openai.com/v1'}),true);
  assert.equal(isOfficialProvider({model_provider:'openai'},{OPENAI_BASE_URL:'https://api.openai.com.evil.test'}),false);
});
