import { useEffect, useRef, useState } from 'react';
import { Camera, Image as ImageIcon, Plus } from 'lucide-react';
import { Button, IconButton, Message, Modal } from './ui';
import { requestCamera } from './agent-pairing';

function CameraPreview({ onClose, onPhoto }) {
  const video = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let closed = false;
    const stream = requestCamera();
    stream.then(value => {
      if (closed) return;
      if (value) video.current.srcObject = value;
      else setError('无法打开摄像头，请检查相机权限，或从相册选择照片。');
    });
    return () => {
      closed = true;
      stream.then(value => value?.getTracks().forEach(track => track.stop()));
    };
  }, []);
  function capture() {
    const source = video.current;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1920 / Math.max(source.videoWidth, source.videoHeight));
    canvas.width = source.videoWidth * scale;
    canvas.height = source.videoHeight * scale;
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
      if (!video.current) return;
      if (!blob) return setError('拍照失败，请重试。');
      onPhoto(new File([blob], '拍照.jpg', { type: 'image/jpeg' }));
      onClose();
    }, 'image/jpeg', .9);
  }
  return <Modal title="拍照" onClose={onClose}>
    <Message error={error}/>
    <video className="record-camera" hidden={!!error} ref={video} autoPlay muted playsInline
      onPlaying={() => setReady(true)} onError={() => setError('无法预览相机，请重新打开。')}/>
    <footer><Button kind="secondary" onClick={onClose}>取消</Button>
      <Button icon={Camera} disabled={!ready || !!error} onClick={capture}>拍摄</Button></footer>
  </Modal>;
}

export function PhotoPicker({ onPhoto, disabled }) {
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState(false);
  const picker = useRef(null);
  const album = useRef(null);
  const capture = useRef(null);
  useEffect(() => {
    if (!open) return;
    const outside = event => { if (!picker.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  function choose(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) onPhoto(file);
  }
  return <div className="record-picker" ref={picker}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        picker.current.querySelector('button').focus();
      }
    }}>
    <IconButton icon={Plus} label="添加照片" size={22} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}/>
    <input hidden ref={album} type="file" accept="image/jpeg,image/png,image/webp" onChange={choose}/>
    <input hidden ref={capture} type="file" accept="image/*" capture="environment" onChange={choose}/>
    {open && <div className="record-photo-options" role="group" aria-label="添加照片的方式">
      <button type="button" onClick={() => {
        setOpen(false);
        if (matchMedia('(pointer:coarse)').matches || !navigator.mediaDevices?.getUserMedia) capture.current.click();
        else setCamera(true);
      }}><Camera size={18}/>拍照</button>
      <button type="button" onClick={() => { setOpen(false); album.current.click(); }}><ImageIcon size={18}/>从相册选择</button>
    </div>}
    {camera && <CameraPreview onClose={() => setCamera(false)} onPhoto={onPhoto}/>}
  </div>;
}

const dictationHint = /Windows/.test(navigator.userAgent)
  ? '可在输入框内按 Win + H 使用系统语音输入。' : '可使用系统键盘上的麦克风输入。';

export function VoiceWave({ speaking }) {
  const canvas = useRef(null);
  const speech = useRef(speaking);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => { speech.current = speaking; }, [speaking]);
  useEffect(() => {
    const started = performance.now();
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 1000);
    const element = canvas.current;
    const ctx = element.getContext('2d');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const levels = new Float32Array(160);
    let stream, audio, analyser, samples, frame, closed = false, last = 0;
    function release() {
      stream?.getTracks().forEach(track => track.stop());
      audio?.close().catch(() => {});
      audio = stream = analyser = null;
    }
    // Only observe volume if access is already granted. Never prompt a second time for the meter.
    async function meter() {
      try {
        const permission = await navigator.permissions?.query({ name: 'microphone' });
        if (closed || permission?.state !== 'granted') return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        if (closed) return release();
        audio = new AudioContext();
        analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        samples = new Float32Array(analyser.fftSize);
        audio.createMediaStreamSource(stream).connect(analyser);
        await audio.resume();
      } catch { release(); }
    }
    function draw(now) {
      if (!reduced) frame = requestAnimationFrame(draw);
      if (!reduced && now - last < 45) return;
      last = now;
      const width = element.clientWidth;
      const height = element.clientHeight;
      const scale = devicePixelRatio || 1;
      if (element.width !== Math.round(width * scale) || element.height !== Math.round(height * scale)) {
        element.width = Math.round(width * scale);
        element.height = Math.round(height * scale);
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, height);
      let volume = 0;
      const measuring = audio?.state === 'running' && stream?.active;
      if (measuring) {
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const value of samples) energy += value * value;
        volume = Math.min(1, Math.sqrt(energy / samples.length) * 8);
      }
      levels.copyWithin(0, 1);
      levels[levels.length - 1] = volume;
      const count = Math.min(levels.length, Math.floor(width / 5));
      ctx.lineCap = 'round';
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = getComputedStyle(element).color;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const x = (i + .5) * width / count;
        // Speech events provide a listening animation where raw mic levels aren't available.
        const pulse = Math.abs(Math.sin(i * .75 - now / 160) * Math.cos(i * .25 - now / 370));
        const level = measuring ? levels[levels.length - count + i] : pulse * (speech.current || reduced ? .95 : .26);
        const half = .3 + level * (height / 2 - 2);
        ctx.moveTo(x, height / 2 - half);
        ctx.lineTo(x, height / 2 + half);
      }
      ctx.stroke();
    }
    draw(0);
    if (!reduced) meter();
    return () => {
      closed = true;
      clearInterval(timer);
      cancelAnimationFrame(frame);
      release();
    };
  }, []);
  return <div className="record-wave" aria-label="正在听写">
    <canvas aria-hidden="true" ref={canvas}/>
    <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
  </div>;
}

export function useDictation(active, input, setText) {
  const session = useRef(null);
  const before = useRef('');
  const [listening, setListening] = useState(false);
  const [started, setStarted] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [hint, setHint] = useState('');
  function cancel(restore = false) {
    const recognition = session.current;
    session.current = null;
    recognition?.abort();
    if (restore) {
      setText(before.current);
      setHint('');
    }
    setListening(false);
  }
  useEffect(() => {
    if (!active) return;
    function onVisibility() { if (document.hidden && !session.current?.native) cancel(); }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      cancel();
      setHint('');
    };
  }, [active]);
  async function toggle() {
    if (session.current) {
      session.current.stop();
      return;
    }
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    const original = input.current.value;
    if (original.length >= 4000) return setHint('消息已达 4000 字，请先删减。');
    before.current = original;
    if (window.loopBodyAndroidSpeech) {
      const native = { native: true, abort: () => window.removeEventListener('loopbody-android-speech', handle), stop: () => {} };
      function handle(event) {
        if (session.current !== native) return;
        native.abort(); session.current = null;
        const next = event.detail?.text || '';
        if (next) setText((original + next).slice(0, 4000));
        setHint(event.detail?.error || (next ? '' : '没有听清，请再试一次。'));
        setListening(false);
      }
      window.addEventListener('loopbody-android-speech', handle);
      session.current = native;
      setHint(''); setListening(true); setStarted(false); setSpeaking(false);
      window.location.assign(new URL('__android_dictation', document.baseURI).href);
      return;
    }
    if (window.loopBodyConnector && navigator.mediaDevices?.getUserMedia && window.isSecureContext) {
      // Ask OS permission explicitly when the microphone button is tapped. The short
      // permission-probe stream is always released before recognition begins.
      const pending = { abort: () => {}, stop: () => cancel() };
      session.current = pending;
      setStarted(false); setListening(true); setHint('');
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        if (session.current === pending) {
          session.current = null; setListening(false);
          setHint('未获得麦克风权限，请检查系统设置。' + dictationHint);
        }
        return;
      } finally { stream?.getTracks().forEach(track => track.stop()); }
      if (session.current !== pending) return;
      session.current = null; setListening(false);
      if (!Speech) {
        input.current?.focus();
        setHint('麦克风权限正常。' + dictationHint);
        return;
      }
    }
    if (!Speech || !window.isSecureContext) {
      input.current?.focus(); setHint(dictationHint);
      return;
    }
    try {
      const recognition = new Speech();
      session.current = recognition;
      recognition.lang = 'zh-CN';
      recognition.interimResults = true;
      recognition.continuous = false;
      setHint('');
      setSpeaking(false);
      setListening(true);
      setStarted(false);
      recognition.onstart = () => { if (session.current === recognition) setStarted(true); };
      recognition.onspeechstart = () => { if (session.current === recognition) setSpeaking(true); };
      recognition.onspeechend = () => { if (session.current === recognition) setSpeaking(false); };
      let heard = false;
      recognition.onresult = event => {
        if (session.current !== recognition) return;
        const words = Array.from(event.results, result => result[0].transcript).join('').trim();
        if (!words) return;
        heard = true;
        const draft = original + words;
        setText(draft.slice(0, 4000));
        setHint(draft.length > 4000 ? '超过 4000 字，已截断，请核对后发送。' : '');
      };
      recognition.onerror = event => {
        if (session.current !== recognition) return;
        session.current = null;
        setListening(false);
        const errors = {
          'not-allowed': '未获得麦克风权限，请检查浏览器设置。',
          'no-speech': '没有听清，请再试一次。',
          'audio-capture': '麦克风不可用，请检查设备。',
          'service-not-allowed': '语音识别服务不可用。' + dictationHint,
          'network': '语音识别网络不可用。' + dictationHint,
        };
        setHint(errors[event.error] || '语音识别暂不可用。' + dictationHint);
      };
      recognition.onend = () => {
        if (session.current !== recognition) return;
        session.current = null;
        setListening(false);
        if (!heard) setHint('没有听清，请再试一次。');
      };
      recognition.start();
    } catch {
      cancel();
      setHint(dictationHint);
    }
  }
  return { listening, started, speaking, hint, toggle, discard: () => cancel(true), clearHint: () => setHint('') };
}

export function PromptInput({ input, text, onChange, readOnly, placeholder, onSend }) {
  const [composing, setComposing] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const mirror = useRef(null);
  // Keep native selection and IME handling while editing inside the draft.
  const block = atEnd && !composing && !readOnly;
  return <div className="record-prompt" data-block={block || undefined}>
    <span aria-hidden="true">❯</span>
    <textarea aria-label="消息" ref={input} rows={1} value={text} maxLength={4000} readOnly={readOnly}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onSelect={({ currentTarget: el }) => setAtEnd(el.selectionStart === el.value.length)}
      onScroll={event => { mirror.current.scrollTop = event.currentTarget.scrollTop; }}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229
          && matchMedia('(pointer:fine)').matches) onSend(event);
      }}
      onChange={event => onChange(event.target.value)} placeholder={placeholder}/>
    <div className="record-caret" aria-hidden="true" ref={mirror}>{text}<i/></div>
  </div>;
}
