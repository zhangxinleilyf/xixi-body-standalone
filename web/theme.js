import { useEffect, useLayoutEffect, useState } from 'react';

export const lightHour = 7;
export const darkHour = 19;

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

  function selectMode(next) {
    setMode(next);
    try {
      if (next === 'auto') localStorage.removeItem(key);
      else localStorage.setItem(key, next);
    } catch { /* 当前页面保留选择。 */ }
  }

  useEffect(() => {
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
    let timer;

    function apply() {
      clearTimeout(timer);
      const now = new Date();
      const hour = now.getHours();
      const isDay = hour >= lightHour && hour < darkHour;
      const theme = mode === 'auto' ? (isDay ? 'light' : 'dark') : mode;
      if (root.dataset.theme !== theme) {
        root.dataset.theme = theme;
        setActive(theme);
        if (meta) meta.content = getComputedStyle(root).getPropertyValue('--paper').trim();
      }
      if (mode === 'auto' && !document.hidden) {
        // 对齐整分钟，设备改时区或休眠恢复后也能及时校正。
        timer = setTimeout(apply, 60000 - now.getTime() % 60000);
      }
    }
    apply();
    document.addEventListener('visibilitychange', apply);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', apply);
      delete root.dataset.theme;
      if (meta) meta.content = original;
    };
  }, [mode]);

  return { mode, active, selectMode };
}
