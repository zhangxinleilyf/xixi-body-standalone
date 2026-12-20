import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { accounts } from '../lib/accounts.js';
import { createLoginGuard, publicOrigin } from '../lib/login-guard.js';

test('graphics are not text; challenges are short-lived, bound, throttled and single-use', () => {
  let time = 10;
  const guard = createLoginGuard({ now: () => time, makeCode: () => '0856' });
  const client = 'example-peer';
  const first = guard.issue(client);
  assert.equal(first.expiresIn, 120);
  assert.deepEqual(Object.keys(first).sort(), ['expiresIn', 'id', 'image']);
  const svg = Buffer.from(first.image.split(',')[1], 'base64').toString();
  assert.match(svg, /<path /);
  assert.doesNotMatch(svg, /<text\b|0856/);
  assert.throws(() => guard.verify('other-peer', first.id, '0856'), { status: 422 });
  guard.verify(client, first.id, '0856');
  assert.throws(() => guard.verify(client, first.id, '0856'), { status: 422 });
  const second = guard.issue(client);
  assert.throws(() => guard.verify(client, second.id, '0857'), { status: 422 });
  assert.throws(() => guard.verify(client, second.id, '0856'), { status: 422 });
  const old = guard.issue(client);
  time += 120000;
  assert.throws(() => guard.verify(client, old.id, '0856'), { status: 422 });
  for (let i = 0; i < 30; i++) guard.issue('another-peer');
  assert.throws(() => guard.issue('another-peer'), { status: 429 });
  for (let i = 0; i < 15; i++) assert.throws(() => guard.verify('third-peer', '', ''), { status: 422 });
  assert.throws(() => guard.verify('third-peer', '', ''), { status: 429 });
});

test('public sessions reject old private tokens and expire after 4 hours', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const pw = randomBytes(32).toString('base64url');
    const regular = await accounts(db, pw);
    const protectedAccounts = await accounts(db, pw, { hardened: true });
    const user = await regular.verify('test-peer', 'body', pw);
    const local = regular.start(user, true, false);
    assert.equal(protectedAccounts.lookup(local.token), undefined);
    const pub = protectedAccounts.start(user, true, false);
    assert.equal(pub.lifetime, 4 * 60 * 60 * 1000);
    assert.equal(protectedAccounts.lookup(pub.token).owner_id, 'master');
    assert.equal(regular.lookup(pub.token), undefined);
  } finally { db.close(); }
});

test('public HTTP entry enforces trusted HTTPS origin, login challenge and separation from private APIs', { timeout: 25000 }, async t => {
  assert.throws(() => publicOrigin('http://example.test'));
  assert.throws(() => publicOrigin('https://example.test/path'));
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(err => err ? reject(err) : resolve()));
  const dir = await mkdtemp(join(tmpdir(), 'xixi-public-test-'));
  const password = randomBytes(32).toString('base64url');
  const origin = 'https://body.example.test';
  const proc = spawn(process.execPath, ['server.js'], { env: {
    ...process.env, DSH_HOME: dir, BODY_PASSWORD: password, BODY_MCP_TOKEN: randomBytes(32).toString('base64url'),
    BODY_PUBLIC_MODE: 'true', BODY_PUBLIC_ORIGIN: origin, HOST: '127.0.0.1', PORT: String(port)
  }, stdio: ['ignore', 'ignore', 'inherit'] });
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) { proc.kill(); await once(proc, 'exit'); }
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port;
  // 模拟可信反代与 Node 服务之间的 HTTP 连接，保留反代选定的 Host。
  const get = (path, options = {}) => new Promise((resolve, reject) => {
    const req = request(base + path, { method: options.method ?? 'GET', headers: options.headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        ok: response.statusCode >= 200 && response.statusCode < 300,
        status: response.statusCode,
        headers: { get: key => response.headers[key.toLowerCase()] },
        json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8'))
      }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
  for (let i = 0; i < 70; i++) {
    try { if ((await get('/healthz')).ok) break; } catch { /* wait */ }
    if (i === 69) assert.fail('Body Record server did not start');
    await wait(100);
  }
  const headers = { Host: 'body.example.test', 'X-Forwarded-Proto': 'https' };
  assert.equal((await get('/')).status, 403);
  assert.equal((await get('/', { headers: { ...headers, 'X-Forwarded-Proto': 'http' } })).status, 403);
  const page = await get('/', { headers });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal((await (await get('/api/auth/session', { headers })).json()).captchaRequired, true);
  assert.equal((await (await get('/api/auth/session', { headers })).json()).canReadOnly, false);
  const response = await get('/api/auth/captcha', { headers });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const captcha = await response.json();
  assert.match(captcha.image, /^data:image\/svg\+xml;base64,/);
  const post = (data, extra) => get('/api/auth/login', {
    method: 'POST',
    headers: { ...headers, Origin: origin, 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify({ username: 'body', password, ...data })
  });
  assert.equal((await post({})).status, 422);
  assert.equal((await post({ captchaId: captcha.id, captchaAnswer: 'bad' })).status, 422);
  assert.equal((await post({}, { Origin: 'https://outside.invalid' })).status, 403);
  assert.equal((await get('/mcp', { headers })).status, 404);
  assert.equal((await get('/api/plugins/xixi-body/day', { headers: { ...headers, Authorization: 'Bearer ' + password } })).status, 404);
  assert.equal((await get('/api/plugins/xixi-body/day', { headers })).status, 401);
});
