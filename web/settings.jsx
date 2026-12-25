import { useState } from 'react';
import {
  BadgeCheck, ChevronRight, CircleHelp, CircleUserRound, Eye, KeyRound, LockKeyhole, LogOut, PencilLine, Search, ShieldCheck, SunMoon,
  Target, UserRoundCog, UsersRound, UserRoundPlus
} from 'lucide-react';
import { lightHour, darkHour } from './theme';
import { fmt, request, useApp, useData, toNumber, useAction, formValues } from './api';
import { Button, Empty, Field, FormModal, Heading, IconButton, Load, Message, Modal, NumberField, PasswordInput, Segments } from './ui';

const goals = { cut: '减脂', maintain: '维持', bulk: '增肌' };
const sexNames = { male: '男', female: '女' };
const roles = { admin: '管理员', member: '普通成员' };
const targets = { kcal: '每日热量', carbs: '碳水化合物', protein: '蛋白质', fat: '脂肪' };
const macroLabels = { carbs: targets.carbs, protein: targets.protein, fat: targets.fat };
const activities = { sedentary: '主要久坐', light: '日常走动较多', active: '日常走动或体力劳动较多' };
const defaultGoalOffsets = { cut: 10, maintain: 0, bulk: 10 };
const goalPercent = (key, offsets) => {
  const value = offsets[key] * (key === 'cut' ? -1 : 1);
  return (value > 0 ? '+' : value < 0 ? '−' : '') + fmt(Math.abs(value), 1) + '%';
};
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
            ? `按北京时间 ${lightHour}:00 切换浅色，${darkHour}:00 切换深色 · ${({ server: '服务器时间已同步', estimated: '服务器时间离线估算', device: '暂用设备时间' })[theme.clockSource]}`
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
        {!user.readOnly && !user.totpRequired && <PhoneBinding/>}
      </section>
      <div className="stack">
      <Load state={state}>{({ profile: p, energy, target, weight_kg = energy?.weight }) => <>
        <section className="card">
          <div className="card-head">
            <h2><UserRoundCog size={20}/>身体资料</h2>
            {!user.readOnly && <Button kind="soft" icon={PencilLine} onClick={() => open('profile', { profile: p, weight: weight_kg, target })}>编辑资料</Button>}
          </div>
          <InfoRows rows={{
            性别: sexNames[p?.sex], 出生日期: p?.birth_date || (p?.birth_year ? p.birth_year + ' 年（年龄估算）' : null), 日常活动: activities[p?.activity], 身高: p?.height_cm && p.height_cm + ' cm',
            当前体重: weight_kg && weight_kg + ' kg', 当前目标: goals[p?.goal], 目标体重: p?.target_weight && p.target_weight + ' kg'
          }}/>
          {energy && <p className="hint">估算基础代谢 {fmt(energy.bmr)} kcal · 非训练日消耗基线 {fmt(energy.tdee)} kcal{energy.activityAssumed ? ' · 暂按久坐估算' : ''}</p>}
        </section>
        <NutritionTarget target={target} profile={p} weight={weight_kg}/>
      </>}</Load>
      </div>
    </div>
  </>;
}

function NutritionTarget({ target, profile, weight }) {
  const { user, open } = useApp();
  const [help, setHelp] = useState(false);
  const refill = target.workoutRefill === false ? 0 : (target.refillFraction ?? .5);
  const protectedTarget = target.protected;
  const offsets = target.goalOffsets ?? defaultGoalOffsets;
  return <section className="card">
    <div className="card-head">
      <div className="nutrition-heading">
        <h2><Target size={20}/>基础营养目标</h2>
        <IconButton label="查看营养目标计算公式及依据" icon={CircleHelp} size={17}
          aria-expanded={help} aria-controls="nutrition-formulas" onClick={() => setHelp(value => !value)}/>
      </div>
      {!user.readOnly && <Button kind="soft" icon={PencilLine} onClick={() => open('target', { target })}>编辑目标</Button>}
    </div>
    <InfoRows rows={Object.fromEntries(Object.entries(targets).map(([key, label]) => [
      label, target[key] == null ? '未计算' : fmt(target[key]) + (key === 'kcal' ? ' kcal' : ' g') +
        (target.ratios && key !== 'kcal' ? ' · ' + fmt(target.ratios[key], 2) + ' g/kg' : '')
    ]))}/>
    <p className="hint">{target.mode === 'ratio' ? '自定义倍数：用当天或此前最近的体重换算，首次称重前用首次实测体重。倍数不随体重改变。'
      : protectedTarget ? '固定目标已锁定，不随身体资料或训练变化。'
      : target.kcal == null ? '暂不生成目标。请确认已成年、补全身体资料和体重；自动模式不适用时可自行设置。'
      : '日常自动模式：这里显示未回补的基础值。完成并记录训练后，饮食页自动回补。'}</p>
    <div className="nutrition-refill">
      <div><b>自动目标热量比例</b><small>{Object.keys(goals).map(key => goals[key] + ' ' + goalPercent(key, offsets)).join(' · ')}
        {protectedTarget ? '（自定义目标下暂不生效）' : ''}</small></div>
      {!user.readOnly && <Button kind="soft" onClick={() => open('goal-offsets', { target })}>调整比例</Button>}
    </div>
    <div className="nutrition-refill">
      <div><b>训练热量回补</b><small>{'当前比例 ' + fmt(refill * 100, 1) + '%' +
        (protectedTarget ? '（自定义目标下暂不生效）' : ' · 按当天实际训练自动计算')}</small></div>
      {!user.readOnly && <Button kind="soft" onClick={() => open('nutrition-refill', { target })}>调整回补比例</Button>}
    </div>
    <div className="nutrition-formulas" id="nutrition-formulas" hidden={!help}>
      <h3>公式和依据</h3>
      <ul>
        <li><b>研究公式：</b><a href="https://pubmed.ncbi.nlm.nih.gov/2305711/" target="_blank" rel="noopener noreferrer">Mifflin–St Jeor</a> 估算静息消耗：10 × 体重 + 6.25 × 身高 − 5 × 周岁 + 性别常数（男性 +5，女性 −161）。仅有出生年份时年龄为估算。</li>
        <li><b>系统默认：</b>静息消耗 × 非训练活动档（1.2／1.35／1.5）= 非训练日维持消耗估计。以它为基准，系统默认减脂 −10%、维持 0%、增肌 +10%；可在「调整比例」中修改。默认值不是生理标准。</li>
        <li><b>蛋白质：</b><a href="https://pubmed.ncbi.nlm.nih.gov/28642676/" target="_blank" rel="noopener noreferrer">ISSN 指南</a>给多数运动者的参考为 1.4–2.0 g/kg。系统默认减脂 2.0、维持和增肌 1.8 g/kg；<a href="https://pubmed.ncbi.nlm.nih.gov/26817506/" target="_blank" rel="noopener noreferrer">减脂期研究</a>支持在热量不足时适当提高蛋白。</li>
        <li><b>脂肪与碳水：</b><a href="https://pubmed.ncbi.nlm.nih.gov/26891166/" target="_blank" rel="noopener noreferrer">ACSM 联合指南</a>常见脂肪参考为总热量 20%–35%；25% 是系统默认。碳水 =（热量 − 蛋白质 × 4 − 脂肪 × 9）÷ 4，是预算推导值；高训练量时应按实际需求复核。</li>
        <li><b>训练回补：</b>力量训练每个有效组统一按 3 分钟、动作 MET 和体重估算；有氧训练按该次记录实际估算的净运动消耗计入。两者合计后乘以回补比例并加给碳水。自定义目标锁定时不回补。50% 是产品策略，不是指南定值。</li>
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
              const root = account.isSuperAdmin ?? account.username === 'body';
              return <div key={account.username} className="user-row">
                <div className="profile-head">
                  <span className="avatar">{avatar(account.displayName)}</span><div>
                    <b>{account.displayName}{me && <small>（我）</small>}</b><small>@{account.username}</small>{user.totpRequired && <small>动态验证码：{account.totpEnabled ? '已绑定' : '待绑定'}</small>}
                  </div>
                </div>
                <span className="user-role">{root ? '超级管理员' : roles[account.role]}</span>
                <span className={'tag ' + (account.active ? '' : 'gray')}>{account.active ? '正常' : '已停用'}</span>
                <small className="login-time">{timestamp(account.lastLogin)}</small>
                {me || root ? <span className="locked-label"><BadgeCheck size={16}/>{me ? '当前账号' : '受保护'}</span> :
                  <div className="user-actions">
                    <button onClick={() => open('edit', { account })}>编辑</button>
                    <button onClick={() => open('reset', { account })}>重置密码</button>
                    {user.totpRequired && <button onClick={() => open('totp', { account })}>{account.totpEnabled ? '重置动态验证码' : '签发激活码'}</button>}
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
  const [receipt, setReceipt] = useState(null);
  async function save(fields) {
    const data = { displayName: fields.displayName.trim() || account?.username || fields.username.trim(), role };
    if (!account) {
      data.username = fields.username.trim();
      data.password = fields.password;
    }
    const result = await request('/api/users' + (account ? '/' + account.username : ''), { method: account ? 'PATCH' : 'POST', data });
    if (result.activation) setReceipt(result.activation);
    else done(account ? '用户信息已更新' : '用户已创建');
  }
  if (receipt) return <ActivationReceipt receipt={receipt} onClose={() => done('用户已创建，激活码已签发')}/>;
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
      await request('/api/auth/password', { method: 'POST', data: { currentPassword: fields.currentPassword, password: fields.password, ...(user.totpRequired && { totpCode: fields.totpCode }) } });
      history.replaceState(null, '', location.pathname);
      setUser(null, '密码已修改，请使用新密码登录');
    }
  }
  return <FormModal title={account ? '重置密码 · ' + target.username : '修改密码'} submit={account ? '确认重置' : '确认修改'} onSave={save}>
    {!account && <Field label="当前密码"><PasswordInput name="currentPassword" icon={KeyRound} autoComplete="current-password"/></Field>}
    {!account && user.totpRequired && <Field label="动态验证码" hint="请输入当前 6 位数字"><input name="totpCode" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code"/></Field>}
    <Field label="新密码" hint="至少 8 个字符"><PasswordInput name="password" minLength={8} autoComplete="new-password"/></Field>
    <Field label="确认新密码"><PasswordInput name="confirm" minLength={8} autoComplete="new-password"/></Field>
    <p className="hint">保存后，该账号在所有设备上的登录都将失效。{target.username === 'body' ? '使用原密码的 Basic 和 Bearer 调用也需要同步更新。' : ''}</p>
  </FormModal>;
}

function ActivationReceipt({ receipt, onClose }) {
  return <Modal title="一次性激活码" onClose={onClose}>
    <div className="stack">
      <p>请通过安全方式将激活码交给 {receipt.username}。对方在首次登录时自行扫码绑定身份验证器。</p>
      <Field label="激活码（仅显示本次）"><input value={receipt.activationCode} readOnly onFocus={event => event.target.select()}/></Field>
      <p className="hint">有效期至 {timestamp(receipt.expiresAt)}，绑定成功后失效。请勿公开分享。</p>
    </div>
    <footer><Button onClick={onClose}>完成</Button></footer>
  </Modal>;
}

function TotpForm({ account }) {
  const { done } = useApp();
  const [receipt, setReceipt] = useState(null);
  if (receipt) return <ActivationReceipt receipt={receipt} onClose={() => done('激活码已签发')}/>;
  return <FormModal title={(account.totpEnabled ? '重置动态验证码' : '签发激活码') + ' · ' + account.username} submit="签发激活码" onSave={async fields => {
    const result = await request('/api/users/' + account.username + '/totp', { method: 'POST', data: fields });
    setReceipt(result);
  }}>
    <Field label="当前管理员密码"><PasswordInput name="currentPassword" autoComplete="current-password"/></Field>
    <Field label="当前管理员动态验证码" hint="若刚登录，请等待验证码更新"><input name="totpCode" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code"/></Field>
    <p className="hint">签发新激活码后，原密钥和登录会话立即失效。成员首次登录时自行绑定。</p>
  </FormModal>;
}

export function AccountDialog() {
  const { modal, done, user, setUser, setProfileSex } = useApp();
  const { account, profile, target } = modal;
  switch (modal.type) {
    case 'create':
    case 'edit': return <UserForm account={account}/>;
    case 'totp': return <TotpForm account={account}/>;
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
    case 'nutrition-refill': return <RefillDialog target={target} done={done}/>;
    case 'goal-offsets': return <GoalOffsetsDialog target={target} done={done}/>;
    case 'profile': return <FormModal title={modal.onboarding ? '填写基础资料' : '编辑身体资料'} onSave={async fields => {
      const data = { sex: fields.sex || null, goal: fields.goal || null, activity: fields.activity || null, birth_date: fields.birth_date || null };
      for (const key of ['birth_year', 'height_cm', 'target_weight']) data[key] = toNumber(fields[key]) ?? null;
      const weight = toNumber(fields.weight_kg);
      if (weight != null && weight !== modal.weight) data.weight_kg = weight;
      const saved = await request('/profile', { method: 'PATCH', data });
      setProfileSex(saved.profile?.sex ?? null);
      done('身体资料已更新');
    }}>
      {modal.onboarding && <p className="hint">性别和目标体重可稍后补充。选择性别后才能估算每日消耗并生成基础营养目标。</p>}
      {!modal.onboarding && <p className="hint">{target?.protected
        ? '营养目标已开启手动保护。要按身体资料计算，请在「编辑目标」中切回自动计算。'
        : '营养目标使用当前体重计算，目标体重用于记录你的计划。'}</p>}
      <div className="columns-2">
        <Field label="性别"><select name="sex" defaultValue={profile?.sex || ''}>
          <option value="">未设置</option><option value="male">男</option><option value="female">女</option>
        </select></Field>
        <NumberField label="出生年份" name="birth_year" min={1900} max={new Date().getFullYear()} step={1} defaultValue={profile?.birth_year}/>
        <Field label="完整出生日期（用于计算周岁）"><input type="date" name="birth_date" min="1900-01-01" defaultValue={profile?.birth_date || ''} required={modal.onboarding}/></Field>
        <Field label="非训练日常活动"><select name="activity" defaultValue={profile?.activity || ''}>
          <option value="">未设置（暂按久坐估算）</option>{Object.entries(activities).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></Field>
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
  const weight = target.weight;
  const [mode, setMode] = useState(target.mode || 'auto');
  const [grams, setGrams] = useState(() => Object.fromEntries(Object.keys(macroLabels).map(key => [
    key, target[key] == null ? '' : String(Number(target[key].toFixed(1)))
  ])));
  const [ratios, setRatios] = useState(() => target.ratios ?? Object.fromEntries(
    Object.keys(macroLabels).map(key => [key, weight && target[key] != null ? Math.round(target[key] / weight * 100) / 100 : ''])
  ));
  const valid = weight > 0 && Object.values(ratios).every(value => value !== '' && Number.isFinite(Number(value)));
  const kcal = valid ? weight * (4 * Number(ratios.carbs) + 4 * Number(ratios.protein) + 9 * Number(ratios.fat)) : null;
  const normalizedGrams = Object.fromEntries(Object.keys(macroLabels).map(key => [
    key, grams[key] === '' ? null : Number(Number(grams[key]).toFixed(1))
  ]));
  const fixedKcal = Object.values(normalizedGrams).every(value => value != null && Number.isFinite(value))
    ? 4 * normalizedGrams.carbs + 4 * normalizedGrams.protein + 9 * normalizedGrams.fat : null;
  return <FormModal title="编辑基础营养目标" onSave={async () => {
    const data = { protected: mode !== 'auto' };
    if (mode === 'ratio') {
      if (!valid || kcal <= 0) throw new Error('请先记录体重，并填写有效倍数');
      data.ratios = Object.fromEntries(Object.keys(macroLabels).map(key => [key, Number(ratios[key])]));
    } else if (mode === 'fixed') {
      if (fixedKcal == null || fixedKcal < 1 || fixedKcal > 30000) throw new Error('请填写有效的碳水、蛋白质和脂肪克数');
      Object.assign(data, normalizedGrams);
    }
    await request('/target', { method: 'PUT', data });
    done(mode === 'ratio' ? '已保存体重倍数' : mode === 'fixed' ? '固定目标已保存' : '已开启日常自动计算');
  }}>
    <Field label="目标设置方式"><select value={mode} onChange={event => setMode(event.target.value)}>
      <option value="auto">日常自动计算</option>
      <option value="ratio">自定义：按体重倍数</option>
      <option value="fixed">自定义：固定克数</option>
    </select></Field>
    {mode === 'ratio' && <>
      <p className="hint">{weight ? '当前体重 ' + fmt(weight) + ' kg。填每公斤的克数，系统自动换算。' : '还没有体重记录，请先在身体资料中补填。'}</p>
      <div className="columns-2 nutrition-target-fields">{Object.entries(macroLabels).map(([key, label]) => {
        const value = ratios[key];
        return <NumberField key={key} label={label} unit="g/kg" min={0} max={key === 'carbs' ? 30 : 10} step="any" required
          name={key} value={value} onChange={event => setRatios({ ...ratios, [key]: event.target.value })}
          hint={weight && value !== '' ? '换算为 ' + fmt(weight * Number(value)) + ' g／天' : undefined}/>;
      })}</div>
      <p className="hint" aria-live="polite">每日热量 {kcal == null ? '待计算' : fmt(kcal) + ' kcal'}。体重变化时会重算克数，倍数保持不变。</p>
    </>}
    {mode === 'fixed' && <>
      <div className="columns-2 nutrition-target-fields">
        <Field label="每日热量（自动计算）">
          <span className="input-box">
            <input type="text" readOnly value={fixedKcal == null ? '' : fmt(fixedKcal)} placeholder="待计算" aria-live="polite"/>
            <span className="suffix">kcal</span>
          </span>
        </Field>
        {Object.entries(macroLabels).map(([key, label]) =>
          <NumberField key={key} name={key} label={label} unit="g" min={0} max={5000} step="0.1" required value={grams[key]}
            onChange={event => setGrams({ ...grams, [key]: event.target.value })}
            onBlur={() => { if (normalizedGrams[key] != null) setGrams(previous => ({ ...previous, [key]: String(normalizedGrams[key]) })); }}/>)}
      </div>
      <p className="hint">热量随克数实时更新：碳水 × 4 + 蛋白质 × 4 + 脂肪 × 9。已有固定目标只在重新保存后更新。</p>
    </>}
    <p className="hint">{mode === 'auto' ? '自动模式按身体资料和目标计算，训练后按当天记录回补，不启用碳循环。' : '自定义目标不叠加训练回补。'}</p>
  </FormModal>;
}

function RefillDialog({ target, done }) {
  return <FormModal title="调整训练回补比例" submit="保存比例" onSave={async fields => {
    const refillFraction = Number(fields.refillPercent) / 100;
    await request('/target', { method: 'PUT', data: { refillFraction, workoutRefill: refillFraction > 0 } });
    done('训练回补比例已保存');
  }}>
    <p className="hint">按当天有效力量组和有氧净运动消耗回补；力量训练无需填写时长，有氧建议填写实际时长。默认 50%，填 0 即关闭。只改变饮食目标，不改变消耗估算。</p>
    <NumberField label="回补比例" name="refillPercent" unit="%" min={0} max={100} step="0.1" required
      defaultValue={target.workoutRefill === false ? 0 : Number(((target.refillFraction ?? .5) * 100).toFixed(1))}/>
  </FormModal>;
}

function GoalOffsetsDialog({ target, done }) {
  const offsets = target.goalOffsets ?? defaultGoalOffsets;
  const [values, setValues] = useState({ cut: offsets.cut, maintain: Math.abs(offsets.maintain), bulk: offsets.bulk });
  const [direction, setDirection] = useState(offsets.maintain < 0 ? 'below' : 'above');
  const reset = () => { setValues(defaultGoalOffsets); setDirection('above'); };
  return <FormModal title="调整自动目标热量比例" submit="保存比例" onSave={async () => {
    await request('/target', { method: 'PUT', data: { goalOffsets: {
      cut: Number(values.cut), maintain: Number(values.maintain) * (direction === 'below' ? -1 : 1), bulk: Number(values.bulk)
    } } });
    done('自动目标热量比例已更新');
  }}>
    <p className="hint">以预计维持消耗为基准，分别调整三个档位。输入范围 0–30%，30% 是设置上限，不是建议。保存只影响当前账号，不更改已锁定的自定义目标。</p>
    <div className="columns-2">{Object.entries({cut: '减脂 · 减少', maintain: '维持 · 调整', bulk: '增肌 · 增加'}).map(([key,label]) =>
      <NumberField key={key} label={label} unit="%" name={key} min={0} max={30} step="0.1" required value={values[key]}
        onChange={event => setValues({ ...values, [key]: event.target.value })}/>)}
      <Field label="维持档调整方向"><select value={direction} onChange={event => setDirection(event.target.value)} disabled={Number(values.maintain) === 0}>
        <option value="above">高于预计维持消耗</option><option value="below">低于预计维持消耗</option>
      </select></Field>
    </div>
    <Button type="button" kind="soft" onClick={reset}>恢复默认</Button>
  </FormModal>;
}
