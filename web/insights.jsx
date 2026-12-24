import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Dumbbell, NotebookPen, Plus, Gauge, Search, Utensils, Pencil, Archive, ImagePlus } from 'lucide-react';
import { fmt, mealNames, pct, request, shortDate, today, useAction, useApp, useData, weekday } from './api';
import { Button, Empty, Field, FormModal, Heading, IconButton, Load, Message, Modal, Segments, Thumb } from './ui';
import { Kpi } from './journal';
import { CatalogForm, MuscleSelect } from './catalog-form';
import { MuscleDistribution, ExerciseMuscleMap } from './muscle-distribution';
import { ExerciseLibraryLayout } from './exercise-library-layout';
import { ExerciseHistoryTabs } from './exercise-history';
import { PersonalCatalogEditForm, PersonalCatalogArchiveForm } from './personal-catalog-edit';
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

function IntakePlot({ days }) {
  const { go } = useApp();
  const [metric, setMetric] = useState('intake');
  const [selected, setSelected] = useState('');
  const peak = Math.max(1, ...days.map(d => Math.abs(d[metric] ?? 0)));
  const entries = days.filter(d => d.logged && d[metric] != null);
  const current = days.find(d => d.date === selected) || entries.at(-1);
  const diff = metric === 'diff';
  return <section className="card">
    <div className="card-head"><h2>近 14 天热量</h2>
      <Segments label="热量类型" options={{ intake: '摄入', diff: '热量差' }} selected={metric} onChange={v => { setMetric(v); setSelected(''); }}/>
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
          aria-pressed={d.date === current.date} onMouseEnter={() => setSelected(d.date)} onFocus={() => setSelected(d.date)}
          onClick={() => go('home', d.date)}>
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

function NoteForm({ range, close }) {
  const { done } = useApp();
  const generate = useAction();
  const save = useAction();
  const [draft, setDraft] = useState('');
  const [source, setSource] = useState('');
  useEffect(() => {
    generate.run(async () => {
      const result = await request('/assessment/draft', { method: 'POST', data: { range } });
      setDraft(result.content);
      setSource(result.generator);
    });
  }, [range]);
  const busy = generate.pending || save.pending;
  return <Modal title={range === 'week' ? '本周复盘草稿' : '本月复盘草稿'} onClose={close} busy={busy}>
    <form onSubmit={e => {
      e.preventDefault();
      if (busy || !draft.trim()) return;
      save.run(async () => {
        await request('/assessment', { method: 'POST', data: { range, content: draft, source } });
        close();
        done('复盘已保存');
      });
    }}>
      <Field label="复盘内容" hint={generate.pending ? '正在整理本期饮食、训练和测量…' :
        source === 'local-ai' ? '本地 AI 推荐下一步；可直接保存' : source === 'local-summary' ?
        '本地数据摘要（未使用模型）；可直接保存' : '可直接保存，也可编辑'}>
        <textarea required name="content" rows={10} maxLength={3000} value={draft} readOnly={busy}
          placeholder={generate.pending ? '正在生成草稿…' : '复盘内容'} onChange={e => setDraft(e.target.value)}/>
      </Field>
      <Message error={generate.error || save.error}/>
      <footer><Button kind="ghost" onClick={close} disabled={busy}>取消</Button>
        <Button type="submit" busy={save.pending} disabled={generate.pending || !draft.trim()}>保存复盘</Button></footer>
    </form>
  </Modal>;
}

export function Review() {
  const { user, photo } = useApp();
  const [range, setRange] = useState('week');
  const [note, setNote] = useState(false);
  const state = useData('/assessment?range=' + range);
  return <>
    <Heading title="周期评估">
      <Segments label="评估周期" options={{ week: '本周', month: '本月' }} selected={range} onChange={setRange}/>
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
              <summary>{r.kind === 'week' ? '周复盘' : '月复盘'} · {r.range_from} 至 {r.range_to}{r.model === 'local-ai' ? ' · 本地 AI' : r.model === 'local-summary' ? ' · 数据摘要' : ''}</summary>
              <p>{r.content}</p>
            </details>) : <Empty icon={ClipboardList} title="还没有复盘" note="保存后可以在这里回顾。"/>}
          </section>
        </div>
      </div>;
    }}</Load>
    {note && <NoteForm range={range} close={() => setNote(false)}/>}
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
  const { user, open, go, done } = useApp();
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
  const exercises = state.data?.exercises || [];
  return <>
    <Heading title="动作库" description={adminMode?'按肌群和器械查找动作。管理员可维护全用户共享的公共动作和配图。':'按肌群和器械查找动作，查看示范及训练数据。'}>
      <Segments label="动作库范围" options={{public:'公共动作库',personal:'我的动作库'}} selected={catalogScope}
        onChange={scope=>{setAdding(false);setCurrent(null);setAdminAction(null);setEditingMuscles(false);setFocusName('');setCatalogScope(scope);}}/>
      <label className="inline"><input type="checkbox" checked={trained}
        onChange={event=>{setTrained(event.target.checked);setFocusName('');}}/>仅看练过的</label>
    </Heading>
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
      {!user.readOnly && <footer className={adminMode || catalogScope==='personal'?'exercise-admin-footer':''}>
        {adminMode ? <><Button icon={Pencil} kind="secondary" disabled={current.locked} onClick={()=>setAdminAction('edit')}>编辑动作</Button>
          {current.canFillMuscles && <Button kind="secondary" onClick={()=>setAdminAction("fill-muscles")}>补充肌群</Button>}
          <Button icon={ImagePlus} kind="secondary" onClick={()=>setAdminAction('image')}>AI 生图</Button>
          <Button kind="secondary" onClick={()=>setAdminAction('upload')}>上传图片/动图</Button>
          <Button icon={Archive} kind="ghost" disabled={current.locked} onClick={()=>setAdminAction('archive')}>归档动作</Button></> :
          catalogScope==='personal' && !current.public_exercise_id && <><Button icon={Pencil} kind="secondary" onClick={()=>setAdminAction('personalEdit')}>编辑动作</Button><Button icon={ImagePlus} kind="secondary" onClick={()=>setAdminAction('image')}>AI 生图</Button><Button kind="secondary" onClick={()=>setAdminAction('upload')}>上传图片/动图</Button><Button icon={Archive} kind="ghost" onClick={()=>setAdminAction('personalArchive')}>删除动作</Button></>}
        <Button icon={Plus} onClick={() => { open('training', { exercise: current }); setCurrent(null); }}>用此动作记录训练</Button></footer>}
      </ExerciseHistoryTabs>
    </Modal>}
  </>;
}

export function FoodLibrary() {
  const { user, open } = useApp();
  const [generating,setGenerating] = useState(false);
  const [foodAction,setFoodAction] = useState(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [scope,setScope] = useState('public');
  const [page, setPage] = useState(1);
  const [current, setCurrent] = useState(null);
  const state = useData('/food-library?' + new URLSearchParams({ q: query.trim(), page, scope }));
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
    {adding && scope==='personal' && !user.readOnly && <CatalogForm library="food" onClose={() => setAdding(false)}
      onSaved={name => search(name)}/>}
    <Load state={state}>{({ foods, total, page: currentPage, pages }) => <>
      <p className="hint library-hint" aria-live="polite">共 {total} 项食物 · 每 100 g</p>
      {foods.length ? <div className="library-grid">{foods.map(food =>
        <button type="button" key={food.catalogKey} className="card library-item" onClick={() => setCurrent(food)}>
          <Thumb src={food.image} icon={Utensils}/><div><b>{food.name}</b><small>{food.hasNutrition ? fmt(food.kcal) + ' kcal' : '营养待补'}</small></div><ChevronRight size={16}/>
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
    {current && scope==='personal' && !user.readOnly && foodAction==='archive' && <PersonalCatalogArchiveForm library="food" item={current} onClose={()=>setFoodAction(null)} onArchived={()=>{setFoodAction(null);setCurrent(null);state.retry();}}/>}
    {current && scope==='personal' && !user.readOnly && foodAction==='upload' && <PublicExerciseImageUpload library="food" scope="personal" exercise={current} onClose={()=>setFoodAction(null)} onPublished={()=>{setFoodAction(null);setCurrent(null);state.retry();}}/>}
    {current && !generating && !foodAction && <Modal title={current.name} onClose={() => setCurrent(null)}>
      <div className="exercise-detail">
        <Thumb src={current.image} alt={current.name + '示意图'} icon={Utensils}/>
        <p className="hint">{current.hasNutrition ? '营养参考值 · 每 100 g' : '营养待补 · 未找到同款或同做法的数据'}</p>
        <dl className="info-rows">{nutrients.map(([name, key, unit]) =>
          <div key={key}><dt>{name}</dt><dd>{current[key] == null ? '—' : fmt(current[key]) + ' ' + unit}</dd></div>
        )}</dl>
        {current.serving_grams > 0 && <p className="hint">参考份量：每份 {fmt(current.serving_grams)} g</p>}
        {current.nutritionSource && <p className="hint">来源：{current.nutritionUrl ? <a href={current.nutritionUrl} target="_blank" rel="noreferrer">{current.nutritionSource}</a> : current.nutritionSource}</p>}
      </div>
      {!user.readOnly && <footer className="exercise-admin-footer">{(scope==='personal' || user.role==='admin' && current.publicFood) && <Button kind="secondary" icon={ImagePlus} onClick={()=>setGenerating(true)}>AI 生图</Button>}{scope==='personal' && <><Button kind="secondary" icon={Pencil} onClick={()=>setFoodAction('edit')}>编辑食物</Button><Button kind="secondary" onClick={()=>setFoodAction('upload')}>上传图片/动图</Button><Button kind="ghost" icon={Archive} onClick={()=>setFoodAction('archive')}>删除食物</Button></>}<Button icon={Plus} onClick={() => open('meal', { food: current })}>{current.hasNutrition ? '用此食物记录饮食' : '手动填写营养并记录'}</Button></footer>}
    </Modal>}
  </>;
}
