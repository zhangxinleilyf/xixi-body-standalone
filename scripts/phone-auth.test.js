import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneAuth } from '../lib/phone-auth.js';

const phone = '13800138000';
const normalized = '+86' + phone;
const code = '012345';

function fixture() {
  let time = 1000;
  let user;
  const dispatched = new Map();
  const sms = {
    async send(target, id) { dispatched.set(id, target); },
    async verify(target, id, answer) { return dispatched.get(id) === target && answer === code; }
  };
  const captcha = { verify(address, id, answer) {
    assert.equal(address, 'browser');
    assert.equal(id, 'picture');
    assert.equal(answer, '0123');
  }};
  const users = {
    isPhoneRegistered(target) { return target === normalized && Boolean(user); },
    async registerPhone(target, displayName) {
      assert.equal(target, normalized);
      user = { username: 'member', display_name: displayName, role: 'member' };
      return user;
    },
    findPhone(target) { return target === normalized ? user : undefined; }
  };
  return {
    auth: createPhoneAuth(sms, captcha, users, () => time),
    advance: ms => { time += ms; },
    async issue(purpose) {
      return this.auth.issue('browser', { purpose, phone, captchaId: 'picture', captchaAnswer: '0123' });
    }
  };
}

test('phone registration and login require a verified single-use challenge bound to the phone, action and client', async () => {
  const f = fixture();
  const { challengeId } = await f.issue('register');
  const body = { challengeId, phone, code, displayName: 'Test member', password: 'test-password-123' };
  await assert.rejects(f.auth.complete('browser', 'login', body), { status: 422 });
  await assert.rejects(f.auth.complete('other', 'register', body), { status: 422 });
  await assert.rejects(f.auth.complete('browser', 'register', { ...body, phone: '13900139000' }), { status: 422 });
  await assert.rejects(f.auth.complete('browser', 'register', { ...body, code: '012346' }), { status: 422 });
  assert.equal((await f.auth.complete('browser', 'register', body)).role, 'member');
  await assert.rejects(f.auth.complete('browser', 'register', body), { status: 422 });
  await assert.rejects(f.issue('login'), { status: 429 });
  f.advance(60000);
  await assert.rejects(f.issue('register'), { status: 409 });
  const login = await f.issue('login');
  assert.equal((await f.auth.complete('browser', 'login', { ...body, ...login })).username, 'member');
});

test('expired and exhausted SMS challenges cannot be reused', async () => {
  const f = fixture();
  const first = await f.issue('login');
  for (let attempt = 0; attempt < 5; attempt++) {
    await assert.rejects(f.auth.complete('browser', 'login', { ...first, phone, code: '012346' }), { status: 422 });
  }
  await assert.rejects(f.auth.complete('browser', 'login', { ...first, phone, code }), { status: 422 });
  f.advance(60000);
  const second = await f.issue('login');
  f.advance(second.expiresIn * 1000);
  await assert.rejects(f.auth.complete('browser', 'login', { ...second, phone, code }), { status: 422 });
});
