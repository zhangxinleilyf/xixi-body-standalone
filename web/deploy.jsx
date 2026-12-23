import { useEffect, useRef, useState } from 'react';
import { Rocket, RotateCw, CheckCircle2, XCircle, Clock } from 'lucide-react';
import { request } from './api';
import './deploy.css';

const STATUS = { pending: '等待中', running: '执行中', success: '成功', failed: '失败' };
const ICON = { pending: Clock, running: RotateCw, success: CheckCircle2, failed: XCircle };

function stamp(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
}

export function DeployPage() {
  const [state, setState] = useState({ agents: [], tasks: [] });
  const [tag, setTag] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const logRef = useRef(null);

  async function load() {
    try { setState(await request('/api/deploy/state')); }
    catch { /* 发版重启期间可能短暂中断，保留上次状态 */ }
  }
  const active = state.tasks.some(t => t.status === 'pending' || t.status === 'running');
  useEffect(() => {
    load();
    const timer = setInterval(load, active ? 3000 : 12000);
    return () => clearInterval(timer);
  }, [active]);

  const current = state.tasks.find(t => t.id === selected) || state.tasks[0] || null;
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [current?.log]);

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const result = await request('/api/deploy/release', { method: 'POST', data: { tag: tag.trim() } });
      setTag('');
      setSelected(result.task.id);
      await load();
    } catch (err) { setError(err.message); }
    finally { setPending(false); }
  }

  const online = state.agents.some(a => a.online);
  return <div className="desktop-settings deploy-page">
    <div className="desktop-entry">
      <h1><Rocket size={22}/> 发版</h1>
      <span className={'deploy-agent-status ' + (online ? 'online' : 'offline')}>
        {online ? '本机服务在线' : '本机服务未连接'}
      </span>
    </div>
    <form className="deploy-form" onSubmit={submit}>
      <label className="input-box">
        <span>Tag 名称</span>
        <input value={tag} onChange={e => setTag(e.target.value)} placeholder="例如 1.0.2" required
          pattern="[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?" title="仅允许语义化版本号，例如 1.0.2"/>
      </label>
      <button className="btn primary" type="submit" disabled={pending || active || !online}>
        <Rocket size={17}/> {pending ? '提交中…' : '发版'}
      </button>
    </form>
    {error && <p className="deploy-error">{error}</p>}
    <p className="deploy-hint">仅按已存在的 Git tag 打包发布；发版会先备份代码与数据库，完成后自动重启服务，失败自动回滚。</p>
    <div className="deploy-grid">
      <div className="deploy-history">
        <h2>发版记录</h2>
        {state.tasks.length ? state.tasks.map(t => {
          const Icon = ICON[t.status] || Clock;
          return <button type="button" key={t.id} className={'deploy-task ' + (current?.id === t.id ? 'current' : '')}
            onClick={() => setSelected(t.id)}>
            <Icon size={16}/><b>{t.tag}</b><small>{STATUS[t.status] || t.status}</small>
            <span>{stamp(t.createdAt)}</span>
          </button>;
        }) : <p className="deploy-empty">暂无发版记录</p>}
      </div>
      <div className="deploy-detail">
        <h2>任务详情</h2>
        {current ? <>
          <div className="deploy-meta">
            <span>Tag <b>{current.tag}</b></span>
            <span>状态 <b>{STATUS[current.status] || current.status}</b></span>
            <span>发起人 <b>{current.requestedBy}</b></span>
            <span>创建 <b>{stamp(current.createdAt)}</b></span>
            <span>完成 <b>{stamp(current.finishedAt)}</b></span>
          </div>
          {current.error && <p className="deploy-error">失败原因：{current.error}</p>}
          <pre className="deploy-log" ref={logRef}>{current.log || '等待本机服务领取任务…'}</pre>
        </> : <p className="deploy-empty">选择一条记录查看执行日志</p>}
      </div>
    </div>
  </div>;
}
