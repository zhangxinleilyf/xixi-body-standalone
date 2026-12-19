import { useState } from 'react';
import { BookmarkPlus, Trash2 } from 'lucide-react';
import { useApp, useData, useRecord, mealNames, unitNames, shift, fmt, request } from './api';
import { Button, Field, FormModal, Load, Message } from './ui';

const path = '/api/v1/meal-templates';

function fromDiary(row) {
  const { food_name, amount, unit, grams, carbs, protein, fat, kcal, sodium_mg, sugar_g, note } = row;
  return { name: food_name, amount, unit, grams, carbs, protein, fat, kcal, sodium_mg, sugar_g, note };
}

function ApplyMeal({ templates }) {
  const { date, modal, open, done } = useApp();
  const meal = modal.meal;
  const label = mealNames[meal];
  const matching = templates.filter(template => template.meal === meal);
  const [source, setSource] = useState(matching[0] ? String(matching[0].id) : 'history');
  const [from, setFrom] = useState(shift(date, -1));
  const [skip, setSkip] = useState([]);
  const record = useRecord();
  const template = matching.find(row => String(row.id) === source);
  const historical = source === 'history';
  const prior = useData(historical && from && from < date ? '/day?date=' + encodeURIComponent(from) : null);
  const items = historical ? (prior.data?.day.meals[meal].items ?? []).map(fromDiary) : (template?.items ?? []);
  const picked = items.filter((_, index) => !skip.includes(index));
  const canAdd = picked.length > 0 && picked.length <= 30;

  return <FormModal title={label + ' · 常吃餐复用'} submit={picked.length ? '添加所选（' + picked.length + '）' : '添加所选'}
    disabled={!canAdd}
    onSave={async () => {
      if (!canAdd) return;
      await record('meals', { date, meal, items: picked });
      done('已添加 ' + picked.length + ' 项' + label);
    }}>
    <Field label="复用来源">
      <select value={source} onChange={event => { setSource(event.target.value); setSkip([]); }}>
        <option value="history">从之前的一餐复制</option>
        {matching.map(template => <option value={String(template.id)} key={template.id}>{template.name}</option>)}
      </select>
    </Field>
    {historical && <Field label="来源日期" hint="默认前一天">
      <input type="date" value={from} max={shift(date, -1)} onChange={event => { setFrom(event.target.value); setSkip([]); }}/>
    </Field>}
    {historical && (!from || from >= date) && <Message error="请选择早于当前记录日的来源日期。"/>}
    {historical && from && from < date && !prior.data && <Load state={prior}>{() => null}</Load>}
    {(template || prior.data) && (!items.length ? <p className="reuse-hint">来源餐次没有记录，可换一个日期。</p> :
      <div className="reuse-list" role="group" aria-label="选择要添加的食物">
        {items.map((item, index) => <label key={index} className="reuse-row">
          <input type="checkbox" checked={!skip.includes(index)} onChange={event => {
            const checked = event.target.checked;
            setSkip(prev => checked ? prev.filter(i => i !== index) : [...prev, index]);
          }}/>
          <span><b>{item.name}</b><small>{fmt(item.amount, 2)} {unitNames[item.unit] ?? item.unit}{item.note ? ' · ' + item.note : ''}</small></span>
          <small>{fmt(item.kcal)} kcal</small>
        </label>)}
      </div>)}
    {picked.length > 30 && <Message error="一次最多添加 30 项，请取消勾选部分食物。"/>}
    <p className="reuse-hint">{modal.count ? '会追加到当前这一餐，不覆盖已有记录。' : '先勾选，再确认添加。不会修改来源记录。'}</p>
    <div className="reuse-actions">
      {modal.count > 0 && <Button kind="soft" icon={BookmarkPlus} onClick={() => open('save-meal-template', { meal, count: modal.count })}>把当前这餐存为模板</Button>}
      {template && <Button kind="ghost" icon={Trash2} onClick={() => open('confirm', {
        title: '删除常吃餐模板', text: '删除「' + template.name + '」？已经记录的饮食不受影响。',
        action: () => request(path + '/' + template.id, { method: 'DELETE', data: {} }), success: '模板已删除'
      })}>删除所选模板</Button>}
    </div>
  </FormModal>;
}

export function MealReuseDialog() {
  const { modal, close } = useApp();
  const state = useData(path);
  if (!state.data) return <FormModal title="常吃餐复用" submit="添加所选" disabled onClose={close}><Load state={state}>{() => null}</Load></FormModal>;
  return <ApplyMeal templates={state.data.templates}/>;
}

export function MealTemplateSaveDialog() {
  const { date, modal, done } = useApp();
  return <FormModal title="保存常吃餐模板" submit="保存模板" onSave={async fields => {
    await request(path, { method: 'POST', data: { name: fields.name, date, meal: modal.meal } });
    done('常吃餐模板已保存');
  }}>
    <Field label="模板名称"><input name="name" required maxLength={60} data-focus placeholder="例如：工作日沙县午餐"/></Field>
    <p className="reuse-hint">保存当前{mealNames[modal.meal]}的 {modal.count} 项食物，包括分量、营养数值和各自的备注。</p>
  </FormModal>;
}
