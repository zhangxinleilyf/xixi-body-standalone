import { useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, MessageSquareText, ImagePlus, X, RefreshCw, ChevronLeft, ChevronRight, Pencil, Clock3, CircleCheck, Wrench, AlertCircle } from 'lucide-react';
import { request, useApp } from './api';
import { Button, Modal } from './ui';
import { compressRecordImage } from './record-image';
import { clipboardImages, feedbackUploadFiles, MAX_FEEDBACK_SCREENSHOTS } from './feedback-attachments';
import './feedback.css';

const BASE = '/api/feedback';
const ADMIN = '/api/admin/feedback';
const ANALYSIS = {pending:'待分析',running:'AI 分析中',failed:'分析暂未成功',analyzed:'已分析'};
const STATUS = {pending:'待处理',processing:'处理中',resolved:'已完成'};
const date = value => value ? new Date(value * 1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '';
const summarizedStatus = entry => entry.analysis_status !== 'analyzed' ? (entry.analysis_status==='pending'?'analysis-pending':entry.analysis_status) :
  entry.issues.every(i=>i.status==='resolved') ? 'resolved' : entry.issues.some(i=>i.status!=='pending') ? 'processing' : 'open';

function Status({status}) {
  const Icon = status==='resolved' ? CircleCheck : status==='processing' ? Wrench : status==='failed' ? AlertCircle : Clock3;
  return <span className={'feedback-status status-'+status}><Icon size={14}/>{status==='open'?'待处理':status==='analysis-pending'?'待分析':STATUS[status]||ANALYSIS[status]}</span>;
}

function Screenshots({items=[],onRemove,onPreview}) {
  if (!items.length) return null;
  return <div className="feedback-screenshots">{items.map((a,i)=><div key={a.id} className="feedback-shot">
    <button type="button" className="feedback-shot-button" onClick={()=>onPreview?.(a)} aria-label={'查看截图 '+(i+1)}><img src={a.url} loading="lazy" alt={'问题截图 '+(i+1)}/></button>
    {onRemove&&<button className="feedback-shot-remove" type="button" onClick={()=>onRemove(a.id)} aria-label={'移除截图 '+(i+1)}><X size={15}/></button>}
  </div>)}</div>;
}
function ScreenshotPreview({image,close}) {
  if(!image) return null;
  return <Modal title="问题截图" onClose={close} wide><img className="feedback-shot-preview" src={image.url} alt="问题截图"/></Modal>;
}
function FeedbackForm({entry,close,save}) {
  const [text,setText]=useState(entry?.text||'');
  const [attachments,setAttachments]=useState(entry?.attachments||[]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [preview,setPreview]=useState(null);
  const input=useRef(null), lock=useRef(false);
  const clientId=useRef(globalThis.crypto?.randomUUID?.()||Math.random().toString(36).slice(2));
  async function upload(files) {
    if(lock.current) return;
    let chosen;
    try { chosen=feedbackUploadFiles(files,attachments.length); }
    catch(e) { setError(e.message); if(input.current)input.current.value=''; return; }
    if(!chosen.length)return;
    lock.current=true;setBusy(true);setError('');
    try {
      for(const file of chosen){
        let image=await compressRecordImage(file,220000);
        const post=()=>request(BASE+'/uploads',{method:'POST',data:{imageBase64:image.split(',')[1]}});
        let res;
        try { res=await post(); } catch(e) { if(e.status!==413) throw e; image=await compressRecordImage(file,100000); res=await post(); }
        setAttachments(old=>[...old,res.attachment]);
      }
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);if(input.current)input.current.value='';}
  }
  function paste(e) {
    const images=clipboardImages(e.clipboardData);
    if(!images.length)return;
    // Screenshot-only paste attaches the image; mixed clipboard content keeps normal text insertion.
    if(!e.clipboardData?.getData('text/plain')) e.preventDefault();
    upload(images);
  }
  async function submit(e){
    e.preventDefault();
    if(lock.current||!text.trim())return;
    lock.current=true;setBusy(true);setError('');
    try{
      await request(entry?BASE+'/'+entry.id:BASE,{method:entry?'PATCH':'POST',
        data:{text,attachmentIds:attachments.map(a=>a.id),...(entry?{expectedRevision:entry.revision}:{clientId:clientId.current})}});
      save();close();
    }catch(e){setError(e.status===409?'这条反馈状态已变化，请关闭并刷新后重试。':e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  return <>
    <Modal title={entry?'编辑反馈':'提交问题反馈'} onClose={close} busy={busy}>
      <form onSubmit={submit} className="feedback-form">
        <p className="feedback-muted">描述你遇到的问题，可附截图。系统会使用已配置的 AI 免费拆解问题，原文和每次修改均会保留，截图仅你和管理员可见。请勿上传密码、密钥等隐私内容。</p>
        <label htmlFor="feedback-text">问题描述</label>
        <textarea id="feedback-text" rows="6" maxLength={3000} value={text} onChange={e=>setText(e.target.value)} onPaste={paste} aria-describedby="feedback-paste-tip" required disabled={busy} placeholder="发生了什么？你期待怎样的结果？可一次填写多个问题。"/>
        <div className="feedback-input-meta"><small id="feedback-paste-tip">支持直接粘贴截图（Ctrl+V）</small><span>{text.length}/3000</span></div>
        <section className="feedback-upload-panel" aria-label="问题截图附件">
          <div className="feedback-upload-label"><b>问题截图 <small>选填</small></b><span>{attachments.length}/{MAX_FEEDBACK_SCREENSHOTS}</span></div>
          <Screenshots items={attachments} onRemove={busy?null:id=>setAttachments(old=>old.filter(a=>a.id!==id))} onPreview={setPreview}/>
          {/* The Android wrapper only accepts single-file chooser mode; users can add up to four screenshots sequentially. */}
          <input className="feedback-file-input" type="file" accept="image/png,image/jpeg,image/webp" multiple={!/Android/i.test(navigator.userAgent)} hidden ref={input} onChange={e=>upload(e.target.files)}/>
          {attachments.length<MAX_FEEDBACK_SCREENSHOTS&&<button type="button" className="feedback-upload-tile" disabled={busy} onClick={()=>input.current.click()}>
            <span className="feedback-upload-icon"><ImagePlus size={23}/></span>
            <span className="feedback-upload-copy"><b>{busy?'正在处理…':'添加截图'}</b><small>选择图片或在描述框中粘贴 · PNG / JPG / WebP</small></span>
          </button>}
        </section>
        {error&&<p role="alert" className="feedback-error">{error}</p>}
        <footer><Button kind="ghost" disabled={busy} onClick={close}>取消</Button><Button type="submit" busy={busy} disabled={!text.trim()}>{entry?'保存修改':'提交反馈'}</Button></footer>
      </form>
    </Modal>
    <ScreenshotPreview image={preview} close={()=>setPreview(null)}/>
  </>;
}
function IssueEditor({issue,feedbackId,close,save}){
  const [form,setForm]=useState({title:issue.title||'',description:issue.description||'',category:issue.category||'其他',status:issue.status==='resolved'?'processing':issue.status||'pending',fixTag:issue.fix_tag||'',note:issue.note||''});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const set = (k,v)=>setForm(f=>({...f,[k]:v}));
  async function submit(e){
    e.preventDefault(); if(busy)return;
    setBusy(true);setError('');
    try {await request(issue.id?ADMIN+'/issues/'+issue.id:ADMIN+'/'+feedbackId+'/issues',{method:issue.id?'PATCH':'POST',data:{...form,fixTag:form.fixTag.trim()||null,note:form.note.trim()||null,confirm:true}});save();close();}
    catch(e){setError(e.message);} finally{setBusy(false);}
  }
  return <Modal title={issue.id?"编辑拆解问题":"补充拆解问题"} onClose={close} busy={busy}><form className="feedback-form" onSubmit={submit}>
    <label>问题标题<input value={form.title} maxLength={100} onChange={e=>set('title',e.target.value)} required/></label>
    <label>问题描述<textarea rows="3" value={form.description} maxLength={1000} onChange={e=>set('description',e.target.value)} required/></label>
    <label>分类<input value={form.category} maxLength={50} onChange={e=>set('category',e.target.value)} required/></label>
    {issue.id&&<><label>处理状态<select value={form.status} onChange={e=>set('status',e.target.value)}><option value="pending">待处理</option><option value="processing">处理中</option></select></label>
    <label>修复版本标签<input placeholder="例如 1.2.0" value={form.fixTag} maxLength={80} onChange={e=>set('fixTag',e.target.value)}/></label>
    <p className="feedback-muted">关联修复标签后保持处理中；系统验证该版本部署成功后，自动转为已完成。回滚至不包含修复的版本会自动重新进入处理中。</p>
    <label>处理说明（用户可见）<textarea rows="3" value={form.note} maxLength={2000} onChange={e=>set('note',e.target.value)}/></label></>}
    {error&&<p role="alert" className="feedback-error">{error}</p>}
    <footer><Button kind="ghost" disabled={busy} onClick={close}>取消</Button><Button type="submit" busy={busy}>确认保存</Button></footer>
  </form></Modal>;
}
function Detail({entry,admin,close,reload,edit}) {
  const [data,setData]=useState(entry),[error,setError]=useState(''),[preview,setPreview]=useState(null),
        [issue,setIssue]=useState(null),[busy,setBusy]=useState(false),[versions,setVersions]=useState(false);
  const path=(admin?ADMIN:BASE)+'/'+entry.id;
  async function refresh(){try{const res=await request(path);setData(res.feedback);setError('');}catch(e){setError(e.message);}}
  useEffect(()=>{refresh();const timer=setInterval(refresh,10000);return()=>clearInterval(timer);},[path]);
  async function retry(){
    setBusy(true);setError('');
    try{await request(path+'/retry',{method:'POST',data:{}});await refresh();reload();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <>
    <Modal title="反馈详情" onClose={close} wide busy={busy}>
      <div className="feedback-detail">
        <div className="feedback-detail-meta"><small>{date(data.created_at)}{admin&&data.user?' · '+(data.user.display_name||data.user.username):''}</small><Status status={summarizedStatus(data)}/></div>
        <section className="feedback-section"><h3>反馈原文</h3><p className="feedback-text">{data.text}</p><Screenshots items={data.attachments} onPreview={setPreview}/>
        {data.revision>1&&<button type="button" className="text-button" onClick={()=>setVersions(v=>!v)}>{versions?'收起':'查看'}修改历史（{data.revision}版）</button>}
        {versions&&data.revisions?.map(r=><div className="feedback-revision" key={r.revision}><small>第{r.revision}版 · {date(r.created_at)}</small><p className="feedback-text">{r.text}</p><Screenshots items={r.attachments} onPreview={setPreview}/></div>)}
        </section>
        {data.analysis_status==='analyzed'?<section className="feedback-section"><h3>拆解问题 <small>{data.issues.length}项</small></h3>
          {data.issues.map(i=><article className="feedback-issue" key={i.id}><div className="feedback-issue-head"><span className="feedback-category">{i.category}</span><Status status={i.status}/></div><h4>{i.title}</h4><p className="feedback-text">{i.description}</p>
          {i.fix_tag&&<small className="feedback-muted">修复版本：{i.fix_tag}</small>}{i.note&&<p className="feedback-text feedback-note">处理说明：{i.note}</p>}
          {i.resolved_at&&<small className="feedback-muted">上线时间：{date(i.resolved_at)}</small>}
          {admin&&<Button kind="secondary" icon={Pencil} onClick={()=>setIssue(i)}>编辑问题</Button>}</article>)}
          {admin&&<Button kind="secondary" icon={MessageSquarePlus} onClick={()=>setIssue({})}>补充问题</Button>}
        </section>:<section className="feedback-state"><Status status={data.analysis_status==='pending'?'analysis-pending':data.analysis_status}/><p>{data.analysis_status==='failed'?'暂时无法完成分析，反馈原文已保存。':'AI 完成拆解后，你可以查看每项问题及处理状态。'}</p></section>}
        {error&&<p role="alert" className="feedback-error">{error}</p>}
      </div>
      <footer>{admin&&data.analysis_status==='failed'&&<Button icon={RefreshCw} busy={busy} onClick={retry}>重新分析</Button>}
        {!admin&&data.analysis_status!=='analyzed'&&<Button icon={Pencil} onClick={()=>edit(data)}>编辑反馈</Button>}<Button kind="secondary" onClick={close}>关闭</Button></footer>
    </Modal>
    <ScreenshotPreview image={preview} close={()=>setPreview(null)}/>
    {issue&&<IssueEditor issue={issue} feedbackId={data.id} close={()=>setIssue(null)} save={()=>{refresh();reload();}}/>}
  </>;
}

function Page({admin=false}){
  const {user}=useApp();
  const [state,setState]=useState({items:[],total:0}),[error,setError]=useState(''),[loading,setLoading]=useState(true),[page,setPage]=useState(0);
  const [compose,setCompose]=useState(null),[detail,setDetail]=useState(null),[filter,setFilter]=useState('all');
  const base=admin?ADMIN:BASE;
  const limit=20;
  const seq=useRef(0);
  async function load(){
    const generation=++seq.current;
    try{const res=await request(base+'?limit='+limit+'&offset='+page*limit);if(generation===seq.current){setState(res);setError('');}}
    catch(e){if(generation===seq.current)setError(e.message);}finally{if(generation===seq.current)setLoading(false);}
  }
  useEffect(()=>{setLoading(true);load();const interval=setInterval(load,10000);return()=>{clearInterval(interval);seq.current++;};},[base,page,user?.username]);
  const visible=state.items.filter(i=>filter==='all'||summarizedStatus(i)===filter||(filter==='analysis'&&i.analysis_status!=='analyzed'));
  return <div className="feedback-page">
    <section className="feedback-hero"><div className="feedback-hero-icon"><MessageSquareText size={27}/></div><div className="feedback-hero-copy"><h1>{admin?'问题反馈管理':'问题反馈'}</h1><p>{admin?'查看所有用户的原文、AI 拆解及实际部署状态。':'报告问题和建议，实时查看处理进度。问题反馈免费，不消耗你的会员额度。'}</p></div>
      {!admin&&<Button icon={MessageSquarePlus} onClick={()=>setCompose({})}>提交反馈</Button>}
      {admin&&<Button kind="secondary" icon={RefreshCw} onClick={load}>刷新</Button>}
    </section>
    <div className="feedback-list-header"><div><h2>{admin?'全部反馈':'我的反馈'}</h2><small>共 {state.total} 条</small></div><select aria-label="筛选当前页反馈" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部状态</option><option value="analysis">待分析 / 分析中</option><option value="open">待处理</option><option value="processing">处理中</option><option value="resolved">已完成</option></select></div>
    {error&&<p role="alert" className="feedback-error">{error}<Button kind="ghost" onClick={load}>重试</Button></p>}
    {!error&&loading?<p className="feedback-empty" role="status">正在读取反馈…</p>:!visible.length?<div className="feedback-empty"><MessageSquareText size={34}/><b>{state.total?'当前页没有对应状态的反馈':'暂时没有反馈'}</b><p>{admin?'新反馈提交后会显示在这里。':'提交后可在这里查看你的反馈状态。'}</p></div>:<div className="feedback-cards">
      {visible.map(entry=><button type="button" key={entry.id} className="feedback-card" onClick={()=>setDetail(entry)}>
        <div className="feedback-card-top"><small>{date(entry.created_at)}{admin&&entry.user?' · '+(entry.user.display_name||entry.user.username):''}</small><Status status={summarizedStatus(entry)}/></div>
        <h3>{entry.text}</h3><div className="feedback-card-bottom"><small>{entry.analysis_status==='analyzed'?'拆解为 '+entry.issues.length+' 个问题 · 已完成 '+entry.issues.filter(i=>i.status==='resolved').length+' 个':'保留原文 · 等待分析结果'}</small>{entry.attachments.length>0&&<small>{entry.attachments.length} 张截图</small>}<ChevronRight size={18}/></div>
      </button>)}
    </div>}
    {state.total>limit&&<div className="feedback-pagination"><Button kind="secondary" icon={ChevronLeft} disabled={page===0} onClick={()=>setPage(p=>p-1)}>上一页</Button><span>{page+1} / {Math.ceil(state.total/limit)}</span><Button kind="secondary" disabled={(page+1)*limit>=state.total} onClick={()=>setPage(p=>p+1)}>下一页</Button></div>}
    {compose&&<FeedbackForm entry={compose.id?compose:null} close={()=>setCompose(null)} save={load}/>}
    {detail&&<Detail entry={detail} admin={admin} close={()=>setDetail(null)} reload={load} edit={d=>{setDetail(null);setCompose(d);}}/>}
  </div>;
}
export function FeedbackPage(){return <Page/>;}
export function FeedbackAdminPage(){return <Page admin/>;}
