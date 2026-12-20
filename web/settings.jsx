import { useState } from 'react';
import {
  BadgeCheck, ChevronRight, CircleHelp, CircleUserRound, Eye, KeyRound, LockKeyhole, LogOut, PencilLine, Search, ShieldCheck, SunMoon,
  Target, UserRoundCog, UsersRound, UserRoundPlus
} from 'lucide-react';
import { lightHour, darkHour } from './theme';
import { fmt, request, useApp, useData, toNumber, useAction, formValues } from './api';
import { Button, Empty, Field, FormModal, Heading, IconButton, Load, Message, NumberField, PasswordInput, Segments } from './ui';

const goals = { cut: '减脂', maintain: '维持', bulk: '增肌' };
const sexNames = { male: '男', female: '女' };
const roles = { admin: '管理员', member: '普通成员' };
const targets = { kcal: '每日热量', carbs: '碳水化合物', protein: '蛋白质', fat: '脂肪' };
const roleText = user => user.readOnly ? '只读模式' : roles[user.role];
const avatar = name => [...name][0].toUpperCase();
const timestamp = ms => ms ? new Date(ms).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
}) : '尚未登录';

function InfoRows({ rows }) {
  return <dl className="info-rows">{Object.entries(rows).map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value || '未设置'}</dd></div>)}</dl>;
}

function PhoneBinding() {
  const state = useData('/api/auth/phone/binding');
  const { run, error, pending } = useAction();
  const [opened, setOpened] = useState(false);
  const [captcha, setCaptcha] = useState(null);
  const [sms, setSms] = useState(null);
  const [saved, setSaved] = useState(null);
  const [oldSms, setOldSms] = useState(null);
  const binding = saved ?? state.data;
  const replacing = binding?.bound === true;

  const loadCaptcha = () => run(async () => {
    setOpened(true);
    setSms(null);
    setCaptcha(await request('/api/auth/captcha'));
  });

  function submit(event) {
    event.preventDefault();
    if (pending) return;
    const data = formValues(event);
    if (sms) {
      run(async () => {
        const result = await request('/api/auth/phone/' + (replacing ? 'replace' : 'bind'), {
          method: 'POST', data: {
            ...sms, code: data.code,
            ...(oldSms && { oldPhone: oldSms.phone, oldChallengeId: oldSms.challengeId, oldCode: data.oldCode })
          }
        });
        setSaved({ ...result, enabled: binding.enabled });
        setOpened(false);
        setSms(null);
        setOldSms(null);
      });
      return;
    }
    if (!captcha) return;
    run(async () => {
      const id = captcha.id;
      setCaptcha(null);
      const purpose = replacing ? (oldSms ? 'replace-new' : 'replace-old') : 'bind';
      const { challengeId } = await request('/api/auth/phone/send', {
        method: 'POST', data: { purpose, phone: data.phone, captchaId: id, captchaAnswer: data.captchaAnswer }
      });
      if (purpose === 'replace-old') {
        setOldSms({ phone: data.phone, challengeId });
        setCaptcha(await request('/api/auth/captcha'));
      } else {
        setSms({ phone: data.phone, challengeId });
      }
    });
  }

  if (!binding?.enabled && !binding?.bound) return null;
  return <div className="phone-binding">
    {replacing && <p className="hint">已绑定手机号 {binding.maskedPhone}</p>}
    {!opened ? binding.enabled && <Button kind="soft" busy={pending} onClick={loadCaptcha}>{replacing ? '更换手机号' : '绑定手机号'}</Button> :
      <form className="stack" onSubmit={submit}>
        {sms ? <>
          {replacing && <Field label="原手机号短信验证码"><input name="oldCode" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></Field>}
          <Field label={replacing ? '新手机号短信验证码' : '短信验证码'}><input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></Field>
        </> : <>
          {oldSms && <p className="hint">验证码已发往原手机号。请继续验证新号码。</p>}
          <Field label={replacing ? (oldSms ? '新手机号' : '当前绑定的完整手机号') : '中国大陆手机号'}><input key={oldSms ? 'new' : 'initial'} name="phone" type="tel" autoComplete="tel-national" inputMode="numeric" pattern="1[3-9][0-9]{9}" maxLength={11} required/></Field>
          <div className="phone-binding-captcha">
          <Field label="图形验证码"><input key={captcha?.id} name="captchaAnswer" placeholder="输入 4 位数字" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required disabled={!captcha || pending}/></Field>
          {captcha && <button type="button" className="phone-binding-image" onClick={loadCaptcha} disabled={pending} aria-label="换一张验证码">
            <img src={captcha.image} width="134" height="56" alt="四位数字验证码"/>
          </button>}
          </div>
        </>}
        {error && <p className="hint" role="alert">{error}</p>}
        <div className="phone-binding-actions">
          {sms || !captcha ? <Button type="button" kind="soft" busy={pending} onClick={loadCaptcha}>{sms ? '重新获取短信' : '获取图形验证码'}</Button> : null}
          <Button type="submit" busy={pending} disabled={!sms && !captcha}>{sms ? (replacing ? '确认换绑' : '确认绑定') : '发送短信验证码'}</Button>
          <Button type="button" kind="soft" disabled={pending} onClick={() => { setOpened(false); setSms(null); setOldSms(null); }}>取消</Button>
        </div>
      </form>}
  </div>;
}

export function Settings() {
  const { open, user, canManage, go, theme } = useApp();
  const state = useData('/profile');
  return <>
    <Heading title="个人设置" description="管理账号、外观、身体资料与每日目标。"/>
    <div className="settings-grid">
      <section className="card identity">
        <div className="profile-head">
          <div className="avatar">{avatar(user.displayName)}</div>
          <div><h2>{user.displayName}</h2></div>
        </div>
        <span className="tag">{user.readOnly ? <Eye size={14}/> : <ShieldCheck size={14}/>}{roleText(user)}</span>
        <div className="appearance">
          <h3 className="icon-title"><SunMoon size={18}/>外观</h3>
          <Segments label="外观模式" options={{ auto: '自动', light: '浅色', dark: '深色' }}
            selected={theme.mode} onChange={theme.selectMode}/>
          <small>{theme.mode === 'auto'
            ? `按本地时间 ${lightHour}:00 切换浅色，${darkHour}:00 切换深色`
            : '仅在此浏览器中固定使用' + (theme.mode === 'light' ? '浅色' : '深色')}</small>
        </div>
        <div className="settings-links">
          {!user.readOnly && <>
            <button onClick={() => open('nickname')}><CircleUserRound/>修改昵称<ChevronRight/></button>
            <button onClick={() => open('password')}><LockKeyhole/>修改密码<ChevronRight/></button>
          </>}
          {canManage && <button onClick={() => go('users')}><UsersRound/>用户管理<ChevronRight/></button>}
          <button onClick={() => open('logout')}><LogOut/>退出登录<ChevronRight/></button>
        </div>
        {!user.readOnly && <PhoneBinding/>}
      </section>
      <Load state={state}>{({ profile: p, energy, target, weight_kg = energy?.weight }) => <div className="stack">
        <section className="card">
          <div className="card-head">
            <h2><UserRoundCog size={20}/>身体资料</h2>
            {!user.readOnly && <Button kind="soft" icon={PencilLine} onClick={() => open('profile', { profile: p, weight: weight_kg, target })}>编辑资料</Button>}
          </div>
          <InfoRows rows={{
            性别: sexNames[p?.sex], 出生年份: p?.birth_year, 身高: p?.height_cm && p.height_cm + ' cm',
            当前体重: weight_kg && weight_kg + ' kg', 当前目标: goals[p?.goal], 目标体重: p?.target_weight && p.target_weight + ' kg'
          }}/>
          {energy && <p className="hint">估算基础代谢 {fmt(energy.bmr)} kcal · 非训练日消耗基线 {fmt(energy.tdee)} kcal</p>}
        </section>
        <NutritionTarget target={target} profile={p} weight={weight_kg}/>
      </div>}</Load>
    </div>
  </>;
}

function NutritionTarget({ target, profile, weight }) {
  const { user, done, open } = useApp();
  const [help, setHelp] = useState(false);
  const { run, pending, error } = useAction();
  const refill = target.workoutRefill !== false;
  const missing = [
    !profile?.sex && '性别',
    !profile?.birth_year && '出生年份',
    !profile?.height_cm && '身高',
    !weight && '当前体重'
  ].filter(Boolean);
  return <section className="card">
    <div className="card-head">
      <div className="nutrition-heading">
        <h2><Target size={20}/>基础营养目标</h2>
        <IconButton label="查看营养目标计算公式" icon={CircleHelp} size={17}
          aria-expanded={help} aria-controls="nutrition-formulas" onClick={() => setHelp(value => !value)}/>
      </div>
      {!user.readOnly && <Button kind="soft" icon={PencilLine} onClick={() => open('target', { target })}>编辑目标</Button>}
    </div>
    <InfoRows rows={Object.fromEntries(Object.entries(targets).map(([key, label]) => [label, fmt(target[key]) + (key === 'kcal' ? ' kcal' : ' g')]))}/>
    <p className="hint">{target.protected ? '手动保护已开启。要让目标随资料更新，请在「编辑目标」中切回自动计算。'
      : missing.length ? '当前显示默认目标。请在「编辑资料」中补填' + missing.join('、') + '以自动计算。'
      : '自动计算已开启，目标随性别、出生年份、身高、当前体重和目标方向更新。'}</p>
    <div className="nutrition-refill">
      <div><b>训练热量回补</b><small>开启后，当日热量和碳水目标会随训练消耗增加。</small></div>
      <button type="button" className="nutrition-switch" role="switch" aria-label="训练热量回补" aria-checked={refill}
        disabled={user.readOnly || pending} onClick={() => run(async () => {
          await request('/target', { method: 'PUT', data: { workoutRefill: !refill } });
          done(refill ? '训练回补已关闭' : '训练回补已开启');
        })}><span/></button>
    </div>
    <Message error={error}/>
    <div className="nutrition-formulas" id="nutrition-formulas" hidden={!help}>
      <h3>基础营养目标</h3>
      <ul>
        <li>年龄 = 计算日期所在年份 − 出生年份。基础代谢（kcal）= 10 × 体重（kg）+ 6.25 × 身高（cm）− 5 × 年龄 + 性别常数（男性 +5，女性 −161）。</li>
        <li>非训练日消耗 = 基础代谢 × 1.2 后取整。热量目标 = 非训练日消耗 × 目标系数（减脂 0.8、维持 1、增肌 1.1，未选目标时按维持计算）。</li>
        <li>蛋白质（g）= 体重 × 2.0（减脂）或 1.6（维持、增肌）。脂肪（g）= 体重 × 0.8。</li>
        <li>碳水（g）=（热量目标 − 蛋白质 × 4 − 脂肪 × 9）÷ 4。先将热量、蛋白质和脂肪四舍五入到整数，再计算并取整碳水。</li>
        <li>资料不足或公式算不出有效结果时，显示默认目标（1,800 kcal、碳水 200 g、蛋白质 90 g、脂肪 60 g）。开启手动保护后，基础目标使用保存的数值。</li>
      </ul>
      <h3>训练热量回补</h3>
      <ul>
        <li>净训练消耗（kcal）= 各有效组的 max（MET − 1，0）× 分钟数之和，再乘以 3.5 × 体重 ÷ 200。MET 是动作的代谢当量，减 1 是为了扣除静息消耗。有效组排除热身组，采用记录的训练时长，时长缺失时按每组 3 分钟估算。</li>
        <li>回补热量 = 净训练消耗 × 50%，四舍五入后最多 400 kcal。回补碳水（g）= 回补热量 ÷ 4，蛋白质和脂肪沿用基础目标。</li>
      </ul>
    </div>
  </section>;
}

export function Users() {
  const { user, open } = useApp();
  const state = useData('/api/users');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const list = state.data?.users || [];
  const shown = list.filter(account =>
    (filter === 'all' || account.active === (filter === 'active')) &&
    (account.displayName + ' ' + account.username).toLowerCase().includes(q.trim().toLowerCase())
  );
  return <>
    <Heading title="用户管理" description="管理登录权限，各账号独立保存个人记录。">
      <Button icon={UserRoundPlus} onClick={() => open('create')}>新建用户</Button>
    </Heading>
    <section className="card users-card">
      <div className="user-tools">
        <div className="input-box"><Search size={18}/><input type="search" aria-label="搜索用户" placeholder="搜索用户名或昵称" value={q} onChange={e => setQ(e.target.value)}/></div>
        <Segments label="账号状态" options={{ all: '全部 ' + list.length, active: '正常', disabled: '已停用' }} selected={filter} onChange={setFilter}/>
      </div>
      <Load state={state}>{() => <>
        {!shown.length ? <Empty icon={Search} title="没有匹配的用户" note="试试其他用户名或状态。"/> :
          <div className="users-list">
            <div className="user-row user-head"><span>用户</span><span>角色</span><span>状态</span><span>上次登录</span><span>操作</span></div>
            {shown.map(account => {
              const me = account.username === user.username;
              const root = account.username === 'body';
              return <div key={account.username} className="user-row">
                <div className="profile-head">
                  <span className="avatar">{avatar(account.displayName)}</span><div>
                    <b>{account.displayName}{me && <small>（我）</small>}</b><small>@{account.username}</small>
                  </div>
                </div>
                <span className="user-role">{root ? '主管理员' : roles[account.role]}</span>
                <span className={'tag ' + (account.active ? '' : 'gray')}>{account.active ? '正常' : '已停用'}</span>
                <small className="login-time">{timestamp(account.lastLogin)}</small>
                {me || root ? <span className="locked-label"><BadgeCheck size={16}/>{me ? '当前账号' : '受保护'}</span> :
                  <div className="user-actions">
                    <button onClick={() => open('edit', { account })}>编辑</button>
                    <button onClick={() => open('reset', { account })}>重置密码</button>
                    <button className={account.active ? 'delete' : ''} onClick={() => open('toggle', { account })}>
                      {account.active ? '停用' : '启用'}
                    </button>
                    {account.role === 'member' && <button className="delete" onClick={() => open('delete-member', { account })}>删除</button>}
                  </div>}
              </div>;
            })}
          </div>}
      </>}</Load>
    </section>
  </>;
}

function UserForm({ account }) {
  const { done } = useApp();
  const [role, setRole] = useState(account?.role || 'member');
  async function save(fields) {
    const data = { displayName: fields.displayName.trim() || account?.username || fields.username.trim(), role };
    if (!account) {
      data.username = fields.username.trim();
      data.password = fields.password;
    }
    await request('/api/users' + (account ? '/' + account.username : ''), { method: account ? 'PATCH' : 'POST', data });
    done(account ? '用户信息已更新' : '用户已创建');
  }
  return <FormModal title={account ? '编辑用户 · ' + account.username : '新建用户'} submit={account ? '保存修改' : '创建用户'} onSave={save}>
    {!account && <Field label="用户名" hint="3 至 32 位，以字母或数字开头">
      <input name="username" data-focus autoComplete="off" placeholder="字母、数字、点、短横线或下划线" minLength={3} maxLength={32} required/>
    </Field>}
    <Field label="昵称" hint="选填"><input name="displayName" maxLength={32} defaultValue={account?.displayName} placeholder="留空使用用户名"/></Field>
    {!account && <Field label="初始密码" hint="至少 8 个字符"><PasswordInput name="password" minLength={8} autoComplete="new-password" placeholder="为新用户设置密码"/></Field>}
    <Field label="用户角色"><select name="role" value={role} onChange={e => setRole(e.target.value)}>
      <option value="member">普通成员</option><option value="admin">管理员</option>
    </select></Field>
    <p className="hint">{role === 'admin' ? '管理员可以创建用户、调整权限、停用成员和重置密码，请只授予可信的人。' :
      '普通成员可以管理自己的资料、记录和登录密码。'}{account && account.role !== role ? '修改角色会让该用户退出登录。' : ''}</p>
  </FormModal>;
}

function PasswordForm({ account }) {
  const { user, done, setUser } = useApp();
  const target = account ?? user;
  async function save(fields) {
    if (fields.password !== fields.confirm) throw new Error('两次输入的新密码不一致');
    if (account) {
      await request('/api/users/' + account.username, { method: 'PATCH', data: { password: fields.password } });
      done('密码已重置，原登录已失效');
    } else {
      await request('/api/auth/password', { method: 'POST', data: { currentPassword: fields.currentPassword, password: fields.password } });
      history.replaceState(null, '', location.pathname);
      setUser(null, '密码已修改，请使用新密码登录');
    }
  }
  return <FormModal title={account ? '重置密码 · ' + target.username : '修改密码'} submit={account ? '确认重置' : '确认修改'} onSave={save}>
    {!account && <Field label="当前密码"><PasswordInput name="currentPassword" icon={KeyRound} autoComplete="current-password"/></Field>}
    <Field label="新密码" hint="至少 8 个字符"><PasswordInput name="password" minLength={8} autoComplete="new-password"/></Field>
    <Field label="确认新密码"><PasswordInput name="confirm" minLength={8} autoComplete="new-password"/></Field>
    <p className="hint">保存后，该账号在所有设备上的登录都将失效。{target.username === 'body' ? '使用原密码的 Basic 和 Bearer 调用也需要同步更新。' : ''}</p>
  </FormModal>;
}

export function AccountDialog() {
  const { modal, done, user, setUser } = useApp();
  const { account, profile, target } = modal;
  switch (modal.type) {
    case 'create':
    case 'edit': return <UserForm account={account}/>;
    case 'password':
    case 'reset': return <PasswordForm account={account}/>;
    case 'delete-member': return <FormModal title={'删除成员 · ' + account.displayName} danger submit="永久删除"
      onSave={async () => {
        await request('/api/users/' + account.username, { method: 'DELETE', data: {} });
        done('成员账号已删除');
      }}>
      <p>此操作会永久删除该成员账号及其饮食、训练和身体记录，解除手机号绑定，并让该成员退出登录。</p>
    </FormModal>;
    case 'toggle': return <FormModal title={(account.active ? '停用' : '启用') + '用户 · ' + account.username}
      danger={account.active} submit={account.active ? '确认停用' : '确认启用'} onSave={async () => {
        await request('/api/users/' + account.username, { method: 'PATCH', data: { active: !account.active } });
        done(account.active ? '用户已停用' : '用户已启用');
      }}>
      <p>{account.active ? '该用户将立即退出，无法再次登录。已有记录会保留，之后可以重新启用。' : '该用户可以使用现有密码登录并访问自己的记录。'}</p>
    </FormModal>;
    case 'nickname': return <FormModal title="修改昵称" onSave={async data => {
      const result = await request('/api/auth/profile', { method: 'PATCH', data });
      setUser(result.user);
      done('昵称已更新');
    }}><Field label="昵称"><input name="displayName" data-focus defaultValue={user.displayName} required maxLength={32}/></Field></FormModal>;
    case 'target': return <TargetDialog target={target} done={done}/>;
    case 'profile': return <FormModal title={modal.onboarding ? '填写基础资料' : '编辑身体资料'} onSave={async fields => {
      const data = { sex: fields.sex || null, goal: fields.goal || null };
      for (const key of ['birth_year', 'height_cm', 'target_weight']) data[key] = toNumber(fields[key]) ?? null;
      const weight = toNumber(fields.weight_kg);
      if (weight != null && weight !== modal.weight) data.weight_kg = weight;
      await request('/profile', { method: 'PATCH', data });
      done('身体资料已更新');
    }}>
      {modal.onboarding && <p className="hint">用这些资料估算每日消耗并生成基础营养目标。目标体重可以稍后补充。</p>}
      {!modal.onboarding && <p className="hint">{target?.protected
        ? '营养目标已开启手动保护。要按身体资料计算，请在「编辑目标」中切回自动计算。'
        : '营养目标使用当前体重计算，目标体重用于记录你的计划。'}</p>}
      <div className="columns-2">
        <Field label="性别"><select name="sex" required={modal.onboarding} defaultValue={profile?.sex || ''}>
          <option value="">未设置</option><option value="male">男</option><option value="female">女</option>
        </select></Field>
        <NumberField label="出生年份" name="birth_year" min={1900} max={new Date().getFullYear()} step={1} defaultValue={profile?.birth_year} required={modal.onboarding}/>
        <NumberField label="身高" name="height_cm" min={50} max={280} unit="cm" defaultValue={profile?.height_cm} required={modal.onboarding}/>
        <NumberField label="当前体重" name="weight_kg" min={20} max={500} step="any" unit="kg" defaultValue={modal.weight} required={modal.onboarding || (!target?.protected && !modal.weight)}/>
        <NumberField label="目标体重" name="target_weight" min={20} max={500} unit="kg" defaultValue={profile?.target_weight}/>
      </div>
      <Field label="当前目标"><select name="goal" defaultValue={profile?.goal || ''}>
        <option value="">未设置</option>{Object.entries(goals).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select></Field>
    </FormModal>;
    default: return null;
  }
}

function TargetDialog({ target, done }) {
  const [mode, setMode] = useState(target.protected ? 'manual' : 'auto');
  return <FormModal title="编辑基础营养目标" onSave={async fields => {
    const data = { protected: mode === 'manual' };
    if (data.protected) {
      for (const key of Object.keys(targets)) data[key] = Number(fields[key]);
    }
    await request('/target', { method: 'PUT', data });
    done(data.protected ? '基础营养目标已保存并保护' : '已开启自动计算');
  }}>
    <Field label="目标设置方式"><select value={mode} onChange={event => setMode(event.target.value)}>
      <option value="manual">手动设置并保护</option>
      <option value="auto">按身体资料自动计算</option>
    </select></Field>
    <div className="columns-2 nutrition-target-fields" hidden={mode === 'auto'}>{Object.entries(targets).map(([key, label]) =>
      <NumberField key={key} name={key} label={label} unit={key === 'kcal' ? 'kcal' : 'g'} min={key === 'kcal' ? 1 : 0}
        max={key === 'kcal' ? 30000 : 5000} required={mode === 'manual'} disabled={mode === 'auto'} defaultValue={target[key]}/>)}</div>
    <p className="hint">{mode === 'manual'
      ? '保存后，修改身体资料或记录体重时，系统会保留这组目标。'
      : '保存后，系统会根据身体资料和当前体重重新计算目标。'}</p>
  </FormModal>;
}
