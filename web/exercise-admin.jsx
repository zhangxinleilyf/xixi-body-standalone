import { useEffect, useRef, useState } from 'react';
import { Dumbbell, Utensils, ImagePlus, LoaderCircle, RotateCcw, Upload, Check, Info } from 'lucide-react';
import { request, useAction, useApp } from './api';
import { Button, Field, FormModal, Message, Modal, NumberField, Thumb } from './ui';
import { MuscleSelect } from './catalog-form';
import './exercise-admin.css';

const categories = ['胸','背','腿','肩','臂','核心','有氧','全身','其他','拉伸','颈部'];
const adminEndpoint = '/api/admin/exercises';

export function AdminExerciseForm({ exercise, onClose, onSaved }) {
  const { done } = useApp();
  const [muscle,setMuscle] = useState(exercise.muscle || '其他');
  const [primary,setPrimary] = useState(exercise.primary_muscles || []);
  const [secondary,setSecondary] = useState(exercise.secondary_muscles || []);
  async function save(fields) {
    const values = {name:fields.name.trim(),alias:fields.alias.trim(),muscle,equipment:fields.equipment.trim(),
      met:fields.met === '' ? null : Number(fields.met),primary_muscles:primary,secondary_muscles:secondary};
    const original = {...exercise, name:exercise.name, alias:exercise.alias || '', muscle:exercise.muscle || '其他',
      equipment:exercise.equipment || '',met:exercise.met ?? null,primary_muscles:exercise.primary_muscles || [],
      secondary_muscles:exercise.secondary_muscles || []};
    const data = Object.fromEntries(Object.entries(values).filter(([key,value]) => JSON.stringify(value)!==JSON.stringify(original[key])));
    if (!Object.keys(data).length) { onClose(); return; }
    if (!values.name || !values.equipment) throw new Error('请填写动作名称和器械');
    const result = await request(adminEndpoint + '/' + exercise.id, {method:'PATCH',data});
    onSaved(result.item); done('动作已更新，历史训练组保留'); onClose();
  }
  return <FormModal title={'编辑动作 · '+exercise.name} onClose={onClose} onSave={save}>
    <p className="hint">维护全体用户共享的公共动作库。只有未关联任何用户训练数据的动作才能修改；已有记录的动作定义锁定，配图仍可维护。</p>
    <Field label="名称"><input name="name" required maxLength={120} defaultValue={exercise.name} data-focus/></Field>
    <Field label="别名" hint="选填"><input name="alias" maxLength={240} defaultValue={exercise.alias || ''}/></Field>
    <Field label="训练部位"><select value={muscle} onChange={event=>setMuscle(event.target.value)}>
      {[...new Set([...categories,muscle])].map(item=><option key={item}>{item}</option>)}
    </select></Field>
    <Field label="器械"><input name="equipment" required maxLength={40} defaultValue={exercise.equipment || ''}/></Field>
    <MuscleSelect title="主要训练" selected={primary} excluded={secondary} onChange={setPrimary}/>
    <MuscleSelect title="辅助参与" selected={secondary} excluded={primary} onChange={setSecondary}/>
    <NumberField name="met" label="MET" hint="选填" min="1" max="25" step="any" defaultValue={exercise.met ?? ''}/>
  </FormModal>;
}

export function FillExerciseMuscles({ exercise,onClose,onSaved }) {
  const {done}=useApp();
  const [primary,setPrimary]=useState([]),[secondary,setSecondary]=useState([]);
  async function save(){
    if(!primary.length) throw new Error("请至少选择一个主要训练肌群");
    const result=await request(adminEndpoint+"/"+exercise.id+"/fill-muscles",{method:"PATCH",data:{primary_muscles:primary,secondary_muscles:secondary}});
    onSaved(result.item);done("已补充公共肌群，历史训练记录保留");onClose();
  }
  return <FormModal title={"补充肌群 · "+exercise.name} submit="确认补充" onClose={onClose} onSave={save}>
    <p>仅为原本完全未标注的公共动作补充细分肌群。已有历史训练的肌群图会补全；不会修改名称、器械、MET、训练组、重量、次数或消耗，也不会覆盖个人已标注的肌群。确认后不能再次使用此入口修改。</p>
    <MuscleSelect title="主要训练" selected={primary} excluded={secondary} onChange={setPrimary}/>
    <MuscleSelect title="辅助参与" selected={secondary} excluded={primary} onChange={setSecondary}/>
  </FormModal>;
}

export function ArchiveExerciseForm({ exercise,onClose,onArchived }) {
  const { done } = useApp();
  async function save() {
    await request(adminEndpoint + '/' + exercise.id,{method:'DELETE',data:{}});
    onArchived(); done('已从公共动作库归档');
  }
  return <FormModal title={'归档动作 · '+exercise.name} danger submit="确认归档" onClose={onClose} onSave={save}>
    <p>从全体用户的公共动作库移除该动作。若任意用户已有相关训练数据，服务端会拒绝归档；不会删除任何训练记录。</p>
  </FormModal>;
}

export function ExerciseImageGeneration({exercise,onClose,onPublished,scope="public"}) {
  return <LibraryImageGeneration item={exercise} library="exercise" scope={scope} onClose={onClose} onPublished={onPublished}/>;
}

export function FoodImageGeneration({food,onClose,onPublished,scope="public"}) {
  return <LibraryImageGeneration item={food} library="food" scope={scope} onClose={onClose} onPublished={onPublished}/>;
}

function LibraryImageGeneration({item,library,onClose,onPublished,scope="public"}) {
  const personal = scope==='personal';
  const suffix = personal?'?scope=personal':'';
  const food = library==='food';
  const label = food?'食物':'动作';
  const itemId = food?(personal?"personal:"+item.id:item.catalogKey):item.id;
  const keyField = food?'foodKey':'exerciseId';
  const original = food&&!personal?item.publicImage:item.image;
  const imagesEndpoint = '/api/desktop/'+library+'-images';
  const [description,setDescription] = useState('');
  const [devices,setDevices] = useState([]);
  const [device,setDevice] = useState('');
  const [mode,setMode] = useState('codex');
  const [job,setJob] = useState(null);
  const [loading,setLoading] = useState(true);
  const [loadError,setLoadError] = useState('');
  const [pollError,setPollError] = useState('');
  const action = useAction();
  const { done } = useApp();
  const attempt = useRef({});
  const active = job && ['pending','running'].includes(job.status);
  useEffect(()=>{
    const ctrl = new AbortController();
    let timer, needsInitialJob=true;
    async function refresh() {
      try {
        if (needsInitialJob) {
          const result = await request(imagesEndpoint+'/jobs?'+new URLSearchParams({[keyField]:itemId,scope}),
            {signal:ctrl.signal});
          if (!ctrl.signal.aborted) {
            needsInitialJob=false;
            if (result.job) {setJob(result.job);setDescription(result.job.description || '');}
          }
        }
        const response = await request(imagesEndpoint+'/devices'+suffix,{signal:ctrl.signal});
        if (ctrl.signal.aborted) return;
        setMode(response.mode || 'codex');setDevices(response.devices);
        setDevice(prev=>response.devices.some(d=>d.id===prev && d.online && d.imageGenerationSupported)
          ? prev : (response.devices.find(d=>d.online && d.imageGenerationSupported)?.id || ''));
        if (!ctrl.signal.aborted) setLoadError('');
      } catch(err) {
        if (!ctrl.signal.aborted) setLoadError(err.status===404?'AI 记录未启用，请联系管理员启用连接器。':err.message);
      } finally {
        if (!ctrl.signal.aborted) {setLoading(false);timer=setTimeout(refresh,3000);}
      }
    }
    refresh();
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[itemId,library,scope]);
  useEffect(()=>{
    if (!active || !job?.id) return;
    const ctrl = new AbortController();
    let timer;
    async function poll() {
      try {
        const result = await request(imagesEndpoint+'/jobs/'+job.id+suffix,{signal:ctrl.signal});
        if (ctrl.signal.aborted) return;
        setJob(result);setPollError('');
        if (!['pending','running'].includes(result.status)) return;
      } catch(err) {
        if(ctrl.signal.aborted)return;
        setPollError(err.message);
      }
      if(!ctrl.signal.aborted)timer=setTimeout(poll,1500);
    }
    poll();
    return()=>{ctrl.abort();clearTimeout(timer);};
  },[job?.id, Boolean(active)]);
  async function generate() {
    const data = {[keyField]:itemId,deviceId:device,description:description.trim(),scope};
    const fingerprint = JSON.stringify(data);
    if (attempt.current.fingerprint!==fingerprint) attempt.current={fingerprint,requestId:crypto.randomUUID()};
    const created = await request(imagesEndpoint+'/jobs',{method:'POST',data:{...data,requestId:attempt.current.requestId}});
    setJob(created);setPollError('');
  }
  async function discard() {
    if (job && ['pending','running','draft'].includes(job.status))
      await request(imagesEndpoint+'/jobs/'+job.id+'/cancel'+suffix,{method:'POST',data:{}});
    setJob(null);attempt.current={};setPollError('');
  }
  async function publish() {
    await request(imagesEndpoint+'/jobs/'+job.id+'/publish'+suffix,{method:'POST',data:{}});
    done((personal?'个人':'公共')+label+'图片已保存，原图已保留');onPublished();
  }
  const readyDevices = devices.filter(d=>d.online && d.imageGenerationSupported);
  const online = devices.some(d=>d.online);
  const hasPreview = job?.status==='draft' && job.previewUrl;
  const isMember=(job?.executionMode || mode)==='member';
  const stageLabel = isMember?(job?.status==='pending'?'等待会员 AI 处理':({preparing:'正在准备平台模型',generating:'平台模型正在生图',finalizing:'图片已生成，正在校验',uploading:'正在保存图片'}[job?.stage]||'平台模型正在生图')):job?.status==='pending'?'等待连接器领取':({preparing:'正在准备 Codex',generating:'Codex 正在生图',finalizing:'图片已生成，正在校验',uploading:'正在上传到 NAS'}[job?.stage]||'Codex 正在生图');
  const elapsed=Number(job?.elapsedSeconds);
  const elapsedLabel=Number.isFinite(elapsed)?Math.floor(elapsed/60)+'分'+Math.floor(elapsed%60)+'秒':null;
  return <Modal title={'AI 生图 · '+item.name} onClose={onClose} wide busy={action.pending}>
    <div className="stack exercise-image-form">
      <p className="hint">{isMember?'使用会员专属 AI，无需连接电脑；':'使用当前账号已连接的 Codex；'}有原图时结合名称和描述修改，动图取首帧。{personal?'仅使用本人原图，确认后只保存到我的'+label+'库。':'仅发送公共资料，不发送个人记录。'}{food?'统一白底食物照片，不修改营养数据。':'动作图按固定规范生成。'}</p>
      <div className="exercise-image-compare">
        <section><h3>当前原图</h3><Thumb src={original} icon={food?Utensils:Dumbbell} alt={item.name+'原图'}/>
          {!original&&<small className="hint">暂无配图</small>}</section>
        <section><h3>生成预览</h3>{hasPreview?<img className="exercise-image-preview" src={job.previewUrl.slice(1)} alt={'AI 生成的新'+label+'示意图'}/>:
          <div className="exercise-image-placeholder">{active?<><LoaderCircle className="spinner" size={28}/><span role="status">{pollError?'状态暂不可用，正在重新查询':stageLabel}</span>{elapsedLabel&&<small className="hint">{pollError?'上次确认耗时：':'已等待：'}{elapsedLabel}</small>}</>:<><ImagePlus size={28}/><span>等待生成</span></>}</div>}</section>
      </div>
      {!job && <>{mode==='member'?<Field label="AI 服务"><div className="hint">会员专属 AI · {readyDevices.length?'平台自动选择模型':(devices.find(d=>d.member)?.error||'管理员尚未配置生图模型')}</div></Field>:<><Field label="生图连接器">
        <select value={device} onChange={event=>setDevice(event.target.value)} disabled={!readyDevices.length || loading}>
          {!readyDevices.length&&<option value="">暂无支持生图的在线连接器</option>}
          {readyDevices.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>
        {!loading&&!readyDevices.length&&<p className="hint">{online?'当前连接器未报告生图能力，请升级 Windows 客户端并使用支持原生生图的 Codex CLI。':'请先打开 Windows 客户端并连接 Codex。'}</p>}</>}
        <Field label="补充描述" hint="选填"><textarea rows={4} maxLength={1000} value={description}
            onChange={event=>setDescription(event.target.value)} placeholder={food?'例如：白底、保持烤制外观，完整展示食物，不添加其他配料。':'例如：强调三角肌中束，双臂保持微弯，严格保留器械及动作轨迹。'}/></Field>
      </>}
      {active&&<p className="hint">{pollError?'当前无法确认任务是否仍在运行，请勿重复提交；可关闭窗口后重新查看。':'生图可能需要几分钟。关闭此窗口后还可以重新打开查看；原图在确认应用前不会改变。'}</p>}
      {hasPreview&&isMember&&job.model&&<p className="hint">生成模型：{job.model}</p>}
      {hasPreview&&<p className="hint">{food?'检查食物品种和烹饪外观是否准确，再确认应用到'+(personal?'我的':'公共')+'食物库。':'检查动作姿势、器械及肌群是否准确，再确认应用到相应动作库。'}原图会保留备份。</p>}
      <Message error={action.error||pollError||loadError||(job?.status==='error'?job.error:'')}/>
    </div>
    <footer className="exercise-admin-footer">
      {job?<><Button kind="secondary" icon={RotateCcw} onClick={()=>action.run(discard)} busy={action.pending}>{active?'取消生成':'放弃并重试'}</Button>
        {hasPreview&&<Button onClick={()=>action.run(publish)} busy={action.pending}>确认应用新图</Button>}</>:
        <Button icon={ImagePlus} onClick={()=>action.run(generate)} busy={action.pending} disabled={loading||!!loadError||!device}>开始 AI 生图</Button>}
      <Button kind="ghost" onClick={onClose} disabled={action.pending}>关闭</Button>
    </footer>
  </Modal>;
}

export function PublicExerciseImageUpload({exercise,onClose,onPublished,scope="public",library="exercise"}) {
  const personal = scope==='personal';
  const food=library==='food';
  const Icon=food?Utensils:Dumbbell;
  const label=food?'食物':'动作';
  const uploadEndpoint = personal?(food?'/api/personal/foods':'/api/personal/exercises'):adminEndpoint;
  const [selected,setSelected] = useState(null);
  const [digest,setDigest] = useState('');
  const [loadError,setLoadError] = useState('');
  const [error,setError] = useState('');
  const [reading,setReading] = useState(false);
  const fileInput = useRef(null);
  const choice = useRef(0);
  const action=useAction();
  const {done}=useApp();
  useEffect(()=>{
    const ctrl=new AbortController();
    request(uploadEndpoint+'/'+exercise.id+'/image',{signal:ctrl.signal}).then(result=>{
      if(!ctrl.signal.aborted)setDigest(result.digest);
    }).catch(err=>{if(!ctrl.signal.aborted)setLoadError(err.message);});
    return()=>{ctrl.abort();choice.current++;};
  },[exercise.id]);
  async function choose(file) {
    if(!file)return;
    const current=++choice.current;
    setError('');setSelected(null);setReading(false);
    if(file.size>5*1024*1024){setError('图片不能超过 5 MiB');return;}
    if(!['image/jpeg','image/png','image/gif','image/webp'].includes(file.type)){
      setError('仅支持 JPEG、PNG、GIF 或 WebP');return;
    }
    setReading(true);
    try {
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();reader.onload=()=>resolve(reader.result);
        reader.onerror=()=>reject(new Error('无法读取图片'));reader.readAsDataURL(file);
      });
      if(current===choice.current)setSelected({data,name:file.name});
    } catch(err) {
      if(current===choice.current)setError(err.message);
    } finally {
      if(current===choice.current)setReading(false);
    }
  }
  async function save(){
    await request(uploadEndpoint+'/'+exercise.id+'/image',{method:'POST',data:{image:selected.data,expectedDigest:digest}});
    done((personal?'个人':'公共')+'配图已更新，历史记录保留');onPublished();
  }
  return <Modal title={"更换"+label+"配图"} onClose={onClose} busy={action.pending}>
    <div className="exercise-upload">
      <div className="exercise-upload-name"><strong>{exercise.name}</strong><span>{(personal?"我的":"公共")+label+"库"}</span></div>
      <div className="exercise-upload-compare">
        <section>
          <h3>当前配图</h3>
          <div className="exercise-upload-original">
            {exercise.image?<Thumb src={exercise.image} icon={Icon} alt={exercise.name+'当前原图'}/>:<><Icon size={25}/><span>暂无配图</span></>}
          </div>
        </section>
        <section>
          <h3>新配图 {selected&&<Check size={16} aria-label="已选择"/>}</h3>
          <button type="button" className={'exercise-upload-picker'+(selected?' has-image':'')}
            disabled={action.pending} onClick={()=>fileInput.current?.click()}
            aria-label={selected?'重新选择图片或动图':'选择图片或动图'}>
            {selected?<><img src={selected.data} alt="待上传图片"/><span className="exercise-upload-reselect"><RotateCcw size={14}/>重新选择</span></>:
              <>{reading?<LoaderCircle size={26} className="spinner"/>:<span className="exercise-upload-icon"><Upload size={23}/></span>}
                <strong>{reading?'读取中…':'点击上传'}</strong><small>图片或动图</small></>}
          </button>
        </section>
      </div>
      <input ref={fileInput} type="file" hidden accept="image/jpeg,image/png,image/gif,image/webp"
        disabled={action.pending} onChange={event=>{const file=event.target.files?.[0];event.target.value='';void choose(file);}}/>
      <div className="exercise-upload-file" aria-live="polite">
        {selected&&<span className="exercise-upload-filename" title={selected.name}>{selected.name}</span>}
        <span>JPEG / PNG / GIF / WebP · 最大 5 MiB</span>
      </div>
      <p className="exercise-upload-note"><Info size={16}/><span>{personal?"仅对本人食物或动作配图生效":"确认后对所有用户生效"}，原图保留备份。动图保留动画播放。</span></p>
      <Message error={error||loadError||action.error}/>
    </div>
    <footer className="exercise-upload-footer"><Button kind="secondary" onClick={onClose} disabled={action.pending}>取消</Button>
      <Button busy={action.pending} disabled={!selected||!digest||reading} onClick={()=>action.run(save)}>确认更换</Button></footer>
  </Modal>;
}
