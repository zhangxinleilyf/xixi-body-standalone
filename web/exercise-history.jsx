import { useEffect, useId, useState } from 'react';
import { CalendarDays, ChartNoAxesCombined, ChevronLeft, ChevronRight } from 'lucide-react';
import { fmt, useData } from './api';
import { Button, Empty, IconButton, Load } from './ui';
import './exercise-history.css';

const tabs = [
  ['detail', '动作详情'], ['history', '训练历史'], ['stats', '统计图表']
];
const metrics = [
  ['volumeKg', '容量', 'kg'], ['workingSets', '组数', '组'],
  ['maxWeightKg', '最大重量', 'kg'], ['e1rmKg', '1RM预测', 'kg']
];

export function historyPath(name, view, year, page = 1) {
  return '/exercise-history?' + new URLSearchParams({ name, view, year, page });
}

export function metricAvailable(exercise, metric) {
  if (metric === 'workingSets') return true;
  if (exercise.muscle === '有氧') return false;
  return metric !== 'e1rmKg' || exercise.equipment !== '自重';
}

function MetricValue({ value, unit }) {
  return <>{value == null ? '—' : <>{fmt(value)} <small>{unit}</small></>}</>;
}

function PeriodSelect({ value, years, change }) {
  const options = [...new Set([...years.map(String), ...(value === 'all' ? [] : [value])])].sort((a, b) => Number(b) - Number(a));
  return <label className="ex-history-period"><span>统计范围</span>
    <select value={value} onChange={event => change(event.target.value)} aria-label="动作历史年份">
      <option value="all">全部</option>{options.map(year => <option key={year} value={year}>{year} 年</option>)}
    </select>
  </label>;
}

function HistorySet({ item, cardio, isBodyweight }) {
  return <tr className={item.warmup ? 'ex-history-warmup' : undefined}>
    <td>{item.index}{item.warmup && <small className="ex-history-warmup-label">热身</small>}</td>
    <td>{cardio ? (item.durationMinutes > 0 ? fmt(item.durationMinutes) + ' 分钟' : '—') : <MetricValue value={item.effectiveKg} unit="kg"/>}
      {!cardio && item.bodyweightKg != null && <small className="ex-history-set-note">自重 {fmt(item.bodyweightKg)}kg{item.weightKg ? ' + ' + fmt(item.weightKg) + 'kg负重' : ''}</small>}
      {!cardio && isBodyweight && item.effectiveKg == null && <small className="ex-history-set-note">体重未记录{item.weightKg ? ' · 负重 ' + fmt(item.weightKg) + 'kg' : ''}</small>}
      {item.note && <small className="ex-history-set-note">{item.note}</small>}
    </td>
    <td>{item.reps > 0 || !cardio ? item.reps : '—'}</td>
    <td>{fmt(item.rpe)}</td>
  </tr>;
}

export function HistoryRows({ data, onNavigate }) {
  const { exercise, rows } = data;
  const cardio = exercise.muscle === '有氧', isBodyweight = exercise.equipment === '自重';
  if (!rows.length) return <Empty icon={CalendarDays} title="该时段暂无此动作的训练记录"
    note="记录这个动作后，实际训练组会在这里展示。"/>;
  return <div className="ex-history-list">
    <p className="hint">共 {data.total} 次训练 · 汇总仅计正式组，热身组在明细中单独标记。</p>
    {rows.map(row => <section className="ex-history-session" key={row.workoutId}>
      <div className="ex-history-session-head">
        <div><h3>{row.date}</h3><small>{row.title || '训练记录'}</small></div>
        {!!onNavigate && <Button kind="secondary" onClick={() => onNavigate(row.date)}>查看训练 <ChevronRight size={14}/></Button>}
      </div>
      <div className="ex-history-session-summary">
        <span>正式组 <b>{row.workingSets}</b> 组</span>
        {!cardio && <span>容量 <b><MetricValue value={row.volumeKg} unit="kg"/></b></span>}
      </div>
      <table className="ex-history-table">
        <thead><tr><th scope="col">组</th><th scope="col">{cardio ? '时长 / 备注' : '有效重量'}</th><th scope="col">次数</th><th scope="col">RPE</th></tr></thead>
        <tbody>{row.sets.map((item, index) => <HistorySet key={index} item={item} cardio={cardio} isBodyweight={isBodyweight}/>)}</tbody>
      </table>
    </section>)}
    {isBodyweight && <p className="hint">有效重量含该组实际记录的体重与负重；缺少历史体重的组不计容量和最大重量。</p>}
    {cardio && <p className="hint">有氧不计算负重容量和 1RM；仅显示具体有记录的单组时长，不把混合训练的整场时长归给本动作。</p>}
  </div>;
}

export function metricSeries(points, metric) {
  return points.filter(point => Number.isFinite(point[metric]) && point[metric] >= 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function Plot({ exercise, points, metric }) {
  const series = metricSeries(points, metric);
  const [selected, setSelected] = useState(null);
  if (!series.length) return <Empty icon={ChartNoAxesCombined} title="暂无可绘制的记录"
    note={metric === 'e1rmKg' ? '1RM 仅由 1–10 次的合理负重正式组估算。' : '该指标尚无有效数据。'}/>;
  const [, label, unit] = metrics.find(([key]) => key === metric);
  const current = series.find(point => point.date === selected) || series.at(-1);
  const index = series.indexOf(current);
  const firstDate = Date.parse(series[0].date), lastDate = Date.parse(series.at(-1).date);
  const peak = series.reduce((max, p) => Math.max(max, p[metric]), 0);
  const top = Math.max(1, peak);
  const x = p => lastDate > firstDate ? 18 + 284 * (Date.parse(p.date) - firstDate) / (lastDate - firstDate) : 160;
  const y = p => 126 - p[metric] / top * 109;
  function choose(event) {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const pos = (event.clientX - box.left) / box.width * 320;
    const nearest = series.reduce((best, p) => Math.abs(x(p) - pos) < Math.abs(x(best) - pos) ? p : best);
    setSelected(nearest.date);
  }
  return <section className="ex-history-plot" aria-label={label + '按日变化'}>
    <div className="ex-history-plot-title"><div>
      <small>{label} · {current.date}</small>
      <b><MetricValue value={current[metric]} unit={unit}/></b>
    </div><div className="ex-history-chart-controls">
      <IconButton icon={ChevronLeft} label="上一训练日期" size={17} disabled={index === 0}
        onClick={() => setSelected(series[index - 1].date)}/>
      <IconButton icon={ChevronRight} label="下一训练日期" size={17} disabled={index === series.length - 1}
        onClick={() => setSelected(series[index + 1].date)}/>
    </div></div>
    <div className="ex-history-plot-area">
      <div className="ex-history-scale"><span>{fmt(top)}</span><span>{fmt(top / 2)}</span><span>0</span></div>
      <svg viewBox="0 0 320 144" preserveAspectRatio="none" role="img"
        aria-label={label + '真实训练数据曲线，' + series.length + '个有记录日期'} onPointerDown={choose}>
        {[17, 71.5, 126].map(value => <line key={value} x1="18" x2="302" y1={value} y2={value}
          stroke="var(--line)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke"/>)}
        {series.length > 1 && <polyline points={series.map(p => x(p) + ',' + y(p)).join(' ')}
          stroke="var(--accent)" strokeWidth="2" fill="none" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>}
        {series.length <= 160 && series.map(p => <circle key={p.date} cx={x(p)} cy={y(p)} r="2.4"
          fill="var(--accent)"/>)}
        <line x1={x(current)} x2={x(current)} y1="17" y2="126" stroke="var(--muted)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>
        <circle cx={x(current)} cy={y(current)} r="4.1" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      </svg>
    </div>
    <div className="ex-history-chart-dates">
      <small>{series[0].date}</small>{series.length > 1 && <small>{series.at(-1).date}</small>}
    </div>
    <p className="hint">共 {series.length} 个有效日期，未训练或缺失数据的日期不补零。</p>
  </section>;
}

export function Statistics({ data }) {
  const { exercise, summary, points } = data;
  const [chosen, setChosen] = useState(exercise.muscle === '有氧' ? 'workingSets' : 'volumeKg');
  const metric = metricAvailable(exercise, chosen) ? chosen : 'workingSets';
  return <div className="ex-history-statistics">
    <div className="ex-history-metrics" role="group" aria-label="统计指标">
      {metrics.map(([key, label, unit]) => {
        const available = metricAvailable(exercise, key);
        return <button key={key} type="button" aria-pressed={metric === key} disabled={!available}
          onClick={() => setChosen(key)} title={available ? label + '趋势' : '该动作不适用' + label}>
          <span>{label}</span>
          <b><MetricValue value={available && summary.days > 0 ? summary[key] : null} unit={unit}/></b>
          {!available && <small>不适用</small>}
        </button>;
      })}
    </div>
    {!summary.days ? <Empty icon={ChartNoAxesCombined} title="该时段暂无正式训练组"
      note="有正式训练记录后才会显示图表。"/> :
      <Plot key={metric + data.year} exercise={exercise} points={points} metric={metric}/>}
    <p className="hint ex-history-metric-note">
      {exercise.muscle === '有氧' ? '有氧仅统计实际记录的正式组，不适用容量、最大负重及 1RM。' :
        exercise.equipment === '自重' ? '容量 = 有效重量 × 次数。有效重量包含该组历史体重与外加负重；自重动作不预测 1RM。' :
        '容量 = 有效重量 × 次数；最大重量为完成至少一次的最大有效重量。1RM 仅对 1–10 次力量正式组使用 Epley 公式估算，1 次按实际重量，不代表实际测试成绩。'}
      {summary.missingBodyweightSets > 0 && ' ' + summary.missingBodyweightSets + ' 个自重组缺历史体重，重量和容量未计入。'}
    </p>
  </div>;
}

function TabsContent({ exercise, children, onNavigate }) {
  const tabId = useId();
  const [tab, setTab] = useState('detail');
  const [year, setYear] = useState('all');
  const [page, setPage] = useState(1);
  const [years, setYears] = useState([]);
  const path = tab === 'detail' ? null : historyPath(exercise.name, tab, year, tab === 'history' ? page : 1);
  const state = useData(path);
  useEffect(() => {
    if (state.data?.years) setYears(state.data.years);
  }, [state.data]);
  function changeYear(next) { setYear(next); setPage(1); }
  function onTabKey(event, index) {
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next == null) return;
    event.preventDefault();
    setTab(tabs[next][0]);
    event.currentTarget.parentElement.querySelectorAll('[role="tab"]')[next].focus();
  }
  return <div className="exercise-history">
    <div className="ex-history-tabs" role="tablist" aria-label="动作详情选项">
      {tabs.map(([key, label], index) => <button key={key} type="button" role="tab"
        id={tabId + '-' + key} aria-controls={tabId + '-panel'} tabIndex={tab === key ? 0 : -1}
        aria-selected={tab === key} onKeyDown={event => onTabKey(event, index)} onClick={() => setTab(key)}>
        {label}
      </button>)}
    </div>
    <div id={tabId + '-panel'} role="tabpanel" aria-labelledby={tabId + '-' + tab}>
      {tab === 'detail' ? children : <>
        <PeriodSelect value={year} years={years} change={changeYear}/>
        <Load state={state}>{data => tab === 'history' ? <>
          <HistoryRows data={data} onNavigate={onNavigate}/>
          {data.pages > 1 && <nav className="ex-history-pagination" aria-label="动作历史分页">
            <Button kind="secondary" disabled={data.page === 1} onClick={() => setPage(data.page - 1)}>上一页</Button>
            <small>第 {data.page} / {data.pages} 页</small>
            <Button kind="secondary" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>下一页</Button>
          </nav>}
        </> : <Statistics data={data}/>}</Load>
      </>}
    </div>
  </div>;
}

export function ExerciseHistoryTabs(props) {
  return <TabsContent key={props.exercise.name} {...props}/>;
}
