import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, ArrowUpRight, Check, Droplets, Dumbbell, Image as ImageIcon,
  Link2, Maximize2, Mic, Minus, Monitor, RefreshCw, Scale, Settings2, Square, Unplug, Utensils, X } from 'lucide-react';
import { request, today, useAction, useApp } from './api';
import { PhotoPicker, PromptInput, useDictation, VoiceWave } from './record-input';
import { Button, IconButton, Message } from './ui';
import './desktop-record.css';

const endpoint = '/api/desktop';
const kinds = { meals: '饮食', workouts: '训练', water: '饮水', body: '身体指标', profile: '个人档案', image: '资料库补图', nutrients: '营养数据', food_library: '食物库', exercise_library: '动作库', workout_edit: '历史训练修改' };
const receiptTools = { log_meal: 'meals', log_workout: 'workouts', log_water: 'water', log_body_metrics: 'body',
  update_body_profile: 'profile', add_library_image: 'image', update_meal_nutrients: 'nutrients',
  add_food: 'food_library', add_exercise: 'exercise_library', replace_workout_exercise: 'workout_edit' };
function receiptLabel(receipt, kind) {
  const labels = (receipt.tools || []).map(tool => kinds[receiptTools[tool]]).filter(Boolean);
  return [...new Set(labels)].join('、') || kinds[receipt.kind || kind] || '资料';
}

async function readImage(file) {
  // A phone photo can exceed the server's pixel limit even below 5 MB.
  const photo = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1920 / Math.max(photo.width, photo.height));
    if (scale < 1 || file.size > 5 * 1024 * 1024) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(photo.width * scale));
      canvas.height = Math.max(1, Math.round(photo.height * scale));
      canvas.getContext('2d').drawImage(photo, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', .9);
    }
  } finally {
    photo.close();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取这张照片'));
    reader.readAsDataURL(file);
  });
}

function useDesktopState(active = true) {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [deviceId, setDeviceId] = useState(() => sessionStorage.getItem('loopbody-desktop-device'));
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!active) {
      setState(null);
      setError(null);
      return;
    }
    setDeviceId(sessionStorage.getItem('loopbody-desktop-device'));
    const controller = new AbortController();
    let timer;
    async function load() {
      try {
        const data = await request(endpoint + '/state', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setState(data);
          setError(null);
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error);
        if (error.status === 404) return;
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 1000);
    }
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [revision, active]);
  const devices = state?.devices || [];
  const selected = devices.find(device => device.id === deviceId && device.online) || devices.find(device => device.online) || devices.find(device => device.id === deviceId) || devices[0];
  function selectDevice(id) {
    sessionStorage.setItem('loopbody-desktop-device', id);
    setDeviceId(id);
  }
  return { state, loadError: error?.message, disabled: error?.status === 404, devices, selected, selectDevice, refresh };
}

function RecordingUnavailable({ refresh, settings }) {
  return <div className="desktop-empty">
    <LoopDot/>
    <strong>AI 记录尚未启用</strong>
    <p>{settings ? '请先查看配置说明，启用服务后再连接电脑。' : '请在站点的 .env 中设置 BODY_DESKTOP_RECORDING_ENABLED=1，重启服务后再连接电脑。'}</p>
    {settings ? <a className="btn primary" href={settings}>去配置 <ArrowRight size={17}/></a> :
      <Button kind="secondary" icon={RefreshCw} onClick={() => refresh(value => value + 1)}>重新检查</Button>}
  </div>;
}

const connectorStates = {
  loading: ['正在检查', '正在读取本机连接状态…'],
  offline: ['未连接', '点击设置连接器，检测本机 Codex CLI 与登录状态。'],
  starting: ['连接中', '正在检查 Codex 登录状态和站点连接。'],
  reconnecting: ['自动重连中', '网络或模型连接暂时中断，正在自动恢复。也可打开连接器手动重连。'],
  online: ['已连接', '本机已连接，同账号手机可直接使用 AI 助手。'],
  busy: ['已连接 · 处理中', '电脑正在处理一条 AI 记录。'],
  error: ['连接异常', '打开连接器查看原因并重新连接。'],
};

function ConnectorArt() {
  return <svg className="connector-art" viewBox="0 23 360 220" fill="none" aria-hidden="true">
    {Array.from({ length: 48 }, (_, i) => <ellipse key={i} cx="180" cy="100"
      rx={110 - i * .85} ry={42 + i * .55} stroke="currentColor" strokeWidth=".85"
      transform={'rotate(' + (i * 2.9 - 54) + ' 180 100) translate(' + (i - 24) * 1.8 + ' 0)'}/>)}
  </svg>;
}

export function LocalConnector({ connector }) {
  const [phase, setPhase] = useState('loading');
  const action = useAction();
  useEffect(() => {
    let waiting = true;
    const unsubscribe = connector.subscribe(value => { waiting = false; setPhase(value); });
    connector.state().then(value => { if (waiting) setPhase(value); })
      .catch(() => { if (waiting) setPhase('error'); });
    return () => { waiting = false; unsubscribe(); };
  }, [connector]);
  const [label, description] = connectorStates[phase] || connectorStates.error;
  return <section className="local-connector" aria-labelledby="connector-title">
    <ConnectorArt/>
    <div className="connector-caption">
      <Monitor size={16}/> Windows
      <span data-phase={phase} role="status">{label}</span>
    </div>
    <h2 id="connector-title">本机 AI 连接器</h2>
    <p>{description}</p>
    <Button busy={action.pending} onClick={() => action.run(() => connector.open())}>
      {['online', 'busy'].includes(phase) ? '打开连接器' : '设置连接器'}<ArrowUpRight size={17}/>
    </Button>
    {action.error && <Message error="无法打开连接器，请从窗口菜单「LoopBody → 本机 AI 配置」重试。"/>}
  </section>;
}

export function DesktopDeviceSettings() {
  const { state, loadError, disabled, devices, selected, selectDevice, refresh } = useDesktopState();
  const action = useAction();
  if (disabled) return <section className="desktop-devices card"><RecordingUnavailable refresh={refresh}/></section>;
  return <section className="desktop-devices card">
    <div className="desktop-section-head">
      <span className="tile"><Monitor size={22}/></span>
      <div><h2>已连接的电脑</h2><p>同一 LoopBody 账号下自动同步，无需扫码。</p></div>
    </div>
    {loadError && <Message error={loadError}/>}
    {action.error && <Message error={action.error}/>}
    {!state && !loadError && <p role="status">正在读取连接状态…</p>}
    {state && !devices.length && <p>暂无连接。请打开 Windows 版 LoopBody，登录相同账号并点击「设置连接器 → 检测并连接」。</p>}
    {devices.map(device => <div className="desktop-device" key={device.id}>
      <label><input type="radio" name="desktop-device" checked={selected?.id === device.id}
        onChange={() => selectDevice(device.id)}/><span>{device.name}<small className={device.online ? 'online' : ''}>{device.online ? '已连接' : '电脑离线'}</small></span></label>
      <button type="button" disabled={action.pending} aria-label={'移除 ' + device.name} title="移除电脑" onClick={() => {
        if (window.confirm('移除 ' + device.name + '？聊天记录将保留。')) action.run(async () => {
          await request(endpoint + '/devices/' + encodeURIComponent(device.id), { method: 'DELETE', data: {} });
          refresh(value => value + 1);
        });
      }}><Unplug size={17}/></button>
    </div>)}
  </section>;
}

function LoopDot({ thinking = false }) {
  return <span className={'loop-dot' + (thinking ? ' thinking' : '')} aria-hidden="true">
    <svg viewBox="0 0 100 100"><path d="M32 6H55L32 58Q25 74 51 68C26 94 -4 88 12 52Z M51 34C80 17 112 40 84 75C72 89 52 95 24 92C65 86 84 37 51 34Z"/></svg>
  </span>;
}

const prompts = [
  [Utensils, '饮食', '早餐吃了'],
  [Dumbbell, '训练', '完成了'],
  [Droplets, '饮水', '喝了'],
  [Scale, '体重', '体重是']
];

function useDotPosition() {
  const drag = useRef(null);
  const [point, setPoint] = useState(null);
  function start(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const box = element.getBoundingClientRect();
    drag.current = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
  }
  function move(event) {
    const origin = drag.current;
    if (!origin || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (!origin.moved && Math.hypot(dx, dy) < 5) return;
    origin.moved = true;
    setPoint({ x: origin.left + dx, y: origin.top + dy });
  }
  return {
    style: point && { '--dot-x': point.x + 'px', '--dot-y': point.y + 'px' },
    events: {
      onPointerDown: start, onPointerMove: move,
      onClickCapture: event => {
        if (event.detail && drag.current?.moved) event.stopPropagation();
      }
    }
  };
}

function ConversationItem({ message }) {
  const { receipt, status, text, reply, error, liveProgress } = message;
  const waiting = ['queued', 'running', 'pending'].includes(status);
  const [typed, setTyped] = useState(waiting ? '' : reply);
  const answer = useRef(null);
  useEffect(() => {
    if (waiting) { setTyped(reply || ''); return; }
    if (!reply || typed === reply) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTyped(reply);
      return;
    }
    const letters = Array.from(reply);
    const start = performance.now();
    const duration = Math.min(2400, letters.length * 34);
    let frame;
    function type(now) {
      const count = Math.min(letters.length, Math.ceil(letters.length * (now - start) / duration));
      const thread = answer.current?.closest('.desktop-messages');
      if (thread && thread.scrollHeight - thread.clientHeight - thread.scrollTop < 42) thread.scrollTop = thread.scrollHeight;
      setTyped(letters.slice(0, count).join(''));
      if (count < letters.length) frame = requestAnimationFrame(type);
    }
    frame = requestAnimationFrame(type);
    return () => cancelAnimationFrame(frame);
  }, [waiting, reply]);
  return <article className="desktop-message">
    <p className="desktop-user-message">{text || <><ImageIcon size={16}/> 发送了一张照片</>}</p>
    <div className="desktop-answer">
      <LoopDot thinking={waiting}/>
      <div>
        {waiting && <details className="desktop-live-progress">
            <summary><small role="status">{liveProgress?.at(-1)?.kind !== 'summary' && liveProgress?.at(-1)?.text ||
              (status === 'running' ? '正在整理记录…' : '等待电脑响应…')} · 查看执行过程</small></summary>
            <ol aria-label="实时执行步骤">
              {(liveProgress?.length ? liveProgress : [{ kind: 'step', text: status === 'running' ? '正在准备 Codex 会话' : '等待电脑响应' }])
                .map((event, index) => <li key={index} data-kind={event.kind}>
                  {event.kind === 'summary' && <span className="desktop-progress-label">思考摘要</span>}
                  <span>{event.text}</span>
                </li>)}
            </ol>
          </details>}
        {status === 'cancelled' && <small>已停止，未保存记录</small>}
        {reply && <p ref={answer} className={typed !== reply ? 'record-typing' : ''} aria-label={reply}>{typed}</p>}
        {['failed', 'error'].includes(status) && <Message error={error || '处理失败，请检查电脑状态后重试'}/>}
        {receipt && !waiting && typed === reply && <span className="desktop-receipt"><Check size={15}/>已记入{receiptLabel(receipt, message.kind)}</span>}
      </div>
    </div>
  </article>;
}

export function DesktopRecord({ onSaved }) {
  const { date, page, modal } = useApp();
  const full = page === 'ai-record';
  const canFloat = ['home', 'training'].includes(page);
  const dot = useDotPosition();
  const [expanded, setExpanded] = useState(false);
  const [jobId, setJobId] = useState(null);
  const visible = full || (canFloat && expanded);
  const { state, loadError, disabled, selected, refresh } = useDesktopState(visible || !!jobId);
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [image, setImage] = useState('');
  const [fileError, setFileError] = useState('');
  const action = useAction();
  const thread = useRef(null);
  const panel = useRef(null);
  const launcher = useRef(null);
  const input = useRef(null);
  const voice = useDictation(visible && !!selected && !disabled, input, setText);
  const sendAttempt = useRef(null);
  useEffect(() => {
    if (!file) { setImage(''); return; }
    let current = true;
    readImage(file).then(value => { if (current) setImage(value); })
      .catch(() => { if (current) { setFileError('无法读取这张照片，请重新选择'); setFile(null); } });
    return () => { current = false; };
  }, [file]);

  const messages = state?.messages || [];
  const last = messages.at(-1);
  const job = messages.find(item => item.id === jobId);
  const activeJob = jobId || messages.find(item => item.auto_save && item.device_id === selected?.id &&
    ['pending', 'running'].includes(item.status))?.id;
  useEffect(() => {
    if (!job || !['done', 'error', 'failed', 'cancelled'].includes(job.status)) return;
    setJobId(null);
    if (job.receipt) onSaved();
  }, [job, onSaved]);
  useEffect(() => {
    if (thread.current && last) thread.current.scrollTop = thread.current.scrollHeight;
  }, [visible, full, last?.id, last?.status, last?.reply]);
  useEffect(() => {
    if (!canFloat) setExpanded(false);
  }, [canFloat]);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!visible || !viewport) return;
    const element = panel.current;
    function fitKeyboard() {
      const keyboard = window.innerHeight - viewport.height;
      const shown = viewport.scale === 1 && keyboard > 100;
      element.toggleAttribute('data-keyboard', shown);
      if (shown) {
        element.style.setProperty('--chat-height', viewport.height + 'px');
        element.style.setProperty('--chat-top', viewport.offsetTop + 'px');
      } else {
        element.style.removeProperty('--chat-height');
        element.style.removeProperty('--chat-top');
      }
    }
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    viewport.addEventListener('scroll', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      viewport.removeEventListener('scroll', fitKeyboard);
    };
  }, [visible]);
  useEffect(() => {
    if (!expanded || full || modal) return;
    panel.current?.focus({ preventScroll: true });
    function dismiss(event) {
      if (event.key === 'Escape' && !event.isComposing && !panel.current?.querySelector('dialog[open]')) setExpanded(false);
    }
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('keydown', dismiss);
      launcher.current?.focus({ preventScroll: true });
    };
  }, [expanded, full, modal]);

  if (!visible) return canFloat && <button ref={launcher} className="desktop-record-shortcut" type="button"
    {...dot.events} style={dot.style} data-moved={dot.style ? '' : undefined} aria-label="打开 AI 记录浮窗" title="AI 记录 · 拖动可移动"
    aria-haspopup="dialog" onClick={() => setExpanded(true)}>
    <LoopDot thinking={!!jobId}/>
  </button>;

  const ready = selected?.online && !loadError;
  const locked = action.pending || voice.listening;
  const canSend = ready && !activeJob && !locked && (text.trim() || image) && !(file && !image);
  const settings = '#assistants/' + date;
  function stopReply() {
    action.run(async () => {
      try {
        await request(endpoint + '/messages/' + encodeURIComponent(activeJob) + '/cancel', { method: 'POST', data: {} });
        setJobId(null);
      } finally {
        refresh(value => value + 1);
      }
    });
  }
  function send(event) {
    event.preventDefault();
    if (!canSend) return;
    action.run(async () => {
      const payload = { deviceId: selected.id, kind: 'auto', date: today(), autoSave: true, text: text.trim(), ...(image ? { image } : {}) };
      const previous = sendAttempt.current;
      const requestId = previous && Object.keys(payload).every(key => payload[key] === previous.payload[key])
        && payload.image === previous.payload.image ? previous.requestId : crypto.randomUUID();
      sendAttempt.current = { payload, requestId };
      const result = await request(endpoint + '/messages', { method: 'POST', data: { ...payload, requestId } });
      sendAttempt.current = null;
      setJobId(result.id);
      setText('');
      voice.clearHint();
      setFile(null);
      setImage('');
      setFileError('');
      refresh(value => value + 1);
    });
  }
  function attach(next) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(next.type) || next.size > 25 * 1024 * 1024) {
      setFileError('请选择 25 MB 以内的 JPG、PNG 或 WebP 图片');
      return;
    }
    setFileError('');
    setImage('');
    setFile(next);
  }
  const Title = full ? 'h1' : 'h2';
  return <section className={'desktop-record' + (full ? '' : ' desktop-float')} ref={panel} style={full ? undefined : dot.style}
    role={full ? undefined : 'dialog'} data-moved={dot.style ? '' : undefined} tabIndex={-1} aria-label="AI 记录">
    <header className="desktop-record-head">
      <Title>AI 记录</Title>
      {selected && !loadError && <span className="desktop-presence" title={selected.name}>
        <i className={ready ? 'online' : ''}/><span>{selected.name}</span>{ready ? '在线' : '离线'}
      </span>}
      <a className="desktop-config-link" href={settings}><Settings2 size={16}/>AI 配置</a>
      {!full && <>
        <a className="icon-btn" href={'#ai-record/' + date} aria-label="展开完整对话" title="展开完整对话"><Maximize2 size={17}/></a>
        <IconButton icon={Minus} label="收起 AI 记录" onClick={() => setExpanded(false)}/>
      </>}
    </header>
    {disabled ? <RecordingUnavailable refresh={refresh} settings={settings}/> : <>
    <div className="desktop-messages" ref={thread} role="log" aria-label="记录对话">
      {!state && !loadError && <div className="desktop-empty" role="status"><LoopDot thinking/>正在读取对话…</div>}
      {state && !loadError && !messages.length && <div className="desktop-empty">
        <LoopDot/>
        <strong>{selected ? '想记点什么？' : '先配置 AI 记录'}</strong>
        <p>{selected ? '发一张照片，或用一句话记下饮食和运动。' : '连接一台运行 Codex CLI 的 Windows 电脑，就能用文字或照片记录饮食和训练。'}</p>
        {!selected ? <a className="btn primary" href={settings}>去配置 <ArrowRight size={17}/></a> :
          <div className="desktop-prompts">{prompts.map(([Icon, label, prefix]) =>
            <button type="button" key={label} disabled={locked} onClick={() => {
              setText(value => ((value ? value + '，' : '') + prefix).slice(0, 4000));
              input.current.focus();
            }}><Icon size={17}/>{label}</button>)}</div>}
      </div>}
      {messages.map(message => <ConversationItem key={message.id} message={message}/>)}
    </div>
    {loadError && <div className="desktop-notice"><Message error={loadError}/><Button kind="ghost" icon={RefreshCw} onClick={() => refresh(value => value + 1)}>重试</Button></div>}
    {state && !ready && !loadError && (selected || messages.length > 0) &&
      <div className="desktop-notice">{selected ? '请在 Windows 端连接 Codex' : '请先在 Windows 端连接 Codex'}<a href={settings}>{selected ? '切换电脑' : '去配置'}</a></div>}
    {selected && <form className="desktop-composer" onSubmit={send}>
      <Message error={action.error || fileError}/>
      {voice.hint && <small role="status">{voice.hint}</small>}
      <div className="desktop-input">
        {file && <div className="desktop-attachment">{image && <img src={image} alt="待发送的照片"/>}<span>{file.name}</span>
          <IconButton icon={X} label="移除照片" disabled={action.pending} onClick={() => { setFile(null); setImage(''); setFileError(''); }}/></div>}
        <PromptInput input={input} text={text} readOnly={locked} onSend={send}
          onChange={value => { setText(value); voice.clearHint(); }}
          placeholder={voice.listening ? '请说话…' : page === 'training' ? '做了哪些动作，几组几次？' : '写下饮食、训练或身体变化…'}/>
        <div className="desktop-send">
          {voice.listening ? <>
            <IconButton icon={X} label="取消听写" size={21} onClick={voice.discard}/>
            {voice.started ? <VoiceWave speaking={voice.speaking}/> : <span className="grow" role="status">正在开启麦克风…</span>}
            <IconButton icon={Check} label="完成听写" className="record-finish" size={21} onClick={voice.toggle}/>
          </> : <>
            <PhotoPicker onPhoto={attach} disabled={locked}/>
            <IconButton icon={Mic} label="语音转文字" className="record-mic" size={20}
              disabled={action.pending || !!activeJob} onClick={voice.toggle}/>
            {activeJob ? <IconButton icon={Square} label="停止回答" className="record-stop" size={16}
              disabled={action.pending} onClick={stopReply}/> :
              <Button type="submit" icon={ArrowUp} aria-label="发送" title="发送" disabled={!canSend} busy={action.pending}/>}
          </>}
        </div>
      </div>
      <small>{voice.listening ? '浏览器正在转写语音，停止后可编辑文字' : '记录自动保存 · 文字和照片由模型服务处理'}</small>
    </form>}
    </>}
  </section>;
}
