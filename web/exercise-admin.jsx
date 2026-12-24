import { useEffect, useRef, useState } from 'react';
import { Dumbbell, ImagePlus, LoaderCircle, RotateCcw } from 'lucide-react';
import { request, useAction, useApp } from './api';
import { Button, Field, FormModal, Message, Modal, NumberField, Thumb } from './ui';
import { MuscleSelect } from './catalog-form';
import './exercise-admin.css';

const categories = ['胸','背','腿','肩','臂','核心','有氧','全身','其他','拉伸','颈部'];
const adminEndpoint = '/api/admin/exercises';
const imagesEndpoint = '/api/desktop/exercise-images';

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

export function ExerciseImageGeneration({ exercise,onClose,onPublished }) {
  const [description,setDescription] = useState('');
  const [devices,setDevices] = useState([]);
  const [device,setDevice] = useState('');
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
    let timer;
    async function refresh(initial) {
      try {
        const response = await request(imagesEndpoint+'/devices',{signal:ctrl.signal});
        if (ctrl.signal.aborted) return;
        setDevices(response.devices);
        setDevice(prev=>response.devices.some(d=>d.id===prev && d.online && d.imageGenerationSupported)
          ? prev : (response.devices.find(d=>d.online && d.imageGenerationSupported)?.id || ''));
        if (initial) {
          const result = await request(imagesEndpoint+'/jobs?'+new URLSearchParams({exerciseId:exercise.id}),
            {signal:ctrl.signal});
          if (!ctrl.signal.aborted && result.job) {setJob(result.job);setDescription(result.job.description || '');}
        }
        if (!ctrl.signal.aborted) setLoadError('');
      } catch(err) {
        if (!ctrl.signal.aborted) setLoadError(err.status===404?'AI 记录未启用，请联系管理员启用连接器。':err.message);
      } finally {
        if (!ctrl.signal.aborted) {setLoading(false);timer=setTimeout(()=>refresh(false),3000);}
      }
    }
    refresh(true);
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[exercise.id]);
  useEffect(()=>{
    if (!active || !job?.id) return;
    const ctrl = new AbortController();
    let timer;
    async function poll() {
      try {
        const result = await request(imagesEndpoint+'/jobs/'+job.id,{signal:ctrl.signal});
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
    const data = {exerciseId:exercise.id,deviceId:device,description:description.trim()};
    const fingerprint = JSON.stringify(data);
    if (attempt.current.fingerprint!==fingerprint) attempt.current={fingerprint,requestId:crypto.randomUUID()};
    const created = await request(imagesEndpoint+'/jobs',{method:'POST',data:{...data,requestId:attempt.current.requestId}});
    setJob(created);setPollError('');
  }
  async function discard() {
    if (job && ['pending','running','draft'].includes(job.status))
      await request(imagesEndpoint+'/jobs/'+job.id+'/cancel',{method:'POST',data:{}});
    setJob(null);attempt.current={};setPollError('');
  }
  async function publish() {
    await request(imagesEndpoint+'/jobs/'+job.id+'/publish',{method:'POST',data:{}});
    done('公共动作图片已保存，原图已保留');onPublished();
  }
  const readyDevices = devices.filter(d=>d.online && d.imageGenerationSupported);
  const online = devices.some(d=>d.online);
  const hasPreview = job?.status==='draft' && job.previewUrl;
  return <Modal title={'AI 生图 · '+exercise.name} onClose={onClose} wide busy={action.pending}>
    <div className="stack exercise-image-form">
      <p className="hint">使用当前账号已连接的 Codex。若有公共原图，会将它作为动作参考（动图取首帧），与名称及补充描述一起发送；没有原图则按动作名称和描述生成，补充描述可以为空。只发送公共动作资料，不发送个人训练、饮食或账号数据。</p>
      <div className="exercise-image-compare">
        <section><h3>当前原图</h3><Thumb src={exercise.image} icon={Dumbbell} alt={exercise.name+'原图'}/>
          {!exercise.image&&<small className="hint">暂无配图</small>}</section>
        <section><h3>生成预览</h3>{hasPreview?<img className="exercise-image-preview" src={job.previewUrl.slice(1)} alt="Codex 生成的新动作示意图"/>:
          <div className="exercise-image-placeholder">{active?<><LoaderCircle className="spinner" size={28}/><span>{job.status==='pending'?'等待连接器领取':'Codex 正在生图'}</span></>:<><ImagePlus size={28}/><span>等待生成</span></>}</div>}</section>
      </div>
      {!job && <><Field label="生图连接器">
        <select value={device} onChange={event=>setDevice(event.target.value)} disabled={!readyDevices.length || loading}>
          {!readyDevices.length&&<option value="">暂无支持生图的在线连接器</option>}
          {readyDevices.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>
        {!loading&&!readyDevices.length&&<p className="hint">{online?'当前连接器未报告生图能力，请升级 Windows 客户端并使用支持原生生图的 Codex CLI。':'请先打开 Windows 客户端并连接 Codex。'}</p>}
        <Field label="补充描述" hint="选填"><textarea rows={4} maxLength={1000} value={description}
            onChange={event=>setDescription(event.target.value)} placeholder="例如：强调三角肌中束，双臂保持微弯，严格保留器械及动作轨迹。"/></Field>
      </>}
      {active&&<p className="hint">生图可能需要几分钟。关闭此窗口后还可以重新打开查看；原图在确认应用前不会改变。</p>}
      {hasPreview&&<p className="hint">检查动作姿势、器械及肌群是否准确，再确认应用到公共动作库。原图会保留备份。</p>}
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

export function PublicExerciseImageUpload({exercise,onClose,onPublished}) {
  const [selected,setSelected] = useState(null);
  const [digest,setDigest] = useState('');
  const [error,setError] = useState('');
  const action=useAction();
  const {done}=useApp();
  useEffect(()=>{
    const ctrl=new AbortController();
    request(adminEndpoint+'/'+exercise.id+'/image',{signal:ctrl.signal}).then(result=>{
      if(!ctrl.signal.aborted)setDigest(result.digest);
    }).catch(err=>{if(!ctrl.signal.aborted)setError(err.message);});
    return()=>ctrl.abort();
  },[exercise.id]);
  async function choose(file) {
    setError('');setSelected(null);
    if(!file)return;
    if(file.size>5*1024*1024){setError('图片不能超过 5 MiB');return;}
    if(!['image/jpeg','image/png','image/gif','image/webp'].includes(file.type)){
      setError('仅支持 JPEG、PNG、GIF 或 WebP');return;
    }
    const data=await new Promise((resolve,reject)=>{
      const reader=new FileReader();reader.onload=()=>resolve(reader.result);
      reader.onerror=()=>reject(new Error('无法读取图片'));reader.readAsDataURL(file);
    }).catch(err=>{setError(err.message);return null;});
    if(data)setSelected(data);
  }
  async function save(){
    await request(adminEndpoint+'/'+exercise.id+'/image',{method:'POST',data:{image:selected,expectedDigest:digest}});
    done('公共配图已更新，历史训练保留');onPublished();
  }
  return <Modal title={'上传图片或动图 · '+exercise.name} onClose={onClose} wide busy={action.pending}>
    <div className="stack">
      <p className="hint">支持 JPEG、PNG、GIF、动图 WebP，最大 5 MiB。动图保留动画播放；确认后全体用户都可看到新图，原图留存备份。</p>
      <div className="exercise-image-compare">
        <section><h3>公共原图</h3><Thumb src={exercise.image} icon={Dumbbell} alt={exercise.name+'公共原图'}/></section>
        <section><h3>上传预览</h3>{selected?<img className="exercise-image-preview" src={selected} alt="待上传公共图片"/>:<div className="exercise-image-placeholder"><ImagePlus size={28}/><span>请选择图片</span></div>}</section>
      </div>
      <Field label="选择图片或动图"><input type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={event=>void choose(event.target.files?.[0])}/></Field>
      <Message error={action.error||error}/>
    </div>
    <footer className="exercise-admin-footer"><Button kind="ghost" onClick={onClose} disabled={action.pending}>取消</Button>
      <Button busy={action.pending} disabled={!selected||!digest} onClick={()=>action.run(save)}>确认替换公共配图</Button></footer>
  </Modal>;
}
