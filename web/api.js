import { createContext, useContext, useEffect, useRef, useState } from 'react';

export const API = 'api/plugins/xixi-body';
export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
export const shift = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
export const shortDate = date => Number(date.slice(5, 7)) + '月' + Number(date.slice(-2)) + '日';
export const weekday = date => '周' + '日一二三四五六'[new Date(date).getUTCDay()];
export const fmt = (value, digits = 1) => value == null ? '—' :
  Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits });
export const pct = (value, total) => total ? Math.max(0, Math.min(100, value / total * 100)) : 0;
export const mealNames = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' };
export const unitNames = { g: 'g', ml: 'ml', serving: '份' };
export const toNumber = value => value === '' || value == null ? undefined : Number(value);
export const formValues = event => Object.fromEntries(new FormData(event.currentTarget));

let activeUser;
export function setApiUser(user) {
  activeUser = user?.username;
}

export async function request(path, { method = 'GET', data, signal, key, headers: extraHeaders } = {}) {
  const headers = { ...extraHeaders };
  if (activeUser) headers['X-Body-User'] = activeUser;
  if (data != null) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  let response;
  try {
    response = await fetch(path.startsWith('/api/') ? path.slice(1) : API + path, {
      method, credentials: 'same-origin', cache: 'no-store', signal, headers, body: JSON.stringify(data)
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(method === 'GET' ? '连接失败，请检查服务是否在运行' : '连接中断，请核对记录后再试');
  }
  const result = await response.json().catch(() => null);
  if (response.status === 401 && !['/api/auth/login', '/api/auth/password', '/api/auth/totp/enroll'].includes(path)) {
    window.dispatchEvent(new Event('session-ended'));
  }
  if (!response.ok || !result?.ok) {
    const error = new Error(response.status === 413 ? '上传内容超过服务器限制，请缩小图片或联系管理员调整上传大小。' : result?.error || '操作失败，请重试');
    error.status = response.status;
    throw error;
  }
  return result;
}

export function useData(path) {
  const { revision } = useApp();
  const [retry, setRetry] = useState(0);
  const [state, set] = useState({});
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) set({ path, data });
    }).catch(error => {
      if (!controller.signal.aborted) set({ path, error: error.message });
    });
    return () => controller.abort();
  }, [path, revision, retry]);
  return { ...(path && state.path === path ? state : {}), retry() { set({}); setRetry(v => v + 1); } };
}

export function useAction() {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  async function run(fn) {
    if (lock.current) return;
    lock.current = true;
    setError('');
    setPending(true);
    try { await fn(); }
    catch (e) { setError(e.message); }
    finally { setPending(false); lock.current = false; }
  }
  return { run, error, pending };
}

// 对超时后的同一份表单复用请求键，编辑内容后重新分配。
export function useRecord() {
  const last = useRef({});
  return (kind, data) => {
    const fingerprint = JSON.stringify({ kind, data });
    if (last.current.fingerprint !== fingerprint) last.current = { fingerprint, key: crypto.randomUUID() };
    return request('/api/v1/' + kind, { method: 'POST', data, key: last.current.key });
  };
}
