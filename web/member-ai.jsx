import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Bell, Bot, Check, ChevronRight, Code2, GripVertical, Image as ImageIcon, LockKeyhole, Plus, RefreshCw, ShieldCheck, Sparkles, Terminal, Trash2, TrendingUp } from 'lucide-react';
import { request, useAction, useApp, useData, today, shift } from './api';
import { Button, Field, IconButton, Load, Message, Modal, PasswordInput } from './ui';
import deepseekMark from './member-ai-icons/deepseek-color.svg';
import doubaoMark from './member-ai-icons/doubao-color.svg';
import geminiMark from './member-ai-icons/gemini-color.svg';
import openaiMark from './member-ai-icons/openai.svg';
import qwenMark from './member-ai-icons/qwen-color.svg';
import zhipuMark from './member-ai-icons/zhipu-color.svg';
import siliconflowMark from './member-ai-icons/siliconcloud-color.svg';
import './member-ai.css';

const STATUS = '/api/ai/status', CONFIG = '/api/ai/admin/config', USAGE = '/api/ai/admin/usage';
const defaults = { calls: 30, tokens: 100000, images: 2, concurrency: 1 };
const features = { chat: '聊天 / AI 记录', image: '生图', review: '复盘', feedback: '反馈分析' };
const vendors = { openai:'OpenAI', deepseek:'DeepSeek', qwen:'通义千问', doubao:'豆包', zhipu:'智谱', gemini:'Gemini', siliconflow:'硅基流动', custom:'自定义兼容接口' };
const marks = { openai:openaiMark, deepseek:deepseekMark, qwen:qwenMark, doubao:doubaoMark, zhipu:zhipuMark, gemini:geminiMark, siliconflow:siliconflowMark };
const capabilityLabels = { text:'文本', vision:'图片理解', image:'生图', tools:'工具调用' };
const applicationLabels = { pending:'待审核', approved:'已批准', rejected:'已拒绝', cancelled:'已撤回' };
const nf = new Intl.NumberFormat('zh-CN');
const n = val => val == null ? '未知' : nf.format(Number(val));
const safeArray = val => Array.isArray(val) ? val : [];
const tokenText = val => val == null ? '未知' : val >= 10000 ? `${(val / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万` : n(val);
const coalesce = (o, ...keys) => { for (const k of keys) if (o?.[k] != null) return o[k]; return null; };
const dateLabel = raw => {
  if (!raw) return '—';
  const stamp = new Date(raw);
  return isNaN(stamp.valueOf()) ? String(raw) : stamp.toLocaleString('zh-CN', { timeZone:'Asia/Shanghai', hour12:false });
};
const endpoint = (prefix, id) => `${prefix}/${encodeURIComponent(id)}`;
function Badge({ children, tone='muted' }) { return <span className={'member-ai-badge ' + tone}>{children}</span>; }
function Section({ title, note, action, children, className='' }) { return <section className={'member-ai-card ' + className}><header className="member-ai-card-head"><div><h2>{title}</h2>{note && <p className="hint">{note}</p>}</div>{action}</header>{children}</section>; }
function Logo({ vendor }) { return <span className={'member-ai-logo ' + vendor}>{marks[vendor] ? <img src={marks[vendor]} alt=""/> : <Code2 size={22}/>}</span>; }
function RangeBar({ value, max, label }) {
  const known = value != null && max != null;
  const p = known && max > 0 ? Math.max(0, Math.min(100, Number(value) / Number(max) * 100)) : 0;
  return <div className="member-ai-meter" aria-label={label} role="meter" aria-valuenow={known ? Math.min(Number(max), Number(value)) : undefined} aria-valuemin={0} aria-valuemax={known ? Number(max) : undefined}><i style={{width: p+'%'}}/></div>;
}
function ModeOption({ active, icon:Icon, title, subtitle, status, disabled, children, onSelect }) {
  return <div className={'member-ai-mode-option ' + (active?'selected':'')}>
    <button type="button" className="member-ai-mode-select" aria-pressed={active} disabled={disabled} onClick={onSelect}><span className="member-ai-mode-icon"><Icon size={24}/></span><span className="grow"><strong>{title}</strong><small>{subtitle}</small></span><span className={'member-ai-radio ' + (active?'on':'')}>{active && <Check size={14}/>}</span></button>
    {status && <div className="member-ai-mode-meta">{status}</div>}{children && <div className="member-ai-mode-body">{children}</div>}
  </div>;
}

// Retain the last successful account status while refreshing, so a mode switch
// does not temporarily collapse the controls or replace the panel with a spinner.
function useMemberStatus() {
  const state=useData(STATUS), last=useRef(null);
  if(state.data) last.current=state.data;
  return {...state,data:state.data || (!state.error?last.current:null)};
}

export function MemberAiMode({ onSaved, onRefresh, onModeChange, children }) {
  const app = useApp(), state = useMemberStatus(), action = useAction();
  const [reasonOpen,setReasonOpen] = useState(false), [reason,setReason] = useState(''), [selected,setSelected] = useState(null);
  const data = state.data;
  const actual = data?.mode === 'member' ? 'member' : 'codex';
  useEffect(()=>{ if(data) setSelected(actual); }, [data, actual]);
  const active = Boolean(data?.entitlement?.active), mode = selected || actual;
  const application = data?.application, pendingApplication = application?.status === 'pending';
  useEffect(()=>{const refresh=()=>{if(document.visibilityState==='visible')state.retry();};const interval=setInterval(refresh,pendingApplication?10000:30000);window.addEventListener('focus',refresh);return ()=>{clearInterval(interval);window.removeEventListener('focus',refresh);};},[pendingApplication]);
  const limits = data?.entitlement?.limits || defaults, used = data?.entitlement?.used || {};
  const tokens = used.tokens ?? (used.inputTokens == null || used.outputTokens == null ? null : used.inputTokens + used.outputTokens);
  async function saveMode(next) {
    await request('/api/ai/mode', {method:'PUT',data:{mode:next}});
    setSelected(next); state.retry(); onModeChange?.(next); onSaved?.(next); onRefresh?.(); app.done?.('AI 服务已更新');
    window.dispatchEvent(new CustomEvent('member-ai-mode-changed', {detail:{mode:next}}));
  }
  async function apply() { await request('/api/ai/apply', {method:'POST',data:{reason:reason.trim()}}); setReasonOpen(false); setReason(''); state.retry(); onRefresh?.(); app.done?.('申请已提交'); }
  return <div className="member-ai member-ai-user"><div className="member-ai-title"><div><h2>选择 AI 服务</h2><p className="hint">所选模式同时适用于聊天、照片识别、生图及复盘。</p></div><Badge>全局配置</Badge></div>
    <Load state={state}>{() => <>
      <ModeOption active={mode==='codex'} icon={Terminal} title="自用 Codex" subtitle="连接你的电脑和模型" disabled={action.pending || app.user?.readOnly} status={<Badge tone="muted">自用服务</Badge>} onSelect={()=>mode!=='codex'&&action.run(()=>saveMode('codex'))}><p className="hint">不消耗会员额度，实际调用取决于自己的 Codex 连接状态。</p></ModeOption>
      <ModeOption active={mode==='member' && active} icon={Sparkles} title="会员专属 AI" subtitle="使用平台共同模型 · 不需要连接电脑" disabled={!active || action.pending || app.user?.readOnly} status={<Badge tone={active?'success':pendingApplication?'warn':'muted'}>{active?'已开通':pendingApplication?'等待超级管理员审核':'尚未开通'}</Badge>} onSelect={()=>mode!=='member'&&action.run(()=>saveMode('member'))}>
        {!active ? <><p className="hint">申请通过后即可使用平台 AI，等待期间仍可用自己的 Codex。</p>{pendingApplication ? <Button kind="secondary" disabled>已提交申请</Button> : <Button icon={Plus} onClick={()=>setReasonOpen(true)} disabled={app.user?.readOnly}>申请开通会员 AI</Button>}</> : <p className="hint">使用 NAS 配置的外部 AI 模型，按账号独立统计请求、Token 和生图额度。</p>}
      </ModeOption>
      {active && mode==='member' && <p className="hint">文字模型：{data?.capabilities?.chat?"已配置":"管理员尚未配置"} · 生图模型：{data?.capabilities?.image?"已配置":"管理员尚未配置"}</p>}
      {active && <Section title="我的会员额度" action={<Badge>每日 0 点重置</Badge>}>
        {[['调用次数', used.calls, limits.calls, '次'],['Token', tokens, limits.tokens, ''],['生图', used.images, limits.images, '张']].map(([label,v,max,unit])=><div className="member-ai-quota" key={label}><div className="between"><b>{label}</b><span>{label==='Token'?tokenText(v):n(v)} / {label==='Token'?tokenText(max):n(max)} {unit}</span></div><RangeBar label={label} value={v} max={max}/></div>)}
        {Number(used.unknownTokens)>0&&<small className="hint">{n(used.unknownTokens)} 次调用未返回 Token 数据</small>}<div className="between member-ai-bottom"><small>并发 {n(used.running)} / {n(limits.concurrency)}</small><small>北京时间每日重置</small></div>
      </Section>}
      {!active && application && <Section title="申请状态" action={<Badge tone={pendingApplication?'warn':application.status==='rejected'?'danger':'success'}>{applicationLabels[application.status] || application.status}</Badge>}><p className="hint">{dateLabel(application.createdAt || application.created_at)} 提交</p>{(application.decisionReason || application.decision_reason || application.reviewReason) && <p>{application.decisionReason || application.decision_reason || application.reviewReason}</p>}</Section>}
      <Message error={action.error}/><p className="hint" role="status">{action.pending?"正在切换 AI 服务…":"点击上方模式即时切换，当前任务继续原模式。"}</p>
      {mode==='codex' && children}
    </>}</Load>
    {reasonOpen && <Modal title="申请开通会员 AI" onClose={()=>setReasonOpen(false)} busy={action.pending}><div className="stack"><p>超级管理员会收到申请通知。批准后，账户将获得默认每日调用额度。</p><Field label="申请说明（可选）"><textarea rows={3} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder="补充你使用会员 AI 的需求"/></Field></div><Message error={action.error}/><footer><Button kind="ghost" onClick={()=>setReasonOpen(false)} disabled={action.pending}>取消</Button><Button onClick={()=>action.run(apply)} busy={action.pending}>提交申请</Button></footer></Modal>}
  </div>;
}

// Compact, same account mode selector for the chat header on all screen sizes.
export function MemberAiQuickSwitch({onSwitched}) {
  const app=useApp(), state=useMemberStatus(), action=useAction();
  const [optimistic,setOptimistic]=useState(null);
  const actual=state.data?.mode || 'codex';
  useEffect(()=>{if(state.data)setOptimistic(null);},[state.data]);
  useEffect(()=>{const refresh=()=>state.retry();window.addEventListener('member-ai-mode-changed',refresh);window.addEventListener('focus',refresh);return()=>{window.removeEventListener('member-ai-mode-changed',refresh);window.removeEventListener('focus',refresh);};},[]);
  if(!state.data)return null;
  const mode=optimistic || actual;
  async function select(next){if(next===mode)return;await request('/api/ai/mode',{method:'PUT',data:{mode:next}});setOptimistic(next);window.dispatchEvent(new CustomEvent('member-ai-mode-changed',{detail:{mode:next}}));onSwitched?.();}
  return <div className="member-ai-quick-switch"><span className="hint">AI 服务</span><div className="member-ai-quick-options" role="group" aria-label="切换 AI 服务">{[['codex','我的 Codex'],['member','会员专属 AI']].map(([v,label])=><button key={v} type="button" aria-pressed={v===mode} disabled={action.pending||app.user?.readOnly||(v==='member'&&!state.data.entitlement?.active)} onClick={()=>action.run(()=>select(v))}>{label}</button>)}</div><Message error={action.error}/></div>;
}

const providerUrls = { openai:'https://api.openai.com/v1', deepseek:'https://api.deepseek.com/v1', qwen:'https://dashscope.aliyuncs.com/compatible-mode/v1', doubao:'https://ark.cn-beijing.volces.com/api/v3', zhipu:'https://open.bigmodel.cn/api/paas/v4', gemini:'https://generativelanguage.googleapis.com/v1beta', siliconflow:'https://api.siliconflow.cn/v1', custom:'' };
const freshProvider = () => ({id:crypto.randomUUID(), vendor:'custom', name:'',baseUrl:'',apiKey:'',enabled:true,models:[],limits:{calls:null,tokens:null,images:null,period:'month'}});
const freshModel = () => ({id:'',capabilities:['text'],maxContext:128000,maxOutput:8192,enabled:true});
function NumInput({ value, onChange, nullable=false, min=0, max=10000000000 }) { return <input type="number" min={min} max={max} step="1" inputMode="numeric" value={value??''} placeholder={nullable?'不限制':''} required={!nullable} onChange={e=>onChange(e.target.value==='' ? nullable?null:'' : Number(e.target.value))}/>; }
function CapList({ capabilities }) {return <div className="member-ai-caps">{safeArray(capabilities).map(c=><Badge key={c}>{capabilityLabels[c] || c}</Badge>)}</div>;}
function LimitInfo({limits={}}){return <span>{[['calls','次'],['tokens','Token'],['images','张图']].filter(([k])=>limits?.[k]!=null).map(([k,u])=>`${n(limits[k])} ${u}`).join(' · ') || '未设置供应商额度上限'}</span>;}
function ProviderEditor({ initial,onClose,onSaved }) {
  const editing = Boolean(initial), [form,setForm] = useState(()=>initial? {...initial,apiKey:'',models:safeArray(initial.models).map(m=>({...m,capabilities:safeArray(m.capabilities)})),limits:{calls:null,tokens:null,images:null,...initial.limits}}:freshProvider());
  const action=useAction(), test=useAction(), probe=useAction(), [testResult,setTestResult]=useState('');
  const [probeTarget,setProbeTarget]=useState(null),[probeResults,setProbeResults]=useState({});
  const validProbeUrl = value=>typeof value==='string' && /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=\r\n]+$/.test(value);
  const savedModel = m=>safeArray(initial?.models).find(x=>x.id===m.id);
  const canProbe = (m,kind)=>Boolean(editing && savedModel(m)?.capabilities?.includes(kind) && m.enabled!==false && savedModel(m).enabled!==false && form.enabled && initial.enabled);
  async function executeProbe(){
    const target=probeTarget;
    const result=await request(endpoint('/api/ai/admin/providers',form.id)+'/probe',{method:'POST',data:{modelId:target.id,kind:target.kind,confirmed:true}});
    setProbeResults(old=>({...old,[target.id+':'+target.kind]:result}));setProbeTarget(null);
  }
  const patch = p=>setForm(old=>({...old,...p}));
  const updateModel = (i,p)=>patch({models:form.models.map((m,j)=>i===j?{...m,...p}:m)});
  const setVendor = vendor=>patch({vendor,name:editing?form.name:vendors[vendor],baseUrl:providerUrls[vendor]});
  const valid = Boolean(form.name.trim() && form.baseUrl.trim() && (editing || form.apiKey.trim()) && form.models.length && form.models.every(m=>m.id.trim() && m.capabilities?.length && m.maxContext!=='' && m.maxOutput!==''));
  async function save(){ const {id,vendor,name,baseUrl,apiKey,enabled,models,limits} = form; await request(endpoint('/api/ai/admin/providers',id),{method:'PUT',data:{vendor,name:name.trim(),baseUrl:baseUrl.trim().replace(/\/+$/,''),apiKey:apiKey.trim(),enabled,models:models.map(m=>({id:m.id.trim(),capabilities:m.capabilities,maxOutput:Number(m.maxOutput),maxContext:Number(m.maxContext),enabled:m.enabled!==false})),limits}});onSaved(); }
  async function runTest(){ const result=await request(endpoint('/api/ai/admin/providers',form.id)+'/test',{method:'POST',data:{}});setTestResult(result.message || '连接测试通过'); }
  return <Modal title={editing?'配置 AI 供应商':'新增 AI 供应商'} onClose={onClose} busy={action.pending || test.pending || probe.pending} wide><div className="member-ai member-ai-editor stack"><p className="hint">仅超级管理员可修改。API 密钥仅保存在服务器，页面不会显示原始密钥。</p><div className="columns-2"><Field label="供应商类型"><select value={form.vendor} onChange={e=>setVendor(e.target.value)}>{Object.entries(vendors).map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></Field><Field label="显示名称"><input maxLength={80} value={form.name} onChange={e=>patch({name:e.target.value})}/></Field></div>
    <Field label="API 地址"><input spellCheck={false} type="url" value={form.baseUrl} maxLength={512} placeholder="https://..." onChange={e=>patch({baseUrl:e.target.value})}/></Field>
    <Field label="API 密钥" hint={editing?'留空保留已保存密钥':''}><PasswordInput required={!editing} autoComplete="new-password" value={form.apiKey} maxLength={2048} placeholder={editing?form.keyMasked || '••••••••':'请输入密钥'} onChange={e=>patch({apiKey:e.target.value})}/></Field>
    {editing && <div className="between"><small>测试当前已保存配置，不会泄漏密钥</small><Button kind="secondary" icon={RefreshCw} busy={test.pending} onClick={()=>test.run(runTest)}>连接测试</Button></div>}
    <Message error={test.error}>{testResult}</Message><div className="between"><h3>模型与能力</h3><Button kind="soft" icon={Plus} onClick={()=>patch({models:[...form.models,freshModel()]})}>添加模型</Button></div>
    {form.models.map((m,i)=><div className="member-ai-model-card" key={i}><div className="between"><b>模型 {i+1}</b><IconButton icon={Trash2} label="移除模型" onClick={()=>patch({models:form.models.filter((_,j)=>j!==i)})}/></div><Field label="模型 ID"><input value={m.id} maxLength={180} onChange={e=>updateModel(i,{id:e.target.value})} placeholder="供应商实际模型 ID"/></Field><div className="member-ai-checkboxes">{Object.entries(capabilityLabels).map(([c,l])=><label key={c}><input type="checkbox" checked={m.capabilities?.includes(c)} onChange={e=>updateModel(i,{capabilities:e.target.checked?[...safeArray(m.capabilities),c]:safeArray(m.capabilities).filter(x=>x!==c)})}/>{l}</label>)}</div><label className="member-ai-check"><input type="checkbox" checked={m.enabled!==false} onChange={e=>updateModel(i,{enabled:e.target.checked})}/>启用模型</label><div className="columns-2"><Field label="最大上下文"><NumInput value={m.maxContext} min={1} onChange={v=>updateModel(i,{maxContext:v})}/></Field><Field label="最大输出 Token"><NumInput value={m.maxOutput} min={1} onChange={v=>updateModel(i,{maxOutput:v})}/></Field></div>
      {editing&&<div className="member-ai-probe"><div className="member-ai-probe-actions"><b>能力实测</b><div className="row">{safeArray(m.capabilities).includes('text')&&<Button kind="secondary" disabled={!canProbe(m,'text')||probe.pending||action.pending} icon={Bot} onClick={()=>setProbeTarget({id:m.id,kind:'text'})}>测试文字</Button>}{safeArray(m.capabilities).includes('image')&&<Button kind="secondary" disabled={!canProbe(m,'image')||probe.pending||action.pending} icon={ImageIcon} onClick={()=>setProbeTarget({id:m.id,kind:'image'})}>测试生图</Button>}</div></div><p className="hint">实测使用已保存的地址、密钥与模型配置。新增或修改配置后请先保存。</p>
      {probeTarget?.id===m.id&&<div className="member-ai-probe-confirm" role="alert"><b>确认进行真实{probeTarget.kind==='image'?'生图':'文字'}测试？</b><p>将使用该供应商的 API 发起真实调用，可能消耗实际额度。测试仅发送固定样例，不会写入动作库、食物库，也不会发送用户数据。</p><Message error={probe.error}/><div className="member-ai-actions"><Button kind="ghost" disabled={probe.pending} onClick={()=>setProbeTarget(null)}>取消</Button><Button busy={probe.pending} onClick={()=>probe.run(executeProbe)}>确认测试</Button></div></div>}
      {['text','image'].map(kind=>{const r=probeResults[m.id+':'+kind];if(!r)return null;return <div className="member-ai-probe-result" key={kind}><div className="between"><b>{kind==='text'?'文字测试':'生图测试'}</b><Badge tone="success">测试成功 · {Number.isFinite(r.elapsedMs)?(r.elapsedMs/1000).toFixed(1)+' 秒':'耗时未知'}</Badge></div>{kind==='text'&&<pre>{String(r.content||'').slice(0,4000)}</pre>}{kind==='image'&&(validProbeUrl(r.imageUrl)?<img src={r.imageUrl} alt="模型实测生成的图片，不会写入库"/>:<p className="hint">模型返回结果，但无可安全预览的图片。</p>)}<p className="hint">输入 {n(r.usage?.inputTokens)} · 输出 {n(r.usage?.outputTokens)} Token{kind==='image'?' · 图片 '+n(r.usage?.images):''}</p></div>;})}
      </div>}
    </div>)}
    <h3>供应商额度上限（可选）</h3><Field label="额度周期"><select value={form.limits.period||'month'} onChange={e=>patch({limits:{...form.limits,period:e.target.value}})}><option value="month">每月</option><option value="day">每日</option></select></Field><div className="columns-3 member-ai-provider-limits">{[['calls','调用次数'],['tokens','Token'],['images','生图张数']].map(([k,l])=><Field label={l} key={k}><NumInput value={form.limits[k]} nullable onChange={v=>patch({limits:{...form.limits,[k]:v}})}/></Field>)}</div><label className="member-ai-check"><input type="checkbox" checked={form.enabled} onChange={e=>patch({enabled:e.target.checked})}/>启用此供应商</label><p className="hint">未声明所需能力的模型不会进入对应功能的使用顺序。</p>
    <Message error={action.error}/></div><footer><Button kind="ghost" disabled={action.pending} onClick={onClose}>取消</Button><Button busy={action.pending} disabled={!valid || probe.pending || test.pending} onClick={()=>action.run(save)}>保存供应商</Button></footer></Modal>;
}
function ProviderList({ providers,onEdit,onRemove,onRefresh }) {
  const [remove,setRemove]=useState(null), action=useAction();
  return <Section title={`供应商（${providers.length}）`} action={<Button icon={Plus} onClick={()=>onEdit(null)}>添加供应商</Button>} note="配置一次，供所有 AI 功能共用。"><div className="member-ai-list">
    {!providers.length && <p className="hint member-ai-empty">暂无供应商，请先添加配置。</p>}
    {providers.map(p=><article className="member-ai-provider" key={p.id}><div className="row"><Logo vendor={p.vendor}/><div className="grow"><b>{p.name}</b><small className="member-ai-block">{vendors[p.vendor] || p.vendor} · {p.keyMasked || '密钥未显示'}</small></div><Badge tone={p.enabled?'success':'muted'}>{p.enabled?'启用':'停用'}</Badge></div><CapList capabilities={[...new Set(safeArray(p.models).filter(m=>m.enabled!==false).flatMap(m=>safeArray(m.capabilities)))]}/>{Number(p.cooldownUntil)>Date.now()&&<p className="hint"><Badge tone="warn">暂时不可用</Badge> {p.cooldownReason||'等待额度或服务恢复'} · {dateLabel(p.cooldownUntil)}</p>}<div className="between"><small><LimitInfo limits={p.limits}/></small><div className="row"><Button kind="soft" onClick={()=>onEdit(p)}>配置</Button><IconButton icon={Trash2} label={`删除 ${p.name}`} onClick={()=>setRemove(p)}/></div></div></article>)}
    </div><div className="member-ai-vendor-examples"><span className="hint">支持的供应商</span><div>{Object.entries(vendors).map(([v,l])=><span key={v}><Logo vendor={v}/>{l}</span>)}</div></div>{remove && <Modal title="删除供应商" onClose={()=>setRemove(null)} busy={action.pending}><p>确认删除 {remove.name}？系统将不再选择该供应商；已有使用记录保留。</p><Message error={action.error}/><footer><Button kind="ghost" onClick={()=>setRemove(null)}>取消</Button><Button kind="danger" busy={action.pending} onClick={()=>action.run(async()=>{await request(endpoint('/api/ai/admin/providers',remove.id),{method:'DELETE',data:{}});setRemove(null);onRefresh();})}>删除</Button></footer></Modal>}</Section>;
}

function RoutingEditor({ providers,routing,onRefresh }) {
  const normalized = input=>({global:safeArray(input?.global),overrides:input?.overrides || {}});
  const [draft,setDraft]=useState(()=>normalized(routing)), [selected,setSelected]=useState('global'), [drag,setDrag]=useState(null);
  const action=useAction();useEffect(()=>{setDraft(normalized(routing));},[routing]);
  const inherited=selected!=='global' && !Array.isArray(draft.overrides[selected]);
  const order=selected==='global'||inherited?draft.global:safeArray(draft.overrides[selected]);
  const assign = ids=>setDraft(d=>selected==='global'?{...d,global:ids}:{...d,overrides:{...d.overrides,[selected]:ids}});
  const explicit = enabled=>setDraft(d=>{const overrides={...d.overrides};if(enabled)overrides[selected]=[...d.global];else delete overrides[selected];return {...d,overrides};});
  function move(from,to){if(inherited||to<0||to>=order.length||from===to)return;const next=[...order];next.splice(to,0,next.splice(from,1)[0]);assign(next);}
  async function save(){await request('/api/ai/admin/routing',{method:'PUT',data:draft});onRefresh();}
  return <Section title="模型使用顺序" note="全局排序自动匹配能力；仅必要时按模块覆盖。" action={<Badge tone="warn">自动切换</Badge>}><div className="member-ai-subtabs" role="tablist" aria-label="路由策略">{Object.entries({global:'全局默认',...features}).map(([k,l])=><button key={k} role="tab" aria-selected={selected===k} onClick={()=>setSelected(k)}>{l}</button>)}</div>
    {selected==='global'?<div className="member-ai-inheritance">{Object.entries(features).map(([k,l])=><div className="between" key={k}><span>{l}</span><Badge tone={Array.isArray(draft.overrides[k])?'warn':'success'}>{Array.isArray(draft.overrides[k])?'独立配置':'继承全局'}</Badge></div>)}</div>:<label className="member-ai-check member-ai-inherit"><input type="checkbox" checked={inherited} onChange={e=>explicit(!e.target.checked)}/>继承全局供应商顺序</label>}
    <div className="member-ai-order">{order.map((id,i)=>{const p=providers.find(x=>x.id===id);return <div key={id} className={'member-ai-order-item '+(!i?'first':'')} draggable={!inherited} onDragStart={()=>setDrag(i)} onDragOver={e=>{if(!inherited)e.preventDefault();}} onDrop={e=>{e.preventDefault();if(drag!=null)move(drag,i);setDrag(null);}}><span className="member-ai-drag"><GripVertical size={17}/></span><span className="member-ai-order-num">{i+1}</span><Logo vendor={p?.vendor}/><div className="grow"><b>{p?.name || id}</b><small className="member-ai-block">{i===0?'优先供应商':'备用供应商'}</small></div><div className="member-ai-order-actions"><IconButton icon={ArrowUp} label="上移供应商" disabled={inherited||i===0} onClick={()=>move(i,i-1)}/><IconButton icon={ArrowDown} label="下移供应商" disabled={inherited||i===order.length-1} onClick={()=>move(i,i+1)}/><IconButton icon={Trash2} label="移除排序项" disabled={inherited} onClick={()=>assign(order.filter(x=>x!==id))}/></div></div>;})}
    {!order.length && <p className="hint member-ai-empty">还没有配置使用顺序。</p>}
    {!inherited && <select aria-label="添加备用供应商" value="" onChange={e=>{if(e.target.value)assign([...order,e.target.value]);}}><option value="">＋ 添加备用供应商</option>{providers.filter(x=>!order.includes(x.id)).map(p=><option value={p.id} key={p.id}>{p.name}</option>)}</select>}</div><div className="member-ai-callout"><b>切换规则</b><p>只在额度耗尽、明确不可用或限流冷却时按顺序切换。没有所需能力的模型自动跳过，不重置用户额度。</p></div><Message error={action.error}/><div className="member-ai-actions"><Button kind="secondary" disabled={action.pending} onClick={()=>setDraft(normalized(routing))}>恢复已保存顺序</Button><Button busy={action.pending} onClick={()=>action.run(save)}>保存使用顺序</Button></div></Section>;
}
function AccountLimits({limits,onChange}) {
  return <div className="columns-2">{[['calls','每日调用次数'],['tokens','每日 Token'],['images','每日生图张数'],['concurrency','同时执行任务']].map(([k,l])=><Field label={l} key={k}><NumInput min={k==='concurrency'?1:0} max={k==='images'?2:10000000000} value={limits[k]} onChange={v=>onChange({...limits,[k]:v})}/></Field>)}</div>;
}
function AccountsEditor({accounts,onRefresh}) {
  const [edit,setEdit]=useState(null),[filter,setFilter]=useState(''),[limits,setLimits]=useState(defaults),[active,setActive]=useState(false);
  const action=useAction();
  const start=a=>{setEdit(a);setActive(!!a.entitlement?.active);setLimits({...defaults,...a.entitlement?.limits});};
  async function save(){await request(endpoint('/api/ai/admin/accounts',edit.ownerId),{method:'PATCH',data:{active,limits}});setEdit(null);onRefresh();}
  const list=accounts.filter(a=>[a.username,a.displayName,a.ownerId].join(' ').toLowerCase().includes(filter.toLowerCase()));
  return <Section title="用户授权与限额" note="只有超级管理员可以开通或停用会员 AI，额度按账号分别限制。"><div className="member-ai-callout"><b>默认每日额度</b><p>30 次调用 · 10 万 Token · 2 张图片 · 1 个并发任务</p></div><input className="member-ai-search" aria-label="搜索用户" placeholder="搜索用户名" value={filter} onChange={e=>setFilter(e.target.value)}/><div className="member-ai-list">{list.map(a=><article className="member-ai-provider" key={a.ownerId}><div className="between"><div><b>{a.displayName || a.username || a.ownerId}</b><small className="member-ai-block">{a.username} · {a.mode==='member'?'会员 AI':'自己的 Codex'}</small></div><Badge tone={a.entitlement?.active?'success':'muted'}>{a.entitlement?.active?'已开通':'未开通'}</Badge></div><div className="between"><small><LimitInfo limits={a.entitlement?.limits || defaults}/></small><Button kind="soft" onClick={()=>start(a)}>{a.entitlement?.active?'管理额度':'开通会员'}</Button></div></article>)}{!list.length&&<p className="hint member-ai-empty">未找到匹配账号</p>}</div>
  {edit&&<Modal title={edit.displayName || edit.username || edit.ownerId} busy={action.pending} onClose={()=>setEdit(null)}><div className="member-ai stack"><label className="member-ai-check"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/>允许此账号使用会员 AI</label><AccountLimits limits={limits} onChange={setLimits}/><Button kind="soft" onClick={()=>setLimits({...defaults})}>恢复默认额度</Button><Message error={action.error}/></div><footer><Button kind="ghost" onClick={()=>setEdit(null)}>取消</Button><Button busy={action.pending} disabled={Object.values(limits).some(v=>v===''||v==null)} onClick={()=>action.run(save)}>保存授权</Button></footer></Modal>}</Section>;
}
function ApplicationsEditor({applications,onRefresh}) {
  const [edit,setEdit]=useState(null),[approve,setApprove]=useState(true),[reason,setReason]=useState(''),[limits,setLimits]=useState(defaults);const action=useAction();
  const start=(a,v)=>{setEdit(a);setApprove(v);setReason('');setLimits({...defaults});};
  async function save(){await request(endpoint('/api/ai/admin/applications',edit.id)+'/decision',{method:'POST',data:{approve,reason:reason.trim(),limits}});setEdit(null);onRefresh();}
  const pending=applications.filter(a=>a.status==='pending');
  return <Section title="会员 AI 申请" action={<Badge tone={pending.length?'warn':'muted'}>{pending.length} 待审核</Badge>} note="新申请通知仅超级管理员可见。"><div className="member-ai-list">{applications.map(a=><article className="member-ai-provider" key={a.id}><div className="between"><div><b>{a.displayName || a.username || a.ownerId}</b><small className="member-ai-block">{dateLabel(a.createdAt)}</small></div><Badge tone={a.status==='pending'?'warn':a.status==='approved'?'success':'danger'}>{applicationLabels[a.status] || a.status}</Badge></div>{a.reason&&<p className="member-ai-description">{a.reason}</p>}{a.decisionReason&&<p className="hint">{a.decisionReason}</p>}{a.status==='pending'&&<div className="member-ai-actions"><Button kind="secondary" onClick={()=>start(a,false)}>拒绝</Button><Button onClick={()=>start(a,true)}>批准开通</Button></div>}</article>)}{!applications.length&&<p className="hint member-ai-empty">暂无申请</p>}</div>
  {edit&&<Modal title={approve?'批准开通会员 AI':'拒绝申请'} busy={action.pending} onClose={()=>setEdit(null)}><div className="member-ai stack"><p>{edit.displayName || edit.username || edit.ownerId}</p>{approve&&<AccountLimits limits={limits} onChange={setLimits}/>}<Field label="审核说明（可选）"><textarea rows={3} value={reason} maxLength={500} onChange={e=>setReason(e.target.value)}/></Field><Message error={action.error}/></div><footer><Button kind="ghost" onClick={()=>setEdit(null)}>取消</Button><Button busy={action.pending} disabled={approve&&Object.values(limits).some(v=>v===''||v==null)} onClick={()=>action.run(save)}>{approve?'确认批准':'确认拒绝'}</Button></footer></Modal>}</Section>;
}
export function MemberAiAdminPage() {
  const app=useApp(), superadmin=!!app.user?.isSuperAdmin;
  const state=useData(superadmin?CONFIG:null),[tab,setTab]=useState('providers'),[editor,setEditor]=useState(null);
  if(!superadmin) return <div className="empty state-box"><LockKeyhole size={26}/>仅超级管理员可以管理 AI 供应商和会员授权</div>;
  const refresh=()=>{state.retry();app.done?.('AI 配置已更新');};
  return <div className="member-ai member-ai-page"><div className="member-ai-title"><div><span className="member-ai-eyebrow">AI 服务管理</span><h1>会员专属 AI</h1><p className="hint">统一供应商配置、功能路由与账号权限。</p></div><Badge tone="success"><ShieldCheck size={14}/>超级管理员</Badge></div><Load state={state}>{data=>{const providers=safeArray(data.providers),pending=safeArray(data.applications).filter(a=>a.status==='pending').length;return <><div className="member-ai-nav" role="tablist" aria-label="AI 服务管理">{[['providers','供应商'],['routing','使用顺序'],['accounts','用户授权'],['applications','申请审核']].map(([k,l])=><button role="tab" aria-selected={tab===k} onClick={()=>setTab(k)} key={k}>{l}{k==='applications'&&pending>0&&<span className="member-ai-notification">{pending}</span>}</button>)}<a href="#ai-usage"><TrendingUp size={16}/>用量统计</a></div>{tab==='providers'&&<ProviderList providers={providers} onEdit={p=>setEditor({initial:p})} onRefresh={refresh}/>}
  {tab==='routing'&&<RoutingEditor providers={providers} routing={data.routing} onRefresh={refresh}/>}
  {tab==='accounts'&&<AccountsEditor accounts={safeArray(data.accounts)} onRefresh={refresh}/>}
  {tab==='applications'&&<ApplicationsEditor applications={safeArray(data.applications)} onRefresh={refresh}/>}
  {editor&&<ProviderEditor initial={editor.initial} onClose={()=>setEditor(null)} onSaved={()=>{setEditor(null);refresh();}}/>}</>;}}</Load></div>;
}
const usageKeys=[['calls','调用次数'],['inputTokens','输入 Token'],['outputTokens','输出 Token'],['images','生成图片'],['failed','失败次数']];
function SummaryTiles({summary={}}){return <div className="member-ai-stats">{usageKeys.map(([k,l])=><div className="member-ai-stat" key={k}><span>{l}</span><strong>{n(summary[k])}</strong>{k.endsWith('Tokens')&&Number(summary.unknownTokens)>0&&<small>{n(summary.unknownTokens)} 次未报告 Token</small>}{k==='images'&&Number(summary.unknownImages)>0&&<small>{n(summary.unknownImages)} 次图片数量未知</small>}</div>)}</div>;}
function DailyChart({daily,from,to,selected,onReset}) {
  const [hover,setHover]=useState(null);
  const days=[];for(let d=from;d<=to&&days.length<366;d=shift(d,1))days.push({date:d,inputTokens:0,outputTokens:0,...daily.find(r=>r.date===d)});
  const maximum=Math.max(1,...days.map(d=>(Number(d.inputTokens)||0)+(Number(d.outputTokens)||0)));
  const selectedPoint=days.find(d=>d.date===hover);
  return <Section title={selected?'用户 Token 趋势':'全平台 Token 趋势'} action={selected?<Button kind="soft" onClick={onReset}>返回全平台</Button>:<Badge>每日</Badge>} note={selected?'当前查看：'+selected.name:'每日输入与输出 Token（已报告部分）'}>
    <div className="member-ai-legend"><span><i className="is-input"/>输入 Token</span><span><i className="is-output"/>输出 Token</span></div>
    {selectedPoint&&<div className="member-ai-point" role="status">{selectedPoint.date} · 输入 {n(selectedPoint.inputTokens)} · 输出 {n(selectedPoint.outputTokens)}{selectedPoint.unknownTokens>0?' · '+n(selectedPoint.unknownTokens)+' 次未报告':''}</div>}
    <div className="member-ai-chart-scroll"><div className="member-ai-chart" style={{minWidth:Math.max(260,days.length*23)}}>{days.map(d=><button type="button" key={d.date} aria-label={d.date+' 输入 '+n(d.inputTokens)+' 输出 '+n(d.outputTokens)} aria-pressed={hover===d.date} onClick={()=>setHover(d.date)} onFocus={()=>setHover(d.date)} title={d.date+' 输入 '+n(d.inputTokens)+' 输出 '+n(d.outputTokens)}><span className="member-ai-bar"><i className="is-input" style={{height:(Number(d.inputTokens)||0)/maximum*100+'%'}}/><i className="is-output" style={{height:(Number(d.outputTokens)||0)/maximum*100+'%'}}/></span><span className="member-ai-day">{d.date.slice(8)}</span></button>)}</div></div>
    {!daily.length&&<p className="hint">该时段暂无用量记录。</p>}</Section>;
}
function UsageTable({rows,selected,onSelect}){return <div className="member-ai-table"><table><thead><tr><th>用户</th><th>调用</th><th>输入 Token</th><th>输出 Token</th><th>图片</th><th>失败</th><th>未知 Token</th></tr></thead><tbody>{rows.map(r=><tr key={r.ownerId} className={selected?.id===r.ownerId?'selected':''}><td><button className="member-ai-user-link" onClick={()=>onSelect({id:r.ownerId,name:r.displayName||r.username||r.ownerId})}><b>{r.displayName||r.username||r.ownerId}</b><ChevronRight size={15}/></button></td>{['calls','inputTokens','outputTokens','images','failed','unknownTokens'].map(k=><td key={k}>{n(r[k])}</td>)}</tr>)}{!rows.length&&<tr><td colSpan={7}>暂无用量记录</td></tr>}</tbody></table></div>;}
const usagePath=f=>USAGE+'?'+new URLSearchParams(Object.entries(f).filter(([,v])=>v)).toString();
export function MemberAiUsagePage(){
  const app=useApp(), canView=!!(app.user?.isSuperAdmin || app.user?.role==='admin' || app.user?.isAdmin);
  const [filters,setFilters]=useState({from:shift(today(),-6),to:today(),ownerId:'',providerId:'',feature:'',model:''}),[selected,setSelected]=useState(null);
  const okDate=filters.from&&filters.to&&filters.from<=filters.to&&(Date.parse(filters.to)-Date.parse(filters.from))/86400000<=365;
  const state=useData(canView&&okDate?usagePath(filters):null);
  const selectedData=useData(canView&&okDate&&selected?usagePath({...filters,ownerId:selected.id}):null);
  const [options,setOptions]=useState({users:[],providers:[],models:[]});
  useEffect(()=>{if(state.data){const d=state.data;setOptions(old=>({users:[...new Map([...old.users,...safeArray(d.users)].map(x=>[x.ownerId,x])).values()],providers:[...new Map([...old.providers,...safeArray(d.providers)].map(x=>[x.providerId,x])).values()],models:[...new Set([...old.models,...safeArray(d.models).map(x=>typeof x==='string'?x:x.model).filter(Boolean)])]}));}},[state.data]);
  const patch=p=>{setSelected(null);setFilters(f=>({...f,...p}));};
  if(!canView)return <div className="empty state-box"><LockKeyhole size={25}/>仅管理员可查看全平台用量</div>;
  return <div className="member-ai member-ai-page"><div className="member-ai-title"><div><span className="member-ai-eyebrow">AI 服务管理</span><h1>用量统计</h1><p className="hint">查看实际 Token、调用、生成量和失败记录。</p></div><Badge tone="muted">仅查看统计</Badge></div>
  <Section title="统计范围" action={<Button kind="soft" icon={RefreshCw} onClick={()=>{state.retry();selectedData.retry();}}>刷新</Button>}><div className="member-ai-filters"><Field label="开始日期"><input type="date" value={filters.from} onChange={e=>patch({from:e.target.value})}/></Field><Field label="结束日期"><input type="date" value={filters.to} onChange={e=>patch({to:e.target.value})}/></Field><Field label="用户"><select value={filters.ownerId} onChange={e=>patch({ownerId:e.target.value})}><option value="">全部用户</option>{options.users.map(r=><option value={r.ownerId} key={r.ownerId}>{r.displayName||r.username||r.ownerId}</option>)}</select></Field><Field label="功能"><select value={filters.feature} onChange={e=>patch({feature:e.target.value})}><option value="">全部功能</option>{Object.entries(features).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></Field><Field label="供应商"><select value={filters.providerId} onChange={e=>patch({providerId:e.target.value})}><option value="">全部供应商</option>{options.providers.map(r=><option value={r.providerId} key={r.providerId}>{r.name||r.providerId}</option>)}</select></Field><Field label="模型"><input list="member-ai-models" placeholder="全部模型" value={filters.model} onChange={e=>patch({model:e.target.value})}/><datalist id="member-ai-models">{options.models.map(m=><option key={m} value={m}/>)}</datalist></Field></div>{!okDate&&<Message error="请选择正确的日期范围（最多 366 天）"/>}</Section>
  {okDate&&<Load state={state}>{d=><><SummaryTiles summary={d.summary}/>{selected?<Load state={selectedData}>{v=><DailyChart daily={safeArray(v.daily)} from={filters.from} to={filters.to} selected={selected} onReset={()=>setSelected(null)}/>}</Load>:<DailyChart daily={safeArray(d.daily)} from={filters.from} to={filters.to}/>}
  <Section title="供应商用量" note="输入与输出 Token 分别统计"><div className="member-ai-list">{safeArray(d.providers).map(p=><article className="member-ai-provider" key={p.providerId}><div className="row"><Logo vendor={p.vendor}/><div className="grow"><b>{p.name||p.providerId}</b><small className="member-ai-block">{n(p.calls)} 次 · {n(p.failed)} 次失败</small></div><b>{n(p.totalTokens)} Token</b></div><div className="member-ai-provider-split"><span>输入 {n(p.inputTokens)}</span><span>输出 {n(p.outputTokens)}</span></div>{p.unknownTokens>0&&<small>{n(p.unknownTokens)} 次未返回 Token 数</small>}</article>)}</div></Section>
  <Section title="用户用量明细" note="点击用户名，仅切换上方 Token 趋势，不改变整个统计范围。"><UsageTable rows={safeArray(d.users)} selected={selected} onSelect={setSelected}/></Section><div className="member-ai-callout"><b>关于未知用量</b><p>供应商未返回 Token 或图片数量时计为未知，不将其视为真实零用量。失败与处理中记录分别计数。</p><p>成功 {n(d.summary?.success)} · 处理中 {n(d.summary?.pending)} · 失败 {n(d.summary?.failed)}</p></div></>}</Load>}</div>;
}
