import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, Image as ImageIcon, ScanLine } from 'lucide-react';
import { request, useAction } from './api';
import { Brand, Button, IconButton, Message, Modal } from './ui';

export function pairingFromUrl(value) {
  try {
    const url = new URL(value.trim());
    if (url.origin !== location.origin || url.pathname !== new URL('./', location.href).pathname || url.username || url.password) return null;
    const params = new URLSearchParams(url.hash.slice(1));
    const id = params.get('agent_pairing');
    const scanToken = params.get('scan_token');
    return id && scanToken ? { id, scanToken } : null;
  } catch {
    return null;
  }
}

function isPairingLink(value) {
  if (pairingFromUrl(value)) return true;
  try {
    const url = new URL(value.trim());
    const [page, params] = url.hash.slice(1).split('?');
    const code = new URLSearchParams(params).get('code');
    return url.origin === location.origin && url.pathname === new URL('./', location.href).pathname
      && !url.username && !url.password && ['assistants', 'ai-record'].includes(page)
      && /^[a-z\d_-]{1,96}$/i.test(code || '');
  } catch {
    return false;
  }
}

export function requestCamera() {
  return (navigator.mediaDevices?.getUserMedia?.({
    audio: false, video: { facingMode: { ideal: 'environment' } }
  }) || Promise.resolve(null)).catch(() => null);
}

export function MobilePairingCapture({ onOpen }) {
  const [camera, setCamera] = useState(null);
  return <>
    <IconButton className="mobile-agent-scan theme-toggle" size={20} icon={ScanLine}
      label="扫一扫" onClick={() => { onOpen(); setCamera(window.isSecureContext ? requestCamera() : Promise.resolve(null)); }}/>
    {camera && <AgentPairingScanner initialCamera={camera} onClose={() => setCamera(null)}/>}
  </>;
}

export function AgentPairingScanner({ onClose, initialCamera = null }) {
  const video = useRef(null);
  const input = useRef(null);
  const album = useRef(null);
  const canUseCamera = window.isSecureContext;
  const [camera, setCamera] = useState(canUseCamera ? initialCamera : null);
  const [cameraError, setCameraError] = useState('');

  async function readPhoto(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const photo = new Image();
      photo.src = url;
      await photo.decode();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error();
      const scale = Math.min(1, 1600 / Math.max(photo.naturalWidth, photo.naturalHeight));
      canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
      context.drawImage(photo, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(pixels.data, pixels.width, pixels.height);
      if (code && isPairingLink(code.data)) {
        location.assign(code.data.trim());
        return;
      }
      setCameraError(code ? '请拍摄当前 Loop Body 站点的配对二维码。' : '没有识别到二维码，请靠近二维码重拍。');
    } catch {
      setCameraError('无法读取照片，请重拍或粘贴配对链接。');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  useEffect(() => {
    if (!camera) return;
    let stopped = false;
    let stream;
    let timer;
    const preview = video.current;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });

    function scan() {
      if (stopped) return;
      if (preview.readyState >= 2 && preview.videoWidth) {
        canvas.width = Math.min(640, preview.videoWidth);
        canvas.height = Math.round(preview.videoHeight * canvas.width / preview.videoWidth);
        context.drawImage(preview, 0, 0, canvas.width, canvas.height);
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' });
        if (code && isPairingLink(code.data)) {
          stream?.getTracks().forEach(track => track.stop());
          location.assign(code.data.trim());
          return;
        }
        if (code) setCameraError('请扫描当前 Loop Body 站点的配对二维码。');
      }
      timer = window.setTimeout(scan, 150);
    }

    async function start() {
      try {
        stream = await camera;
        if (stopped) {
          stream?.getTracks().forEach(track => track.stop());
          return;
        }
        if (!stream || !context) throw new Error();
        preview.srcObject = stream;
        await preview.play();
        scan();
      } catch {
        if (!stopped) {
          setCameraError('无法打开相机，请检查浏览器相机权限，或使用拍照识别。');
          setCamera(null);
        }
      }
    }
    function stopWhenHidden() { if (document.hidden) setCamera(null); }
    document.addEventListener('visibilitychange', stopWhenHidden);
    start();
    return () => {
      document.removeEventListener('visibilitychange', stopWhenHidden);
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      preview.srcObject = null;
    };
  }, [camera]);

  return <Modal title="扫描配对二维码" onClose={onClose}>
    <div className="stack">
      {camera ? <div className="agent-pairing-preview">
        <video className="agent-pairing-video" ref={video} muted playsInline aria-label="相机扫码画面"/>
        <div className="agent-pairing-frame" aria-hidden="true"/>
      </div>
        : canUseCamera && <Button onClick={() => { setCameraError(''); setCamera(requestCamera()); }}>打开相机</Button>}
      {!canUseCamera && <Message error="当前为 HTTP 地址。请用 Loop Body 的 HTTPS 地址打开网页后再实时扫码。"/>}
      {cameraError && <Message error={cameraError}/>}
      <input className="agent-pairing-file" ref={input} type="file" accept="image/*" capture="environment" hidden onChange={readPhoto}/>
      <input className="agent-pairing-file" ref={album} type="file" accept="image/*" hidden onChange={readPhoto}/>
      <div className="agent-pairing-options">
        <Button kind="soft" icon={ImageIcon} onClick={() => { setCamera(null); setCameraError(''); album.current.click(); }}>相册</Button>
        {!camera && <Button kind="soft" icon={Camera} onClick={() => { setCameraError(''); input.current.click(); }}>拍照识别</Button>}
      </div>
    </div>
  </Modal>;
}

export function AgentPairing({ pairing, user, onSignOut }) {
  const { id, scanToken } = pairing;
  const endpoint = '/api/agent-pairing/' + encodeURIComponent(id);
  const [details, setDetails] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [approved, setApproved] = useState(false);
  const { run, pending, error } = useAction();

  useEffect(() => {
    if (user.readOnly) return;
    const controller = new AbortController();
    request(endpoint, {
      signal: controller.signal,
      headers: { 'X-Loop-Body-Scan-Proof': scanToken }
    })
      .then(setDetails)
      .catch(error => { if (!controller.signal.aborted) setLoadError(error.message); });
    return () => controller.abort();
  }, [endpoint, scanToken, user.readOnly]);

  return <main className="agent-pairing-page">
    <section className="card stack" aria-labelledby="agent-pairing-title">
      <Brand/>
      <h1 id="agent-pairing-title">{approved ? '授权成功' : '确认 AI 助手连接'}</h1>
      {approved ? <p>请返回电脑上的插件页，完成 Codex 连接。</p> : <>
        <p>当前账号 <strong>{user.displayName}</strong></p>
        {user.readOnly ? <p>请登录你的 Loop Body 账号后再确认授权。</p>
          : loadError ? <Message error={loadError}/>
          : details ? <>
            <p><strong>{details.client_name}</strong> 请求以下权限</p>
            <ul>{details.scope.split(' ').map(scope =>
              <li key={scope}>{scope === 'read' ? '读取身体档案、记录和缺图清单' : '更新身体档案、记录身体指标、添加日志、食物和动作库条目及缺失配图'}</li>
            )}</ul>
            <Button busy={pending} onClick={() => run(async () => {
              await request(endpoint + '/approve', { method: 'POST', data: { scan_token: scanToken } });
              setApproved(true);
            })}>确认授权</Button>
          </> : <p role="status">正在读取连接请求…</p>}
        <Button kind="soft" disabled={pending} onClick={() => run(async () => {
          await request('/api/auth/logout', { method: 'POST', data: {} });
          onSignOut();
        })}>切换账号</Button>
        {error && <Message error={error}/>}
      </>}
      <Button kind="soft" disabled={pending} onClick={() => location.replace('/')}>{approved ? '返回 Loop Body' : '取消'}</Button>
    </section>
  </main>;
}
