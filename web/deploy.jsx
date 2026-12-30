import { useEffect, useRef, useState } from 'react';
import { Rocket, RotateCw, CheckCircle2, XCircle, Clock, ChevronDown, ChevronUp, RefreshCw, Undo2, ListChecks, Tag } from 'lucide-react';
import { request } from './api';
import './deploy.css';

const STATUS = { pending: '等待中', running: '执行中', success: '成功', failed: '失败' };
const ICON = { pending: Clock, running: RotateCw, success: CheckCircle2, failed: XCircle };

function stamp(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
}

function TagNotes({tag,updatedAt}) {
  const [state,setState]=useState({});
  const [expanded,setExpanded]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!tag)return;
    let cancelled=false;
    setState({tag,loading:true});setExpanded(false);
    const controller=new AbortController();
    request('/api/deploy/tag-notes?'+new URLSearchParams({tag}),{signal:controller.signal})
      .then(data=>{if(!cancelled)setState({tag,...data});})
      .catch(()=>{if(!cancelled)setState({tag,unavailable:true});});
    return ()=>{cancelled=true;controller.abort();};
  },[tag,updatedAt,attempt]);
  if(!tag)return null;
  const note=state.tag===tag?state.note:null;
  const lines=(note?.message||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  // Tag title already appears in the header. Render text only; no HTML or remote media.
  if(lines[0]===('LoopBody '+tag))lines.shift();
  const long=lines.length>5;
  const content=expanded||!long?lines:lines.slice(0,5);
  return <section className="deploy-notes" aria-label="版本更新说明">
    <div className="deploy-notes-header">
      <div className="deploy-notes-title"><span className="deploy-notes-icon"><ListChecks size={21}/></span>
        <div><h2>版本更新说明</h2><div className="deploy-notes-meta">{note?.date?stamp(Date.parse(note.date)).split(' ')[0]+' · ':''}{note?.source==='commit'?'提交记录':'Git tag 说明'}{note?.commit?' · '+note.commit.slice(0,7):''}</div></div>
      </div><span className="deploy-version"><Tag size={14}/>{tag}</span>
    </div>
    {state.tag!==tag||state.loading?<p className="deploy-notes-empty" role="status">正在读取版本说明…</p>:
      note&&lines.length?<><div className="deploy-notes-body">
        {content.map((line,i)=>/^[-*•]\s+/.test(line)?<div className="deploy-note-line" key={i}><span className="deploy-note-dot"/><p>{line.replace(/^[-*•]\s+/,'')}</p></div>:
          <p className={/^(新增|修复|优化|体验|验证|升级|提交记录|Windows|Android)/.test(line)?'deploy-note-section':'deploy-note-text'} key={i}>{line}</p>)}
      </div>{long&&<button type="button" className="deploy-notes-toggle" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>
        {expanded?'收起版本说明':'展开全部更新'}{expanded?<ChevronUp size={16}/>:<ChevronDown size={16}/>}
      </button>}</>:<div className="deploy-notes-empty"><p>{state.unavailable?'暂时无法获取版本说明，仍可正常选择发版。':'该标签没有填写更新说明。'}</p>
        {state.unavailable&&<button type="button" className="text-button" onClick={()=>setAttempt(v=>v+1)}>重新获取</button>}</div>}
  </section>;
}

export function DeployPage() {
  const [state, setState] = useState({ agents: [], tasks: [] });
  const [tagsInfo, setTagsInfo] = useState({ tags: [], refreshing: false, updatedAt: null });
  const [tag, setTag] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [confirmRollback, setConfirmRollback] = useState(null);
  const [pending, setPending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const logRef = useRef(null);
  const autoRef = useRef(false);

  async function loadState() {
    try { setState(await request('/api/deploy/state')); }
    catch { /* 发版重启期间可能短暂中断，保留上次状态 */ }
  }
  async function loadTags() {
    try {
      const info = await request('/api/deploy/tags');
      setTagsInfo(info);
      setTag(prev => info.tags.includes(prev) ? prev : info.tags[0] || '');
    } catch { /* 保留上次列表 */ }
  }
  async function refreshTags() {
    if (refreshing) return;
    setRefreshing(true);
    setError('');
    try {
      await request('/api/deploy/tags/refresh', { method: 'POST', data: {} });
      await loadTags();
    } catch (err) { setError(err.message); }
    finally { setRefreshing(false); }
  }

  const active = state.tasks.some(t => t.status === 'pending' || t.status === 'running');
  const online = state.agents.some(a => a.online);
  const current = state.currentDeployment ?? state.tasks.find(t => t.status === 'success');
  const published = state.publishedTags ?? state.tasks.filter(t => t.status === 'success').map(t => t.tag);
  const blockedTag = item => current?.tag === item || (current?.action !== 'rollback' && published.includes(item));
  const duplicate = !!tag && blockedTag(tag);
  useEffect(() => {
    loadState();
    loadTags();
    const timer = setInterval(loadState, active ? 3000 : 12000);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!tagsInfo.refreshing) return;
    const timer = setInterval(loadTags, 2500);
    return () => clearInterval(timer);
  }, [tagsInfo.refreshing]);

  useEffect(() => {
    if (online && !tagsInfo.tags.length && !tagsInfo.refreshing && !autoRef.current) {
      autoRef.current = true;
      refreshTags();
    }
  }, [online, tagsInfo.tags.length, tagsInfo.refreshing]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [expanded, state.tasks]);

  async function submit(event) {
    event.preventDefault();
    if (pending || !tag || duplicate || active || !online) return;
    setPending(true);
    setError('');
    try {
      const result = await request('/api/deploy/release', { method: 'POST', data: { tag } });
      setExpanded(result.task.id);
      setConfirmRollback(null);
      await loadState();
    } catch (err) { setError(err.message); if (err.status === 409) await loadState(); }
    finally { setPending(false); }
  }

  async function rollback(task) {
    setPending(true);
    setError('');
    try {
      const result = await request('/api/deploy/rollback', { method: 'POST', data: { tag: task.tag } });
      setConfirmRollback(null);
      setExpanded(result.task.id);
      await loadState();
    } catch (err) { setError(err.message); }
    finally { setPending(false); }
  }

  return <div className="desktop-settings deploy-page">
    <div className="desktop-entry">
      <h1><Rocket size={22}/> 发版</h1>
      <span className={'deploy-agent-status ' + (online ? 'online' : 'offline')}>
        {online ? '本机服务在线' : '本机服务未连接'}
      </span>
    </div>
    <form className="deploy-form" onSubmit={submit}>
      <label className="input-box deploy-tag-box">
        <span>选择 Tag</span>
        <select value={tag} onChange={e => setTag(e.target.value)} disabled={!tagsInfo.tags.length}>
          {tagsInfo.tags.length ? tagsInfo.tags.map(item => <option key={item} value={item}>{item}{current?.tag === item ? '（当前已发布）' : blockedTag(item) ? '（已发布）' : ''}</option>)
            : <option value="">{tagsInfo.refreshing ? '正在获取 tag…' : '暂无 tag，请点击更新'}</option>}
        </select>
      </label>
      <button className="btn" type="button" onClick={refreshTags}
        disabled={refreshing || tagsInfo.refreshing || !online}>
        <RefreshCw size={16} className={refreshing || tagsInfo.refreshing ? 'deploy-spin' : ''}/>
        {refreshing || tagsInfo.refreshing ? '获取中…' : '更新'}
      </button>
      <button className="btn primary" type="submit" disabled={pending || active || !online || !tag || duplicate}>
        <Rocket size={17}/> {pending ? '提交中…' : '发版'}
      </button>
    </form>
    {duplicate && <p className="deploy-hint" role="status">该版本已发布。{current?.tag === tag ? "当前已部署此版本，无需重复发布。" : "如需恢复历史版本，请使用回退。"}</p>}
    {error && <p className="deploy-error">{error}</p>}
    <p className="deploy-hint">
      从本机项目获取 Git tag 后选择发版；发版会先备份代码与数据库，完成后自动重启服务，失败自动回滚。
      {tagsInfo.updatedAt && <span> 最近更新：{stamp(tagsInfo.updatedAt)}</span>}
    </p>
    <TagNotes tag={tag} updatedAt={tagsInfo.updatedAt}/>
    <div className="deploy-history">
      <h2>发版历史</h2>
      {state.tasks.length ? state.tasks.map(t => {
        const Icon = ICON[t.status] || Clock;
        const open = expanded === t.id;
        return <div key={t.id} className={'deploy-item' + (open ? ' open' : '')}>
          <button type="button" className="deploy-task" onClick={() => setExpanded(open ? null : t.id)}>
            <Icon size={16}/><b>{t.tag}</b>
            <small className={'deploy-action ' + (t.action === 'rollback' ? 'rollback' : '')}>
              {t.action === 'rollback' ? '回退' : '发版'}
            </small>
            <small>{STATUS[t.status] || t.status}</small>
            <span>{stamp(t.createdAt)}</span>
            {open ? <ChevronUp size={16}/> : <ChevronDown size={16}/>}
          </button>
          {open && <div className="deploy-detail">
            <div className="deploy-meta">
              <span>Tag <b>{t.tag}</b></span>
              <span>类型 <b>{t.action === 'rollback' ? '版本回退' : '发版'}</b></span>
              <span>状态 <b>{STATUS[t.status] || t.status}</b></span>
              <span>发起人 <b>{t.requestedBy}</b></span>
              <span>创建 <b>{stamp(t.createdAt)}</b></span>
              <span>完成 <b>{stamp(t.finishedAt)}</b></span>
            </div>
            {t.error && <p className="deploy-error">失败原因：{t.error}</p>}
            <pre className="deploy-log" ref={logRef}>{t.log || '等待本机服务领取任务…'}</pre>
            <div className="deploy-rollback-row">
              {confirmRollback === t.id ? <div className="deploy-confirm">
                <span>确认回退到 <b>{t.tag}</b>？仅恢复该版本代码，不回退数据库记录。</span>
                <button className="btn" type="button" onClick={() => setConfirmRollback(null)}>取消</button>
                <button className="btn primary" type="button" disabled={pending || active || !online}
                  onClick={() => rollback(t)}><Undo2 size={15}/> 确认回退</button>
              </div> : <button className="btn deploy-rollback-btn" type="button"
                disabled={pending || active || !online}
                onClick={() => setConfirmRollback(t.id)}>
                <Undo2 size={15}/> 回退到此版本
              </button>}
            </div>
          </div>}
        </div>;
      }) : <p className="deploy-empty">暂无发版记录</p>}
    </div>
  </div>;
}
