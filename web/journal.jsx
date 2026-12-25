import {
  CupSoda, Dumbbell, Flame, GlassWater, MoonStar, PencilLine, Plus, Gauge, Settings2, Sun, Sunrise,
  Target, Trash2, Trophy, Utensils, CalendarDays, ChevronLeft, ChevronRight, ChevronDown, Copy
} from 'lucide-react';
import { useApp, useData, today, shortDate, shift, weekday, pct, fmt, mealNames, unitNames, request } from './api';
import { Button, Heading, IconButton, Load, LinkButton, Empty, Thumb } from './ui';
import { cardioSegments } from './cardio-log';

function DateBar() {
  const { page, date, go, open, user } = useApp();
  return <>
    <div className="date-picker">
      <IconButton icon={ChevronLeft} label="前一天" onClick={() => go(page, shift(date, -1))}/>
      <label>
        <CalendarDays size={17}/>
        <span>{date.slice(0, 4)}年{shortDate(date)}<span className="weekday"> {weekday(date)}</span></span>
        <input type="date" aria-label="选择记录日期" min="1000-01-01" max="9999-12-31" value={date}
          onChange={e => { if (e.target.value && e.target.validity.valid) go(page, e.target.value); }}/>
      </label>
      <IconButton icon={ChevronRight} label="后一天" onClick={() => go(page, shift(date, 1))}/>
    </div>
    {date !== today() && <Button kind="secondary" onClick={() => go(page, today())}>今天</Button>}
    {!user.readOnly && <Button className="header-add" icon={Plus} onClick={() => open(page === 'training' ? 'training' : 'quick')}>
      {page === 'training' ? '记录训练' : '添加记录'}
    </Button>}
  </>;
}

const nutrients = [
  ['carbs', '碳水化合物', 'var(--carbs)'],
  ['protein', '蛋白质', 'var(--protein)'],
  ['fat', '脂肪', 'var(--fat)']
];
const mealIcons = { breakfast: Sunrise, lunch: Sun, dinner: MoonStar, snack: CupSoda };

function EnergyRing({ day }) {
  const { totals, target } = day;
  const progress = pct(totals.kcal, target.kcal);
  return <div className="ring">
    <svg viewBox="0 0 190 190" aria-hidden="true">
      <circle cx="95" cy="95" r="84" fill="none" stroke="var(--gauge)" strokeWidth="12"/>
      {progress > 0 && <circle cx="95" cy="95" r="84" fill="none" stroke={day.remaining < 0 ? 'var(--danger)' : 'var(--accent)'}
        pathLength="100" strokeDasharray={progress + ' 100'} strokeLinecap="round" strokeWidth="12" transform="rotate(-90 95 95)"/>}
    </svg>
    <div><Flame size={22}/><span>已摄入</span><strong>{fmt(totals.kcal, 0)}</strong><span>kcal</span></div>
  </div>;
}

function Nutrition({ day }) {
  const { go, photo } = useApp();
  const { totals, target, remaining } = day;
  return <section className="nutrition" aria-label="热量及营养目标">
    {photo && <img className="runner" src={photo} alt=""/>}
    <div className="energy-main">
      <EnergyRing day={day}/>
      <div className="energy-info">
        <div className="between">
          <div><h2>{remaining == null ? '尚无热量目标' : remaining >= 0 ? '剩余热量' : '超出目标'}</h2>
            {remaining != null && <strong>{fmt(Math.abs(remaining), 0)} <small>kcal</small></strong>}
          </div>
          <IconButton icon={Settings2} label="查看与设置目标" onClick={() => go('settings')}/>
        </div>
        <div className="energy-label"><Target size={16}/>每日目标 {fmt(target.kcal, 0)} kcal</div>
        <p>{target.kcal == null ? '请完善身体资料或设置目标'
          : target.protected ? '使用自定义目标'
          : target.added ? '已含训练回补 ' + fmt(target.added) + ' kcal'
          : '按基础营养目标计算'}</p>
      </div>
    </div>
    <div className="macro-row">{nutrients.map(([key, label, color]) =>
      <div key={key}>
        <div className="between"><span>{label}</span><span><b>{fmt(totals[key])}</b> / {fmt(target[key])} g</span></div>
        <div className="track"><i style={{ width: pct(totals[key], target[key]) + '%', background: color }}/></div>
      </div>)}</div>
  </section>;
}

function Water({ day }) {
  const { open, user } = useApp();
  const goal = day.target.waterGoalMl ?? 2000;
  const level = pct(day.water, goal);
  return <section className="mini-metric water-card">
    <div>
      <h2 className="icon-title"><GlassWater size={18}/>饮水量</h2>
      <p className="big-number">{fmt(day.water)} <small>/ {fmt(goal)} ml</small></p>
    </div>
    <div className="water-glass" aria-hidden="true">
      <svg width="67" height="75" viewBox="0 0 67 75" fill="none">
        <defs><clipPath id="glass"><path d="M9 10h49l-5 51q-.4 5-6 5H20q-6 0-6.5-5Z"/></clipPath></defs>
        <path d="M6 7h55l-5 54q-.6 8-9 8H20q-8 0-9-8Z" stroke="#78aebe" strokeWidth="2.5" fill="#75c6e218" strokeLinejoin="round"/>
        <g clipPath="url(#glass)">
          <g transform={'translate(0 ' + (70 - level * .62) + ')'}>
            <path d="M2 0Q15 -8 33 0T65 0V78H2Z" fill="#75c6e2"/>
            <path d="M2 4Q22 11 37 3T65 5V78H2Z" fill="#45a5cc"/>
          </g>
        </g>
        <path d="M14 21h9M15 33h6M16 45h9M17 57h6" stroke="#78aebe" strokeWidth="2" strokeLinecap="round"/>
      </svg>
    </div>
    {!user.readOnly && <IconButton icon={Plus} label="记录饮水" onClick={() => open('water', { water: day.water, goal })}/>}
  </section>;
}

function Weight({ body, weighIns }) {
  const { open, user, date } = useApp();
  const [last, prev] = weighIns;
  const delta = prev ? Math.round((last.weight - prev.weight) * 10) / 10 : null;
  return <section className="mini-metric weight-card">
    <div>
      <h2 className="icon-title"><Gauge size={18}/>{last && last.date !== date ? '最近体重' : '体重'}</h2>
      <p className="big-number">{fmt(last?.weight)} <small>kg</small></p>
      <small>{last ? shortDate(last.date) + (prev ? ' · 较上次 ' + (delta > 0 ? '+' : '') + delta + ' kg' : ' · 首次记录') : '暂无称重记录'}</small>
    </div>
    <div className="scale-art" aria-hidden="true">
      <svg width="68" height="68" viewBox="0 0 68 68" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="#ffae721c">
        <rect width="59" height="58" rx="13" x="4.5" y="5"/>
        <path d="M19 19Q34 8 49 19L43 30H25Z" fill="#ffbf8238" strokeLinejoin="round"/>
        <path d="m34 28 4-9M19 42v7m30-7v7"/>
        <path d="M13 39v14m42-14v14" opacity=".4"/>
      </svg>
    </div>
    {!user.readOnly && <IconButton icon={body ? PencilLine : Plus} label="记录身体指标" onClick={() => open('body', { body })}/>}
  </section>;
}

function MealMacros({ values, className, items }) {
  return <small className={className}>
    {[['carbs', '碳水'], ['protein', '蛋白'], ['fat', '脂肪']].map(([key, label]) => {
      const known = Number.isFinite(values[key]) && (!items || items.every(item => Number.isFinite(item[key])));
      return <span key={key}>{label} {known ? fmt(values[key]) + 'g' : '—'}</span>;
    })}
  </small>;
}

function MealNote({ note }) {
  if (!note) return null;
  return <details className="item-note">
    <summary><span>{note}</span><ChevronDown size={13} aria-hidden="true"/></summary>
  </details>;
}

export function Meals({ day }) {
  const { user, open, go, date } = useApp();
  return <section className="card meal-card">
    <div className="card-head"><h2>饮食记录</h2><small>共 {day.count} 条</small></div>
    {Object.entries(mealNames).map(([key, label]) => {
      const meal = day.meals[key];
      const Icon = mealIcons[key];
      return <div className="meal-block" key={key}>
        <div className="meal-head">
          <span className={'meal-symbol ' + key}><Icon size={20}/></span>
          <h3>{label}</h3>
          {meal.items.length ? <small>{meal.items.length} 项</small> : <small>未记录</small>}
          <span className="grow"/>
          {meal.items.length > 0 && <strong>{fmt(meal.kcal)} <small>kcal</small></strong>}
          {!user.readOnly && <IconButton icon={Copy} label={'常吃餐复用 · ' + label} onClick={() => open('reuse-meal', { meal: key, count: meal.items.length })}/>}
          {!user.readOnly && <IconButton icon={Plus} label={'添加' + label} onClick={() => open('meal', { meal: key })}/>}
        </div>
        {meal.items.length > 0 && <MealMacros values={meal} items={meal.items} className="meal-macros"/>}
        {meal.items.map(item => <div className={'meal-item' + (user.readOnly ? '' : ' editable')} key={item.id}>
          <button type="button" className="record-catalog-thumb" aria-label={'查看食物库详情：'+item.food_name}
              title="查看食物库详情" onClick={()=>go('foods',date,{entry:item.id})}><Thumb src={item.image} icon={Utensils}/></button>
          <div className="meal-desc"><b>{item.food_name}</b><small>{item.amount} {unitNames[item.unit] || item.unit}</small></div>
          <span className="item-energy">{fmt(item.kcal)} <small>kcal</small></span>
          {!user.readOnly && <IconButton size={16} icon={PencilLine} label={'编辑' + item.food_name} onClick={() => open('meal', { meal: key, item })}/>}
          <MealMacros values={item} className="item-macros"/>
          <MealNote note={item.note}/>
        </div>)}
      </div>;
    })}
    <div className="meal-footer">
      <span>钠 <b>{fmt(day.totals.sodium_mg)}</b> mg</span><span>糖 <b>{fmt(day.totals.sugar_g)}</b> g</span>
      {day.balance && day.count > 0 && <span>估算热量差 <b>{day.balance.diff > 0 ? '+' : ''}{fmt(day.balance.diff)}</b> kcal{day.balance.estimatedDuration && '（训练时长估算）'}</span>}
      {!day.balance && day.count > 0 && day.expenditure?.status === 'day-open' && <span>全天热量差暂不计算</span>}
    </div>
  </section>;
}

function IntakeBars({ days }) {
  const { go, date } = useApp();
  const max = Math.max(1, ...days.map(d => d.intake));
  return <div className="bar-chart">
    {days.map(d => <button key={d.date} type="button" onClick={() => go('home', d.date)}
      aria-current={date === d.date ? 'date' : undefined}
      title={shortDate(d.date) + (d.logged ? ' · ' + fmt(d.intake) + ' kcal' : ' · 未记录')}
      aria-label={d.date + (d.logged ? ' 摄入 ' + d.intake + ' kcal' : ' 未记录')}>
      <span className="bar-value">{d.logged ? Math.round(d.intake) : '—'}</span>
      <span className="bar-well"><i style={{ height: pct(d.intake, max) + '%' }}/></span>
      <span>{d.date === today() ? '今天' : weekday(d.date)}</span>
    </button>)}
  </div>;
}

function Week({ recent }) {
  const { go, date } = useApp();
  const weekly = useData('/week?date=' + date);
  const w = weekly.data?.week;
  const recorded = recent.filter(d => d.logged);
  const avg = recorded.length ? recorded.reduce((s, d) => s + d.intake, 0) / recorded.length : null;
  return <section className="card weekly">
    <div className="card-head"><h2>近 7 天摄入</h2><LinkButton onClick={() => go('trends')}>数据趋势</LinkButton></div>
    <p className="hint">日均 <b>{fmt(avg, 0)}</b> kcal · 记录 {recorded.length} 天</p>
    <IntakeBars days={recent}/>
    {w && w.days > 0 && <div className="week-details">
      <div className="between"><b>本周日均</b><small>{shortDate(w.from)} 至 {shortDate(date)}</small></div>
      <div className="between"><span>摄入 {fmt(w.intake, 0)} kcal</span><span>{w.prevIntake ? '上周同期 ' + fmt(w.prevIntake, 0) + ' kcal' : '上周同期暂无记录'}</span></div>
      <div className="between">{nutrients.map(([k, label]) => <span key={k}>{label.slice(0, 2)} {fmt(w[k])} g</span>)}</div>
    </div>}
  </section>;
}

function SessionSummary({ day }) {
  const { go, user, open } = useApp();
  return <section className="card session-summary">
    <div className="card-head"><h2>训练记录</h2><LinkButton onClick={() => go('training')}>训练日志</LinkButton></div>
    <div className="row">
      <div className="tile"><Dumbbell size={22}/></div>
      <div className="grow"><b>{day.burn?.sets ? day.burn.sets + ' 条训练记录' : '暂无训练记录'}</b>
        <small>{day.burn?.sets ? '约 ' + day.burn.minutes + ' 分钟' + (day.burn.estimatedDuration ? '（含估算）' : '') + (day.burn.kcal != null ? ' · 净消耗约 ' + day.burn.kcal + ' kcal' : '') : '记录力量或有氧训练'}</small>
      </div>
      {!user.readOnly && <IconButton icon={Plus} label="添加训练" onClick={() => open('training')}/>}
    </div>
  </section>;
}

function MobileLogActions({ day }) {
  const { open, user } = useApp();
  if (user.readOnly) return null;
  return <section className="mobile-log-actions" aria-label="快捷记录">
    <div className="mobile-log-heading"><h2>快捷记录</h2><small>记在当前日期</small></div>
    <div className="mobile-log-grid">
      <button type="button" className="mobile-log-primary" onClick={() => open('meal')}>
        <span><Utensils size={19} aria-hidden="true"/></span><b>记一餐</b>
      </button>
      <button type="button" onClick={() => open('choose-meal-reuse', {
        counts: Object.fromEntries(Object.entries(day.meals).map(([key, meal]) => [key, meal.items.length]))
      })}>
        <span><Copy size={19} aria-hidden="true"/></span><b>常吃餐</b>
      </button>
      <button type="button" onClick={() => open('training')}>
        <span><Dumbbell size={19} aria-hidden="true"/></span><b>记训练</b>
      </button>
    </div>
  </section>;
}

export function Overview() {
  const { date } = useApp();
  const state = useData('/day?date=' + date);
  return <>
    <Heading title={date === today() ? '今日概览' : '每日概览'}><DateBar/></Heading>
    <Load state={state}>{({ day, body, weighIns, recent }) =>
      <div className="journal-grid">
        <MobileLogActions day={day}/>
        <Nutrition day={day}/>
        <div className="metric-stack"><Water day={day}/><Weight body={body} weighIns={weighIns}/></div>
        <Meals day={day}/>
        <aside className="stack"><Week recent={recent}/><SessionSummary day={day}/></aside>
      </div>}
    </Load>
  </>;
}

export function Kpi({ label, value, unit, note }) {
  return <div className="kpi">
    <span>{label}</span><strong>{value} <small>{unit}</small></strong>
    {note && <small>{note}</small>}
  </div>;
}

function RecordSetActions({ex,workout,set,index,cardio=false}) {
  const {open}=useApp();
  const label='第 '+(index+1)+(cardio?' 段':' 组');
  return <div className="record-set-actions">
    <IconButton label={'编辑'+label} size={16} icon={PencilLine} onClick={()=>open('set',{workout,ex,set})}/>
    <IconButton label={'删除'+label} size={16} icon={Trash2} onClick={()=>open('confirm',{
      title:'删除'+(cardio?'这段有氧记录？':'这一组训练记录？'),
      text:'仅删除「'+ex.name+'」'+label+'记录。其他组、动作及本次训练均保留，此操作无法撤销。',
      action:()=>request('/sets/'+set.id,{method:'DELETE',data:{}})
    })}/>
  </div>;
}

function CardioLog({ ex, workout }) {
  const { user, open } = useApp();
  const {segments,minutes,incomplete}=cardioSegments(ex);
  return <div className="cardio-log-segments" aria-label={ex.name+'有氧分段记录'}>
    <div className="cardio-log-mobile-summary"><b>{minutes==null?'时长未记录':fmt(minutes)+' 分钟'+(incomplete?'（部分）':'')}</b>{ex.burn!=null&&<small>估算净消耗 {fmt(ex.burn,0)} kcal</small>}</div>
    {segments.map(({set,values,minutes},i)=><div className="cardio-log-segment" key={set.id}>
      <div className="cardio-log-segment-head">
        <div><small>第 {i+1} 段</small><b>{minutes==null?'时长未记录':fmt(minutes)+' 分钟'}</b></div>
        {set.cardio_net_kcal!=null && <small>净消耗约 {fmt(set.cardio_net_kcal,0)} kcal</small>}
        {!user.readOnly&&<RecordSetActions {...{ex,workout,set,index:i,cardio:true}}/>}
      </div>
      {!!values.length && <div className="cardio-log-values">{values.map(({key,label,value,unit})=>
        <span key={key}><small>{label}</small><b>{typeof value==='number'?fmt(value,key==='distance_km'?3:1):value}{unit?' '+unit:''}</b></span>)}</div>}
      {!values.length&&<small className="hint">暂无专项参数记录</small>}
      {set.note&&<p className="hint cardio-log-note">{set.note}</p>}
    </div>)}
  </div>;
}

function Exercise({ ex, workout }) {
  const { user, open, go, date } = useApp();
  const cardio=ex.muscle==='有氧';
  const timing=cardio?cardioSegments(ex):null;
  return <div className="exercise">
    <div className="exercise-head">
      <button type="button" className="record-catalog-thumb" aria-label={'查看动作库详情：'+ex.name}
        title="查看动作库详情" onClick={()=>go('library',date,{workout:workout.id,exercise:ex.exercise_id})}><Thumb src={ex.image} icon={Dumbbell}/></button>
      <div className="grow">
        <h3>{ex.name} {!cardio && ex.isPr && <span className="tag warm"><Trophy size={13}/>新纪录</span>}</h3>
        <small>{[ex.muscle, ex.equipment, ex.met && 'MET ' + ex.met].filter(Boolean).join(' · ')}</small>
      </div>
      {cardio? <div className="ex-volume cardio-log-volume"><b>{timing.minutes==null?'时长未记录':fmt(timing.minutes)+' 分钟'+(timing.incomplete?'（部分）':'')}</b>
        {ex.burn!=null&&<small>估算净消耗 {fmt(ex.burn,0)} kcal</small>}</div>:
      <div className="ex-volume"><b>{fmt(ex.volume)} kg</b><small>{ex.sets.length} 组{ex.burn ? ' · 约 ' + ex.burn + ' kcal' : ''}</small></div>}
      {!user.readOnly && <div className="exercise-actions">
        <IconButton label={'为' + ex.name + (cardio?'添加有氧段':'加一组')} icon={Plus} onClick={() => open('set', { workout, ex })}/>
        {ex.exercise_id != null && <IconButton label={'删除动作 ' + ex.name} icon={Trash2} onClick={() => open('confirm', {
          title: '删除这个训练动作？', text: '仅移除本次训练中的「' + ex.name + '」及其全部训练记录。其他动作、训练和动作库不受影响。此操作无法撤销。',
          action: () => request('/workouts/' + workout.id + '/exercises/' + ex.exercise_id, { method: 'DELETE', data: {} })
        })}/>}
      </div>}
    </div>
    {cardio?<CardioLog ex={ex} workout={workout}/>:<table className="set-table">
      <thead><tr><th>组</th><th>重量 (kg)</th><th>次数</th><th>RPE</th><th>e1RM</th>{!user.readOnly && <th>操作</th>}</tr></thead>
      <tbody>{ex.sets.map((set, i) => <tr key={set.id}>
        <td>{i + 1}</td><td>{set.bodyweight_kg != null ? fmt(set.bodyweight_kg) + ' + ' : ''}{fmt(set.weight_kg)}</td>
        <td>{set.reps}</td><td>{set.rpe ?? '—'}</td><td>{fmt(set.effective_kg * (1 + Math.min(set.reps, 10) / 30))}</td>
        {!user.readOnly && <td><RecordSetActions {...{ex,workout,set,index:i}}/></td>}
      </tr>)}</tbody>
    </table>}
  </div>;
}

export function Training() {
  const { date, open, go, user, photo } = useApp();
  const state = useData('/workout?date=' + date);
  const stats = useData('/stats?weeks=2&date=' + date);
  const parts = stats.data?.parts?.at(-1)?.parts ?? {};
  return <>
    <Heading title="训练日志"><DateBar/></Heading>
    <Load state={state}>{({ workout: day }) => <div className="stack">
      <div className="card columns-4 kpis training-summary">
        <Kpi label="训练次数" value={day.workouts.length} unit="次"/>
        <Kpi label="力量组数" value={day.workouts.flatMap(w=>w.exercises).filter(e=>e.muscle!=='有氧').reduce((n,e)=>n+e.sets.length,0)} unit="组"/>
        <Kpi label="力量容量" value={fmt(day.workouts.flatMap(w=>w.exercises).filter(e=>e.muscle!=='有氧').reduce((n,e)=>n+e.volume,0))} unit="kg"/>
        <Kpi label="估算消耗" value={fmt(day.burn?.kcal)} unit="kcal"/>
        {photo && <img src={photo} alt=""/>}
      </div>
      {day.workouts.length === 0 && <div className="card"><Empty icon={Dumbbell} title="这一天还没有训练记录"
        note="从动作库选一个动作，或直接输入动作名称。"
        action={<div className="inline"><Button kind="secondary" onClick={() => go('library')}>查看动作库</Button>
          {!user.readOnly && <Button icon={Plus} onClick={() => open('training')}>添加训练</Button>}</div>}/></div>}
      {day.workouts.map(w => <section className="card workout" key={w.id}>
        <div className="card-head">
          <h2><Dumbbell size={20}/>{w.title || '训练'}</h2>
          {!user.readOnly && <div className="row">
            <Button kind="soft" icon={Plus} onClick={() => open('training', { title: w.title })}>添加动作</Button>
            <IconButton icon={Trash2} label="删除本次训练" onClick={() => open('confirm', {
              title: '删除本次训练？', text: '将移除「' + (w.title || '训练') + '」及其全部训练记录。此操作无法撤销。',
              action: () => request('/workouts/' + w.id, { method: 'DELETE', data: {} })
            })}/>
          </div>}
        </div>
        {w.note && <p className="hint">{w.note}</p>}
        {w.exercises.map(ex => <Exercise key={ex.name} ex={ex} workout={w}/>)}
        {!w.exercises.length && <p className="hint">还没有训练记录。</p>}
      </section>)}
      <section className="card">
        <div className="card-head"><h2>本周训练部位</h2><LinkButton onClick={() => go('library')}>动作库</LinkButton></div>
        <div className="inline">{Object.entries(parts).map(([name, count]) => <span key={name} className="tag">{name} · {count} {name==='有氧'?'段':'组'}</span>)}
          {!Object.keys(parts).length && <small>截至所选日期，本周暂无训练。</small>}
        </div>
        <p className="hint training-note">有氧仅展示已记录的专项参数；未录时长或参数不补造。RPE 为主观用力程度，e1RM 仅适用于力量训练。</p>
      </section>
    </div>}</Load>
  </>;
}
