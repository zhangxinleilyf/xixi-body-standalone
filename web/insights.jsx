import { MAX_REVIEW_LENGTH, reviewLength } from '../desktop/review-content.mjs';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Dumbbell, NotebookPen, Plus, Gauge, Search, Utensils, Pencil, Archive, ImagePlus } from 'lucide-react';
import { fmt, mealNames, pct, request, shortDate, today, useAction, useApp, useData, weekday } from './api';
import { Button, Empty, Field, FormModal, Heading, IconButton, Load, Message, Modal, Segments, Thumb } from './ui';
import { Kpi } from './journal';
import { RecordMarkdown } from './record-markdown';
import { CatalogForm, MuscleSelect } from './catalog-form';
import { MuscleDistribution, ExerciseMuscleMap, MUSCLE_LABELS } from './muscle-distribution';
import { ExerciseLibraryLayout } from './exercise-library-layout';
import { ExerciseHistoryTabs } from './exercise-history';
import { basisLabel } from './food-basis';
import { PersonalCatalogEditForm, PersonalCatalogArchiveForm, PersonalExercisePublishForm, PersonalCatalogPublishForm } from './personal-catalog-edit';
import { AdminExerciseForm, FillExerciseMuscles, ArchiveExerciseForm, ExerciseImageGeneration, FoodImageGeneration, PublicExerciseImageUpload } from './exercise-admin';

const colors = ['var(--accent)','#87c3e5','#ffcb70','#84d3b0','#b6a5ed','#ec93a4','#ded5aa','#91a0ad'];
const signed = value => (value > 0 ? '+' : '') + fmt(value);

const girthLabels = { waist: '腰围', chest: '胸围', arm: '臂围', hip: '臀围', thigh: '大腿围' };
function historyBody(day) {
  const parts = Object.entries(girthLabels).filter(([key]) => day[key] != null)
    .map(([key, label]) => label + ' ' + day[key] + ' cm');
  if (day.fat != null) parts.unshift('体脂 ' + day.fat + '%');
  return parts;
}

function BodySummary({ day }) {
  const parts = historyBody(day);
  return <small title={parts.join(' · ')}>{parts.length > 1
    ? parts.length + ' 项身体指标' : parts[0] || '体重'}</small>;
}

function WeightPlot({ body }) {
  const { user, open } = useApp();
  const [metric, setMetric] = useState('kg');
  const [selected, setSelected] = useState(null);
  const names = { kg: '体重', fat: '体脂', ...girthLabels };
  const unit = { kg: 'kg', fat: '%' }[metric] ?? 'cm';
  const pts = body.filter(p => p[metric] != null);
  const current = pts.find(p => p.date === selected) ?? pts.at(-1);
  const min = Math.min(...pts.map(p => p[metric]));
  const max = Math.max(...pts.map(p => p[metric]));
  const span = Math.max(0.5, max - min);
  const dateSpan = Date.parse(pts.at(-1)?.date) - Date.parse(pts[0]?.date);
  const x = p => dateSpan ? 4 + 92 * (Date.parse(p.date) - Date.parse(pts[0].date)) / dateSpan : 50;
  const y = p => 50 - (p[metric] - (max + min) / 2) / span * 68;
  return <section className="card">
    <div className="card-head"><h2>身体变化</h2>
      <select aria-label="指标选择" style={{ width: 'auto' }} value={metric}
        onChange={event => { setMetric(event.target.value); setSelected(null); }}>
        {Object.entries(names).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {!current ? <Empty icon={Gauge} title={'近 30 天暂无' + names[metric] + '记录'}
      action={!user.readOnly && <Button kind="soft" icon={Plus} onClick={() => open('body')}>记录身体指标</Button>}/> :
      <>
        <div className="plot-title">
          <b>{fmt(current[metric])} <small>{unit}</small></b><small>{shortDate(current.date)} · 近 30 天共 {pts.length} 次</small>
        </div>
        <div className="plot">
          <svg preserveAspectRatio="none" viewBox="0 0 100 100" aria-hidden="true">
            {[16, 50, 84].map(i => <line key={i} x1="0" x2="100" y1={i} y2={i} stroke="var(--line)" strokeDasharray="4 5" vectorEffect="non-scaling-stroke"/>)}
            <polyline points={pts.map(p => x(p) + ',' + y(p)).join(' ')} stroke="var(--accent)" strokeWidth="2.5" fill="none" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
          </svg>
          {pts.map(p => <button key={p.date} style={{ left: x(p) + '%', top: y(p) + '%' }} aria-label={shortDate(p.date) + ' ' + p[metric] + unit}
            aria-pressed={current === p} onClick={() => setSelected(p.date)} onMouseEnter={() => setSelected(p.date)} onFocus={() => setSelected(p.date)}/>)}
        </div>
        <div className="between"><small>{shortDate(pts[0].date)}</small><small>{pts.length > 1 && '较首次 ' + signed(pts.at(-1)[metric] - pts[0][metric]) + ' ' + unit}</small><small>{shortDate(pts.at(-1).date)}</small></div>
      </>}
  </section>;
}

export function IntakePlot({ days }) {
  const { go } = useApp();
  const [metric, setMetric] = useState('intake');
  const [selected, setSelected] = useState('');
  const peak = Math.max(1, ...days.map(d => Math.abs(d[metric] ?? 0)));
  const entries = days.filter(d => d.logged && d[metric] != null);
  const current = days.find(d => d.date === selected) || entries.at(-1);
  const diff = metric === 'diff';
  return <section className="card">
    <div className="card-head"><h2>近 14 天热量</h2>
      <Segments label="热量类型" options={{ intake: '摄入', diff: '热量差' }} selected={metric} onChange={setMetric}/>
    </div>
    {entries.length > 0 ? <>
      <div className="plot-title">
        <b>{current.logged && current[metric] != null ? (diff ? signed(current[metric]) : fmt(current[metric])) : '—'} <small>kcal</small></b>
        <button type="button" className="text-button" onClick={() => go('home', current.date)}>{shortDate(current.date)} · {current.logged ? '查看当天记录' : '未记录'}<ChevronRight size={15}/></button>
      </div>
      {diff && <p className="hint">{current.diff != null
        ? `摄入 ${fmt(current.intake)} − 估算消耗 ${fmt(current.tdee)}（日常 ${fmt(current.base)} + 净运动 ${fmt(current.burn)}）kcal`
        : current.status === 'day-open' ? '当天还没结束，暂不计算全天热量差。'
          : current.status === 'insufficient-meals' ? '饮食记录不足，暂不计算全天热量差。'
          : current.status === 'uncertain-training' ? '运动消耗无法估算，暂不计算全天热量差。'
          : '缺少身体资料或体重记录，暂不计算。'}
        {current.diff != null && current.weightDate && current.weightDate !== current.date &&
          ` · 采用 ${current.weightDate} 的体重估算`}
        {current.diff != null && current.estimatedDuration && ' · 未填写时长的训练按每组默认3分钟估算'}</p>}
      <div className={'heat-plot' + (diff ? ' diff' : '')}>{days.map(d =>
        <button key={d.date} title={shortDate(d.date) + (d.logged && d[metric] != null ? ' · ' + fmt(d[metric]) + ' kcal' : ' · 暂无数据')}
          aria-pressed={d.date === current.date} aria-label={shortDate(d.date) + (d.logged && d[metric] != null ? ' · ' + fmt(d[metric]) + ' kcal' : ' · 暂无数据')}
          onClick={() => setSelected(d.date)}>
          <span><i style={{ height: pct(Math.abs(d[metric]), peak) * (diff ? .48 : .96) + '%',
            top: diff && d[metric] < 0 ? '50%' : 'auto', bottom: diff ? '50%' : '0', background: diff && d[metric] > 0 ? 'var(--accent)' : '' }}/></span>
          <small>{Number(d.date.slice(-2))}</small>
        </button>)}</div>
    </> : <Empty icon={Utensils} title={diff ? '还没有可计算的热量差' : '近期没有饮食记录'}
      note={diff ? '填写身体资料、体重和饮食记录后即可查看。' : '从每日概览开始记录饮食。'}/>}
  </section>;
}

function Distribution({ items, total, unit }) {
  return <div className="distribution">{items.map(([name, value, label], i) =>
    <div key={name}><span>{name}</span><div><i style={{ width: pct(value, total) + '%', background: colors[i % colors.length] }}/></div>
      <b>{label ?? (fmt(value) + ' ' + unit)}</b></div>)}</div>;
}

function WeeklySets({ parts }) {
  const [selected, setSelected] = useState(parts.length - 1);
  const max = Math.max(1, ...parts.map(p => p.total));
  const muscles = [...new Set(parts.flatMap(p => Object.keys(p.parts)))];
  const week = parts[selected];
  return <section className="card">
    <div className="card-head"><h2>每周训练组数</h2><small>近 8 周</small></div>
    <div className="weekly-sets">{parts.map((p, index) =>
      <button key={p.from} aria-pressed={selected === index} onClick={() => setSelected(index)}>
        <b>{p.total}</b>
        <span>{muscles.map((m, i) => p.parts[m] && <i key={m} style={{ height: pct(p.parts[m], max) + '%', background: colors[i % colors.length] }}/>)}</span>
        <small>{index === parts.length - 1 ? '本周' : p.from.slice(5).replace('-', '/')}</small>
      </button>)}
    </div>
    <p className="hint">{shortDate(week.from)} 至 {shortDate(week.to)} · {week.total} 组</p>
    <div className="inline legend">{muscles.map((m, i) => week.parts[m] && <span key={m}><i style={{ background: colors[i % colors.length] }}/>{m} {week.parts[m]} 组</span>)}</div>
  </section>;
}

function PhysiqueCard({ data }) {
  const { go } = useApp();
  const { weight, waist, lifts } = data;
  return <section className="card physique-card">
    <div className="card-head"><h2>体型趋势</h2><small>体重 · 腰围 · 力量</small></div>
    <div className="columns-2 kpis">
      <Kpi label="近 7 天实测体重均值" value={fmt(weight.average, 2)} unit="kg"
        note={weight.count < 3 ? '记录 ' + weight.count + ' 天，至少需 3 天' : '记录 ' + weight.count + ' 天 · ' +
          (weight.delta == null ? '前 7 天仅 ' + weight.previousCount + ' 次，暂不比较' : '较前 7 天 ' + signed(weight.delta) + ' kg')}/>
      <Kpi label="最近实测腰围" value={fmt(waist.current?.waist)} unit="cm"
        note={waist.current ? shortDate(waist.current.date) + (waist.delta == null ? ' · 暂无上次数据' :
          ' · 较 ' + shortDate(waist.previous.date) + ' ' + signed(waist.delta) + ' cm') : '还没有腰围记录'}/>
    </div>
    <p className="hint">尽量同一时间称重、同一位置量腰围。体重变化不直接换算成体脂变化。</p>
    <h3>关键动作</h3>
    {lifts.length ? lifts.map(ex => <button key={ex.name} className="progress-row" onClick={() => go('training', ex.current.date)}>
      <b>{ex.name}</b><small>{shortDate(ex.current.date)} · {fmt(ex.current.weight)} kg × {ex.current.reps}
        {ex.current.bodyweight ? '（含体重）' : ''}</small>
      <span>{ex.previous ? shortDate(ex.previous.date) + ' 同次数 ' + fmt(ex.previous.weight) + ' kg' : '暂无同次数对照'}</span>
      <ChevronRight size={16}/>
    </button>) : <p className="hint">有训练记录后，这里会显示同一动作、相同次数的跨日对照。</p>}
  </section>;
}

export function Trends() {
  const { go } = useApp();
  const state = useData('/stats');
  return <>
    <Heading title="数据趋势" description="本周进度与近期变化，统计截至今天。">
      <Button kind="secondary" icon={CalendarDays} onClick={() => go('history')}>记录日历</Button>
    </Heading>
    <Load state={state}>{({ kpi, parts, progress, days, meals, macros, body, physique }) => {
      const macroTotal = macros.carbs * 4 + macros.protein * 4 + macros.fat * 9;
      const macroRows = [['碳水', macros.carbs, 4], ['蛋白质', macros.protein, 4], ['脂肪', macros.fat, 9]];
      return <div className="stack">
        <section className="card columns-4 kpis">
          <Kpi label="本周训练" value={kpi.sessions} unit="次" note={'上周同期 ' + kpi.prevSessions + ' 次'}/>
          <Kpi label="有效组数" value={kpi.sets} unit="组" note={'上周同期 ' + kpi.prevSets + ' 组'}/>
          <Kpi label="训练容量" value={fmt(kpi.volume)} unit="吨" note={'上周同期 ' + fmt(kpi.prevVolume) + ' 吨'}/>
          <Kpi label="日均热量差" value={kpi.balance != null ? signed(kpi.balance) : '—'} unit="kcal" note={'本周可估算 ' + kpi.balanceDays + ' 天'}/>
        </section>
        <div className="insight-grid">
          <WeightPlot body={body}/><IntakePlot days={days}/>
          <section className="card">
            <div className="card-head"><h2>本周供能占比</h2><small>按 4 / 4 / 9 折算</small></div>
            {macroTotal > 0 ? <Distribution total={macroTotal} items={macroRows.map(([name, g, f]) => [name, g * f, fmt(g) + ' g · ' + Math.round(pct(g * f, macroTotal)) + '%'])}/>
              : <p className="hint">本周还没有可计算的营养数据。</p>}
          </section>
          <section className="card">
            <div className="card-head"><h2>本周餐次分布</h2><small>合计 {fmt(meals.total)} kcal</small></div>
            {meals.total > 0 ? <Distribution total={meals.total} items={Object.entries(mealNames).map(([k, label]) => [label, meals[k], fmt(meals[k]) + ' kcal · ' + Math.round(pct(meals[k], meals.total)) + '%'])}/>
              : <p className="hint">本周还没有饮食记录。</p>}
          </section>
          <WeeklySets parts={parts}/>
          <section className="card">
            <div className="card-head"><h2>动作表现</h2><small>近 8 周最佳 e1RM</small></div>
            <div className="inline hints"><small>本周平均时长约 {fmt(kpi.avgMinutes)} 分钟</small><small>平均 RPE {fmt(kpi.avgRpe)}</small></div>
            {progress.length ? progress.map(ex => <button key={ex.name} className="progress-row" onClick={() => go('training', ex.last.date)}>
              <b>{ex.name}</b><small>{shortDate(ex.last.date)} · {ex.last.weight} kg × {ex.last.reps}</small>
              <span>{fmt(ex.e1rm)} kg</span><ChevronRight size={16}/>
            </button>) : <p className="hint">记录训练后可查看各动作的表现。</p>}
          </section>
        </div>
        <MuscleDistribution/>
        <p className="hint">每日消耗为日常基线加净运动消耗。优先使用当天或此前最近的体重，首次称重前的日期用首次实测体重估算。未填写训练时长时按默认每组3分钟估算。热量差只统计已结束、至少记了两顿正餐的日期，仍可能受漏记影响。</p>
        <PhysiqueCard data={physique}/>
      </div>;
    }}</Load>
  </>;
}

const marks = { meals: '饮食', sets: '训练', body: '身体', water: '饮水' };

function Calendar({ days, month, setMonth }) {
  const { go, date } = useApp();
  const [year, m] = month.split('-').map(Number);
  const byDate = new Map(days.map(d => [d.date, d]));
  const start = (new Date(month + '-01').getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const move = n => setMonth(new Date(Date.UTC(year, m - 1 + n, 1)).toISOString().slice(0, 7));
  return <section className="card calendar">
    <div className="card-head">
      <IconButton icon={ChevronLeft} label="上个月" onClick={() => move(-1)}/><h2>{year} 年 {m} 月</h2>
      <IconButton icon={ChevronRight} label="下个月" onClick={() => move(1)}/>
    </div>
    <div className="calendar-grid">
      {[...'一二三四五六日'].map(label => <span key={label}>{label}</span>)}
      {Array.from({ length: start }, (_, i) => <span key={i}/>)}
      {Array.from({ length: count }, (_, i) => {
        const day = month + '-' + String(i + 1).padStart(2, '0');
        const d = byDate.get(day);
        const dots = d ? Object.keys(marks).filter(key => key === 'body' ? d.weight != null || historyBody(d).length : d[key]) : [];
        return <button key={day} type="button" aria-current={date === day ? 'date' : undefined}
          className={day === today() ? 'is-today' : ''} onClick={() => go('home', day)} aria-label={day + ' ' + dots.map(k => marks[k]).join('、')}>
          {i + 1}<span>{dots.map(key => <i key={key} className={'dot ' + key}/>)}</span>
        </button>;
      })}
    </div>
    <div className="legend">{Object.entries(marks).map(([key, label]) => <span key={key}><i className={'dot ' + key}/>{label}</span>)}</div>
  </section>;
}

export function History() {
  const { date, go } = useApp();
  const [month, setMonth] = useState(date.slice(0, 7));
  const state = useData('/history?month=' + month);
  return <>
    <Heading title="历史记录" description="选择日历上的日期，查看或补记当天数据。">
      <Button kind="secondary" onClick={() => { setMonth(today().slice(0, 7)); go('history', today()); }}>回到本月</Button>
    </Heading>
    <Load state={state}>{({ days }) => <div className="history-layout">
      <Calendar days={days} month={month} setMonth={setMonth}/>
      <section className="card history-list">
        <div className="card-head"><h2>月度记录</h2><small>共 {days.length} 天</small></div>
        {days.length === 0 && <Empty icon={CalendarDays} title="这个月没有记录" note="可以切换月份，或从日历选择日期补记。"/>}
        {days.map(d => <div className="history-row" key={d.date}>
          <button onClick={() => go('home', d.date)} aria-label={'查看' + d.date + '概览'}>
            <div><b>{d.date.slice(5).replace('-', '/')}</b><small>{weekday(d.date)}</small></div>
            <div>
              <b>{d.meals ? fmt(d.kcal) + ' kcal' : '未记饮食'}</b>
              <small>{[d.meals ? d.meals + ' 项食物' : null, d.water && d.water + ' ml'].filter(Boolean).join(' · ') || '—'}</small>
            </div>
            <div>
              <b>{d.weight != null ? fmt(d.weight) + ' kg' : '—'}</b>
              <BodySummary day={d}/>
            </div>
          </button>
          <button className="history-workout" onClick={() => go('training', d.date)} aria-label={'查看' + d.date + '训练'}>
            <span><b>{d.sets ? d.title || '训练' : '未训练'}</b><small>{d.sets ? d.sets + ' 组 · ' + fmt(d.volume) + ' 吨' : '训练日志'}</small></span>
            <ChevronRight size={16}/>
          </button>
        </div>)}
      </section>
    </div>}</Load>
  </>;
}

export function NoteForm({ range, anchor, facts, close }) {
  const { done } = useApp();
  const generate = useAction(), save = useAction();
  const [draft,setDraft]=useState(''), [source,setSource]=useState(''), [job,setJob]=useState(null);
  const [editing,setEditing]=useState(false);
  const attempt=useRef({});
  const [restoring,setRestoring]=useState(true);
  useEffect(()=>{const ctrl=new AbortController();request('/api/desktop/reviews/jobs?'+new URLSearchParams({range,anchor}),{signal:ctrl.signal}).then(x=>{if(ctrl.signal.aborted||!x.job)return;setJob(x.job);if(x.job.status==='draft'){setDraft(x.job.content);setSource('model');setEditing(false)}}).catch(()=>{}).finally(()=>{if(!ctrl.signal.aborted)setRestoring(false)});return()=>ctrl.abort()},[range,anchor]);
  const [devices,setDevices]=useState([]),[device,setDevice]=useState(''),[deviceError,setDeviceError]=useState('');
  const [mode,setMode]=useState('codex');
  const selected=devices.find(d=>d.id===device&&d.online);
  const active=job&&['pending','running'].includes(job.status);
  useEffect(()=>{
    const ctrl=new AbortController();let timer;
    async function load(){try{
      const x=await request('/api/desktop/reviews/devices',{signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      setMode(x.mode||'codex');setDevices(x.devices);setDevice(prev=>x.devices.some(d=>d.id===prev&&d.online)?prev:(x.devices.find(d=>d.online)?.id||''));setDeviceError('');
    }catch(e){if(!ctrl.signal.aborted)setDeviceError('没有可用的 AI 服务，可以选择本地数据摘要。')}
    if(!ctrl.signal.aborted)timer=setTimeout(load,3000);}
    load();return()=>{ctrl.abort();clearTimeout(timer)};
  },[]);
  const [pollError,setPollError]=useState('');
  useEffect(()=>{
    if(!active)return;const ctrl=new AbortController();let timer;
    async function poll(){try{
      const x=await request('/api/desktop/reviews/jobs/'+job.id,{signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      setJob(x);setPollError('');if(x.status==='draft'){setDraft(x.content);setSource('model');setEditing(false);return;}
      if(!['pending','running'].includes(x.status))return;
    }catch(e){if(!ctrl.signal.aborted)setPollError('状态暂不可用，正在重试；请勿重复提交。')}
    if(!ctrl.signal.aborted)timer=setTimeout(poll,1500);}
    poll();return()=>{ctrl.abort();clearTimeout(timer)};
  },[job?.id,Boolean(active)]);
  async function startModel(){
    if(!selected)throw Error('请选择可用 AI 服务');
    const key=JSON.stringify([range,anchor,selected.id,selected.provider,selected.model]);
    if(attempt.current.key!==key)attempt.current={key,id:crypto.randomUUID()};
    const x=await request('/api/desktop/reviews/jobs',{method:'POST',data:{range,anchor,deviceId:selected.id,provider:selected.provider,model:selected.model,requestId:attempt.current.id}});
    attempt.current={};
    setDraft('');setSource('');setEditing(false);setJob(x);setPollError('');
  }
  async function summary(){
    const x=await request('/assessment/draft',{method:'POST',data:{range,anchor}});
    setJob(null);setDraft(x.content);setSource('local-summary');setEditing(false);
  }
  const busy=restoring||generate.pending||save.pending;
  const empty=!facts?.hasRecords;
  const draftLength=reviewLength(draft);
  const overLimit=draftLength>MAX_REVIEW_LENGTH;
  return <Modal title="周期复盘草稿" onClose={close} busy={busy}>
    <p className="hint">{facts?.from} 至 {facts?.to}。AI 仅接收本账号本期训练组、饮食条目、体重趋势（如有）、当前目标与营养目标设置、训练感受评分及必要统计；不发送照片、聊天、个人备注或账号配置。通过你选择的模型服务处理，不自动保存。</p>
    {empty&&<Message error="该周期暂无饮食或训练记录，无法生成复盘。"/>}
    {mode==='member'?<Field label="AI 服务"><div className="hint">会员专属 AI · {selected?'平台自动选择模型':'暂不可用'}</div></Field>:<Field label="模型连接器"><select value={device} onChange={e=>setDevice(e.target.value)} disabled={active||busy}>
      {!selected&&<option value="">无在线可用设备</option>}{devices.filter(d=>d.online).map(d=><option key={d.id} value={d.id}>{d.name} · {d.provider==='official'?'官方 Codex':'本机配置的模型服务'} · {d.model}</option>)}
    </select></Field>}
    {deviceError&&<p className="hint">{deviceError}</p>}
    {active&&<p role="status">{job.executionMode==='member'?'会员 AI 正在生成复盘':'模型正在生成复盘'}，可等待完成或取消。</p>}
    {source&&<p className="hint">来源：{source==='model'?(job.executionMode==='member'?'会员 AI · '+job.model:'Codex · '+job.model+' · '+(job.provider==='official'?'官方':'本机配置服务')):'本地数据摘要（未使用模型）'}</p>}
    <div className="field">
      <span className="field-label">复盘内容</span>
      {draft&&<div className="review-draft-tools" role="group" aria-label="复盘内容显示方式">
        <button type="button" aria-pressed={!editing} onClick={()=>setEditing(false)}>预览</button>
        <button type="button" aria-pressed={editing} disabled={busy||active} onClick={()=>setEditing(true)}>编辑</button>
      </div>}
      {draft&&!editing?<div className="review-draft-preview record-markdown"><RecordMarkdown text={draft}/></div>:
        <textarea aria-label="复盘内容" rows={10} value={draft} readOnly={busy||active} onChange={e=>setDraft(e.target.value)}/>}
    </div>
    {overLimit&&<p className="hint" role="status">模型草稿共 {draftLength} 字，已完整保留。请精简至 {MAX_REVIEW_LENGTH} 字内再确认保存。</p>}
    <Message error={generate.error||save.error||pollError||job?.error}/>
    <footer>{active?<Button kind="secondary" onClick={()=>generate.run(async()=>{await request('/api/desktop/reviews/jobs/'+job.id+'/cancel',{method:'POST',data:{}});setJob(null);})}>取消生成</Button>:<>
      <Button kind="secondary" disabled={busy||empty||!selected} onClick={()=>generate.run(startModel)}>{draft?'重新生成':'开始 AI 生成'}</Button>
      <Button kind="secondary" disabled={busy||empty} onClick={()=>generate.run(summary)}>本地数据摘要</Button></>}
      <Button disabled={busy||active||!draft.trim()||overLimit} busy={save.pending} onClick={()=>save.run(async()=>{
        if(source==='model')await request('/api/desktop/reviews/jobs/'+job.id+'/save',{method:'POST',data:{content:draft}});
        else await request('/assessment',{method:'POST',data:{range,anchor,content:draft,source}});
        done('复盘已保存');close();
      })}>确认保存</Button></footer>
  </Modal>;
}

// Keep the visible date range consistent with the backend's Monday-based weeks
// and calendar months; current periods end today, not in the future.
export function reviewBounds(range, anchor, limit = today()) {
  const day = new Date(anchor + 'T00:00:00Z');
  const start = new Date(day);
  if (range === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  else start.setUTCDate(1);
  const end = new Date(start);
  if (range === 'week') end.setUTCDate(end.getUTCDate() + 6);
  else { end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0); }
  const from = start.toISOString().slice(0,10), fullEnd = end.toISOString().slice(0,10);
  return { from, to: fullEnd > limit ? limit : fullEnd, current: from <= limit && fullEnd >= limit };
}

export function ReviewPeriodNavigation({ range, anchor, onChange }) {
  const limit = today(), {from,to,current} = reviewBounds(range,anchor,limit);
  const month = range === 'month';
  const title = month ? `${from.slice(0,4)} 年 ${Number(from.slice(5,7))} 月`
    : `${shortDate(from)} – ${shortDate(to)}`;
  const subtitle = current ? (month ? '本月' : '本周') : (month ? '历史月份' : `${from.slice(0,4)} 年 · 历史周`);
  function move(delta) {
    const d = new Date(from + 'T00:00:00Z');
    if (month) d.setUTCMonth(d.getUTCMonth()+delta);
    else d.setUTCDate(d.getUTCDate()+delta*7);
    const next = d.toISOString().slice(0,10);
    onChange(next > limit ? limit : next);
  }
  return <div className="review-period-tools">
    <div className="review-period-nav" role="group" aria-label="切换评估周期">
      <button className="review-period-arrow" type="button" aria-label={month?'上一月':'上一周'} title={month?'上一月':'上一周'} onClick={()=>move(-1)}><ChevronLeft size={20}/></button>
      <label className="review-period-date" title="选择历史日期">
        <span className="review-period-label"><strong>{title}</strong><small className={current?'is-current':''}>{subtitle}</small></span>
        <CalendarDays size={17} aria-hidden="true"/>
        <input type="date" aria-label="选择评估日期" value={anchor} max={limit}
          onClick={e=>{try{e.currentTarget.showPicker?.();}catch{ /* Native date input fallback. */ }}}
          onChange={e=>{if(e.target.value&&e.target.value<=limit)onChange(e.target.value);}}/>
      </label>
      <button className="review-period-arrow" type="button" aria-label={month?'下一月':'下一周'} title={month?'下一月':'下一周'} disabled={current} onClick={()=>move(1)}><ChevronRight size={20}/></button>
    </div>
    {!current && <button className="review-current-link" type="button" onClick={()=>onChange(limit)}>{month?'回本月':'回本周'}</button>}
  </div>;
}

export function Review() {
  const { user, photo } = useApp();
  const [range, setRange] = useState('week');
  const [note, setNote] = useState(false);
  const [anchor,setAnchor]=useState(today());
  const state = useData('/assessment?'+new URLSearchParams({range,anchor}));
  return <>
    <Heading title="周期评估">
      <Segments label="评估周期" options={{ week: '按周', month: '按月' }} selected={range} onChange={setRange}/>
      <ReviewPeriodNavigation range={range} anchor={anchor} onChange={setAnchor}/>
      {!user.readOnly && <Button icon={NotebookPen} onClick={() => setNote(true)}>生成 AI 复盘</Button>}
    </Heading>
    <Load state={state}>{({ facts: f, history }) => {
      const parts = Object.entries(f.parts).sort((a, b) => b[1] - a[1]);
      const total = parts.reduce((n, [, count]) => n + count, 0);
      return <div className="stack">
        <section className="card review-main">
          {photo && <img src={photo} alt=""/>}
          <div className="card-head"><h2>{shortDate(f.from)} 至 {shortDate(f.to)}</h2><small>{f.days} 天饮食记录</small></div>
          <div className="columns-4 kpis">
            <Kpi label="日均摄入" value={f.days ? fmt(f.intake, 0) : '—'} unit="kcal"/>
            <Kpi label="日均热量差" value={f.days && f.balance != null ? signed(f.balance) : '—'} unit="kcal"/>
            <Kpi label="训练组数" value={total} unit="组"/>
            <Kpi label="最近体重" value={fmt(f.weight.latest?.kg)} unit="kg"/>
          </div>
          <p>{f.days ? '日均摄入按有饮食记录的日期计算；热量差按可估算的 ' + f.balanceDays + ' 天计算。' : '这段时间尚未记录饮食。'}{f.energy ? '估算基础代谢 ' + fmt(f.energy.bmr) + ' kcal，非训练日基线 ' + fmt(f.energy.tdee) + ' kcal。' : ''}
            {f.weight.delta && '最近两次称重间隔 ' + f.weight.delta.days + ' 天，变化 ' + signed(f.weight.delta.diff) + ' kg。'}</p>
        </section>
        <div className="insight-grid">
          <section className="card">
            <div className="card-head"><h2>训练部位</h2><small>估算消耗 {fmt(f.burn)} kcal</small></div>
            {total ? <Distribution items={parts} total={total} unit="组"/> : <Empty icon={Dumbbell} title="这段时间暂无训练"/>}
          </section>
          <section className="card">
            <div className="card-head"><h2>历史复盘</h2><small>最近 12 条</small></div>
            {history.length ? history.map(r => <details className="note" key={r.id}>
              <summary>{r.kind === 'week' ? '周复盘' : '月复盘'} · {r.range_from} 至 {r.range_to}{r.model?.startsWith('member:') ? ' · 会员 AI' : r.model?.startsWith('codex:') ? ' · Codex AI' : r.model === 'local-ai' ? ' · 本地 AI' : r.model === 'local-summary' ? ' · 数据摘要' : ''}</summary>
              <div className="review-note-markdown record-markdown"><RecordMarkdown text={r.content}/></div>
            </details>) : <Empty icon={ClipboardList} title="还没有复盘" note="保存后可以在这里回顾。"/>}
          </section>
        </div>
      </div>;
    }}</Load>
    {note && <NoteForm range={range} anchor={anchor} facts={state.data?.facts} close={() => setNote(false)}/>}
  </>;
}

function MuscleEditForm({ exercise, onSaved, onClose }) {
  const { done } = useApp();
  const [primary, setPrimary] = useState(exercise.primary_muscles || []);
  const [secondary, setSecondary] = useState(exercise.secondary_muscles || []);
  async function save() {
    if (!primary.length && exercise.muscle !== '有氧') throw new Error('请选择至少一个主要训练肌群');
    const result = await request('/exercise-muscles', { method: 'PATCH', data: {
      name: exercise.name, primary_muscles: primary, secondary_muscles: secondary
    }});
    onSaved({ ...exercise, ...result.exercise });
    done('肌群标注已保存，历史训练分布将重新计算');
  }
  return <FormModal title={'标注肌群 · ' + exercise.name} onClose={onClose} onSave={save}>
    <p className="hint">仅更新当前账号的动作标签，不修改训练记录、重量或次数。历史统计按最新标注重新计算。</p>
    <MuscleSelect title="主要训练" selected={primary} excluded={secondary} onChange={setPrimary}/>
    <MuscleSelect title="辅助参与" selected={secondary} excluded={primary} onChange={setSecondary}/>
  </FormModal>;
}

function ExerciseReference({exercise}) {
  const data = useData(exercise.reference_id ? '/exercise-reference?' + new URLSearchParams({name:exercise.name}) : null);
  if (!exercise.reference_id) return null;
  return <Load state={data}>{({reference}) => {
    if (!reference) return null;
    const level = {beginner:'初级',intermediate:'中级',expert:'高级'}[reference.level];
    const category = {strength:'力量',cardio:'有氧',stretching:'拉伸',plyometrics:'爆发力',powerlifting:'力量举','olympic weightlifting':'奥林匹克举重',strongman:'大力士'}[reference.category];
    const mechanic = {compound:'复合动作',isolation:'孤立动作'}[reference.mechanic];
    const force = {push:'推',pull:'拉',static:'静态'}[reference.force];
    return <section className="exercise-reference">
      <div className="card-head"><h3>动作资料</h3><small>公开参考数据</small></div>
      <div className="inline">{[category,level,mechanic,force].filter(Boolean).map(label=><span className="tag gray" key={label}>{label}</span>)}</div>
      <p className="hint">原名：{reference.english}</p>
      <p className="hint">原始主练：{reference.primarySource.join('、') || '—'}；辅助：{reference.secondarySource.join('、') || '—'}</p>
      {(reference.unmappedPrimary.length > 0 || reference.unmappedSecondary.length > 0) && <p className="hint">原始数据未细分：{[...reference.unmappedPrimary,...reference.unmappedSecondary].join('、')}。图中不推断未注明的具体肌肉。</p>}
      {reference.instructions.length > 0 && <details><summary>动作要点（英文原文）</summary><ol>{reference.instructions.map((step,i)=><li key={i}>{step}</li>)}</ol></details>}
      <small className="hint">来源：Free Exercise DB v1.1.0 · Unlicense（仅动作数据）</small>
    </section>;
  }}</Load>;
}

export function Library() {
  const { user, open, go, done, recordLink } = useApp();
  const [adding, setAdding] = useState(false);
  const canAdmin = user.role === 'admin' && !user.readOnly;
  const [catalogScope,setCatalogScope] = useState('public');
  const adminMode = canAdmin && catalogScope === 'public';
  const [trained,setTrained] = useState(false);
  const canAdd = !user.readOnly && (adminMode || catalogScope === 'personal');
  const state = useData((adminMode ? '/api/admin/exercises?' : '/exercises?') +
    new URLSearchParams(adminMode ? {trained} : {scope:catalogScope,trained}));
  const [focusName, setFocusName] = useState('');
  const [current, setCurrent] = useState(null);
  const [editingMuscles, setEditingMuscles] = useState(false);
  const [adminAction,setAdminAction] = useState(null);
  const [teresPlan,setTeresPlan] = useState(null);
  const teresPreview = useAction();
  function previewTeres(){
    teresPreview.run(async()=>setTeresPlan(await request('/personal-teres-backfill',{method:'POST',data:{preview:true}})));
  }
  async function applyTeres(){
    const result=await request('/personal-teres-backfill',{method:'POST',data:{confirmed:true,planToken:teresPlan.planToken}});
    setTeresPlan(null); state.retry(); done(`已补充 ${result.updated} 个个人动作，历史训练肌群统计同步更新`);
  }
  const exercises = state.data?.exercises || [];
  const linked = useData(recordLink?.kind==='exercise' ? '/record-catalog-link?' + new URLSearchParams(recordLink) : null);
  const linkHandled=useRef(false);
  const [linkError,setLinkError]=useState('');
  useEffect(()=>{
    const target=linked.data;
    if (!target || linkHandled.current) return;
    if(catalogScope!==target.scope){setCatalogScope(target.scope);setTrained(false);return;}
    if(!state.data || trained)return;
    const item=state.data.exercises.find(ex=>target.scope==='personal'?ex.id===target.targetId:
      (adminMode?ex.id:ex.public_exercise_id)===target.targetId);
    linkHandled.current=true;
    if(item){setCurrent(item);setFocusName(item.name);}
    else setLinkError('原训练动作已不在可用动作库中，历史记录仍保留。');
  },[linked.data,catalogScope,state.data,trained,adminMode]);
  return <>
    <Heading title="动作库" description={adminMode?'按肌群和器械查找动作。管理员可维护全用户共享的公共动作和配图。':'按肌群和器械查找动作，查看示范及训练数据。'}>
      <Segments label="动作库范围" options={{public:'公共动作库',personal:'我的动作库'}} selected={catalogScope}
        onChange={scope=>{setAdding(false);setTeresPlan(null);setCurrent(null);setAdminAction(null);setEditingMuscles(false);setFocusName('');setCatalogScope(scope);}}/>
      <label className="inline"><input type="checkbox" checked={trained}
        onChange={event=>{setTrained(event.target.checked);setFocusName('');}}/>仅看练过的</label>
    </Heading>
    {catalogScope==='personal' && !user.readOnly && <>
      <Button kind="secondary" busy={teresPreview.pending} onClick={previewTeres}>补充大小圆肌</Button>
      <Message error={teresPreview.error}/>
      {teresPlan && <FormModal title="补充个人动作圆肌" submit={`确认补充 ${teresPlan.items.length} 项`} onSave={applyTeres} disabled={!teresPlan.items.length} onClose={()=>setTeresPlan(null)}>
        <p>仅为明确匹配的本人动作补充主辅肌群。原有标注和历史训练数据不变，历史肌群统计将按新标注重算。</p>
        {teresPlan.items.length ? <ul>{teresPlan.items.map(item=><li key={item.id}><strong>{item.name}</strong><br/>主练：{item.primary.map(id=>MUSCLE_LABELS[id]||id).join('、') || '—'}<br/>辅助：{item.secondary.map(id=>MUSCLE_LABELS[id]||id).join('、') || '—'}</li>)}</ul> : <p className="hint">没有可安全补充的动作，无需修改。</p>}
      </FormModal>}
    </>}
    <Message error={linked.error || linkError}/>{recordLink?.kind==='exercise'&&!linked.data&&!linked.error&&<Message>正在查找原训练动作…</Message>}
    {adding && canAdd && <CatalogForm library="exercise" adminMode={adminMode} onClose={() => setAdding(false)}
      onSaved={name=>{setTrained(false);setFocusName(name);}}/>}
    <Load state={state}>{() => <ExerciseLibraryLayout exercises={exercises} onSelect={setCurrent}
      onAdd={() => setAdding(true)} readOnly={!canAdd} focusName={focusName}/>}</Load>
    {current && editingMuscles && !user.readOnly && <MuscleEditForm exercise={current} onClose={() => setEditingMuscles(false)}
      onSaved={exercise => { setCurrent(exercise); setEditingMuscles(false); }}/>}
    {current && adminMode && adminAction === 'edit' && <AdminExerciseForm exercise={current}
      onClose={()=>setAdminAction(null)} onSaved={item=>{setCurrent(item);setFocusName(item.name);}}/>}
    {current && adminMode && adminAction === 'fill-muscles' && <FillExerciseMuscles exercise={current} onClose={()=>setAdminAction(null)} onSaved={setCurrent}/>}
    {current && adminMode && adminAction === 'archive' && <ArchiveExerciseForm exercise={current}
      onClose={()=>setAdminAction(null)} onArchived={()=>{setCurrent(null);setAdminAction(null);}}/>}
    {current && catalogScope === 'personal' && adminAction === 'personalEdit' && <PersonalCatalogEditForm library="exercise" item={current} onClose={()=>setAdminAction(null)} onSaved={()=>{setCurrent(null);setAdminAction(null);state.retry();}}/>}
    {current && canAdmin && catalogScope === 'personal' && adminAction === 'personalPublish' && <PersonalExercisePublishForm item={current}
      onClose={()=>setAdminAction(null)} onPublished={result=>{setCurrent(null);setAdminAction(null);setTrained(false);setCatalogScope('public');setFocusName(result.name);}}/>}
    {current && catalogScope === 'personal' && adminAction === 'personalArchive' && <PersonalCatalogArchiveForm library="exercise" item={current} onClose={()=>setAdminAction(null)} onArchived={()=>{setCurrent(null);setAdminAction(null);state.retry();}}/>}
    {current && (adminMode || catalogScope==='personal') && !user.readOnly && adminAction === 'image' && <ExerciseImageGeneration scope={catalogScope} exercise={current}
      onClose={()=>setAdminAction(null)} onPublished={()=>{setFocusName(current.name);setAdminAction(null);setCurrent(null);}}/>}
    {current && (adminMode || catalogScope==='personal') && !user.readOnly && adminAction === 'upload' && <PublicExerciseImageUpload scope={catalogScope} exercise={current}
      onClose={()=>setAdminAction(null)} onPublished={()=>{setFocusName(current.name);setAdminAction(null);setCurrent(null);}}/>}
    {current && !editingMuscles && !adminAction && <Modal title={current.name} onClose={() => setCurrent(null)}>
      <ExerciseHistoryTabs key={current.name} exercise={current} onNavigate={date => { setCurrent(null); go('training', date); }}>
      <div className="exercise-detail">
        <Thumb src={current.image} alt={current.name + '动作示范'} icon={Dumbbell}/>
        <div className="inline"><span className="tag">{current.muscle || '其他'}</span><span className="tag">{current.equipment || '未分类'}</span><span className="tag gray">MET {current.met == null ? "待补" : fmt(current.met)}</span></div>
        {current.alias && <p className="hint">别名 · {current.alias}</p>}
        <ExerciseMuscleMap exercise={current}/>
        <ExerciseReference exercise={current}/>
        <p className="hint">MET 为代谢当量；缺失时采用系统默认估算，非该动作的实测值。</p>
      </div>
      {adminMode && current.locked && <p className="hint">已有用户训练数据关联（{current.historySets || 0} 组）；动作名称和属性已锁定，不可归档，但仍可替换公共配图。</p>}
      {!user.readOnly && <footer className="exercise-detail-footer">
        {adminMode ? <><Button icon={Pencil} kind="secondary" disabled={current.locked} onClick={()=>setAdminAction('edit')}>编辑动作</Button>
          {current.canFillMuscles && <Button kind="secondary" onClick={()=>setAdminAction("fill-muscles")}>补充肌群</Button>}
          <Button icon={ImagePlus} kind="secondary" onClick={()=>setAdminAction('image')}>AI 生图</Button>
          <Button kind="secondary" onClick={()=>setAdminAction('upload')}>上传图片/动图</Button>
          <Button icon={Archive} kind="ghost" disabled={current.locked} onClick={()=>setAdminAction('archive')}>归档动作</Button></> :
          catalogScope==='personal' && !current.public_exercise_id && <><Button icon={Pencil} kind="secondary" onClick={()=>setAdminAction('personalEdit')}>编辑动作</Button><Button icon={ImagePlus} kind="secondary" onClick={()=>setAdminAction('image')}>AI 生图</Button><Button kind="secondary" onClick={()=>setAdminAction('upload')}>上传图片/动图</Button>{canAdmin&&<Button kind="secondary" onClick={()=>setAdminAction('personalPublish')}>转入公共动作库</Button>}<Button icon={Archive} kind="ghost" onClick={()=>setAdminAction('personalArchive')}>删除动作</Button></>}
        <Button className="exercise-detail-primary" icon={Plus} onClick={() => { open('training', { exercise: current }); setCurrent(null); }}>用此动作记录训练</Button></footer>}
      </ExerciseHistoryTabs>
    </Modal>}
  </>;
}

export function FoodLibrary() {
  const { user, open, recordLink } = useApp();
  const [generating,setGenerating] = useState(false);
  const [foodAction,setFoodAction] = useState(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [scope,setScope] = useState('public');
  const [page, setPage] = useState(1);
  const [current, setCurrent] = useState(null);
  const state = useData('/food-library?' + new URLSearchParams({ q: query.trim(), page, scope }));
  const linked = useData(recordLink?.kind==='food' ? '/record-catalog-link?' + new URLSearchParams(recordLink) : null);
  const linkHandled=useRef(false);
  useEffect(()=>{
    if(!linked.data || linkHandled.current)return;
    linkHandled.current=true;
    setScope(linked.data.scope);setPage(1);setQuery(linked.data.item.name);setCurrent(linked.data.item);
  },[linked.data]);
  const nutrients = [
    ['热量', 'kcal', 'kcal'], ['蛋白质', 'protein', 'g'], ['碳水化合物', 'carbs', 'g'], ['脂肪', 'fat', 'g']
  ];
  function search(value) { setQuery(value); setPage(1); }
  function turn(next) { setPage(next); window.scrollTo(0, 0); }

  return <>
    <Heading title="食物库" description="按名称或别名查找食物，查看每 100 克的营养参考值。">
      <Segments label="食物库范围" options={{public:'公共食物库',personal:'我的食物库'}} selected={scope}
        onChange={next=>{setScope(next);setPage(1);setCurrent(null);setGenerating(false);setFoodAction(null);setAdding(false);setQuery('');}}/>
      {!user.readOnly && scope==='personal' && <Button icon={Plus} onClick={() => setAdding(true)}>新增食物</Button>}
      <div className="input-box exercise-search"><Search size={18}/><input type="search" placeholder="搜索米饭、鸡蛋等" aria-label="搜索食物" maxLength={120} value={query} onChange={e => search(e.target.value)}/></div>
    </Heading>
    <Message error={linked.error}/>{recordLink?.kind==='food'&&!linked.data&&!linked.error&&<Message>正在查找原饮食条目…</Message>}
    {adding && scope==='personal' && !user.readOnly && <CatalogForm library="food" onClose={() => setAdding(false)}
      onSaved={name => search(name)}/>}
    <Load state={state}>{({ foods, total, page: currentPage, pages }) => <>
      <p className="hint library-hint" aria-live="polite">共 {total} 项食物 · 每份或每100克</p>
      {foods.length ? <div className="library-grid">{foods.map(food =>
        <button type="button" key={food.catalogKey} className="card library-item" onClick={() => setCurrent(food)}>
          <Thumb src={food.image} icon={Utensils}/><div><b>{food.name}</b><small>{food.hasNutrition ? fmt(food.kcal) + ' kcal · ' + basisLabel(food) : '营养待补'}</small></div><ChevronRight size={16}/>
        </button>
      )}</div> : <Empty icon={Search} title="没有匹配的食物" note="试试其他关键词。"
        action={query ? <Button kind="secondary" onClick={() => search('')}>清空筛选</Button> : undefined}/>}
      {pages > 1 && <nav className="inline library-hint" aria-label="食物库分页">
        <Button kind="secondary" onClick={() => turn(currentPage - 1)} disabled={currentPage === 1}>上一页</Button>
        <span className="hint">第 {currentPage} / {pages} 页</span>
        <Button kind="secondary" onClick={() => turn(currentPage + 1)} disabled={currentPage === pages}>下一页</Button>
      </nav>}
    </>}</Load>
    {current && generating && !user.readOnly && (scope==='personal' || user.role==='admin' && current.publicFood) && <FoodImageGeneration food={current} scope={scope}
      onClose={()=>setGenerating(false)} onPublished={()=>{setGenerating(false);setCurrent(null);state.retry();}}/>}
    {current && scope==='personal' && !user.readOnly && foodAction==='edit' && <PersonalCatalogEditForm library="food" item={current} onClose={()=>setFoodAction(null)} onSaved={()=>{setFoodAction(null);setCurrent(null);state.retry();}}/>}
    {current && scope==='personal' && !user.readOnly && user.role==='admin' && foodAction==='publish' && <PersonalCatalogPublishForm library="food" item={current} onClose={()=>setFoodAction(null)} onPublished={()=>{setFoodAction(null);setCurrent(null);setScope('public');setPage(1);setQuery(current.name);state.retry();}}/>}
    {current && scope==='personal' && !user.readOnly && foodAction==='archive' && <PersonalCatalogArchiveForm library="food" item={current} onClose={()=>setFoodAction(null)} onArchived={()=>{setFoodAction(null);setCurrent(null);state.retry();}}/>}
    {current && scope==='personal' && !user.readOnly && foodAction==='upload' && <PublicExerciseImageUpload library="food" scope="personal" exercise={current} onClose={()=>setFoodAction(null)} onPublished={()=>{setFoodAction(null);setCurrent(null);state.retry();}}/>}
    {current && !generating && !foodAction && <Modal title={current.name} onClose={() => setCurrent(null)}>
      <div className="exercise-detail">
        <Thumb src={current.image} alt={current.name + '示意图'} icon={Utensils}/>
        <p className="hint">{current.hasNutrition ? '营养参考值 · ' + basisLabel(current) : '营养待补 · 未找到同款或同做法的数据'}</p>
        <dl className="info-rows">{nutrients.map(([name, key, unit]) =>
          <div key={key}><dt>{name}</dt><dd>{current[key] == null ? '—' : fmt(current[key]) + ' ' + unit}</dd></div>
        )}</dl>
        {current.serving_grams > 0 && <p className="hint">参考份量：每份 {fmt(current.serving_grams)} g</p>}
        {current.nutritionSource && <p className="hint">来源：{current.nutritionUrl ? <a href={current.nutritionUrl} target="_blank" rel="noreferrer">{current.nutritionSource}</a> : current.nutritionSource}</p>}
      </div>
      {!user.readOnly && <footer className="exercise-admin-footer">{(scope==='personal' || user.role==='admin' && current.publicFood) && <Button kind="secondary" icon={ImagePlus} onClick={()=>setGenerating(true)}>AI 生图</Button>}{scope==='personal' && <><Button kind="secondary" icon={Pencil} onClick={()=>setFoodAction('edit')}>编辑食物</Button><Button kind="secondary" onClick={()=>setFoodAction('upload')}>上传图片/动图</Button>{user.role==='admin'&&<Button kind="secondary" onClick={()=>setFoodAction('publish')}>转入公共食物库</Button>}<Button kind="ghost" icon={Archive} onClick={()=>setFoodAction('archive')}>删除食物</Button></>}<Button icon={Plus} onClick={() => open('meal', { food: current })}>{current.hasNutrition ? '用此食物记录饮食' : '手动填写营养并记录'}</Button></footer>}
    </Modal>}
  </>;
}
