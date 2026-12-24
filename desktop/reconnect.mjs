// Own a single connection attempt and its retry timer. A replacement attempt
// never begins until the previous runtime has finished cleanup.
export function retryableConnectionError(error) {
  const status = error?.status;
  if (Number.isInteger(status)) return status >= 500 || [408, 409, 425, 429].includes(status);
  if (['ENOENT', 'EACCES', 'EPERM'].includes(error?.code)) return false;
  return !/^(?:请先(?:在 Windows|在 LoopBody 桌面版|登录|在终端)|未登录|本机 Codex (?:尚未登录|登录已失效|配置目录|版本不支持|使用自定义|代理配置已变更|模型服务已变更|未返回可用模型)|此 Codex 版本|检测到非 LoopBody MCP|无法隔离本机|Codex 当前账号不支持|Codex 模型服务认证失败|设备授权已失效)/.test(String(error?.message || ''));
}

// Only an existing, same-site binding can be retried from the hosted card.
export function canRetryBinding({ phase, hasBinding, starting, detecting, stopping, requesting, quitting }) {
  return Boolean(hasBinding && ['offline','error','reconnecting'].includes(phase)
    && !starting && !detecting && !stopping && !requesting && !quitting);
}

export function createConnectionSupervisor({ attempt, onRetry, onError, onReady, delays = [2000, 5000, 10000, 20000, 30000] }) {
  let root, task, wake;
  function wait(ms, signal) {
    return new Promise(resolve => {
      let timer;
      const finish = () => { clearTimeout(timer); signal.removeEventListener('abort',finish); if (wake === finish) wake = null; resolve(); };
      wake = finish;
      timer = setTimeout(finish,ms);
      signal.addEventListener('abort',finish,{once:true});
      if (signal.aborted) finish();
    });
  }
  async function run(signal) {
    let failures=0;
    while (!signal.aborted) {
      try {
        await attempt(signal, () => { failures=0; onReady?.(); });
        if (signal.aborted) break;
        throw new Error('Codex 连接意外结束');
      } catch (error) {
        if (signal.aborted) break;
        if (!retryableConnectionError(error)) { onError(error); break; }
        const ms=delays[Math.min(failures++,delays.length-1)];
        onRetry(ms,error);
        await wait(ms,signal);
      }
    }
  }
  function start() {
    if (task) return false;
    root=new AbortController();
    const owner=root;
    // Enter the attempt in a microtask to establish ownership first.
    task=Promise.resolve().then(()=>run(owner.signal)).finally(()=>{ if(root===owner){root=null;task=null;wake=null;} });
    return true;
  }
  return {
    get running() { return Boolean(task); },
    get waiting() { return Boolean(wake); },
    start,
    retryNow() { if(wake){wake();return true;} return !task && start(); },
    async stop() { const previous=task;root?.abort();wake?.();await previous; },
  };
}
