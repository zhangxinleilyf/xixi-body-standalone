import { useEffect, useRef, useState } from 'react';
import { Eye, Check } from 'lucide-react';
import { request, useAction, formValues } from './api';
import { Brand, Button, Field, PasswordInput, Message } from './ui';
import './login-guard.css';

const scenes = [
  'trail.webp?v=river-run', 'climb.webp', 'strength.webp',
  'coast.webp', 'cycle.webp', 'stretch.webp'
];

function LoginHero() {
  const images = useRef([]);
  const [{ current, previous }, setFrame] = useState({ current: 0, previous: null });
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const timer = setInterval(() => {
      if (document.hidden || reduced.matches) return;
      const ready = images.current.map(img => img?.complete && img.naturalWidth > 0);
      setFrame(frame => {
        for (let step = 1; step < scenes.length; step++) {
          const next = (frame.current + step) % scenes.length;
          if (ready[next]) return { current: next, previous: frame.current };
        }
        return frame;
      });
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  return <section className="landscape" aria-label="Loop Body 身体记录">
    {scenes.map((src, index) => (
      <div key={src} className="scene-frame" aria-hidden="true"
        data-layer={index === current ? (previous == null ? 'first' : 'enter') : index === previous ? 'back' : 'hidden'}>
        <img className="scene" src={src} alt="" draggable={false}
          ref={image => { images.current[index] = image; }}
          fetchPriority={index === 0 ? 'high' : 'low'}/>
        <img className="scene-ambient" src={src} alt="" draggable={false} fetchPriority="low"/>
      </div>
    ))}
    <Brand/>
    <p className="run-title">放开练，<span>进步看得见</span><span className="run-stop">。</span></p>
  </section>;
}

export default function Login(props) {
  const viewportRef = useRef(null);
  const [mode, setMode] = useState('password');
  const [loginPhone, setLoginPhone] = useState('');
  const [resetNotice, setResetNotice] = useState('');
  useEffect(() => {
    const element = viewportRef.current;
    const viewport = window.visualViewport;
    if (!element) return;
    const panel = element.querySelector('.login-panel');
    const form = element.querySelector('.login-form');
    function fitForm() {
      if (!panel || !form) return;
      const style = getComputedStyle(panel);
      const pixels = Math.ceil(form.getBoundingClientRect().height + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
      element.style.setProperty('--login-form-needed', `${pixels + 2}px`);
    }
    function fitViewport() {
      if (viewport && Math.abs(viewport.scale - 1) <= .01) {
        element.style.setProperty('--login-viewport-height', `${Math.round(viewport.height)}px`);
        element.dataset.keyboard = String(window.innerHeight - viewport.height > 110);
      } else {
        element.style.removeProperty('--login-viewport-height');
        delete element.dataset.keyboard;
      }
      fitForm();
    }
    const observer = form && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fitForm) : null;
    observer?.observe(form);
    fitViewport();
    viewport?.addEventListener('resize', fitViewport);
    window.addEventListener('resize', fitViewport);
    return () => {
      observer?.disconnect();
      viewport?.removeEventListener('resize', fitViewport);
      window.removeEventListener('resize', fitViewport);
    };
  }, [mode]);
  const switchToSms = phone => { setLoginPhone(phone); setMode('login'); };
  const startReset = value => {
    const match = /^(?:\+86)?(1[3-9][0-9]{9})$/.exec(value.trim());
    setLoginPhone(match?.[1] ?? '');
    setResetNotice('');
    setMode('reset');
  };
  const finishReset = phone => {
    setLoginPhone(phone);
    setResetNotice('密码已重置，请使用新密码登录。');
    setMode('password');
  };
  return <main className="login" ref={viewportRef} data-mode={mode}>
    <LoginHero/>
    {mode === 'enroll' ? <EnrollmentForm onLogin={props.onLogin} onBack={() => setMode('password')}/> :
      <LoginForm key={mode} {...props} mode={mode} setMode={setMode} initialPhone={mode === 'register' ? '' : loginPhone}
        switchToSms={switchToSms} startReset={startReset} finishReset={finishReset} resetNotice={mode === 'password' ? resetNotice : ''}/>}
  </main>;
}

function LoginForm({ onLogin, canReadOnly, captchaRequired, totpRequired, canRemember, phoneAuthEnabled, notice, mode, setMode, initialPhone, switchToSms, startReset, finishReset, resetNotice }) {
  const usernameField = useRef(null);
  const [readOnly, setReadOnly] = useState(false);
  const { run, error, pending } = useAction();
  const [captcha, setCaptcha] = useState(null);
  const [captchaError, setCaptchaError] = useState('');
  const [revision, setRevision] = useState(0);
  const [loadedRevision, setLoadedRevision] = useState(-1);
  const [refreshLocked, setRefreshLocked] = useState(false);
  const [phone, setPhone] = useState(initialPhone);
  const [registeredPhone, setRegisteredPhone] = useState(null);
  const [sms, setSms] = useState(null);
  const [cooldown, setCooldown] = useState(false);
  const phoneMode = mode === 'register' || mode === 'login' || mode === 'reset';
  const phonePassword = mode === 'password' && phoneAuthEnabled;
  const registering = mode === 'register';
  const resetting = mode === 'reset';
  const validPhone = /^1[3-9][0-9]{9}$/.test(phone);
  const smsReady = sms?.phone === phone;
  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => setCooldown(false), 60000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  const loadingCaptcha = captchaRequired && revision !== loadedRevision;
  const captchaLocked = phoneMode && (cooldown || pending);
  const refreshCaptcha = () => {
    if (!loadingCaptcha && !refreshLocked && !pending && !captchaLocked) setRevision(value => value + 1);
  };
  useEffect(() => {
    if (!captchaRequired) return;
    const controller = new AbortController();
    let unlock;
    setCaptchaError('');
    request('/api/auth/captcha', { signal: controller.signal }).then(challenge => {
      if (!controller.signal.aborted) setCaptcha(challenge);
    }).catch(e => {
      if (!controller.signal.aborted) setCaptchaError(e.message);
    }).finally(() => {
      if (controller.signal.aborted) return;
      setLoadedRevision(revision);
      setRefreshLocked(true);
      unlock = setTimeout(() => setRefreshLocked(false), 2500);
    });
    return () => {
      controller.abort();
      clearTimeout(unlock);
      setRefreshLocked(false);
    };
  }, [captchaRequired, revision]);

  function sendSms(event) {
    if (!validPhone || !captcha || loadingCaptcha || pending || cooldown || (registering && registeredPhone === phone)) return;
    const field = event.currentTarget.form.elements.captchaAnswer;
    if (!/^[0-9]{4}$/.test(field.value)) {
      field.setCustomValidity('请输入图片中的 4 位数字');
      field.reportValidity();
      field.setCustomValidity('');
      return;
    }
    const captchaAnswer = field.value;
    run(async () => {
      try {
        const { challengeId } = await request('/api/auth/phone/send', {
          method: 'POST', data: { phone, purpose: mode, captchaId: captcha.id, captchaAnswer }
        });
        setSms({ phone, challengeId });
        setCooldown(true);
      } catch (error) {
        if (registering && error.status === 409) setRegisteredPhone(phone);
        throw error;
      } finally {
        setCaptcha(null);
        setRevision(value => value + 1);
      }
    });
  }

  function submit(event) {
    event.preventDefault();
    if (phoneMode) {
      if (!smsReady || pending) return;
      const { code, displayName, password, confirmPassword } = formValues(event);
      run(async () => {
        if ((registering || resetting) && password !== confirmPassword) throw new Error('两次输入的密码不一致');
        const { user } = await request('/api/auth/phone/' + mode, {
          method: 'POST', data: { phone, challengeId: sms.challengeId, code, ...(registering && { displayName }), ...((registering || resetting) && { password }) }
        });
        if (resetting) finishReset(phone);
        else onLogin(user);
      });
      return;
    }
    if (captchaRequired && (!captcha || loadingCaptcha)) return;
    const { username, password, remember, captchaAnswer, totpCode } = formValues(event);
    run(async () => {
      try {
        const { user } = await request('/api/auth/login', {
          method: 'POST', data: { username, password, remember: Boolean(remember), readOnly,
            ...(captchaRequired ? { captchaId: captcha.id, captchaAnswer } : {}),
            ...(totpRequired ? { totpCode } : {}) }
        });
        onLogin(user);
      } catch (e) {
        if (captchaRequired) {
          setCaptcha(null);
          setRevision(value => value + 1);
        }
        if (phonePassword && e.status === 401) throw new Error('手机号或密码不正确');
        throw e;
      }
    });
  }
  return <>
    <section className="login-panel">
      <div className="login-form">
        <h1>{registering ? '创建账号' : resetting ? '重置密码' : '欢迎回来'}</h1>
        <p>{registering ? '使用中国大陆手机号注册 Loop Body' : resetting ? '验证账号绑定的手机号后设置新密码' : '登录 Loop Body，继续记录饮食和训练'}</p>
        <form onSubmit={submit}>
          {phoneMode ? <>
            <Field label="手机号">
              <span className="input-box"><span className="suffix">+86</span><input name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="输入 11 位手机号" value={phone} onChange={e => setPhone(e.target.value)} maxLength={11} pattern="1[3-9][0-9]{9}" required disabled={pending}/></span>
            </Field>
            {registering && <Field label="昵称"><span className="input-box"><input name="displayName" autoComplete="nickname" maxLength={32} placeholder="输入昵称" required/></span></Field>}
          </> : <>
          <Field label={phonePassword ? '手机号' : '用户名'}>
            <span className="input-box">
              {phonePassword && <span className="suffix">+86</span>}
              <input ref={usernameField} name="username" defaultValue={phonePassword ? initialPhone : ''} placeholder={phonePassword ? '输入 11 位手机号' : '请输入用户名'}
                type={phonePassword ? 'tel' : 'text'} inputMode={phonePassword ? 'numeric' : undefined}
                pattern={phonePassword ? '1[3-9][0-9]{9}' : undefined} autoComplete="username" required
                maxLength={phonePassword ? 11 : 32} spellCheck={false} autoCapitalize="none"/>
            </span>
          </Field>
          <div className="password-field">
            <Field label="密码"><PasswordInput name="password" autoComplete="current-password" placeholder="请输入密码"/></Field>
            {phoneAuthEnabled && <button type="button" className="text-button" disabled={pending}
              onClick={event => startReset(event.currentTarget.form.elements.username.value)}>忘记密码？</button>}
          </div>
          </>}
          {totpRequired && <Field label="动态验证码" hint="身份验证器中的 6 位数字">
            <span className="input-box"><input name="totpCode" placeholder="输入 6 位动态验证码" inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" maxLength={6} required disabled={pending}/></span>
          </Field>}
          {captchaRequired && <div className="login-captcha" data-locked={captchaLocked || undefined}>
            <Field label="图形验证码">
              <span className="input-box"><input key={captcha?.id} name="captchaAnswer" placeholder="输入 4 位数字" inputMode="numeric" pattern="[0-9]{4}" autoComplete="off" maxLength={4} required={!phoneMode} disabled={!captcha || loadingCaptcha || captchaLocked}/></span>
            </Field>
            <button type="button" className="login-captcha-image" aria-label="换一张验证码" title={captchaLocked ? undefined : '点击换一张验证码'} onClick={refreshCaptcha} disabled={pending || loadingCaptcha || refreshLocked || captchaLocked}>
              {captcha ? <img src={captcha.image} width="134" height="56" alt="四位数字验证码"/> :
                <span role="status">{captchaError ? '点击重试' : '正在加载…'}</span>}
            </button>
            {captchaError && <span className="login-captcha-error" role="status">{captchaError}</span>}
          </div>}
          {phoneMode ? <div className="login-sms">
            <Field label="短信验证码"><span className="input-box"><input key={sms?.challengeId} name="code" placeholder="输入 6 位数字" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required disabled={!smsReady || pending}/></span></Field>
            <button className="text-button" type="button" onClick={sendSms} disabled={pending || cooldown || !validPhone || !captcha || loadingCaptcha || (registering && registeredPhone === phone)}>{cooldown ? '已发送' : '发送验证码'}</button>
          </div> : <div className="remember">
            {canRemember && <label><input type="checkbox" name="remember"/>保持登录 30 天</label>}
            {canReadOnly && <button type="button" className="toggle-read" aria-pressed={readOnly} onClick={() => setReadOnly(!readOnly)}>
              {readOnly ? <Check size={16}/> : <Eye size={16}/>}只读模式
            </button>}
          </div>}
          {(registering || resetting) && <>
            <Field label={resetting ? '新密码' : '设置密码'} hint="至少 8 个字符"><PasswordInput name="password" autoComplete="new-password" minLength={8} maxLength={256}/></Field>
            <Field label="确认密码"><PasswordInput name="confirmPassword" autoComplete="new-password" minLength={8} maxLength={256}/></Field>
          </>}
          {readOnly && <p className="hint">本次登录仅可查看自己的记录，退出后可切换回正常模式。</p>}
          <Message error={error}>{resetNotice || notice}</Message>
          {registering && registeredPhone === phone && <button type="button" className="text-button"
            onClick={() => switchToSms(phone)}>该号码已有账号，去短信登录</button>}
          <Button type="submit" busy={pending} disabled={phoneMode ? !smsReady || (registering && registeredPhone === phone) : captchaRequired && (!captcha || loadingCaptcha)} className="login-submit">
            {pending ? '正在处理…' : registering ? '注册并登录' : resetting ? '重置密码' : readOnly ? '只读登录' : '登录'}
          </Button>
        </form>
        {phoneAuthEnabled && !registering && !resetting && <div className="login-alternative">
          <button type="button" className="text-button" disabled={pending}
            onClick={() => phoneMode ? setMode('password') : switchToSms(phonePassword ? usernameField.current.value : '')}>
            {phoneMode ? '使用密码登录' : '使用短信验证码登录'}
          </button>
          <button type="button" className="text-button" disabled={pending}
            onClick={() => setMode(mode === 'username' ? 'password' : 'username')}>
            {mode === 'username' ? '手机号登录' : '用户名登录'}
          </button>
        </div>}
        {totpRequired && <div className="login-note login-account-link">
          <button type="button" className="text-button" disabled={pending} onClick={() => setMode('enroll')}>首次登录 · 绑定动态验证码</button>
        </div>}
        {resetting ? <div className="login-note login-account-link">
          <button type="button" className="text-button" disabled={pending} onClick={() => setMode('password')}>返回登录</button>
        </div> : phoneAuthEnabled ? <div className="login-note login-account-link">
          <span>{registering ? '已有账号？' : '还没有账号？'}</span>
          <button type="button" className="text-button" disabled={pending}
            onClick={() => setMode(registering ? 'login' : 'register')}>
            {registering ? '返回登录' : '手机号注册'}
          </button>
        </div> : <div className="login-note">还没有账号？请联系管理员创建</div>}
      </div>
    </section>
  </>;
}


function EnrollmentForm({ onLogin, onBack }) {
  const { run, error, pending } = useAction();
  const [enrollment, setEnrollment] = useState(null);
  function submit(event) {
    event.preventDefault();
    const fields = formValues(event);
    run(async () => {
      if (!enrollment) {
        const credentials = { username: fields.username.trim(), password: fields.password, activationCode: fields.activationCode.trim() };
        const result = await request('/api/auth/totp/enroll', { method: 'POST', data: credentials });
        setEnrollment({ credentials, qrCode: result.qrCode, secret: result.secret });
      } else {
        const { user } = await request('/api/auth/login', { method: 'POST', data: { ...enrollment.credentials, totpCode: fields.totpCode } });
        onLogin(user);
      }
    });
  }
  return <section className="login-panel">
    <div className="login-form">
      <h1>{enrollment ? '绑定身份验证器' : '首次登录'}</h1>
      <p>{enrollment ? '扫码添加账号，输入当前 6 位动态验证码。' : '输入管理员提供的账号、密码和一次性激活码。'}</p>
      <form onSubmit={submit} key={enrollment ? 'verify' : 'start'}>
        {enrollment ? <>
          <div className="totp-qr"><img src={enrollment.qrCode} width="144" height="144" alt="绑定身份验证器的二维码"/></div>
          <Field label="手动配置密钥" hint="同一台手机可复制密钥到身份验证器">
            <span className="input-box"><input readOnly value={enrollment.secret} onFocus={event => event.target.select()}/></span>
          </Field>
          <Field label="动态验证码"><span className="input-box"><input name="totpCode" placeholder="输入 6 位动态验证码" inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" maxLength={6} required/></span></Field>
        </> : <>
          <Field label="用户名"><span className="input-box"><input name="username" autoComplete="username" maxLength={32} placeholder="请输入用户名" required/></span></Field>
          <Field label="密码"><PasswordInput name="password" autoComplete="current-password" placeholder="请输入密码"/></Field>
          <Field label="一次性激活码" hint="有效期 24 小时"><span className="input-box"><input name="activationCode" placeholder="输入管理员提供的激活码" autoComplete="off" spellCheck={false} autoCapitalize="none" required/></span></Field>
        </>}
        <Message error={error}/>
        <Button type="submit" busy={pending} className="login-submit">{enrollment ? '完成绑定并登录' : '开始绑定'}</Button>
      </form>
      <div className="login-note login-account-link"><button type="button" className="text-button" disabled={pending} onClick={onBack}>返回登录</button></div>
    </div>
  </section>;
}
