import { createHash } from 'node:crypto';

// A scan pauses after one usable CLI, so it never spends model quota checking
// other installations until the user explicitly asks to continue.
export function createCliDetector({ discover, probe, onUpdate = () => {}, now = Date.now }) {
  let active;
  let rows = [];
  let checked = new Map();
  let optionsKey;
  let canContinue = false;
  let searched = false;
  const snapshot = () => ({ rows: rows.map(row => ({ ...row })), scanning: Boolean(active),
    canContinue, searched });
  const emit = () => onUpdate(snapshot());
  function clear() {
    if (active) throw new Error('检测尚未停止');
    rows = []; checked.clear(); optionsKey = undefined; canContinue = false; searched = false;
    emit();
  }
  function choice(id) {
    const result = checked.get(id);
    return result && now() - result.at <= 300_000 ? result : undefined;
  }
  function run(options) {
    if (active) return active.task;
    const key = JSON.stringify(options);
    if (key !== optionsKey || !canContinue) {
      rows = []; checked.clear(); optionsKey = key;
    }
    const entry = { controller: new AbortController() };
    active = entry; searched = true; canContinue = false;
    const signal = entry.controller.signal;
    entry.task = Promise.resolve().then(async () => {
      try {
        for await (const discovered of discover(signal)) {
          if (signal.aborted) break;
          const id = createHash('sha256').update(discovered.path).digest('hex').slice(0, 16);
          let row = rows.find(item => item.id === id);
          if (row?.state === 'failed' || (row?.state === 'ready' && choice(id))) continue;
          if (!row) { row = { ...discovered, id, version: '', state: 'unchecked', reason: '等待检测' }; rows.push(row); }
          checked.delete(id);
          Object.assign(row, { state: 'checking', reason: '检查版本和本机登录' });
          emit();
          try {
            const result = await probe(discovered, options, signal, change => {
              if (active === entry && !signal.aborted) { Object.assign(row, change); emit(); }
            });
            signal.throwIfAborted();
            Object.assign(row, { state: 'ready', reason: options.localProvider
              ? '本机模型服务、会话和实际回复均通过' : '登录、会话和模型回复均通过' });
            checked.set(id, { path: discovered.path, at: now(), codexOptions: result });
            // Pause at the first usable candidate. Resume skips verified and failed rows.
            canContinue = true;
            emit();
            break;
          } catch (error) {
            if (signal.aborted) {
              Object.assign(row, { state: 'unchecked', reason: '检测已停止，尚未通过' });
              break;
            }
            row.state = 'failed';
            const message = String(error.message || '');
            row.reason = ['未登录', 'Codex 当前账号', 'Codex 额度不足', 'Codex 模型服务认证失败', '本机 Codex',
              '此 Codex 版本', '无法隔离', '检测到非 LoopBody', 'LoopBody MCP'].some(prefix => message.startsWith(prefix))
              ? message : '无法完成检测（超时或 CLI 不兼容）';
            emit();
          }
        }
      } finally {
        if (signal.aborted) canContinue = true;
        if (active === entry) { active = undefined; emit(); }
      }
    });
    emit();
    return entry.task;
  }
  async function stop() {
    const entry = active;
    if (entry) { entry.controller.abort(); await entry.task.catch(() => {}); }
  }
  return { snapshot, run, stop, clear, choice, get running() { return Boolean(active); } };
}
