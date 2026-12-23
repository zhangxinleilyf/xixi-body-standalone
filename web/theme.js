import { useEffect, useLayoutEffect, useState } from 'react';

export const lightHour = 7;
export const darkHour = 19;
export const themeTimeZone = 'Asia/Shanghai';
export const themeModeLabels = { auto: '自动', light: '浅色', dark: '深色' };
const modes = Object.keys(themeModeLabels);
const localHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: themeTimeZone, hour: 'numeric', hourCycle: 'h23'
});

export function nextThemeMode(mode) {
  return modes[(modes.indexOf(mode) + 1) % modes.length];
}

export function themeAt(epochMs) {
  const hour = Number(localHour.format(new Date(epochMs)));
  return hour >= lightHour && hour < darkHour ? 'light' : 'dark';
}

// 从服务器取一次时间基准，后续通过单调时钟推进，不受设备时区或手动改时钟影响。
export function startAutoTheme(apply, {
  doc = document, win = window, fetchTime = fetch,
  wallNow = Date.now, monotonicNow = () => performance.now(),
  setTimer = setTimeout, clearTimer = clearTimeout
} = {}) {
  let sample = null;
  let source = 'device';
  let tickTimer, refreshTimer, request, disposed = false;

  function update() {
    clearTimer(tickTimer);
    if (disposed) return;
    const epochMs = sample
      ? sample.epochMs + Math.max(0, monotonicNow() - sample.monotonicMs)
      : wallNow();
    apply(themeAt(epochMs), source);
    if (!doc.hidden) tickTimer = setTimer(update, Math.ceil(60000 - epochMs % 60000));
  }

  async function calibrate() {
    if (disposed || doc.hidden || request) return;
    clearTimer(refreshTimer);
    const controller = new AbortController();
    request = controller;
    const startedAt = monotonicNow();
    const deadline = setTimer(() => controller.abort(), 8000);
    try {
      // 相对地址兼容以 /loop-body/ 等子路径部署的网页与 App。
      const response = await fetchTime('api/time', {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal
      });
      const data = await response.json();
      if (controller.signal.aborted || !response.ok || data?.ok !== true ||
          !Number.isFinite(data.epochMs) || Math.abs(data.epochMs) > 8.64e15 ||
          data.timeZone !== themeTimeZone) throw new Error('Invalid clock response');
      if (disposed || request !== controller) return;
      const receivedAt = monotonicNow();
      sample = {
        epochMs: data.epochMs + Math.max(0, receivedAt - startedAt) / 2,
        monotonicMs: receivedAt
      };
      source = 'server';
    } catch {
      if (!disposed && request === controller) source = sample ? 'estimated' : 'device';
    } finally {
      clearTimer(deadline);
      if (request === controller) {
        request = null;
        if (!disposed) {
          update();
          if (!doc.hidden) refreshTimer = setTimer(calibrate, source === 'server' ? 300000 : 60000);
        }
      }
    }
  }

  function onResume() {
    if (doc.hidden) {
      clearTimer(tickTimer);
      clearTimer(refreshTimer);
      // 休眠时取消旧校准；恢复后不能用跨休眠的网络往返时间去推算时钟。
      const pending = request;
      request = null;
      pending?.abort();
      return;
    }
    update();
    void calibrate();
  }

  doc.addEventListener('visibilitychange', onResume);
  win.addEventListener('pageshow', onResume);
  win.addEventListener('online', onResume);
  win.addEventListener('focus', onResume);
  onResume();

  return () => {
    disposed = true;
    clearTimer(tickTimer);
    clearTimer(refreshTimer);
    request?.abort();
    doc.removeEventListener('visibilitychange', onResume);
    win.removeEventListener('pageshow', onResume);
    win.removeEventListener('online', onResume);
    win.removeEventListener('focus', onResume);
  };
}

function readMode(key) {
  try {
    const mode = localStorage.getItem(key);
    if (mode === 'light' || mode === 'dark') return mode;
  } catch { /* 禁用本地存储时仍可在当前页面切换。 */ }
  return 'auto';
}

export function useTheme(username) {
  const key = 'xixi-body:theme:' + username;
  const [mode, setMode] = useState(() => readMode(key));
  const [active, setActive] = useState(null);
  const [clockSource, setClockSource] = useState('device');

  function selectMode(next) {
    if (!modes.includes(next)) return;
    setMode(next);
    try {
      if (next === 'auto') localStorage.removeItem(key);
      else localStorage.setItem(key, next);
    } catch { /* 当前页面保留选择。 */ }
  }

  useEffect(() => {
    setMode(readMode(key));
    function sync(event) {
      if (event.key === key || event.key === null) setMode(readMode(key));
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');
    const original = meta?.content;

    function apply(theme, source = 'device') {
      if (root.dataset.theme !== theme) {
        root.dataset.theme = theme;
        if (meta) meta.content = getComputedStyle(root).getPropertyValue('--paper').trim();
      }
      setActive(theme);
      setClockSource(source);
    }

    // 手选主题不启动网络和自动切换逻辑，也不被后台校准结果覆盖。
    const stop = mode === 'auto' ? startAutoTheme(apply) : (apply(mode), null);
    return () => {
      stop?.();
      delete root.dataset.theme;
      if (meta) meta.content = original;
    };
  }, [mode]);

  return { mode, active, clockSource, selectMode };
}
