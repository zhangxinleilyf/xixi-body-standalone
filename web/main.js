import { Component, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RotateCw } from 'lucide-react';
import { request, setApiUser } from './api';
import { Button, Brand } from './ui';
import Login from './login';
import Dashboard from './dashboard';
import { AgentPairing, pairingFromUrl } from './agent-pairing';
import './styles.css';
import './shell.css';
import './journal.css';
import './record.css';
import './settings.css';
import './insights.css';
import './mobile.css';
import './select-ui.css';
import { installSelectUI } from './select-ui';

class Boundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <Reconnect/> : this.props.children;
  }
}

function Reconnect() {
  return <main className="empty" style={{ minHeight: '100dvh' }}>
    <Brand/><p>身体记录暂时无法打开，请检查本机服务。</p>
    <Button icon={RotateCw} onClick={() => location.reload()}>重新加载</Button>
  </main>;
}

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('xixi-body-account') : null;

function App() {
  const [session, setSession] = useState(null);
  const [notice, setNotice] = useState('');
  const [pairing, setPairing] = useState(() => pairingFromUrl(location.href));
  const refreshId = useRef(0);
  function setUser(user, note = '', broadcast = true) {
    // 登录、退出或改名后，忽略此前启动的会话检查。
    refreshId.current++;
    setApiUser(user);
    setSession(previous => ({ ...previous, user }));
    setNotice(note);
    if (broadcast) channel?.postMessage('changed');
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    async function refresh(activity = false) {
      const id = ++refreshId.current;
      try {
        const result = await request('/api/auth/session' + (activity === true ? '?activity=1' : ''));
        if (id !== refreshId.current) return;
        setApiUser(result.user);
        setSession(result);
      } catch {
        if (id === refreshId.current) setSession(old => old || { error: true });
      }
    }
    function expired() { setUser(null, '登录已失效，请重新登录', false); }
    function visible() { if (!document.hidden) refresh(true); }
    function pairingChanged() { setPairing(pairingFromUrl(location.href)); }
    refresh(true);
    window.addEventListener('session-ended', expired);
    window.addEventListener('hashchange', pairingChanged);
    document.addEventListener('visibilitychange', visible);
    channel?.addEventListener('message', refresh);
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    return () => {
      refreshId.current++;
      clearInterval(timer);
      window.removeEventListener('session-ended', expired);
      window.removeEventListener('hashchange', pairingChanged);
      document.removeEventListener('visibilitychange', visible);
      channel?.removeEventListener('message', refresh);
    };
  }, []);
  if (!session) return <div className="empty login-loading" role="status" aria-label="正在读取登录状态"><Brand/></div>;
  if (session.error) return <Reconnect/>;
  if (!session.user) return <Login onLogin={setUser} canReadOnly={session.canReadOnly} captchaRequired={session.captchaRequired} totpRequired={session.totpRequired} canRemember={session.canRemember} phoneAuthEnabled={session.phoneAuthEnabled} notice={notice}/>;
  if (pairing) return <AgentPairing key={session.user.username + session.user.readOnly} pairing={pairing} user={session.user} onSignOut={() => setUser(null)}/>;
  return <Dashboard key={session.user.username + session.user.readOnly} user={session.user} setUser={setUser}/>;
}

installSelectUI();
createRoot(document.getElementById('root')).render(<Boundary><App/></Boundary>);
