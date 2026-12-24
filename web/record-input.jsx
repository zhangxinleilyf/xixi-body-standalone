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
