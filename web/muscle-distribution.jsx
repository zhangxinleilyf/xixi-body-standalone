import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { today, shift, useData } from './api';
import { IconButton, Load, Segments } from './ui';
import { anatomyViewBox, anatomyMirror, frontOutline, backOutline, frontMuscles, backMuscles, frontDetails, backDetails } from './muscle-anatomy';
import './muscle-distribution.css';

export const MUSCLE_LABELS = {
  chest: '胸大肌', lats: '背阔肌', upper_back: '菱形肌／中下斜方肌',
  traps: '上斜方肌', teres_major: '大圆肌', teres_minor: '小圆肌', lower_back: '竖脊肌',
  front_delts: '三角肌前束', side_delts: '三角肌中束', rear_delts: '三角肌后束',
  biceps: '肱二头肌／肱肌', triceps: '肱三头肌', forearms: '前臂',
  abs: '腹直肌', obliques: '腹斜肌', glutes: '臀肌',
  quads: '股四头肌', hamstrings: '腘绳肌', adductors: '大腿内收肌', calves: '小腿',
  hip_flexors: '髋屈肌'
};
const groupLabels = { chest: '胸部', back: '背部', legs: '臀腿', shoulders: '肩部', arms: '手臂', core: '核心', calves: '小腿' };

export function MuscleTags({ exercise }) {
  if (exercise?.muscle_status === 'unmapped' || !exercise?.primary_muscles) return <p className="hint">具体肌群待标注</p>;
  return <div className="muscle-tags">
    {[['主要训练',exercise.primary_muscles],['辅助参与',exercise.secondary_muscles]].map(([label,ids]) => <div key={label}>
      <small>{label}</small>
      <div>{ids?.length ? ids.map(id => <span className="tag" key={id}>{MUSCLE_LABELS[id] || id}</span>) : <span className="hint">无指定</span>}</div>
    </div>)}
  </div>;
}
const periods = { week: '周', month: '月', quarter: '季', year: '年', custom: '自定义' };
const iso = d => d.toISOString().slice(0,10);
export function periodRange(mode, offset, now) {
  const [y, m] = now.split('-').map(Number);
  if (mode === 'week') {
    const day = new Date(now + 'T00:00:00Z').getUTCDay();
    const start = shift(now, -((day + 6) % 7) + offset * 7);
    return [start, shift(start, 6) < now ? shift(start, 6) : now];
  }
  const step = mode === 'year' ? 12 : mode === 'quarter' ? 3 : 1;
  const startMonth = mode === 'year' ? 0 : mode === 'quarter' ? Math.floor((m - 1) / 3) * 3 : m - 1;
  const start = iso(new Date(Date.UTC(y, startMonth + offset * step, 1)));
  const end = iso(new Date(Date.UTC(y, startMonth + (offset + 1) * step, 0)));
  return [start, end < now ? end : now];
}

const level = (n,max) => n > 0 ? Math.max(1,Math.ceil(5 * n / Math.max(1,max))) : 0;
function BodyMap({ back, counts = {}, maximum = 1, roles, onSelect, selected }) {
  const shapes = back ? backMuscles : frontMuscles;
  const outline = back ? backOutline : frontOutline;
  const details = back ? backDetails : frontDetails;
  const label = back ? '背面' : '正面';
  function roleLabel(id) {
    return roles[id] === 'primary' ? '主要训练' : roles[id] === 'secondary' ? '辅助参与' : '未标为训练部位';
  }
  function areaLabel(id) {
    return MUSCLE_LABELS[id] + (roles ? ' · ' + roleLabel(id) : ' ' + (counts[id] || 0) + '组');
  }
  return <figure className="muscle-figure">
    <figcaption>{label}</figcaption>
    <svg viewBox={anatomyViewBox} aria-label={label + (roles ? '动作训练部位' : '肌群训练分布')} role="group">
      <g className="muscle-body-base" aria-hidden="true"><path d={outline + " Z"}/><path d={outline + " Z"} transform={anatomyMirror}/></g>
      {Object.entries(shapes).map(([id, paths]) => <g key={id} className={`muscle-area ${roles ? 'muscle-role-' + (roles[id] || 'neutral') : 'muscle-level-' + level(counts[id] || 0, maximum)}${selected === id ? ' muscle-selected' : ''}`}
        role="button" tabIndex={0} aria-label={areaLabel(id)}
        onClick={() => onSelect(id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(id); } }}>
        <title>{areaLabel(id)}</title>
        {paths.map((d,i) => <path key={i} d={d}/>)}{paths.map((d,i) => <path key={'r'+i} d={d} transform={anatomyMirror}/>)}
      </g>)}
      <g className="muscle-body-detail" aria-hidden="true"><path className="muscle-outline" d={outline}/><path className="muscle-outline" d={outline} transform={anatomyMirror}/>{details.map((d,i) => <path key={i} d={d}/>)}{details.map((d,i) => <path key={"mirror"+i} d={d} transform={anatomyMirror}/>)}</g>
    </svg>
  </figure>;
}

export function ExerciseMuscleMap({ exercise }) {
  const [selected, setSelected] = useState(null);
  const mapped = exercise.muscle_status !== 'unmapped' && Array.isArray(exercise.primary_muscles);
  const primary = mapped ? exercise.primary_muscles : [];
  const secondary = mapped ? (exercise.secondary_muscles || []) : [];
  const roles = Object.fromEntries([...secondary.map(id => [id, 'secondary']), ...primary.map(id => [id, 'primary'])]);
  const selectedRole = selected ? roles[selected] : null;
  return <section className="exercise-muscle-map" aria-label="动作训练部位">
    <div className="card-head"><h3>训练部位</h3><small>主要／辅助</small></div>
    <div className="muscle-figures">
      <BodyMap roles={roles} selected={selected} onSelect={setSelected}/>
      <BodyMap back roles={roles} selected={selected} onSelect={setSelected}/>
    </div>
    <div className="exercise-muscle-legend">
      <span><i className="muscle-role-primary"/>主要训练</span>
      <span><i className="muscle-role-secondary"/>辅助参与</span>
      <span><i className="muscle-role-neutral"/>其他部位</span>
    </div>
    <p className="muscle-selected-label" aria-live="polite">{selected ? <><strong>{MUSCLE_LABELS[selected]}</strong> · {selectedRole === 'primary' ? '主要训练' : selectedRole === 'secondary' ? '辅助参与' : mapped ? '未标为训练部位' : '待标注'}</> : '点击图中的肌肉查看名称'}</p>
    {!mapped ? <p className="hint">具体肌群待标注，图中暂不着色。可在动作详情中补充标注。</p> :
      !primary.length && !secondary.length ? <p className="hint">此动作暂无指定力量训练肌群。</p> :
      <div className="exercise-muscle-tags">
        {[['主要训练', primary, 'primary'], ['辅助参与', secondary, 'secondary']].map(([label, ids, role]) =>
          <div key={role}><small>{label}</small><div>{ids.length ? ids.map(id => <button type="button" className={'exercise-muscle-chip muscle-role-' + role}
            aria-pressed={selected === id} key={id} onClick={() => setSelected(id)}>{MUSCLE_LABELS[id] || id}</button>) : <span className="hint">—</span>}</div></div>)}
      </div>}
    <p className="hint">示意图展示典型动作的主辅肌群，不表示实际激活程度；动作变式以你的标注为准。</p>
  </section>;
}

function GroupTiles({ groupCounts, keys, maximum }) {
  return <div className="muscle-group-grid">{keys.map(id => <div className="muscle-group-tile" key={id}>
    <b>{groupLabels[id]}</b><span>{(groupCounts[id] || 0) + ' 组'}</span>
    <span className="muscle-bar"><i style={{width: (groupCounts[id] || 0) / Math.max(1, maximum) * 100 + '%'}}/></span>
  </div>)}</div>;
}
export function DistributionBody({ distribution, mode, selected, setSelected }) {
  const counts = distribution.muscles[mode], groups = distribution.groups[mode];
  const maximum = Math.max(0,...Object.values(counts));
  const maxGroup = Math.max(0,...Object.values(groups));
  return <>
    <div className="muscle-figures">
      <BodyMap counts={counts} maximum={maximum} selected={selected} onSelect={setSelected}/>
      <BodyMap back counts={counts} maximum={maximum} selected={selected} onSelect={setSelected}/>
    </div>
    <div className="muscle-legend"><span className="muscle-level-0"/><small>当前类型 0 组</small><small>少</small>
      {[1,2,3,4,5].map(n => <span key={n} className={'muscle-level-' + n}/>)}<small>多</small></div>
    <div className="muscle-selected-label" aria-live="polite">{selected
      ? <><strong>{MUSCLE_LABELS[selected]}</strong> · 主要训练 {distribution.muscles.primary[selected] || 0} 组 · 辅助参与 {distribution.muscles.secondary[selected] || 0} 组</>
      : '点击肌肉区域查看训练组数'}</div>
    <h3>大肌群</h3>
    <GroupTiles groupCounts={groups} keys={['chest','back','legs']} maximum={maxGroup}/>
    <h3>小肌群</h3>
    <GroupTiles groupCounts={groups} keys={['shoulders','arms','core','calves']} maximum={maxGroup}/>
    <p className="hint muscle-explanation">已标注 {distribution.mappedSets}/{distribution.sets} 组
      {distribution.excludedCardioSets > 0 && ' · 排除有氧 ' + distribution.excludedCardioSets + ' 组'}{distribution.excludedStretchSets > 0 && ' · 排除拉伸 ' + distribution.excludedStretchSets + ' 组'}。
      同一组可涉及多块肌肉；大、小肌群各自组数去重，跨肌群不可相加。灰色仅表示当前主练或辅助类型为 0 组；切换参与类型可查看另一类组数。颜色表示当前时段相对组数，不代表实际肌肉激活程度。</p>
    {distribution.unmappedSets > 0 && <details className="muscle-unknown"><summary>有 {distribution.unmappedSets} 组待标注，未计入图示</summary>
      <ul>{distribution.unmappedExercises.map(ex => <li key={ex.name}>{ex.name} · {ex.sets} 组</li>)}</ul>
      <small>在动作库补充肌群后，历史训练将重新计算。</small>
    </details>}
  </>;
}
export function MuscleDistribution() {
  const now = today();
  const [period,setPeriod] = useState('week');
  const [offset,setOffset] = useState(0);
  const [custom,setCustom] = useState(() => periodRange('week',0,now));
  const [mode,setMode] = useState('primary');
  const [selected,setSelected] = useState(null);
  const [from,to] = period === 'custom' ? custom : periodRange(period,offset,now);
  const valid = !!from && !!to && from <= to && to <= now && Date.parse(to)-Date.parse(from) <= 365*86400000;
  const state = useData(valid ? '/muscle-distribution?' + new URLSearchParams({from,to}) : null);
  const current = period === 'custom' ? '自定义时段' : offset === 0 ? '本' + periods[period] : offset === -1 ? '上' + periods[period] : periods[period] + '趋势';
  return <section className="card muscle-distribution">
    <div className="card-head"><h2>肌群训练分布</h2><small>正式组，不含热身</small></div>
    <Segments label="肌群统计周期" options={periods} selected={period} onChange={p => {setPeriod(p);setOffset(0);}}/>
    {period === 'custom' ? <div className="muscle-date-inputs">
      <label>开始<input type="date" aria-label="开始日期" value={from} max={now} onChange={e=>setCustom([e.target.value,to])}/></label>
      <label>结束<input type="date" aria-label="结束日期" value={to} max={now} onChange={e=>setCustom([from,e.target.value])}/></label>
    </div> : <div className="muscle-period">
      <IconButton label="上一时段" icon={ChevronLeft} onClick={()=>setOffset(o=>o-1)}/>
      <div><strong>{current}</strong><small>{from} — {to}</small></div>
      <IconButton label="下一时段" icon={ChevronRight} disabled={offset===0} onClick={()=>setOffset(o=>Math.min(0,o+1))}/>
    </div>}
    <Segments label="肌群参与类型" options={{primary:'主要训练',secondary:'辅助参与'}} selected={mode} onChange={m=>{setMode(m);setSelected(null);}}/>
    {valid ? <Load state={state}>{({distribution}) => <DistributionBody distribution={distribution} mode={mode} selected={selected} setSelected={setSelected}/>}</Load>
      : <p className="hint">请选择不超过一年的有效日期范围。</p>}
  </section>;
}
