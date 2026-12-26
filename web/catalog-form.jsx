import { useRef, useState } from 'react';
import { request, useApp } from './api';
import { Field, FormModal, NumberField } from './ui';
import { MUSCLE_LABELS } from './muscle-distribution';
import { basisLabel, validateFoodNutrition } from './food-basis';
import './catalog-form.css';

const categories = ['胸', '背', '腿', '肩', '臂', '核心', '有氧', '全身', '其他'];
const labels = { kcal: '热量', carbs: '碳水', protein: '蛋白质', fat: '脂肪' };

export function MuscleSelect({ title, selected, excluded, onChange }) {
  return <fieldset className="catalog-muscle-picker">
    <legend>{title}</legend>
    <div>
      {Object.entries(MUSCLE_LABELS).map(([id, label]) =>
        <label key={id} className={selected.includes(id) ? 'selected' : ''}>
          <input type="checkbox" checked={selected.includes(id)} disabled={excluded.includes(id)}
            onChange={event => onChange(event.target.checked ? [...selected, id] : selected.filter(v => v !== id))}/>
          {label}
        </label>)}
    </div>
  </fieldset>;
}

export function CatalogForm({ library, onClose, onSaved, adminMode = false }) {
  const food = library === 'food';
  const [muscle, setMuscle] = useState('胸');
  const [basis,setBasis]=useState('g');
  const optionalPrimary = muscle === '有氧' || adminMode && ['拉伸','颈部'].includes(muscle);
  const [primary, setPrimary] = useState([]);
  const [secondary, setSecondary] = useState([]);
  const attempt = useRef({});
  const { done } = useApp();

  async function save(fields) {
    const name = fields.name.trim();
    if (!name) throw new Error('请输入名称');
    const data = { name, alias: fields.alias.trim() };
    if (food) {
      for (const key of Object.keys(labels)) {
        if (fields[key] === '') throw new Error('请输入完整营养数据；未知不填0');
        data[key] = Number(fields[key]);
      }
      data.base_unit=basis;
      if (fields.serving_grams !== '') data.serving_grams = Number(fields.serving_grams);
      validateFoodNutrition(data,basis,data.serving_grams);
      if (fields.source.trim()) data.source = fields.source.trim();
    } else {
      if (!fields.equipment.trim()) throw new Error('请填写器械或自重');
      if (!primary.length && !optionalPrimary) throw new Error('请至少选择一个主肌群');
      if (!primary.length && secondary.length) throw new Error('有辅助肌群时请同时选择主肌群');
      Object.assign(data, { muscle, equipment: fields.equipment.trim(),
        primary_muscles: primary, secondary_muscles: secondary });
      if (fields.met !== '') data.met = Number(fields.met);
    }
    const fingerprint = JSON.stringify(data);
    if (fingerprint !== attempt.current.fingerprint) {
      attempt.current = { fingerprint, requestId: crypto.randomUUID() };
    }
    const response = await request(food ? '/food-library' : adminMode ? '/api/admin/exercises' : '/exercises', {
      method: 'POST', data: { ...data, requestId: attempt.current.requestId }
    });
    onSaved(response.item.name);
    onClose();
    done(response.added ? '已新增到' + (food ? '食物库' : '动作库') : '同名条目已存在，未覆盖');
  }

  return <FormModal title={food ? '新增食物' : '新增动作'} submit="添加到资料库" onClose={onClose} onSave={save}>
    <p className="hint">{adminMode && !food ? '新增全体用户共享的公共动作，不会新增今日训练。配图可稍后补充。' : '仅添加到当前账号的资料库，不会新增今日记录。配图可稍后补充。'}</p>
    <Field label="名称"><input name="name" maxLength={120} required data-focus placeholder={food ? '例如：圣女果' : '例如：单臂绳索下拉'}/></Field>
    <Field label="别名" hint="选填"><input name="alias" maxLength={240} placeholder="多个别名用逗号分隔"/></Field>
    {food ? <>
      <Field label="营养单位"><select value={basis} onChange={e=>setBasis(e.target.value)}><option value="g">每100克</option><option value="serving">每份</option><option value="ml">每100毫升</option></select></Field>
      <p className="hint">请填写{basisLabel({base_unit:basis})}营养参考值。{basis==='serving'?'例如整碗牛肉面；克重未知可留空。':'不是一次摄入量。'}</p>
      <div className="columns-2">
        {Object.entries(labels).map(([key, label]) =>
          <NumberField key={key} name={key} label={label} unit={key === 'kcal' ? 'kcal' : 'g'}
            max={basis==='serving'?(key==='kcal'?30000:15000):(key==='kcal'?1000:100)} required step="any" placeholder="填写数值"/>)}
      </div>
      <NumberField name="serving_grams" label="参考份量" hint="选填" min=".01" max="15000" unit="g/份"/>
      <Field label="营养来源" hint="选填"><input name="source" maxLength={120} placeholder="例如：食品包装营养标签"/></Field>
    </> : <>
      <Field label="训练部位"><select name="muscle" value={muscle} onChange={event => setMuscle(event.target.value)}>
        {(adminMode ? [...categories,'拉伸','颈部'] : categories).map(category => <option key={category}>{category}</option>)}
      </select></Field>
      <Field label="器械"><input name="equipment" required maxLength={40} placeholder="例如：自重、哑铃、绳索"/></Field>
      <MuscleSelect title={optionalPrimary ? '主肌群（选填）' : '主肌群（至少一项）'}
        selected={primary} excluded={secondary} onChange={setPrimary}/>
      <MuscleSelect title="辅助肌群（选填）" selected={secondary} excluded={primary} onChange={setSecondary}/>
      <NumberField name="met" label="MET" hint="选填" min="1" max="25" step="any" placeholder="未知时留空"/>
      <p className="hint">MET 用于估算训练热量。留空表示待补，现有计算暂按 5 估算。</p>
    </>}
  </FormModal>;
}
