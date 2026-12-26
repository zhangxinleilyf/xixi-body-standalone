import { useEffect, useState } from 'react';
import { Dumbbell, Utensils } from 'lucide-react';
import { request, useApp, useData } from './api';
import { Field, FormModal, Load, NumberField, Thumb } from './ui';
import { MuscleSelect } from './catalog-form';
import { basisLabel, validateFoodNutrition } from './food-basis';

const categories=['胸','背','腿','肩','臂','核心','有氧','全身','其他','拉伸','颈部'];
const nutrients={kcal:'热量',carbs:'碳水',protein:'蛋白质',fat:'脂肪'};
const endpoint=(library,item)=>'/api/personal/catalog/'+library+'/'+item.id;

export function PersonalCatalogEditForm({library,item,onClose,onSaved}) {
  const food=library==='food';
  const {done}=useApp();
  const [muscle,setMuscle]=useState(item.muscle||'其他');
  const originalBasis=item.base_unit||'g';
  const [basis,setBasis]=useState(originalBasis);
  const [primary,setPrimary]=useState(item.primary_muscles||[]);
  const [secondary,setSecondary]=useState(item.secondary_muscles||[]);
  const [muscleTouched,setMuscleTouched]=useState(false);
  async function save(fields) {
    const data={};
    const name=fields.name.trim(), alias=fields.alias.trim();
    if(!name) throw new Error('请输入名称');
    if(name!==item.name)data.name=name;
    if(alias!==(item.alias||''))data.alias=alias;
    if(food){
      if(basis!==originalBasis)data.base_unit=basis;
      for(const key of Object.keys(nutrients)){
        if(fields[key]==='')throw new Error('请填写完整营养数据');
        const value=Number(fields[key]);if(value!==item[key]||basis!==originalBasis)data[key]=value;
      }
      const serving=fields.serving_grams===''?null:Number(fields.serving_grams);
      validateFoodNutrition(fields,basis,serving);
      if(serving!==(item.serving_grams??null))data.serving_grams=serving;
      const source=fields.source.trim(), oldSource=item.source?.startsWith('custom:')?item.source.slice(7):'';
      if(source!==oldSource)data.source=source;
    }else{
      const equipment=fields.equipment.trim();
      if(!equipment)throw new Error('请填写器械');
      if(muscle!==item.muscle)data.muscle=muscle;
      if(equipment!==item.equipment)data.equipment=equipment;
      const met=fields.met===''?null:Number(fields.met);
      if(met!==(item.met??null))data.met=met;
      if(muscleTouched){
        if(!primary.length&&!['有氧','拉伸','颈部'].includes(muscle))throw new Error('请至少选择一个主肌群');
        data.primary_muscles=primary;data.secondary_muscles=secondary;
      }
    }
    if(!Object.keys(data).length){onClose();return;}
    const result=await request(endpoint(library,item),{method:'PATCH',data});
    onSaved(result.item);done('已更新个人'+(food?'食物':'动作'));onClose();
  }
  return <FormModal title={'编辑'+(food?'食物':'动作')+' · '+item.name} onSave={save} onClose={onClose}>
    <p className="hint">{food?'修改只应用于个人食物库，既有饮食营养记录不变。':'修改只影响个人动作；已有训练组及消耗保持不变。名称更改仍归属于同一个动作。已有训练的动作不能切换有氧/非有氧分类。'}</p>
    <Field label="名称"><input name="name" required maxLength={120} defaultValue={item.name} data-focus/></Field>
    <Field label="别名" hint="选填"><input name="alias" maxLength={240} defaultValue={item.alias||''}/></Field>
    {food?<><Field label="营养单位"><select value={basis} onChange={e=>setBasis(e.target.value)}><option value="g">每100克</option><option value="serving">每份</option><option value="ml">每100毫升</option></select></Field>
      <p className="hint">{basisLabel({base_unit:basis})}营养参考值。{basis!==originalBasis?'切换单位后重新填写，避免错误换算。':''}</p>
      <div className="columns-2">{Object.entries(nutrients).map(([key,label])=><NumberField key={basis+key} name={key} label={label}
        unit={key==='kcal'?'kcal':'g'} max={basis==='serving'?(key==='kcal'?30000:15000):(key==='kcal'?1000:100)} step="any" required defaultValue={basis===originalBasis?(item[key]??''):''}/>)}</div>
      <NumberField name="serving_grams" label="参考份量" hint="选填" min=".01" max="15000" unit="g/份" defaultValue={item.serving_grams??''}/>
      <Field label="营养来源" hint="选填"><input name="source" maxLength={120} defaultValue={item.source?.startsWith('custom:')?item.source.slice(7):''}/></Field>
    </>:<>
      <Field label="训练部位"><select value={muscle} onChange={e=>setMuscle(e.target.value)}>{[...new Set([...categories,muscle])].map(x=><option key={x}>{x}</option>)}</select></Field>
      <Field label="器械"><input name="equipment" required maxLength={40} defaultValue={item.equipment||''}/></Field>
      <MuscleSelect title="主要训练" selected={primary} excluded={secondary} onChange={v=>{setPrimary(v);setMuscleTouched(true);}}/>
      <MuscleSelect title="辅助参与" selected={secondary} excluded={primary} onChange={v=>{setSecondary(v);setMuscleTouched(true);}}/>
      <NumberField name="met" label="MET" hint="选填" min="1" max="25" step="any" defaultValue={item.met??''}/>
    </>}
  </FormModal>
}

export function PersonalCatalogArchiveForm({library,item,onClose,onArchived}) {
  const {done}=useApp();
  const noun=library==='food'?'食物':'动作';
  return <FormModal title={'归档'+noun+' · '+item.name} danger submit="确认归档" onClose={onClose}
    onSave={async()=>{await request(endpoint(library,item)+'/archive',{method:'POST',data:{name:item.name}});onArchived();done('已归档个人'+noun);}}>
    <p>仅从你的个人资料库移除该{noun}，历史{library==='food'?'饮食':'训练'}记录不会被删除，也不影响其他账号。</p>
  </FormModal>
}

export function PersonalExercisePublishForm(props) {
  return <PersonalCatalogPublishForm {...props} library="exercise"/>;
}

export function PersonalCatalogPublishForm({library,item,onClose,onPublished}) {
  const {done}=useApp();
  const food=library==='food', noun=food?'食物':'动作';
  const path=endpoint(library,item)+'/publish';
  const state=useData(path);
  const [confirmed,setConfirmed]=useState(false);
  const preview=state.data;
  useEffect(()=>setConfirmed(false),[preview?.definitionDigest,preview?.imageDigest]);
  return <FormModal title={'转入公共'+noun+'库'} submit="确认公开" onClose={onClose}
    disabled={!preview||!confirmed}
    onSave={async()=>{
      if(!preview||!confirmed)throw new Error('请预览并确认公开');
      const result=await request(path,{method:'POST',data:{name:preview.item.name,confirmed:true,
        imageDigest:preview.imageDigest,definitionDigest:preview.definitionDigest}});
      onPublished(result);done('已转入公共'+noun+'库，历史记录保留');
    }}>
    <Load state={state}>{data=><>
      <div className="exercise-detail">
        <Thumb src={data.image} icon={food?Utensils:Dumbbell} alt={data.item.name+' 当前个人配图'}/>
        <strong>{data.item.name}</strong>
        {data.item.alias&&<p className="hint">别名：{data.item.alias}</p>}
        {food?<dl className="info-rows">{Object.entries(nutrients).map(([key,label])=><div key={key}><dt>{label} · {basisLabel(data.item)}</dt><dd>{data.item[key]} {key==='kcal'?'kcal':'g'}</dd></div>)}</dl>:<p className="hint">训练部位：{data.item.muscle||'待补'} · 器械：{data.item.equipment||'待补'} · MET：{data.item.met??'待补'}</p>}
        {food&&data.item.serving_grams>0&&<p className="hint">参考份量：{data.item.serving_grams} g/份</p>}
      </div>
      <p>{food?'食物名称、别名、份量和营养参考值':'动作名称、别名、训练部位、器械、MET、肌群标注'}{data.hasImage?'和当前这张个人配图':''}将公开给所有用户，并从你的个人{noun}库移除。</p>
      <p className="hint">{food?'饮食历史、原有营养记录和私人备注':'训练组、重量、次数、历史消耗及训练备注'}不会公开或删除；同名公共{noun}存在时不会覆盖或自动合并。请确保配图不包含私人或不适合公开的内容。</p>
      <label className="inline"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} required/>
        我确认公开此{noun}{data.hasImage?'及当前配图':''}</label>
    </>}</Load>
  </FormModal>;
}
