import cardioConfig from '../data/cardio-metrics.json';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Dumbbell, Plus, Search, Trash2, Utensils, X } from 'lucide-react';
import {
  useApp, useData, useRecord, toNumber, mealNames, shortDate, fmt, request
} from './api';
import { Field, NumberField, FormModal, IconButton, Thumb, Segments, Button, Load, Modal } from './ui';
import { searchExercises, EXERCISE_LOOKUP_PAGE } from './exercise-search';
import { MUSCLE_LABELS } from './muscle-distribution';
import { basisLabel, nutrientFactor } from './food-basis';
import { KG_PER_LB, MAX_WEIGHT_KG, weightInput, changeWeightInput, shownWeight } from './workout-weight';

const round = n => Math.round(n * 10) / 10;
const currentMeal = () => {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', timeZone: 'Asia/Shanghai' }).format(new Date()));
  return hour < 10 ? 'breakfast' : hour < 15 ? 'lunch' : hour < 20 ? 'dinner' : 'snack';
};

function RecordDate({ value, onChange }) {
  return <Field label="日期"><input type="date" required value={value} onChange={e => onChange(e.target.value)} min="1000-01-01" max="9999-12-31"/></Field>;
}

function Remove({ label, path, text }) {
  const { open } = useApp();
  return <IconButton className="delete" label={label} icon={Trash2} onClick={() =>
    open('confirm', { title: label + '？', text, action: () => request(path, { method: 'DELETE', data: {} }) })}/>;
}

export function Lookup({ food = false, records, value, onChange, onPick, selected }) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(EXERCISE_LOOKUP_PAGE);
  const matches = useMemo(() => food
    ? (records || []).filter(r => [r.name, r.alias, r.muscle, r.equipment].some(s => String(s ?? '').toLowerCase().includes(value.trim().toLowerCase())))
    : searchExercises(records || [], value, MUSCLE_LABELS), [food, records, value]);
  const items = matches.slice(0, food ? 8 : limit);
  const [index, setIndex] = useState(-1);
  function resetSearch() { setIndex(-1); setLimit(EXERCISE_LOOKUP_PAGE); }
  function showMore() { setLimit(n => Math.min(matches.length, n + EXERCISE_LOOKUP_PAGE)); }
  const label = food ? '食物名称' : '动作名称';
  function pick(item) { onPick(item); setExpanded(false); resetSearch(); }
  function key(e) {
    if (!expanded) return;
    if (e.key === 'Escape') { e.preventDefault(); setExpanded(false); }
    if (!items?.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      if (!food && down && index === items.length - 1 && items.length < matches.length) {
        showMore(); setIndex(index + 1);
        requestAnimationFrame(() => document.getElementById('suggest-' + (index + 1))?.scrollIntoView({ block: 'nearest' }));
        return;
      }
      const next = index < 0 ? (down ? 0 : items.length - 1) : (index + (down ? 1 : -1) + items.length) % items.length;
      setIndex(next);
      requestAnimationFrame(() => document.getElementById('suggest-' + next)?.scrollIntoView({ block: 'nearest' }));
    }
    if (e.key === 'Enter' && index >= 0 && items[index]) { e.preventDefault(); pick(items[index]); }
  }
  return <div className="lookup" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false); }}>
    <Field label={label} hint={selected ? '已从库中选择' : '可自行输入'}>
      <span className="input-box">
        {selected ? <Check size={18}/> : <Search size={18}/>}
        <input type="text" role="combobox" aria-controls="suggestions" aria-autocomplete="list" aria-expanded={expanded}
          aria-activedescendant={expanded && index >= 0 && index < items.length ? 'suggest-' + index : undefined} autoComplete="off" maxLength={120}
          value={value} required placeholder={food ? '搜索米饭、鸡蛋等' : '搜索动作、器械或部位'} onKeyDown={key}
          onFocus={() => setExpanded(true)} onChange={e => { onChange(e.target.value); resetSearch(); setExpanded(true); }}/>
        {value && <IconButton icon={X} size={16} label="清空名称" onClick={e => {
          e.preventDefault(); onChange(''); resetSearch(); setExpanded(true); e.currentTarget.parentElement.querySelector('input').focus();
        }}/>}
      </span>
    </Field>
    {expanded && (items.length > 0 || !food) && <div className="suggestions">
      {!food && <p className="suggestions-count" aria-live="polite">{records == null ? '正在读取动作库…' : matches.length ? '共 ' + matches.length + ' 个匹配动作' + (items.length < matches.length ? ' · 已显示 ' + items.length : '') : '没有匹配的动作，可自行输入'}</p>}
      <div role="listbox" id="suggestions" aria-label={label}>
        {items.map((item, i) => <button key={item.name} role="option" id={'suggest-' + i} aria-selected={i === index} type="button"
          onPointerDown={e => { if (e.pointerType === 'mouse') e.preventDefault(); }} onClick={() => pick(item)}>
          <Thumb src={item.image} icon={food ? Utensils : Dumbbell}/><b>{item.name}</b>
          <small>{food ? fmt(item.kcal) + ' kcal · ' + basisLabel(item) : [item.muscle, item.equipment].filter(Boolean).join(' · ')}</small>
        </button>)}
      </div>
      {!food && items.length < matches.length && <button type="button" className="suggestions-more"
        onPointerDown={e => { if (e.pointerType === 'mouse') e.preventDefault(); }} onClick={showMore}>
        显示更多（{items.length}/{matches.length}）
      </button>}
    </div>}
  </div>;
}

const macroFields = { kcal: '热量', protein: '蛋白质', carbs: '碳水', fat: '脂肪', sodium_mg: '钠', sugar_g: '糖' };
const scaled = (item, ratio) => Object.fromEntries(Object.keys(macroFields).map(k => [k, item?.[k] == null ? '' : round(item[k] * ratio)]));
const macroUnits = { kcal: 'kcal', sodium_mg: 'mg' };
function MealForm() {
  const { modal, date, go, done } = useApp();
  const { item, food: selectedFood } = modal;
  const record = useRecord();
  const [when, setWhen] = useState(date);
  const [name, setName] = useState(item?.food_name || selectedFood?.name || '');
  const [food, setFood] = useState(selectedFood?.hasNutrition === false ? null : selectedFood || null);
  const [amount, setAmount] = useState(item?.amount ?? (selectedFood?.base_unit==='serving'?1:100));
  const [unit, setUnit] = useState(item?.unit || (['serving','ml'].includes(selectedFood?.base_unit)?selectedFood.base_unit:'g'));
  const [values, setValues] = useState(() => scaled(item || selectedFood, 1));
  const foods = useData('/foods?' + new URLSearchParams({ q: name.trim() }));
  function adjust(amount, unit, selected = food) {
    setAmount(amount);
    setUnit(unit);
    if (selected) {
      const factor=nutrientFactor(selected,amount,unit);
      if(factor!==null)setValues(scaled(selected,factor));
    } else if(item?.unit==='serving' && unit==='serving' && item.amount>0) {
      setValues(scaled(item,Number(amount)/item.amount));
    } else if (item?.grams>0) {
      const grams=unit==='serving'?Number(amount)*(item.grams/item.amount):Number(amount);
      setValues(scaled(item,grams/item.grams));
    }
  }
  const manual = !food && !item;
  function switchUnit(value) {
    // 从克数切到份数时，不能把默认的 100 克当成 100 份。
    const gramsPerServing = food?.serving_grams || (item?.grams>0 && item?.amount>0 ? item.grams/item.amount : 0);
    if (value === 'serving') adjust(1, value);
    else if (unit === 'serving' && gramsPerServing>0) adjust(round(Number(amount) * gramsPerServing), value);
    else adjust(amount, value);
  }
  const computed = round(Number(values.protein || 0) * 4 + Number(values.carbs || 0) * 4 + Number(values.fat || 0) * 9);
  async function save(fields) {
    if (!name.trim()) throw new Error('请输入食物名称');
    if (values.kcal === '' && !computed) throw new Error('请填写热量，或填写蛋白质、碳水和脂肪来计算热量');
    const nutrients = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, k === 'kcal' && v === '' ? computed : Number(v || 0)]));
    const entry = { name: name.trim(), amount: Number(amount), unit, ...nutrients };
    if (item) await request('/entries/' + item.id, { method: 'PATCH', data: { ...entry, meal: fields.meal, note: fields.note } });
    else await record('meals', { date: when, meal: fields.meal, note: fields.note, items: [{ ...entry, foodId: food?.id }] });
    done(item ? '饮食记录已更新' : '已添加' + mealNames[fields.meal]);
    go('home', when);
  }
  return <FormModal title={item ? '编辑饮食' : '记录饮食'} onSave={save} wide submit={item ? '保存修改' : '添加食物'}
    secondary={item && <Remove label="删除食物" path={'/entries/' + item.id} text={'将从' + shortDate(date) + '移除「' + item.food_name + '」。'}/>}>
    <div className={item ? '' : 'columns-2'}>
      {!item && <RecordDate value={when} onChange={setWhen}/>}
      <Field label="餐次"><select name="meal" defaultValue={modal.meal || currentMeal()}>
        {Object.entries(mealNames).map(([k, label]) => <option value={k} key={k}>{label}</option>)}
      </select></Field>
    </div>
    {item ? <Field label="食物名称"><input value={name} onChange={e => setName(e.target.value)} maxLength={120} required/></Field>
      : <Lookup food records={foods.data?.foods} value={name} selected={food}
        onChange={v => {
          setName(v);
          if (food) { setFood(null); setUnit('g'); setValues(scaled(null, 1)); }
        }}
        onPick={v => { setFood(v); setName(v.name); adjust(v.base_unit==='serving'?1:unit==='serving'?100:amount||100, ['serving','ml'].includes(v.base_unit)?v.base_unit:'g', v); }}/>}
    <div className="columns-2">
      <NumberField label="份量" min="0.01" max="15000" step="0.01" required value={amount} onChange={e => adjust(e.target.value, unit)}/>
      <Field label="单位"><select value={unit} onChange={e => switchUnit(e.target.value)}>
        {!(food?.base_unit==='serving' && !food.serving_grams) && !(item?.unit==='serving' && !item.grams) && <option value="g">克 (g)</option>}
        {food?.base_unit!=='serving' && !(item?.unit==='serving' && !item.grams) && <option value="ml">毫升 (ml)</option>}
        {(food?.base_unit==='serving'||food?.serving_grams||item?.unit==='serving') && <option value="serving">份{food?.serving_grams>0 ? ` (${food.serving_grams} g)` : item?.grams>0 && item?.unit==='serving' ? ` (${round(item.grams/item.amount)} g)` : '（克重未知）'}</option>}
      </select></Field>
    </div>
    <div className="macro-form">
      <h3>本次营养</h3>
      <p className="hint">{manual ? '按本次实际摄入量填写。只填三大营养素时会自动计算热量。' : '修改份量会重新换算营养值，你也可以直接调整。'}</p>
      <div className="columns-2">{Object.entries(macroFields).map(([k, label]) =>
        <NumberField label={label} unit={macroUnits[k] || 'g'} key={k} max="30000" value={values[k]}
          placeholder={k === 'kcal' && computed ? String(computed) : '0'} onChange={e => setValues({ ...values, [k]: e.target.value })}/>)}</div>
    </div>
    <Field label="备注" hint="选填"><input name="note" maxLength={1000} defaultValue={item?.note || ''} placeholder="例如，少油、半糖"/></Field>
  </FormModal>;
}

const girths = [
  ['waist', '腰围', 20, 350], ['chest', '胸围', 20, 350], ['arm', '臂围', 5, 150],
  ['hip', '臀围', 20, 350], ['thigh', '大腿围', 10, 200]
];

function BodyForm({ body }) {
  const { date, done } = useApp();
  const record = useRecord();
  return <FormModal title={'身体指标 · ' + shortDate(date)} onSave={async fields => {
    const keys = ['weight', 'body_fat', ...girths.map(([key]) => key)];
    const data = Object.fromEntries(keys.map(key => [key, toNumber(fields[key])]));
    if (Object.values(data).every(v => v == null)) throw new Error('请至少填写一项身体指标');
    await record('body', { date, ...data, note: fields.note });
    done('身体指标已保存');
  }} secondary={body && <Remove label="删除身体指标" path={'/body?date=' + date} text="将删除这一天的体重、体脂、全部围度和备注。"/>}>
    <NumberField label="体重" unit="kg" name="weight" min="20" max="500" defaultValue={body?.weight ?? ''} placeholder="请输入体重"/>
    <div className="columns-2">
      <NumberField label="体脂率" name="body_fat" unit="%" max="90" defaultValue={body?.body_fat ?? ''}/>
      {girths.map(([key, label, min, max]) =>
        <NumberField key={key} label={label} name={key} unit="cm" min={min} max={max} defaultValue={body?.[key] ?? ''}/>)}
    </div>
    <Field label="备注" hint="选填"><input name="note" maxLength={1000} defaultValue={body?.note || ''} placeholder="例如，晨起空腹"/></Field>
    <p className="hint">{body ? '每天保留一条记录，未填写的指标会保留原值。' : '每天一条记录，填写任意一项即可。'}</p>
  </FormModal>;
}

function WaterForm({ water, goal = 2000 }) {
  const { date, done } = useApp();
  const [mode, setMode] = useState('add');
  const [amounts, setAmounts] = useState({ add: 250, set: water, goal });
  const record = useRecord();
  const ml = amounts[mode];
  const setMl = value => setAmounts(prev => ({ ...prev, [mode]: value }));
  const editingGoal = mode === 'goal';
  const presets = editingGoal ? [1500, 2000, 2500, 3000] : [150, 250, 350, 500];
  const total = mode === 'add' ? water + Number(ml) : Number(ml);
  const submit = { add: '添加饮水', set: '保存总量', goal: '保存推荐量' };
  const labels = { add: '本次饮水量', set: '当天饮水总量', goal: '每日饮水推荐量' };
  return <FormModal title={'记录饮水 · ' + shortDate(date)} submit={submit[mode]} onSave={async () => {
    if (editingGoal) {
      const { target } = await request('/target', { method: 'PUT', data: { waterGoalMl: Number(ml) } });
      done('每日饮水推荐量已设为 ' + fmt(target.waterGoalMl) + ' ml');
      return;
    }
    const result = await record('water', { date, ml: Number(ml), mode });
    done('当天饮水量 ' + fmt(result.result.water) + ' ml');
  }}>
    <div className="between water-options">
      <Segments options={{ add: '增加', set: '改总量', goal: '推荐量' }} label="饮水记录方式" selected={mode} onChange={setMode}/>
      <small>已记录 {fmt(water)} ml</small>
    </div>
    <div className="presets">{presets.map(v => <button type="button" key={v} aria-pressed={v === Number(ml)} onClick={() => setMl(v)}>{v} ml</button>)}</div>
    <NumberField label={labels[mode]} min={mode === 'set' ? 0 : 1} step={1} max={30000}
      unit="ml" value={ml} required onChange={e => setMl(e.target.value)}/>
    <p className="hint">{editingGoal ? '适用于当前账号的每一天，不会修改已记录的饮水量。' : '保存后合计 ' + fmt(total) + ' ml'}</p>
  </FormModal>;
}

function DayForm({ type }) {
  const { date, close } = useApp();
  const state = useData('/day?date=' + date);
  if (!state.data) return <Modal title="读取记录" onClose={close}><Load state={state}/></Modal>;
  return <Load state={state}>{data => type === 'water' ? <WaterForm water={data.day.water} goal={data.day.target.waterGoalMl}/> : <BodyForm body={data.body}/>}</Load>;
}

function readSet(fields, i) {
  return {
    weight: Number(fields['weight' + i]), reps: Number(fields['reps' + i]), rpe: toNumber(fields['rpe' + i]) ?? null
  };
}

function WeightUnit({ unit, onChange }) {
  return <div className="training-weight-unit">
    <div className="between">
      <span className="field-label">重量单位</span>
      <Segments label="训练重量单位" options={{ kg: 'kg（公斤）', lb: 'lb（磅）' }} selected={unit} onChange={onChange}/>
    </div>
    <p className="hint">切换单位保留实际重量，磅自动换算为 kg 保存，所有统计统一使用 kg。</p>
  </div>;
}

function WeightField({ index, kg, unit }) {
  const [entry, setEntry] = useState(() => weightInput(kg, unit));
  return <>
    <NumberField label="重量" name={'weightInput' + index} unit={unit} min={0}
      max={unit === 'lb' ? MAX_WEIGHT_KG / KG_PER_LB : MAX_WEIGHT_KG} step="any" required
      value={shownWeight(entry, unit)} onChange={e => setEntry(changeWeightInput(e.target.value, unit))}/>
    <input type="hidden" name={'weight' + index} value={entry.kg}/>
  </>;
}

function SetFields({ index, defaults, remove, unit }) {
  return <div className="set-fields">
    <span>{index + 1}</span>
    <WeightField index={index} kg={defaults.weight} unit={unit}/>
    <NumberField label="次数" name={'reps' + index} min={1} max={5000} step={1} required defaultValue={defaults.reps}/>
    <NumberField label="RPE" name={'rpe' + index} min={0} max={10} placeholder="选填" defaultValue={defaults.rpe ?? ''}/>
    {remove && <IconButton label={'移除第 ' + (index + 1) + ' 组'} icon={X} onClick={remove}/>}
  </div>;
}

function cardioGroup(name, muscle) {
  return muscle === '有氧' && Object.keys(cardioConfig.groups).find(group => cardioConfig.groups[group].includes(name));
}
function cardioKeys(group) {
  return [...(cardioConfig.groupFields[group] || []), ...cardioConfig.commonFields];
}
function readCardio(fields, group) {
  return Object.fromEntries(cardioKeys(group).map(key => [key,
    key === 'effort_level' ? (fields['cardio_' + key] || null) : (toNumber(fields['cardio_' + key]) ?? null)]));
}
function CardioFields({group,defaults={}}) {
  return <div className="columns-2">{cardioKeys(group).map(key => {
    if (key === 'effort_level') return <Field key={key} label="运动强度（选填）">
      <select name={'cardio_' + key} defaultValue={defaults[key] || ''}><option value="">未知</option>
      <option value="moderate">中等强度</option><option value="vigorous">高强度</option></select></Field>;
    const [label,unit,min,max,step] = cardioConfig.fields[key];
    return <NumberField key={key} label={label + '（选填）'} name={'cardio_' + key}
      min={min} max={max} step={step} unit={unit} defaultValue={defaults[key] ?? ''}/>;
  })}</div>;
}

export function TrainingForm() {
  const { modal, date, go, done } = useApp();
  const [when, setWhen] = useState(date);
  const [selected, setSelected] = useState(modal.exercise);
  const [name, setName] = useState(modal.exercise?.name || '');
  const [sets, setSets] = useState([{ id: 1, weight: 0, reps: 10 }]);
  const [weightUnit, setWeightUnit] = useState('kg');
  const editor = useRef(null);
  const followNewSet = useRef(false);
  useLayoutEffect(() => {
    if (!followNewSet.current) return;
    followNewSet.current = false;
    // Run after React appends the new row. The bottom of this editor includes
    // both the new row and the add button, so repeated additions need no swiping.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    editor.current?.scrollIntoView({ block: 'end', inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [sets.length]);
  const record = useRecord();
  const exercises = useData('/exercises');
  const matched = selected ?? exercises.data?.exercises.find(ex => ex.name === name.trim());
  const group = cardioGroup(name.trim(), matched?.muscle);
  const walking = matched?.muscle === '有氧';
  async function save(fields) {
    if (!name.trim()) throw new Error('请输入动作名称');
    const title = fields.title.trim() || '日常训练';
    const exercise = selected ?? exercises.data?.exercises.find(ex => ex.name === name.trim());
    await record('workouts', {
      date: when, title,
      exercises: [{
        durationMinutes: toNumber(fields.durationMinutes) ?? null,
        name: name.trim(), muscle: exercise?.muscle || (walking ? '有氧' : fields.muscle) || '', equipment: exercise?.equipment || (walking ? '有氧器械' : fields.equipment) || '',
        ...(walking && group ? { cardioMetrics: readCardio(fields, group) } : {}),
        sets: walking ? [{ weight: 0, reps: 1 }] : sets.map((_, i) => readSet(fields, i))
      }]
    });
    done(walking ? '已记录本次' + name : '已记录 ' + sets.length + ' 组' + name);
    go('training', when);
  }
  return <FormModal title={modal.title ? '添加动作' : '记录训练'} wide submit="保存训练" onSave={save}>
    <div className="columns-2">
      <RecordDate value={when} onChange={setWhen}/>
      <Field label="训练名称"><input name="title" maxLength={120} defaultValue={modal.title || '日常训练'} placeholder="例如，上肢训练"/></Field>
      <NumberField label={walking ? "本段训练时长（选填）" : "本次新增动作总时长（选填）"} name="durationMinutes" min={1} max={600} step="1" unit="分钟"
        hint={walking ? "填写实际时长以估算净消耗及饮食回补；未知留空。" : "留空按每组 3 分钟估算消耗。填写时长不影响饮食回补。"}/>
    </div>
    {exercises.error && <div className="inline"><small role="alert">动作库加载失败：{exercises.error}</small><Button kind="soft" onClick={exercises.retry}>重试</Button></div>}
    <Lookup records={exercises.data?.exercises} value={name} selected={selected} onChange={v => { setName(v); setSelected(null); }}
      onPick={item => { setSelected(item); setName(item.name); }}/>
    {selected ? <p className="hint">{[selected.muscle, selected.equipment].filter(Boolean).join(' · ')} {selected.equipment === '自重' && '仅填写额外负重，无负重填 0。'}</p>
      : <div className="columns-2">
        <Field label="训练部位"><select name="muscle" defaultValue="">
          <option value="">选择部位</option>{['胸','背','腿','肩','臂','核心','全身','有氧'].map(m => <option key={m}>{m}</option>)}
        </select></Field>
        <Field label="器械" hint="选填"><input name="equipment" maxLength={40} placeholder="例如，哑铃、自重"/></Field>
      </div>}
    {walking ? <div className="stack">
      {group&&<CardioFields key={group} group={group}/>}
      <p className="hint">只填真实测量值，未知留空。系统按适用的 ACSM 公式或已发布 MET 估算净热量，档位不等于实际功率；有氧净消耗按设置的回补比例计入当天饮食目标。</p>
    </div> : <div className="stack training-set-editor" ref={editor}>
      <WeightUnit unit={weightUnit} onChange={setWeightUnit}/>
      <div className="workout-sets">
        {sets.map((set, i) => <SetFields key={set.id} index={i} defaults={set} unit={weightUnit}
          remove={sets.length > 1 ? () => setSets(sets.filter(s => s.id !== set.id)) : null}/>)}
      </div>
      <Button kind="soft" icon={Plus} disabled={sets.length >= 100} onClick={e => {
        const values = readSet(Object.fromEntries(new FormData(e.currentTarget.form)), sets.length - 1);
        followNewSet.current = true;
        setSets([...sets, { id: sets.at(-1).id + 1, ...values }]);
      }}>再加一组</Button>
    </div>}
    <p className="hint">同日同名训练会合并。{walking?'有氧按实际分段记录。':'自重动作只填额外负重，RPE 为 0 至 10 的主观用力程度。'}</p>
  </FormModal>;
}

function SetForm() {
  const { modal: { workout, ex, set }, done } = useApp();
  const last = set || ex.sets.at(-1);
  const [weightUnit, setWeightUnit] = useState('kg');
  const group = cardioGroup(ex.name, ex.muscle);
  const walking = ex.muscle === '有氧';
  const oldMetrics = {...(set?.rpe!=null?{rpe:set.rpe}:{}), ...(set?.cardio_metrics || {}), ...(set?.incline_percent != null ? {incline_percent:set.incline_percent} : {}), ...(set?.speed_kmh != null ? {speed_kmh:set.speed_kmh} : {})};
  function walkingFields(fields) {
    const duration = toNumber(fields.durationMinutes) ?? null;
    const values = group?readCardio(fields, group):{};
    if (!set) return {weight:0,reps:1,durationMinutes:duration,...(group?{cardioMetrics:values}:{})};
    const changes=Object.fromEntries(Object.entries(values).filter(([key,value]) => value !== (oldMetrics[key] ?? null)));
    return {...(duration !== (set.duration_minutes || null) ? {durationMinutes:duration} : {}),
      ...(Object.keys(changes).length ? {cardioMetrics:changes} : {})};
  }
  return <FormModal title={ex.name + (walking ? (set ? ' · 编辑有氧段' : ' · 添加有氧段') : (set ? ' · 编辑训练组' : ' · 加一组'))} onSave={async fields => {
    await request(set ? '/sets/' + set.id : '/sets', {
      method: set ? 'PATCH' : 'POST', data: { ...(walking ? walkingFields(fields) : readSet(fields, 0)), workoutId: workout.id, name: ex.name }
    });
    done(walking ? (set?'有氧记录已更新':'已增加有氧段') : (set ? '训练组已更新' : '已增加一组'));
  }} secondary={set && <Remove label={walking?"删除有氧段":"删除训练组"} path={'/sets/' + set.id} text={walking?'将移除本段'+ex.name+'。':'将移除' + ex.name + ' ' + set.weight_kg + ' kg × ' + set.reps + ' 次。'}/>}>
    {walking ? <div className="stack">
      <NumberField label="实际时长（选填）" name="durationMinutes" min={1} max={600} step={1} unit="分钟" defaultValue={set?.duration_minutes || ''}/>
      {group&&<CardioFields group={group} defaults={oldMetrics}/>}
    </div> : <div className="stack single-set">
      <WeightUnit unit={weightUnit} onChange={setWeightUnit}/>
      <SetFields index={0} unit={weightUnit} defaults={{ weight: last?.weight_kg ?? 0, reps: last?.reps ?? 10, rpe: last?.rpe }}/>
    </div>}
    {!set && !walking && <p className="hint">新增一组按 3 分钟估算。</p>}
    <p className="hint">RPE 为 0 至 10 的主观用力程度。{!walking && ex.equipment === '自重' ? '自重动作只填额外负重。' : ''}</p>
  </FormModal>;
}

export function RecordDialog() {
  const { modal } = useApp();
  switch (modal.type) {
    case 'body': return modal.body !== undefined ? <BodyForm body={modal.body}/> : <DayForm type="body"/>;
    case 'water': return modal.water !== undefined ? <WaterForm water={modal.water} goal={modal.goal}/> : <DayForm type="water"/>;
    case 'training': return <TrainingForm/>;
    case 'set': return <SetForm/>;
    case 'meal': return <MealForm/>;
    default: return null;
  }
}
