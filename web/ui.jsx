import { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Eye, EyeOff, LoaderCircle, RefreshCw, X } from 'lucide-react';
import { API, useAction, useApp } from './api';
import brand from './brand.svg';

export function Brand() {
  return <img className="brand" src={brand} width="499" height="100" alt="Loop Body"/>;
}

export function IconButton({ label, icon: Icon, size = 18, className = '', ...props }) {
  return <button type="button" className={'icon-btn ' + className} aria-label={label} title={label} {...props}>
    <Icon size={size}/>
  </button>;
}

export function Button({ children, icon: Icon, kind = 'primary', busy, className = '', disabled, ...props }) {
  return <button type="button" className={'btn ' + kind + ' ' + className} disabled={busy || disabled} {...props}>
    {busy ? <LoaderCircle className="spinner" size={18}/> : Icon && <Icon size={18}/>}
    {children}
  </button>;
}

export function Field({ label, children, hint, className = '' }) {
  return <label className={'field ' + className}>
    <span className="field-label">{label}{hint && <small>{hint}</small>}</span>
    {children}
  </label>;
}

export function NumberField({ label, hint, unit, className, ...props }) {
  return <Field label={label} hint={hint} className={className}>
    <span className="input-box">
      <input type="number" inputMode="decimal" step="0.1" min="0" {...props}/>
      {unit && <span className="suffix">{unit}</span>}
    </span>
  </Field>;
}

export function PasswordInput({ icon: Icon, ...props }) {
  const [show, setShow] = useState(false);
  return <span className="input-box">
    {Icon && <Icon size={19}/>}
    <input type={show ? 'text' : 'password'} required maxLength={256} {...props}/>
    <IconButton label={show ? '隐藏密码' : '显示密码'} icon={show ? EyeOff : Eye}
      onClick={e => { e.preventDefault(); setShow(v => !v); }}/>
  </span>;
}

export function Message({ error, children }) {
  if (!error && !children) return null;
  return <div className={error ? 'message error' : 'message'} role={error ? 'alert' : 'status'}>
    {error && <AlertCircle size={17}/>}{error || children}
  </div>;
}

export function Load({ state, children }) {
  if (state.error) return <div className="empty state-box" role="alert">
    <span>{state.error}</span><Button kind="soft" icon={RefreshCw} onClick={state.retry}>重新加载</Button>
  </div>;
  if (!state.data) return <div className="empty state-box" role="status"><LoaderCircle className="spinner" size={26}/>正在读取…</div>;
  return children(state.data);
}

export function Empty({ icon: Icon, title, note, action }) {
  return <div className="empty">
    <span className="empty-icon"><Icon size={26}/></span>
    <strong>{title}</strong>
    {note && <p>{note}</p>}
    {action}
  </div>;
}

export function Modal({ title, children, onClose, wide = false, busy = false }) {
  const ref = useRef(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    el.showModal();
    el.querySelector('[data-focus]')?.focus();
    return () => { el.close(); document.body.style.overflow = previous; };
  }, []);
  function close() { if (!busy) onClose(); }
  // A drag that starts inside a field and releases on the dialog backdrop
  // can dispatch a click whose target is the dialog itself. Never use such
  // clicks as dismissal: partially entered records must survive mouse/scroll.
  return <dialog ref={ref} aria-labelledby={id} className={wide ? 'wide' : ''} closedby="closerequest"
    onCancel={e => { e.preventDefault(); close(); }}>
    <div className="dialog-inner">
      <header><h2 id={id}>{title}</h2><IconButton label="关闭" icon={X} disabled={busy} onClick={close}/></header>
      {children}
    </div>
  </dialog>;
}

export function FormModal({ title, submit = '保存', onSave, children, onClose, wide, danger, secondary, disabled }) {
  const { close } = useApp();
  const { run, error, pending } = useAction();
  const cancel = onClose || close;
  return <Modal title={title} onClose={cancel} wide={wide} busy={pending}>
    <form onSubmit={e => {
      e.preventDefault();
      const fields = Object.fromEntries(new FormData(e.currentTarget));
      run(() => onSave(fields));
    }}>
      <div className="stack">{children}</div>
      <Message error={error}/>
      <footer>{secondary}<span className="grow"/>
        <Button kind="ghost" onClick={cancel} disabled={pending}>取消</Button>
        <Button type="submit" busy={pending} kind={danger ? 'danger' : 'primary'} disabled={disabled}>{submit}</Button>
      </footer>
    </form>
  </Modal>;
}

// 长列表只请求视口附近的图片。切换页面时立即停止观察，避免在退出后补发请求。
const thumbs = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    thumbs.unobserve(target);
    target.src = target.dataset.src;
  }
}, { rootMargin: '140px' });

function observeThumb(image) {
  if (thumbs) thumbs.observe(image);
  else image.src = image.dataset.src;
  return () => {
    thumbs?.unobserve(image);
    image.removeAttribute('src');
  };
}

export function Thumb({ src, icon: Icon, alt = '', className = '' }) {
  const [failed, setFailed] = useState('');
  return src && failed !== src
    ? <img key={src} ref={observeThumb} className={'thumb ' + className} alt={alt} data-src={src.startsWith('/api/') ? src.slice(1) : API + src} onError={() => setFailed(src)}/>
    : <span className={'thumb fallback ' + className}><Icon size={22}/></span>;
}

export function Heading({ title, description, children }) {
  return <div className="page-header">
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
    <div className="page-actions">{children}</div>
  </div>;
}

export function Segments({ options, selected, onChange, label }) {
  return <div className="segments" role="group" aria-label={label}>{Object.entries(options).map(([key, value]) =>
    <button type="button" key={key} aria-pressed={selected === key} onClick={() => onChange(key)}>{value}</button>)}</div>;
}

export function LinkButton({ children, onClick }) {
  return <button type="button" className="link-btn" onClick={onClick}>{children}<ArrowRight size={15}/></button>;
}
