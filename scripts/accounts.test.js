import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

const password = 'development-only-bootstrap-password';
const memberPassword = 'temporary-member-password';
const panel = '/api/plugins/xixi-body';
const date = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });

async function fixture(t, preload = './scripts/fixtures/captcha-code.js') {
  const dir = await mkdtemp(join(tmpdir(), 'xixi-accounts-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const host = '127.0.0.1:' + socket.address().port;
  const port = String(socket.address().port);
  await new Promise(resolve => socket.close(resolve));
  let server;
  async function stop() {
    if (server?.exitCode === null && !server.killed) {
      server.kill();
      await once(server, 'exit');
    }
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://' + host;
  async function start() {
    await stop();
    server = spawn(process.execPath, ['--import', preload, 'server.js'], {
      env: { ...process.env, DSH_HOME: dir, BODY_PASSWORD: password, BODY_LOCAL_VIEW_HOST: host, HOST: '127.0.0.1', PORT: port },
      stdio: ['ignore', 'ignore', 'inherit']
    });
    for (let i = 0; i < 80; ++i) {
      try { if ((await fetch(base + '/healthz')).ok) return; } catch { /* waiting for listen */ }
      await pause(100);
    }
    assert.fail('Server did not start');
  }
  await start();
  async function api(cookie, method, path, body, status = 200, headers = {}) {
    const response = await fetch(base + path, {
      method, headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(data.error));
    const setCookie = response.headers.get('set-cookie');
    return { ...data, cookie: setCookie?.split(';')[0], setCookie };
  }
  const login = async (username, password, options, status, headers) => {
    const { id } = await api('', 'GET', '/api/auth/captcha');
    return api('', 'POST', '/api/auth/login', {
      username, password, captchaId: id, captchaAnswer: '0856', ...options
    }, status, headers);
  };
  return { api, login, restart: start, dir, base };
}

test('an existing account can bind a phone and sign in to the same account', async t => {
  const { api, login, restart } = await fixture(t, './scripts/fixtures/phone-sms.js');
  const phone = '13800138001';
  const { cookie, user } = await login('body', password);
  assert.equal((await api(cookie, 'GET', '/api/auth/phone/binding')).bound, false);
  const { id } = await api('', 'GET', '/api/auth/captcha');
  const data = { phone, purpose: 'bind', captchaId: id, captchaAnswer: '0856' };
  await api('', 'POST', '/api/auth/phone/send', data, 403);
  const { challengeId } = await api(cookie, 'POST', '/api/auth/phone/send', data);
  const bind = { phone, challengeId, code: '012345' };
  await api('', 'POST', '/api/auth/phone/bind', bind, 403);
  await api(cookie, 'POST', '/api/auth/phone/bind', bind);
  assert.equal((await api(cookie, 'GET', '/api/auth/phone/binding')).bound, true);
  await restart();
  const picture = await api('', 'GET', '/api/auth/captcha');
  const sms = await api('', 'POST', '/api/auth/phone/send', { ...data, purpose: 'login', captchaId: picture.id });
  const signedIn = await api('', 'POST', '/api/auth/phone/login', { ...bind, challengeId: sms.challengeId });
  assert.equal(signedIn.user.username, user.username);
  await restart();
  const newPhone = '13800138002';
  async function replaceCode(purpose, target) {
    const picture = await api('', 'GET', '/api/auth/captcha');
    return api(signedIn.cookie, 'POST', '/api/auth/phone/send', {
      ...data, purpose, phone: target, captchaId: picture.id
    });
  }
  const old = await replaceCode('replace-old', phone);
  const next = await replaceCode('replace-new', newPhone);
  const replaced = await api(signedIn.cookie, 'POST', '/api/auth/phone/replace', {
    phone: newPhone, challengeId: next.challengeId, code: bind.code,
    oldPhone: phone, oldChallengeId: old.challengeId, oldCode: bind.code
  });
  assert.equal(replaced.maskedPhone, '138****8002');
  await restart();
  const newPicture = await api('', 'GET', '/api/auth/captcha');
  const newSms = await api('', 'POST', '/api/auth/phone/send', {
    ...data, phone: newPhone, purpose: 'login', captchaId: newPicture.id
  });
  assert.equal((await api('', 'POST', '/api/auth/phone/login', {
    ...bind, phone: newPhone, challengeId: newSms.challengeId
  })).user.username, user.username);
});

test('phone registration creates a private member account and allows SMS login after restart', async t => {
  const { api, login, restart, dir } = await fixture(t, './scripts/fixtures/phone-sms.js');
  const phone = '13800138000';
  async function issue(purpose) {
    const { id } = await api('', 'GET', '/api/auth/captcha');
    return api('', 'POST', '/api/auth/phone/send', {
      phone, purpose, captchaId: id, captchaAnswer: '0856'
    });
  }
  assert.equal((await api('', 'GET', '/api/auth/session')).phoneAuthEnabled, true);
  const { challengeId } = await issue('register');
  const registration = { phone, challengeId, code: '012345', displayName: '测试成员', password: 'Test1234' };
  await api('', 'POST', '/api/auth/phone/register', { ...registration, password: 'Test123' }, 422);
  const registered = await api('', 'POST', '/api/auth/phone/register', registration);
  assert.equal(registered.user.role, 'member');
  assert.equal(registered.user.displayName, registration.displayName);
  assert.equal((await login(phone, registration.password)).user.username, registered.user.username);
  assert.ok(!JSON.stringify(registered.user).includes(phone));
  await api('', 'POST', '/api/auth/phone/register', registration, 422);
  await api(registered.cookie, 'GET', '/api/users', undefined, 403);
  await restart();
  const next = await issue('login');
  const signedIn = await api('', 'POST', '/api/auth/phone/login', {
    phone: '+86' + phone, challengeId: next.challengeId, code: '012345'
  });
  assert.equal(signedIn.user.username, registered.user.username);
  assert.equal((await api(signedIn.cookie, 'GET', '/api/auth/session')).user.username, registered.user.username);
  const admin = await login('body', password);
  const path = '/api/users/' + registered.user.username;
  await api(signedIn.cookie, 'DELETE', path, {}, 403);
  await api(admin.cookie, 'DELETE', '/api/users/body', {}, 403);
  await api(admin.cookie, 'DELETE', path, {});
  assert.equal((await api(signedIn.cookie, 'GET', '/api/auth/session')).user, null);
  const db = new DatabaseSync(join(dir, 'xixi-body', 'body.db'));
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM standalone_phone_identity').get().n, 0);
  } finally { db.close(); }
});

test('phone password reset requires the bound phone and revokes existing sessions', async t => {
  const { api, login, restart } = await fixture(t, './scripts/fixtures/phone-sms.js');
  const phone = '13800138005';
  async function issue(number, purpose) {
    const { id } = await api('', 'GET', '/api/auth/captcha');
    return api('', 'POST', '/api/auth/phone/send', { phone: number, purpose, captchaId: id, captchaAnswer: '0856' });
  }
  const registration = await issue(phone, 'register');
  const { user, cookie } = await api('', 'POST', '/api/auth/phone/register', {
    phone, challengeId: registration.challengeId, code: '012345', displayName: '密码重置测试', password: memberPassword
  });
  const otherSession = (await login(phone, memberPassword)).cookie;
  const resetPath = '/api/auth/phone/reset';
  const data = { phone, challengeId: registration.challengeId, code: '012345', password: 'Reset123' };
  await api('', 'POST', resetPath, data, 422);
  await restart();
  const unknownPhone = '13800138006';
  const unknown = await issue(unknownPhone, 'reset');
  await api('', 'POST', resetPath, { ...data, phone: unknownPhone, challengeId: unknown.challengeId }, 422);
  const challenge = await issue(phone, 'reset');
  data.challengeId = challenge.challengeId;
  await api('', 'POST', '/api/auth/phone/login', data, 422);
  await api('', 'POST', resetPath, { ...data, phone: unknownPhone }, 422);
  await api('', 'POST', resetPath, { ...data, code: '111111' }, 422);
  await api('', 'POST', resetPath, { ...data, password: 'Reset12' }, 422);
  const reset = await api('', 'POST', resetPath, data);
  assert.equal(reset.cookie, undefined);
  await api('', 'POST', resetPath, data, 422);
  for (const oldCookie of [cookie, otherSession]) {
    assert.equal((await api(oldCookie, 'GET', '/api/auth/session')).user, null);
  }
  await login(phone, memberPassword, {}, 401);
  assert.equal((await login(phone, data.password)).user.username, user.username);
  const admin = (await login('body', password)).cookie;
  await api(admin, 'PATCH', '/api/users/' + user.username, { active: false });
  assert.equal((await login(phone, memberPassword, {}, 401)).error, '用户名或密码不正确');
  assert.equal((await login(phone, data.password, {}, 403)).error, '账号已停用，请联系管理员');
});

test('nutrition targets recalculate from profile and weight unless protected', async t => {
  const { api, login, restart } = await fixture(t);
  const { cookie } = await login('body', password);
  const profile = panel + '/profile';
  const target = panel + '/target';
  const getTarget = async () => (await api(cookie, 'GET', profile)).target;
  const updateWeight = (weight, key) =>
    api(cookie, 'POST', '/api/v1/body', { date, weight }, 201, { 'Idempotency-Key': key });

  await api(cookie, 'PATCH', profile, {
    sex: 'male', birth_year: Number(date.slice(0, 4)) - 30, height_cm: 175, goal: 'maintain'
  });
  const incomplete = await api(cookie, 'GET', profile);
  assert.equal(incomplete.weight_kg, null);
  assert.equal(incomplete.target.kcal, 1800);
  await api(cookie, 'PATCH', profile, { weight_kg: 75 });
  const initial = await getTarget();
  assert.equal(initial.protected, false);
  assert.notEqual(initial.kcal, 1800);
  await api(cookie, 'PATCH', profile, { goal: 'cut' });
  const adjusted = await getTarget();
  assert.ok(adjusted.kcal < initial.kcal);
  assert.notEqual(adjusted.carbs, initial.carbs);
  assert.notEqual(adjusted.protein, initial.protein);

  const manual = { kcal: 2100, carbs: 240, protein: 150, fat: 60, protected: true, workoutRefill: false };
  await api(cookie, 'PUT', target, manual);
  await api(cookie, 'PATCH', profile, { weight_kg: 80, goal: 'maintain' });
  await updateWeight(83, 'nutrition-weight-protected');
  await restart();
  assert.deepEqual(await getTarget(), manual);

  await api(cookie, 'PUT', target, { protected: false });
  const resumed = await getTarget();
  assert.equal(resumed.protected, false);
  assert.equal(resumed.workoutRefill, false);
  assert.notEqual(resumed.kcal, manual.kcal);
  await updateWeight(86, 'nutrition-weight-auto');
  const recalculated = await getTarget();
  for (const key of ['kcal', 'carbs', 'protein', 'fat']) assert.notEqual(recalculated[key], resumed[key]);
  await api(cookie, 'POST', '/api/v1/workouts', {
    date, title: '训练回补测试',
    exercises: [{ name: '跑步', muscle: '有氧', sets: [{ weight: 0, reps: 30, note: '30 分钟' }] }]
  }, 201, { 'Idempotency-Key': 'nutrition-training' });
  const getDay = async () => (await api(cookie, 'GET', panel + '/day?date=' + date)).day;
  const withoutRefill = await getDay();
  assert.ok(withoutRefill.burn.kcal > 0);
  assert.equal(withoutRefill.target.added, 0);
  assert.equal(withoutRefill.target.kcal, recalculated.kcal);
  await api(cookie, 'PUT', target, { workoutRefill: true });
  assert.deepEqual(await getTarget(), { ...recalculated, workoutRefill: true });
  const withRefill = await getDay();
  const added = Math.min(Math.round(withoutRefill.burn.kcal * 0.5), 400);
  assert.deepEqual(withRefill.burn, withoutRefill.burn);
  assert.deepEqual(withRefill.balance, withoutRefill.balance);
  assert.equal(withRefill.target.added, added);
  assert.equal(withRefill.target.kcal, recalculated.kcal + added);
  assert.equal(withRefill.target.carbs, Math.round((recalculated.carbs + added / 4) * 10) / 10);
  assert.equal(withRefill.target.protein, recalculated.protein);
  assert.equal(withRefill.target.fat, recalculated.fat);
});

test('login, isolation, scoped record keys and edit permissions', async t => {
  const { api, login, dir } = await fixture(t);
  const session = await api('', 'GET', '/api/auth/session');
  assert.equal(session.captchaRequired, true);
  assert.equal(session.canRemember, true);
  await api('', 'POST', '/api/auth/login', { username: 'body', password }, 422);
  const admin = await login('body', password, { remember: true });
  assert.equal(admin.user.role, 'admin');
  assert.match(admin.setCookie, /HttpOnly; SameSite=Strict; Max-Age=2592000/);
  const a = admin.cookie;
  await api(a, 'POST', '/api/users', { username: 'Alice', password: memberPassword }, 201);
  await api(a, 'POST', '/api/users', { username: 'ALICE', password: memberPassword }, 409);
  await api(a, 'POST', '/api/users', { username: 'bad', password: 'bad' }, 422);
  await api(a, 'PATCH', '/api/users/body', { active: false }, 403);
  const b = (await login('alice', memberPassword)).cookie;
  await api(b, 'GET', '/api/users', undefined, 403);
  await api(b, 'POST', '/api/users', { username: 'other', password: memberPassword }, 403);
  await api(b, 'PATCH', '/api/auth/profile', { displayName: '阿梨', role: 'admin' });
  assert.equal((await api(b, 'GET', '/api/auth/session')).user.role, 'member');
  const list = await api(a, 'GET', '/api/users');
  assert.equal(list.users.length, 2);
  assert.equal(list.users[1].displayName, '阿梨');
  assert.ok(!JSON.stringify(list).includes('password'));
  const record = (cookie, kind, key, body, status = 201) =>
    api(cookie, 'POST', '/api/v1/' + kind, { date, ...body }, status, { 'Idempotency-Key': key });
  const day = cookie => api(cookie, 'GET', panel + '/day?date=' + date);
  const food = (await api(a, 'GET', panel + '/foods?q=米饭')).foods.find(f => f.name === '米饭');
  assert.ok((await api(b, 'GET', panel + '/foods')).foods.length > 20);
  assert.ok((await api(b, 'GET', panel + '/exercises')).exercises.length > 20);
  const meal = { meal: 'lunch', items: [{ foodId: food.id, name: '米饭', unit: 'g', amount: 100 }] };
  const first = await record(a, 'meals', 'm1', meal);
  assert.ok(first.result.day.totals.kcal > 0);
  assert.equal((await day(b)).day.count, 0);
  const other = await record(b, 'meals', 'm1', { ...meal, owner_id: 'master' });
  assert.equal(other.result.day.totals.kcal, 0);
  await record(a, 'meals', 'm1', meal, 200);
  const entry = panel + '/entries/' + first.result.ids[0];
  await api(b, 'DELETE', entry, {}, 404);
  await api(b, 'PATCH', entry, { amount: 10 }, 404);
  await api(a, 'PATCH', entry, { amount: 200 });
  assert.equal((await day(a)).day.totals.kcal, 2 * food.kcal);
  const w = await record(a, 'workouts', 'w', { title: '测试', exercises: [{ name: '独立动作', sets: [{ weight: 5, reps: 8 }] }] });
  const set = panel + '/sets/' + w.result.day.workouts[0].exercises[0].sets[0].id;
  await api(b, 'PATCH', set, { weight: 100 }, 404);
  await api(b, 'DELETE', set, {}, 404);
  await api(b, 'POST', panel + '/sets', { workoutId: w.result.workoutId, name: '独立动作', weight: 5, reps: 2 }, 404);
  assert.equal((await api(b, 'GET', panel + '/exercises?q=独立动作')).exercises.length, 0);
  await record(b, 'body', 'b1', { weight: 68.2 });
  await record(b, 'water', 'h1', { ml: 250 });
  await record(b, 'water', 'h1', { ml: 250 }, 200);
  assert.equal((await day(b)).day.water, 250);
  assert.equal((await day(a)).day.water, 0);
  assert.equal((await day(a)).body, null);
  assert.equal((await day(b)).body.weight, 68.2);
  await api(b, 'POST', panel + '/assessment', { range: 'month', content: '个人复盘' }, 201);
  assert.equal((await api(a, 'GET', panel + '/assessment')).history.length, 0);
  await api(a, 'GET', panel + '/day', undefined, 401, { 'X-Body-User': 'alice' });
  const db = new DatabaseSync(join(dir, 'xixi-body', 'body.db'), { readOnly: true });
  assert.ok(db.prepare('SELECT password_hash FROM standalone_user').all().every(r => r.password_hash.startsWith('scrypt-v1:')));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM standalone_session WHERE token_hash=?').get(a.split('=')[1]).n, 0);
  db.close();
});

test('logout, local read-only sign-in, disabled users and credential rotation survive restart', async t => {
  const { api, login, restart } = await fixture(t);
  const same = { 'Sec-Fetch-Site': 'same-origin' };
  await api('', 'GET', panel + '/day', undefined, 401, same);
  await login('body', password, {}, 403, { Origin: 'https://outside.invalid' });
  await login('body', password, { readOnly: true }, 403, { ...same, 'X-Forwarded-For': '127.0.0.1' });
  const ro = await login('body', password, { readOnly: true }, 200, same);
  assert.ok(ro.user.readOnly);
  await api(ro.cookie, 'GET', panel + '/day');
  await api(ro.cookie, 'PUT', panel + '/target', {}, 403);
  await api(ro.cookie, 'GET', '/api/users', undefined, 403);
  await api(ro.cookie, 'POST', '/api/auth/logout', {});
  await api(ro.cookie, 'GET', panel + '/day', undefined, 401);
  const admin = (await login('body', password)).cookie;
  await api(admin, 'POST', '/api/users', { username: 'test', password: memberPassword }, 201);
  const before = (await login('test', memberPassword)).cookie;
  const edit = data => api(admin, 'PATCH', '/api/users/test', data);
  await edit({ active: false });
  await api(before, 'GET', panel + '/day', undefined, 401);
  assert.equal((await login('test', memberPassword, {}, 403)).error, '账号已停用，请联系管理员');
  await edit({ active: true });
  const now = (await login('test', memberPassword)).cookie;
  await edit({ password: memberPassword + '2' });
  await api(now, 'GET', panel + '/day', undefined, 401);
  await login('test', memberPassword, {}, 401);
  const changed = (await login('test', memberPassword + '2')).cookie;
  await edit({ role: 'admin' });
  await api(changed, 'GET', '/api/users', undefined, 401);
  const second = (await login('test', memberPassword + '2')).cookie;
  await api(second, 'GET', '/api/users');
  await api(second, 'PATCH', '/api/users/body', { role: 'member' }, 403);
  await api(admin, 'POST', '/api/auth/password', { currentPassword: password, password: password + '2' });
  await api(admin, 'GET', panel + '/day', undefined, 401);
  await restart();
  await api(second, 'GET', '/api/users');
  await login('body', password, {}, 401);
  await api('', 'GET', panel + '/day', undefined, 401, { Authorization: 'Bearer ' + password });
  await api('', 'GET', panel + '/day', undefined, 200, { Authorization: 'Basic ' + Buffer.from('body:' + password + '2').toString('base64') });
  await login('body', password + '2');
});

test('read-only and expired sessions cannot write, and admin recovery revokes existing sessions', async t => {
  const { api, login, dir, restart } = await fixture(t);
  const admin = (await login('body', password)).cookie;
  await api(admin, 'POST', '/api/users', { username: 'user', displayName: {}, password: memberPassword }, 422);
  await api(admin, 'POST', '/api/users', { username: 'user', password: memberPassword }, 201);
  const member = (await login('user', memberPassword)).cookie;
  const readOnly = (await login('user', memberPassword, { readOnly: true }, 200, { 'Sec-Fetch-Site': 'same-origin' })).cookie;
  const water = { date, ml: 300 };
  const headers = { 'Idempotency-Key': 'water' };
  await api(readOnly, 'POST', '/api/v1/water', water, 403, headers);
  await api(readOnly, 'PATCH', '/api/auth/profile', { displayName: 'forbidden' }, 403);
  await api(member, 'POST', '/api/v1/water', water, 403, { ...headers, Origin: 'http://localhost:10001' });
  await api(member, 'POST', '/api/v1/water', water, 415, { ...headers, 'Content-Type': 'text/plain' });
  await api(member, 'POST', '/api/v1/water', water, 201, headers);
  const db = new DatabaseSync(join(dir, 'xixi-body', 'body.db'));
  db.exec("UPDATE standalone_session SET expires_at=1 WHERE owner_id != 'master'");
  db.close();
  await api(member, 'POST', '/api/v1/water', water, 401, headers);
  const replacement = password + '-recovered';
  const recovery = spawn(process.execPath, ['scripts/reset-admin.js', '--from-env'], {
    env: { ...process.env, DSH_HOME: dir, BODY_PASSWORD: replacement }, stdio: 'ignore'
  });
  const [exitCode] = await once(recovery, 'exit');
  assert.equal(exitCode, 0);
  await api(admin, 'GET', panel + '/day', undefined, 401);
  await login('body', password, {}, 401);
  await login('body', replacement);
  const again = (await login('user', memberPassword)).cookie;
  assert.equal((await api(again, 'GET', panel + '/day?date=' + date)).day.water, 300);
  // Start with a fresh CAPTCHA budget to exercise the separate password limit.
  await restart();
  for (let i = 0; i < 10; ++i) await login('user', 'incorrect-password', {}, 401);
  await login('user', 'incorrect-password', {}, 429);
});

test('daily, history and weekly statistics agree on self-weight lifts and observed dates', async t => {
  const { api, login } = await fixture(t);
  const { cookie } = await login('body', password);
  const record = (kind, key, value) => api(cookie, 'POST', '/api/v1/' + kind, { date, ...value }, 201, { 'Idempotency-Key': key });
  const day = offset => new Date(Date.parse(date) + 86400000 * offset).toISOString().slice(0, 10);
  await record('body', 'start', { date: day(-30), weight: 65 });
  await record('body', 'current', { weight: 60, body_fat: 20 });
  await record('body', 'future', { date: day(1), weight: 64 });
  await record('workouts', 'bw', {
    title: '测试训练', exercises: [{ name: '负重训练测试', equipment: '自重', sets: [{ weight: 10, reps: 10, rpe: 8 }] }]
  });
  const work = (await api(cookie, 'GET', panel + '/workout?date=' + date)).workout;
  const stats = await api(cookie, 'GET', panel + '/stats');
  const history = await api(cookie, 'GET', panel + '/history?month=' + date.slice(0, 7));
  assert.equal(work.volume, 0.7);
  assert.equal(stats.kpi.volume, work.volume);
  assert.equal(history.days.find(d => d.date === date).volume, work.volume);
  assert.deepEqual(stats.body.map(b => b.date), [date]);
  assert.deepEqual(stats.weight.points, [{ date, kg: 60 }]);
  const set = work.workouts[0].exercises[0].sets[0];
  const updated = await api(cookie, 'PATCH', panel + '/sets/' + set.id, { rpe: null });
  assert.equal(updated.day.workouts[0].exercises[0].sets[0].rpe, null);
  await api(cookie, 'GET', panel + '/day?date=2026-02-30', undefined, 422);
});

test('food library searches, paginates and serves bundled images for the signed-in account', async t => {
  const { api, login, base } = await fixture(t);
  const path = panel + '/food-library';
  await api('', 'GET', path, undefined, 401);
  const { cookie } = await login('body', password);
  const first = await api(cookie, 'GET', path);
  const second = await api(cookie, 'GET', path + '?page=2');
  assert.equal(first.foods.length, 24);
  assert.equal(second.page, 2);
  assert.ok(first.total > first.foods.length);
  assert.ok(first.foods.every(a => !second.foods.some(b => a.catalogKey === b.catalogKey)));
  const rice = (await api(cookie, 'GET', path + '?q=' + encodeURIComponent('米饭'))).foods.find(f => f.name === '米饭');
  assert.ok(rice.protein >= 0 && rice.kcal > 0);
  assert.equal(rice.image, '/ui/img/food/' + encodeURIComponent('米饭.jpg'));
  const photo = await fetch(base + panel + rice.image, { headers: { Cookie: cookie } });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await photo.arrayBuffer()).slice(0, 2)], [255, 216]);
  await api(cookie, 'GET', path + '?page=0', undefined, 422);
  assert.equal((await api(cookie, 'GET', path + '?q=%25')).total, 0);
  const blueberry = (await api(cookie, 'GET', path + '?q=' + encodeURIComponent('蓝莓'))).foods.find(f => f.name === '蓝莓');
  assert.ok(blueberry.hasNutrition && blueberry.kcal > 0 && blueberry.nutritionSource && blueberry.image);
  const mackerel = (await api(cookie, 'GET', path + '?q=' + encodeURIComponent('鲅鱼'))).foods.find(f => f.name === '鲅鱼');
  assert.equal(mackerel.kcal, 122.1);
  assert.equal(mackerel.protein, 21.2);
  assert.ok(mackerel.image && mackerel.nutritionUrl === 'https://nlc.chinanutri.cn/fq/foodinfo/1048.html');
  const pending = await api(cookie, 'GET', path + '?filter=pending');
  assert.ok(pending.foods.length > 0 && pending.foods.every(f => !f.hasNutrition));
  assert.ok(pending.foods.every(f => f.kcal == null));
  const missing = await api(cookie, 'GET', path + '?filter=noImage');
  assert.ok(missing.foods.every(f => !f.image));
  await api(cookie, 'GET', path + '?filter=unknown', undefined, 422);
  await api(cookie, 'POST', '/api/users', { username: 'foodtest', password: memberPassword }, 201);
  const member = (await login('foodtest', memberPassword)).cookie;
  const otherRice = (await api(member, 'GET', path + '?q=' + encodeURIComponent('米饭'))).foods.find(f => f.name === '米饭');
  assert.notEqual(otherRice.id, rice.id);
});

test('calorie balance uses the historical weigh-in and net exercise, omitting open or sparsely logged days', async t => {
  const { api, login } = await fixture(t);
  const { cookie } = await login('body', password);
  const day = offset => new Date(Date.parse(date) + 86400000 * offset).toISOString().slice(0, 10);
  async function write(kind, when, key, payload) {
    return api(cookie, 'POST', '/api/v1/' + kind, { date: when, ...payload }, 201, { 'Idempotency-Key': key });
  }
  await api(cookie, 'PATCH', panel + '/profile', { sex: 'male', birth_year: Number(day(-1).slice(0,4)) - 26, height_cm: 174 });
  await write('body', day(-3), 'old-weight', { weight: 65 });
  await write('body', date, 'new-weight', { weight: 70 });
  for (const [offset, meals] of [[-3, ['lunch','dinner']], [-2, ['lunch']], [-1, ['lunch','dinner']], [0, ['lunch','dinner']]]) {
    for (const meal of meals) await write('meals', day(offset), 'meal:'+offset+':'+meal, {
      meal, items: [{ name: '测试餐', amount: 1, unit: 'serving', kcal: 800 }]
    });
  }
  await write('workouts', day(-1), 'cardio', { title: '跑步', exercises: [
    { name: '跑步', muscle: '有氧', sets: [{ weight: 0, reps: 40, note: '跑步 40 分钟' }] }
  ] });
  const stats = await api(cookie, 'GET', panel + '/stats');
  const record = stats.days.find(d => d.date === day(-1));
  assert.equal(record.weightDate, day(-3));
  assert.equal(record.bmr, 1613);
  assert.equal(record.base, 1935);
  assert.equal(record.burn, 364);
  assert.equal(record.tdee, 2299);
  assert.equal(record.diff, -699);
  const rest = stats.days.find(d => d.date === day(-3));
  assert.equal(rest.burn, 0);
  assert.equal(rest.tdee, rest.base);
  assert.equal(stats.days.find(d => d.date === day(-2)).diff, null);
  assert.equal(stats.days.find(d => d.date === date).status, 'day-open');
  assert.equal(stats.days.find(d => d.date === date).diff, null);
  const dashboard = (await api(cookie, 'GET', panel + '/day?date=' + day(-1))).day;
  assert.equal(dashboard.balance.diff, record.diff);
  assert.equal(dashboard.burn.minutes, 40);
  assert.equal(dashboard.burn.estimatedDuration, false);
});

test('meal templates preserve item notes and nutrition and stay private', async t => {
  const { api, login } = await fixture(t);
  const a = (await login('body', password)).cookie;
  await api(a, 'POST', '/api/users', { username: 'meal-member', password: memberPassword }, 201);
  const b = (await login('meal-member', memberPassword)).cookie;
  const templates = '/api/v1/meal-templates';
  const meal = '/api/v1/meals';
  const prior = '2026-01-01';
  await api(a, 'POST', meal, { date: prior, meal: 'lunch', note: 'fallback', items: [
    { name: 'Chicken', amount: 1, unit: 'serving', grams: 130, kcal: 210, protein: 30, sodium_mg: 95, note: 'Skinless' },
    { name: 'Cabbage', amount: 50, unit: 'g', kcal: 12, note: '' }
  ] }, 201, { 'Idempotency-Key': 'meal-source' });
  await api(b, 'POST', templates, { name: 'Work lunch', date: prior, meal: 'lunch' }, 404);
  const created = (await api(a, 'POST', templates, { name: 'Work lunch', date: prior, meal: 'lunch' }, 201)).template;
  assert.equal(created.items.length, 2);
  assert.equal(created.items[0].grams, 130);
  assert.equal(created.items[0].note, 'Skinless');
  assert.equal(created.items[1].note, '');
  await api(a, 'POST', templates, { name: 'Work lunch', date: prior, meal: 'lunch' }, 409);
  assert.deepEqual((await api(b, 'GET', templates)).templates, []);
  await api(b, 'DELETE', templates + '/' + created.id, {}, 404);
  const copy = { date, meal: 'lunch', items: [created.items[0]] };
  const key = { 'Idempotency-Key': 'copy-only-chicken' };
  await api(a, 'POST', meal, copy, 201, key);
  await api(a, 'POST', meal, copy, 200, key);
  const rows = (await api(a, 'GET', panel + '/day?date=' + date)).day.meals.lunch.items;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].note, 'Skinless');
  assert.equal(rows[0].sodium_mg, 95);
  assert.equal(rows[0].grams, 130);
  assert.equal(rows[0].kcal, 210);
  await api(a, 'DELETE', templates + '/' + created.id, {});
  assert.deepEqual((await api(a, 'GET', templates)).templates, []);
  assert.equal((await api(a, 'GET', panel + '/day?date=' + prior)).day.count, 2);
});

test('physique trend uses measured days only; review preview never changes diary or history', async t => {
  const { api, login } = await fixture(t);
  const a = (await login('body', password)).cookie;
  const back = n => new Date(Date.parse(date) - n * 86400000).toISOString().slice(0, 10);
  const record = (kind, n, payload) => api(a, 'POST', '/api/v1/' + kind, { date: back(n), ...payload }, 201,
    { 'Idempotency-Key': kind + '-' + n });
  for (const [n, weight] of [[0, 65], [2, 66], [3, 67], [8, 67], [11, 68]]) {
    await record('body', n, { weight, ...(n === 0 ? { waist: 70 } : n === 11 ? { waist: 71 } : {}) });
  }
  const workout = (weight, reps) => ({ title: '力量', exercises: [{ name: '测试卧推', sets: [{ weight, reps }] }] });
  for (const [n, weight, reps] of [[2, 60, 8], [4, 55, 8], [5, 70, 3]]) await record('workouts', n, workout(weight, reps));
  const stats = await api(a, 'GET', panel + '/stats');
  assert.deepEqual(stats.physique.weight, { average: 66, count: 3, previousCount: 2, delta: null });
  assert.equal(stats.physique.waist.delta, -1);
  assert.equal(stats.physique.lifts[0].current.weight, 60);
  assert.equal(stats.physique.lifts[0].previous.weight, 55);
  await record('meals', 0, { meal: 'lunch', items: [{ name: '午餐', amount: 1, unit: 'serving', kcal: 500 }] });
  const draft = await api(a, 'POST', panel + '/assessment/draft', { range: 'month' });
  assert.equal(draft.generator, 'local-summary');
  assert.match(draft.content, /饮食记录|饮食/);
  assert.doesNotMatch(draft.content, /日均摄入 500/);
  assert.deepEqual((await api(a, 'GET', panel + '/assessment')).history, []);
  await api(a, 'POST', panel + '/assessment', { range: 'month', content: draft.content, source: draft.generator }, 201);
  assert.equal((await api(a, 'GET', panel + '/assessment')).history[0].model, 'local-summary');
  const longReview = '## 复盘\n' + '🙂'.repeat(11994);
  await api(a, 'POST', panel + '/assessment', { range: 'month', content: longReview }, 201);
  assert.equal((await api(a, 'GET', panel + '/assessment')).history[0].content, longReview);
  await api(a, 'POST', panel + '/assessment', { range: 'month', content: longReview + '字' }, 422);
});
