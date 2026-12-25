import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, Sparkles, CalendarDays, ChartNoAxesCombined, CheckCircle2, ChevronDown,
  ClipboardList, Cable, Droplets, Dumbbell, Ellipsis, Eye, LayoutGrid,
  LogOut, Moon, Plus, Rocket, Scale, Settings2, Sun, SunMoon, UsersRound, Utensils, BookOpen
} from 'lucide-react';
import { AppContext, today, shift, shortDate, request, useApp, mealNames } from './api';
import { Brand, IconButton, Modal, FormModal } from './ui';
import { useTheme, nextThemeMode, themeModeLabels } from './theme';
import { Overview, Training } from './journal';
import { Trends, History, Review, Library, FoodLibrary } from './insights';
import { Settings, Users, AccountDialog } from './settings';
import { AiConnections } from './ai-connections';
import { DesktopDeviceSettings, DesktopRecord, LocalConnector } from './desktop-record';
import { AgentPairingScanner } from './agent-pairing';
import { DeployPage } from './deploy';
import { MemberAiMode, MemberAiAdminPage, MemberAiUsagePage } from './member-ai';
import { FeedbackPage, FeedbackAdminPage } from './feedback';
import { RecordDialog } from './record';
import { MealReuseDialog, MealTemplateSaveDialog } from './meal-reuse';

const pages = {
  home: ['每日概览', LayoutGrid, Overview],
  training: ['训练日志', Dumbbell, Training],
  trends: ['数据趋势', ChartNoAxesCombined, Trends],
  history: ['历史记录', CalendarDays, History],
  review: ['周期评估', ClipboardList, Review],
  library: ['动作库', BookOpen, Library],
  foods: ['食物库', Utensils, FoodLibrary],
  assistants: ['AI 配置', Settings2, AssistantPage],
  'ai-record': ['AI 记录', Sparkles, null],
  settings: ['个人设置', Settings2, Settings],
  users: ['用户管理', UsersRound, Users],
  deploy: ['发版', Rocket, DeployPage],
  feedback: ['问题反馈', ClipboardList, FeedbackPage],
  'feedback-admin': ['反馈管理', ClipboardList, FeedbackAdminPage],
  'ai-admin': ['AI 服务管理', Sparkles, MemberAiAdminPage],
  'ai-usage': ['AI 用量统计', ChartNoAxesCombined, MemberAiUsagePage]
};
const mainNav = ['home', 'training', 'trends', 'history', 'review', 'library', 'foods'];
const photos = {
  home: { male: 'trail.webp?v=river-run', female: 'coast.webp' },
  training: { male: 'strength.webp', female: 'climb.webp' },
  review: { male: 'cycle.webp', female: 'stretch.webp' }
};

function pagePhoto(page, sex, date) {
  if (!photos[page] || sex === undefined) return null;
  if (sex === 'female' || sex === 'male') return photos[page][sex];
  // 未设置时，训练页与另外两页交错展示，按记录日期轮换。
  const evenDay = (Date.parse(date) / 86400000) % 2 === 0;
  return evenDay === (page === 'training') ? photos[page].female : photos[page].male;
}
const quick = [
  ['meal', '饮食', '记录食物和份量', Utensils],
  ['training', '训练', '添加动作和训练组', Dumbbell],
  ['water', '饮水', '增加或调整饮水量', Droplets],
  ['body', '身体指标', '记录体重、体脂和身体围度', Scale]
];

function AssistantPage() {
  const { date } = useApp();
  return <div className="desktop-settings">
    <div className="desktop-entry">
      <h1>AI 配置</h1>
      <a className="btn secondary" href={'#ai-record/' + date}><ArrowLeft size={17}/> 返回 AI 记录</a>
    </div>
    <MemberAiMode>
    {window.loopBodyConnector && <LocalConnector connector={window.loopBodyConnector}/>}
    <DesktopDeviceSettings/>
    <details className="desktop-external-mcp">
      <summary><Cable size={21}/><span>高级：外部 MCP（可选）<small>仅独立外部助手需要，LoopBody 内置助手无需配置</small></span><ChevronDown size={18}/></summary>
      <AiConnections/>
    </details>
    </MemberAiMode>
  </div>;
}

function readRoute() {
  const [path, query] = location.hash.slice(1).split('?');
  const [name, date] = path.split('/');
  const page = name === 'ai-record' && new URLSearchParams(query).has('code') ? 'assistants' : name;
  const valid = /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && shift(date, 0) === date;
  const params = new URLSearchParams(query);
  const recordLink = page === 'foods' && params.has('entry') ? {kind:'food',entry:params.get('entry')}
    : page === 'library' && params.has('workout') && params.has('exercise')
      ? {kind:'exercise',workout:params.get('workout'),exercise:params.get('exercise')} : null;
  return { page: Object.hasOwn(pages, page) ? page : 'home', date: valid ? date : today(), recordLink };
}

function NavItem({ id, short }) {
  const { page, date, close, pendingAiApplications=0 } = useApp();
  const [label, Icon] = pages[id];
  const current = page === 'assistants' ? 'ai-record' : page;
  return <a href={'#' + id + '/' + date} aria-current={current === id ? 'page' : undefined} onClick={close}>
    <Icon size={short ? 22 : 18}/>{short || label}{id==='ai-admin'&&pendingAiApplications>0&&<span className="tag warm" aria-label={pendingAiApplications+'条会员申请'}>{pendingAiApplications}</span>}
  </a>;
}

function Navigation() {
  const { user, page, open, close, canManage, theme, pendingAiApplications=0 } = useApp();
  const ThemeIcon = { auto: SunMoon, light: Sun, dark: Moon }[theme.mode];
  const nextMode = nextThemeMode(theme.mode);
  const ref = useRef(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    function outside(e) { if (!ref.current?.contains(e.target)) setMenu(false); }
    function key(e) { if (e.key === 'Escape') { setMenu(false); ref.current.querySelector('.account-trigger').focus(); } }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key);
    };
  }, [menu]);
  return <>
    <header className="topbar">
      <div className="frame bar-inner">
        <a href="#home" aria-label="Loop Body 身体记录首页" onClick={close}><Brand/></a>
        <nav className="desktop-nav" aria-label="主导航">
          {mainNav.map(id => <NavItem key={id} id={id}/>)}
          {!user.readOnly && <NavItem id="ai-record"/>}
        </nav>
        <div className="account" ref={ref}>
          {user.readOnly && <span className="tag"><Eye size={14}/>只读</span>}
          <IconButton className="theme-toggle" size={20} icon={ThemeIcon}
            label={'当前外观：' + themeModeLabels[theme.mode] + '，切换为' + themeModeLabels[nextMode]}
            onClick={() => { setMenu(false); theme.selectMode(nextMode); }}/>
          <button className="account-trigger" aria-label="账号菜单" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <span className="avatar">{[...user.displayName][0]?.toUpperCase()}</span>
            <span className="account-name">{user.displayName}</span>{pendingAiApplications>0&&<span className="tag warm" aria-label="有新的会员申请">{pendingAiApplications}</span>}<ChevronDown size={15}/>
          </button>
          {menu && <nav className="account-menu" aria-label="账号操作" onClick={() => setMenu(false)}>
            <div><strong>{user.displayName}</strong><small>{user.isSuperAdmin?'超级管理员':user.role === 'admin' ? '管理员' : '成员'}</small></div>
            <NavItem id="settings"/>
            {!user.readOnly && <NavItem id="feedback"/>}
            {canManage && <><NavItem id="users"/><NavItem id="feedback-admin"/><NavItem id="ai-usage"/></>}
            {user.isSuperAdmin && !user.readOnly && <NavItem id="ai-admin"/>}
            {user.canDeploy && <NavItem id="deploy"/>}
            <button onClick={() => open('logout')}><LogOut size={18}/>退出登录</button>
          </nav>}
        </div>
      </div>
    </header>
    <nav className="mobile-nav" aria-label="移动端导航">
      <NavItem id="home" short="概览"/><NavItem id="training" short="训练"/>
      {!user.readOnly && <button className="quick-btn" aria-label="添加记录" onClick={() => open('quick')}><Plus size={26}/></button>}
      <NavItem id="trends" short="趋势"/>
      <button className={!['home','training','trends'].includes(page) ? 'current' : ''} onClick={() => open('more')}><Ellipsis size={22}/>更多</button>
    </nav>
  </>;
}

function Overlay() {
  const { modal, close, open, date, user, canManage, setUser, done } = useApp();
  if (!modal) return null;
  if (modal.type === 'agent-scan' && !user.readOnly) return <AgentPairingScanner onClose={close}/>;
  if (modal.type === 'more') return <Modal title="更多功能" onClose={close}>
    <nav className="more-menu">
      {['history', 'review', 'library', 'foods'].map(id => <NavItem id={id} key={id}/>)}
      {!user.readOnly && <NavItem id="ai-record"/>}
      <NavItem id="settings"/>
      {!user.readOnly && <NavItem id="feedback"/>}
      {canManage && <><NavItem id="users"/><NavItem id="feedback-admin"/><NavItem id="ai-usage"/></>}
      {user.isSuperAdmin && !user.readOnly && <NavItem id="ai-admin"/>}
      {user.canDeploy && <NavItem id="deploy"/>}
    </nav>
  </Modal>;
  if (modal.type === 'quick') return <Modal title={'添加记录 · ' + shortDate(date)} onClose={close}>
    <div className="quick-list">{quick.map(([type, label, detail, Icon]) =>
      <button type="button" key={type} onClick={() => open(type)}>
        <span className={'tile ' + type}><Icon size={22}/></span><span><b>{label}</b><small>{detail}</small></span>
        <ArrowRight size={17}/>
      </button>)}</div>
  </Modal>;
  if (modal.type === 'logout') return <FormModal title="退出登录" submit="确认退出" onSave={async () => {
    await request('/api/auth/logout', { method: 'POST', data: {} });
    history.replaceState(null, '', location.pathname);
    setUser(null);
  }}><p>退出后，需要重新登录才能查看你的记录。</p></FormModal>;
  if (modal.type === 'confirm') return <FormModal title={modal.title} danger submit={modal.submit || '确认删除'}
    onSave={async () => { await modal.action(); done(modal.success || '记录已删除'); }}>
    <p>{modal.text}</p>
  </FormModal>;
  if (modal.type === 'choose-meal-reuse') return <Modal title="选择要复用的餐次" onClose={close}>
    <div className="mobile-meal-choices">{Object.entries(mealNames).map(([meal, label]) =>
      <button type="button" key={meal} onClick={() => open('reuse-meal', { meal, count: modal.counts[meal] ?? 0 })}>
        <span>{label}</span><ArrowRight size={17} aria-hidden="true"/>
      </button>)}</div>
  </Modal>;
  if (modal.type === 'reuse-meal') return <MealReuseDialog/>;
  if (modal.type === 'save-meal-template') return <MealTemplateSaveDialog/>;
  if (['meal','training','set','body','water'].includes(modal.type)) return <RecordDialog/>;
  return <AccountDialog/>;
}

export default function Dashboard({ user, setUser }) {
  const theme = useTheme(user.username);
  const [route, setRoute] = useState(readRoute);
  const [revision, setRevision] = useState(0);
  const [profileSex, setProfileSex] = useState();
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState('');
  const [pendingAiApplications,setPendingAiApplications]=useState(0);
  const canManage = user.role === 'admin' && !user.readOnly;
  const restrictedPage = (['users','feedback-admin','ai-usage'].includes(route.page) && !canManage)
    || (route.page==='ai-admin' && (!user.isSuperAdmin || user.readOnly))
    || (route.page === 'deploy' && !user.canDeploy)
    || (['assistants','ai-record','feedback'].includes(route.page) && user.readOnly);
  const page = restrictedPage ? 'home' : route.page;
  const View = pages[page][2];
  function close() { setModal(null); }
  function open(type, props = {}) { setModal({ ...props, type }); }
  function go(name, date = route.date, params = null) { close(); location.hash = name + '/' + date + (params ? '?' + new URLSearchParams(params) : ''); }
  function done(message = '记录已保存') {
    close();
    setRevision(value => value + 1);
    setToast({ message });
  }
  useEffect(() => {
    const controller = new AbortController();
    request('/profile', { signal: controller.signal }).then(({ profile, weight_kg }) => {
      if (controller.signal.aborted) return;
      setProfileSex(current => current === undefined ? profile?.sex ?? null : current);
      if (!user.readOnly && user.role === 'member' && !profile) {
        setModal(current => current ?? { type: 'profile', onboarding: true, weight: weight_kg });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setToast({ message: error.message });
    });
    return () => controller.abort();
  }, [user.username, user.role, user.readOnly]);
  useEffect(()=>{
    if(!user.isSuperAdmin||user.readOnly){setPendingAiApplications(0);return;}
    let active=true;const controller=new AbortController();
    async function load(){try{const data=await request('/api/ai/status',{signal:controller.signal});if(active)setPendingAiApplications(Number(data.pendingApplications)||0);}catch{}}
    load();const timer=setInterval(load,15000);
    return ()=>{active=false;controller.abort();clearInterval(timer);};
  },[user.username,user.isSuperAdmin,user.readOnly,revision]);
  useEffect(() => {
    function change() {
      const next = readRoute();
      setRoute(next);
      close();
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  useEffect(() => {
    document.title = pages[page][0] + ' · Loop Body 身体记录';
    return () => { document.title = '身体记录 · Loop Body'; };
  }, [page]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 2500);
    return () => clearTimeout(timer);
  }, [toast]);
  const photo = pagePhoto(page, profileSex, route.date);
  return <AppContext.Provider value={{ user, theme, page, date: route.date, photo, setProfileSex,
    canManage, pendingAiApplications, setUser, go, modal, open, close, done, revision, recordLink:route.recordLink }}>
    <Navigation/>
    <main className={'frame content' + (page === 'ai-record' ? ' desktop-chat-page' : '')}>
      {View && <View key={page + (route.recordLink ? JSON.stringify(route.recordLink) : '')}/>}
      {!user.readOnly && <DesktopRecord onSaved={() => setRevision(value => value + 1)}/>}
    </main>
    <Overlay key={modal?.type}/>
    {toast && <div className="toast" role="status"><CheckCircle2 size={19}/>{toast.message}</div>}
  </AppContext.Provider>;
}
