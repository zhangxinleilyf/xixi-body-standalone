import test from 'node:test';
import assert from 'node:assert/strict';
import { themeAt, nextThemeMode, startAutoTheme } from '../web/theme.js';

const instant = value => Date.parse('2026-12-23T' + value + '+08:00');
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness({ device = instant('03:00:00'), server = instant('14:00:00'), offline = false } = {}) {
  const doc = new EventTarget(), win = new EventTarget();
  doc.hidden = false;
  let wall = device, mono = 0, sequence = 0, calls = 0;
  const timers = new Map(), observed = [];
  const controls = { server, offline };
  const stop = startAutoTheme((theme, source) => observed.push({ theme, source }), {
    doc, win, wallNow: () => wall, monotonicNow: () => mono,
    fetchTime: async (path, options) => {
      calls++;
      assert.equal(path, 'api/time');
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.cache, 'no-store');
      if (controls.offline) throw new Error('offline');
      return { ok: true, json: async () => ({ ok: true, epochMs: controls.server, timeZone: 'Asia/Shanghai' }) };
    },
    setTimer(fn, delay) {
      timers.set(++sequence, { fn, delay });
      return sequence;
    },
    clearTimer(id) { timers.delete(id); }
  });
  return {
    controls, doc, win, stop, timers,
    get calls() { return calls; },
    get last() { return observed.at(-1); },
    get observations() { return observed.length; },
    advance(ms, wallMs = ms) { mono += ms; wall += wallMs; },
    fireTimer(delay) {
      const entry = [...timers].find(([, timer]) => timer.delay === delay);
      assert.ok(entry, 'timer scheduled for ' + delay);
      timers.delete(entry[0]); entry[1].fn();
    }
  };
}

test('北京时间自动主题边界：7点浅色，19点深色，设备时区不同也一致', () => {
  for (const [time, mode] of [['00:00:00', 'dark'], ['06:59:59', 'dark'],
    ['07:00:00', 'light'], ['18:59:59', 'light'], ['19:00:00', 'dark'], ['23:59:59', 'dark']]) {
    assert.equal(themeAt(instant(time)), mode, time);
  }
});

test('顶部按钮可从任何手选模式回到自动', () => {
  let mode = 'auto';
  for (const expected of ['light', 'dark', 'auto']) {
    mode = nextThemeMode(mode);
    assert.equal(mode, expected);
  }
});

test('设备时间错误时服务器校准生效，之后单调时钟推进过19点', async () => {
  const h = harness({ device: instant('03:00:00'), server: instant('18:59:00') });
  try {
    assert.deepEqual(h.last, { theme: 'dark', source: 'device' });
    await flush();
    assert.deepEqual(h.last, { theme: 'light', source: 'server' });
    h.advance(60000, -7200000); // 手动改设备时钟，不影响已校准的服务器时钟。
    h.fireTimer(60000);
    assert.deepEqual(h.last, { theme: 'dark', source: 'server' });
  } finally { h.stop(); }
});

test('后台暂停定时器，恢复前台及重新联网立即重新校准', async () => {
  const h = harness();
  try {
    await flush();
    assert.equal(h.calls, 1);
    h.doc.hidden = true;
    h.doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(h.timers.size, 0);
    h.controls.server = instant('20:00:00');
    h.doc.hidden = false;
    h.doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(h.calls, 2);
    assert.deepEqual(h.last, { theme: 'dark', source: 'server' });
    h.controls.server = instant('07:00:00');
    h.win.dispatchEvent(new Event('online'));
    await flush();
    assert.equal(h.calls, 3);
    assert.deepEqual(h.last, { theme: 'light', source: 'server' });
  } finally { h.stop(); }
});

test('每五分钟校准，失败仍沿用服务器估算且一分钟后重试', async () => {
  const h = harness({ server: instant('18:58:00') });
  try {
    await flush();
    h.controls.offline = true;
    h.advance(5 * 60000);
    h.fireTimer(300000);
    await flush();
    assert.deepEqual(h.last, { theme: 'dark', source: 'estimated' });
    assert.ok([...h.timers.values()].some(t => t.delay === 60000));
    h.controls.offline = false;
    h.controls.server = instant('18:57:00');
    h.win.dispatchEvent(new Event('online'));
    await flush();
    assert.deepEqual(h.last, { theme: 'light', source: 'server' });
  } finally { h.stop(); }
});

test('首次离线按北京时间回退；退出自动模式立即停止定时器及事件', async () => {
  const h = harness({ offline: true, device: instant('08:00:00') });
  await flush();
  assert.deepEqual(h.last, { theme: 'light', source: 'device' });
  const previous = h.observations;
  const calls = h.calls;
  h.stop();
  assert.equal(h.timers.size, 0);
  h.doc.dispatchEvent(new Event('visibilitychange'));
  h.win.dispatchEvent(new Event('online'));
  await flush();
  assert.equal(h.observations, previous);
  assert.equal(h.calls, calls);
});

test('切到手动模式中止正在进行的校准，不会覆盖手选主题', async () => {
  const doc = new EventTarget(), win = new EventTarget();
  doc.hidden = false;
  let signal, complete, changes = 0;
  const stop = startAutoTheme(() => changes++, {
    doc, win, fetchTime: (_path, options) => {
      signal = options.signal;
      return new Promise(resolve => { complete = resolve; });
    }
  });
  const oldCount = changes;
  stop();
  assert.equal(signal.aborted, true);
  complete({ ok: true, json: async () => ({ ok: true, epochMs: instant('20:00:00'), timeZone: 'Asia/Shanghai' }) });
  await flush();
  assert.equal(changes, oldCount);
});


test('休眠时取消旧校准，旧请求即使返回也不能覆盖恢复后的新时钟', async () => {
  const doc = new EventTarget(), win = new EventTarget();
  doc.hidden = false;
  const pending = [], observed = [];
  const stop = startAutoTheme((theme, source) => observed.push({ theme, source }), {
    doc, win,
    fetchTime: (_path, options) => new Promise(resolve => pending.push({ signal: options.signal, resolve }))
  });
  const reply = epochMs => ({ ok: true, json: async () => ({ ok: true, epochMs, timeZone: 'Asia/Shanghai' }) });
  try {
    assert.equal(pending.length, 1);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(pending[0].signal.aborted, true);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(pending.length, 2);
    pending[1].resolve(reply(instant('14:00:00')));
    await flush();
    assert.deepEqual(observed.at(-1), { theme: 'light', source: 'server' });
    const count = observed.length;
    pending[0].resolve(reply(instant('20:00:00')));
    await flush();
    assert.equal(observed.length, count);
  } finally { stop(); }
});
