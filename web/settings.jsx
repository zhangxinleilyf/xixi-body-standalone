import { useState } from 'react';
import {
  BadgeCheck, ChevronRight, CircleUserRound, Eye, KeyRound, LockKeyhole, LogOut, PencilLine, Search, ShieldCheck,
  Target, UserRoundCog, UsersRound, UserRoundPlus
} from 'lucide-react';
import { fmt, request, useApp, useData, toNumber } from './api';
import { Button, Empty, Field, FormModal, Heading, Load, NumberField, PasswordInput, Segments } from './ui';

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

export function Settings() {
  const { open, user, canManage, go } = useApp();
  const state = useData('/profile');
  return <>
    <Heading title="个人设置" description="管理登录信息、身体资料与每日目标。"/>
    <div className="settings-grid">
      <section className="card identity">
        <div className="profile-head">
          <div className="avatar">{avatar(user.displayName)}</div>
          <div><h2>{user.displayName}</h2><small>@{user.username}</small></div>
        </div>
        <span className="tag">{user.readOnly ? <Eye size={14}/> : <ShieldCheck size={14}/>}{roleText(user)}</span>
        <div className="settings-links">
          {!user.readOnly && <>
            <button onClick={() => open('nickname')}><CircleUserRound/>修改昵称<ChevronRight/></button>
            <button onClick={() => open('password')}><LockKeyhole/>修改密码<ChevronRight/></button>
          </>}
          {canManage && <button onClick={() => go('users')}><UsersRound/>用户管理<ChevronRight/></button>}
          <button onClick={() => open('logout')}><LogOut/>退出登录<ChevronRight/></button>
        </div>
      </section>
      <Load state={state}>{({ profile: p, energy, target }) => <div className="stack">
        <section className="card">
          <div className="card-head">
            <h2><UserRoundCog size={20}/>身体资料</h2>
            {!user.readOnly && <Button kind="soft" icon={PencilLine} onClick={() => open('profile', { profile: p })}>编辑资料</Button>}
          </div>
          <InfoRows rows={{
            性别: sexNames[p?.sex], 出生年份: p?.birth_year, 身高: p?.height_cm && p.height_cm + ' cm',
            当前目标: goals[p?.goal], 目标体重: p?.target_weight && p.target_weight + ' kg'
          }}/>
          {energy && <p className="hint">估算基础代谢 {fmt(energy.bmr)} kcal · 每日消耗 {fmt(energy.tdee)} kcal</p>}
        </section>
        <section className="card">
          <div className="card-head">
            <h2><Target size={20}/>基础营养目标</h2>
            {!user.readOnly && <Button kind="soft" icon={PencilLine} onClick={() => open('target', { target })}>编辑目标</Button>}
          </div>
          <InfoRows rows={Object.fromEntries(Object.entries(targets).map(([key, label]) => [label, fmt(target[key]) + (key === 'kcal' ? ' kcal' : ' g')]))}/>
          <p className="hint">{energy?.source === 'adaptive' ? '当前处于自适应模式。概览使用近期摄入与体重变化估算目标，基础目标仅在记录不足时启用。' :
            '概览会在基础目标上加回部分训练消耗。近期饮食和体重记录充足后，将沿用原有的自适应计算。'}</p>
        </section>
      </div>}</Load>
    </div>
  </>;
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
    {!account && <Field label="初始密码" hint="至少 10 个字符"><PasswordInput name="password" minLength={10} autoComplete="new-password" placeholder="为新用户设置密码"/></Field>}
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
    <input hidden name="username" autoComplete="username" readOnly value={target.username}/>
    {!account && <Field label="当前密码"><PasswordInput name="currentPassword" icon={KeyRound} autoComplete="current-password"/></Field>}
    <Field label="新密码" hint="至少 10 个字符"><PasswordInput name="password" minLength={10} autoComplete="new-password"/></Field>
    <Field label="确认新密码"><PasswordInput name="confirm" minLength={10} autoComplete="new-password"/></Field>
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
    case 'target': return <FormModal title="编辑基础营养目标" onSave={async data => {
      await request('/target', { method: 'PUT', data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Number(v)])) });
      done('营养目标已保存');
    }}>
      <div className="columns-2">{Object.entries(targets).map(([key, label]) =>
        <NumberField key={key} name={key} label={label} unit={key === 'kcal' ? 'kcal' : 'g'} min={key === 'kcal' ? 1 : 0}
          max={key === 'kcal' ? 30000 : 5000} required defaultValue={target[key]}/>)}</div>
      <p className="hint">基础目标用于非自适应模式，概览显示的数值可能包含训练回补。</p>
    </FormModal>;
    case 'profile': return <FormModal title="编辑身体资料" onSave={async fields => {
      const data = { sex: fields.sex || null, goal: fields.goal || null };
      for (const key of ['birth_year', 'height_cm', 'target_weight']) data[key] = toNumber(fields[key]) ?? null;
      await request('/profile', { method: 'PATCH', data });
      done('身体资料已更新');
    }}>
      <div className="columns-2">
        <Field label="性别"><select name="sex" defaultValue={profile?.sex || ''}>
          <option value="">未设置</option><option value="male">男</option><option value="female">女</option>
        </select></Field>
        <NumberField label="出生年份" name="birth_year" min={1900} max={new Date().getFullYear()} step={1} defaultValue={profile?.birth_year}/>
        <NumberField label="身高" name="height_cm" min={50} max={280} unit="cm" defaultValue={profile?.height_cm}/>
        <NumberField label="目标体重" name="target_weight" min={20} max={500} unit="kg" defaultValue={profile?.target_weight}/>
      </div>
      <Field label="当前目标"><select name="goal" defaultValue={profile?.goal || ''}>
        <option value="">未设置</option>{Object.entries(goals).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select></Field>
    </FormModal>;
    default: return null;
  }
}
