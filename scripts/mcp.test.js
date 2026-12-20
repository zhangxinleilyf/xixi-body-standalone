import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

async function fixture(t, token) {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(err => err ? reject(err) : resolve()));
  const dir = await mkdtemp(join(tmpdir(), 'xixi-mcp-test-'));
  const password = randomBytes(32).toString('base64url');
  const proc = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, DSH_HOME: dir, BODY_PASSWORD: password, BODY_MCP_TOKEN: token, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill();
      await once(proc, 'exit');
    }
    await rm(dir, { recursive: true, force: true });
  });
  const url = new URL('http://127.0.0.1:' + port);
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(new URL('/healthz', url))).ok) return { url, password };
    } catch { /* wait for the child server */ }
    if (proc.exitCode !== null) break;
    await wait(100);
  }
  assert.fail('Body Record server did not start');
}

test('MCP is disabled by default', async t => {
  const { url } = await fixture(t, '');
  assert.equal((await fetch(new URL('/mcp', url))).status, 404);
});

test('MCP transport, auth isolation, real persistence and deduplication', async t => {
  const token = randomBytes(32).toString('base64url');
  const { url, password } = await fixture(t, token);
  const endpoint = new URL('/mcp', url);
  const auth = { Authorization: 'Bearer ' + token };
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers: { Authorization: 'Bearer ' + password } })).status, 401);
  assert.equal((await fetch(endpoint, { headers: { ...auth, Origin: 'https://outside.invalid' } })).status, 403);
  assert.equal((await fetch(endpoint, { headers: auth })).status, 405);
  assert.equal((await fetch(new URL('/api/plugins/xixi-body/day', url), { headers: auth })).status, 401);

  const connect = async () => {
    const client = new Client({ name: 'body-record-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: auth } }));
    t.after(() => client.close());
    return client;
  };
  const reader = await connect();
  const names = (await reader.listTools()).tools.map(tool => tool.name);
  assert.ok(names.includes('get_period_summary'));
  assert.ok(names.includes('get_body_trend'));
  assert.ok(!names.some(name => name.startsWith('delete')));
  const date = new Date().toISOString().slice(0, 10);
  const log = { requestId: 'meal-001', date, meal: 'lunch',
    items: [{ name: 'MCP测试食物', amount: 100, unit: 'g', kcal: 42, protein: 5, carbs: 5.5, fat: 0, note: '单项备注' }] };
  const call = (tool, args, client = reader) => client.callTool({ name: tool, arguments: args });
  assert.notEqual((await call('log_meal', log)).isError, true);
  const writerAgain = await connect();
  assert.equal((await call('log_meal', log, writerAgain)).structuredContent.replayed, true);
  assert.equal((await call('log_meal', { ...log, meal: 'snack' })).isError, true);
  assert.equal((await call('log_workout', { requestId: 'workout-001', date, title: '测试训练', exercises: [
    { name: '卧推', sets: [{ weight: 60, reps: 5 }] }
  ] })).structuredContent.ok, true);
  assert.equal((await call('log_body_metrics', { requestId: 'body-001', date, weight: 65.6 })).structuredContent.ok, true);
  assert.equal((await call('log_water', { requestId: 'water-001', date, ml: 350 })).structuredContent.ok, true);
  const received = (await call('get_day', { date })).structuredContent;
  assert.equal(received.meals.lunch.items.length, 1);
  assert.equal(received.meals.lunch.items[0].note, '单项备注');
  assert.equal(received.totals.kcal, 42);
  assert.equal(received.workout.workouts[0].exercises[0].sets[0].weight_kg, 60);
  assert.equal(received.water, 350);
  assert.equal((await call('get_period_summary', { range: 'week' })).structuredContent.range, 'week');
  assert.ok((await call('get_body_trend', { days: 14 })).structuredContent.measurements);
  const pageApi = await (await fetch(new URL('/api/plugins/xixi-body/day?date=' + date, url),
    { headers: { Authorization: 'Bearer ' + password } })).json();
  assert.equal(pageApi.day.totals.kcal, 42);
});
