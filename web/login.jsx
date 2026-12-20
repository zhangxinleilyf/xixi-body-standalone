import { useEffect, useState } from 'react';
import { ArrowRight, LockKeyhole, ShieldCheck, UserRound, Eye, Check } from 'lucide-react';
import { request, useAction, formValues } from './api';
import { Brand, Button, Field, Modal, PasswordInput, Message } from './ui';

export default function Login({ onLogin, canReadOnly, notice }) {
  const [help, setHelp] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const { run, error, pending } = useAction();
  useEffect(() => {
    const theme = document.querySelector('meta[name="theme-color"]');
    const original = theme.content;
    theme.content = '#030914';
    return () => { theme.content = original; };
  }, []);
  function submit(event) {
    event.preventDefault();
    const { username, password, remember } = formValues(event);
    run(async () => {
      const { user } = await request('/api/auth/login', {
        method: 'POST', data: { username, password, remember: Boolean(remember), readOnly }
      });
      onLogin(user);
    });
  }
  return <main className="login">
    <section className="sprint-visual" aria-label="Loop Body 身体记录">
      <img className="sprinter" src="/sprint.webp" fetchPriority="high" alt="青色粒子勾勒出冲刺的跑者，光轨在身后延伸"/>
      <div className="art-title">
        <Brand/>
        <div className="art-copy">身体记录</div>
      </div>
    </section>
    <section className="login-panel">
      <div className="login-form">
        <h1>欢迎回来<span aria-hidden="true"/></h1>
        <p>登录 Loop Body，继续记录饮食和训练</p>
        <form onSubmit={submit}>
          <Field label="用户名">
            <span className="input-box"><UserRound size={19}/>
              <input name="username" placeholder="请输入用户名" autoComplete="username" required maxLength={32} spellCheck={false} autoCapitalize="none"/>
            </span>
          </Field>
          <div className="password-field">
            <Field label="密码"><PasswordInput name="password" icon={LockKeyhole} autoComplete="current-password" placeholder="请输入密码"/></Field>
            <button type="button" className="text-button" onClick={() => setHelp(true)}>登录帮助</button>
          </div>
          <div className="remember">
            <label><input type="checkbox" name="remember"/>保持登录 30 天</label>
            {canReadOnly && <button type="button" className="toggle-read" aria-pressed={readOnly} onClick={() => setReadOnly(!readOnly)}>
              {readOnly ? <Check size={16}/> : <Eye size={16}/>}只读模式
            </button>}
          </div>
          {readOnly && <p className="hint">本次登录仅可查看自己的记录，退出后可切换回正常模式。</p>}
          <Message error={error}>{notice}</Message>
          <Button type="submit" busy={pending} className="login-submit">
            {pending ? '正在登录…' : readOnly ? '只读登录' : '登录'}{!pending && <ArrowRight size={19}/>}
          </Button>
        </form>
        <div className="login-note"><ShieldCheck size={16}/>数据保存在本机，各账号独立管理</div>
      </div>
    </section>
    {help && <Modal title="登录帮助" onClose={() => setHelp(false)}>
      <div className="help-text">
        <h3>首次使用</h3><p>初始管理员用户名是 <b>body</b>，初始密码是部署时在 <code>.env</code> 中设置的 <code>BODY_PASSWORD</code>。登录后可在个人设置中修改。</p>
        <h3>没有账号或忘记密码？</h3>
        <p>请联系管理员创建账号或重置密码。管理员已改过密码时，请使用新密码。主管理员可按项目 README 的说明在本机恢复登录。</p>
        {canReadOnly && <><h3>只读模式</h3><p>勾选后仍需输入用户名和密码，适合查看历史记录时避免误操作。</p></>}
      </div>
      <footer><Button onClick={() => setHelp(false)}>知道了</Button></footer>
    </Modal>}
  </main>;
}
