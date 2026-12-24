const api = window.loopBodyDesktop;
const byId = id => document.getElementById(id);
const site = byId('site');
const options = new URLSearchParams(location.search);
const setupSite = options.get('setup') === 'site';
const embedded = options.get('setup') === 'embedded';
if (embedded) {
  document.body.classList.add('embedded');
  byId('back').hidden = false;
  byId('back').addEventListener('click', () => api.close());
}
document.documentElement.dataset.theme = options.get('theme');
api.onTheme(theme => { document.documentElement.dataset.theme = theme; });
let phase = 'loading';
let working = false;
let candidates = [];
let selected = null;
let detecting = false;
let hasBinding = false;

function notice(message = '') {
  byId('notice').textContent = message;
  byId('notice').hidden = !message;
}
function render() {
  const connected = ['online', 'busy'].includes(phase);
  const starting = phase === 'starting';
  const retrying = phase === 'reconnecting';
  site.readOnly = !setupSite || working;
  byId('localProvider').disabled = working || connected || detecting || starting || retrying;
  byId('codexHome').disabled = working || connected || detecting || starting || retrying;
  byId('status').textContent = { offline: '未连接', starting: '连接中', online: '已连接',
    busy: '已连接 · 处理中', reconnecting: '自动重连中', error: '连接异常', loading: '正在检查' }[phase] || '未连接';
  byId('status').classList.toggle('online', connected);
  byId('start').hidden = connected || retrying;
  byId('start').textContent = starting ? '连接中…' : '连接所选 CLI';
  byId('detect').disabled = working || starting || retrying || connected || phase === 'loading' || detecting;
  byId('detect').textContent = detecting ? '检测中…' : '一键检测';
  byId('stop').hidden = !(connected || starting || retrying);
  byId('reconnect').hidden = !hasBinding || !['offline','error','reconnecting'].includes(phase);
  byId('reconnect').disabled = working || detecting;
  byId('start').disabled = working || starting || retrying || phase === 'loading' || detecting || !candidates.some(row => row.id === selected && row.state === 'ready');
  byId('stop').disabled = working;
  byId('open').disabled = working;
  byId('help').textContent = connected ? '手机登录同一 LoopBody 账号即可直接使用 AI 助手。关闭应用后显示离线。'
    : retrying ? '网络恢复后自动重连，也可立即手动重连。已中断的任务不会自动重发。' : '选择检测成功的 CLI，再连接当前账号和 LoopBody MCP。';
}
function update({ phase: next, message, hasBinding: bound }) {
  if (typeof bound === 'boolean') hasBinding = bound;
  phase = next;
  notice(next === 'error' ? message : '');
  if (next === 'starting' || next === 'reconnecting') byId('loginHint').textContent = message;
  if (next === 'error' || next === 'offline') { selected = null; drawCandidates(candidates.map(row => ({...row, state: 'unchecked', reason: '等待重新检测'}))); }
  if (['online', 'busy'].includes(next)) byId('loginHint').textContent = '本机 Codex 已就绪，MCP 已连接。';
  render();
}
function action(id, run) {
  byId(id).addEventListener('click', async () => {
    if (working) return;
    working = true;
    notice();
    render();
    try { await run(); }
    catch (error) { notice(error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')); }
    finally { working = false; render(); }
  });
}
if (setupSite) {
  document.body.classList.add('setup');
  document.querySelector('h1').textContent = '连接 LoopBody';
  byId('open').textContent = '打开 LoopBody';
  byId('open').classList.add('primary');
}
action('open', () => api.open({ value: site.value, chat: !setupSite }));
function drawCandidates(rows) {
  candidates = rows || [];
  const list = byId('candidates');
  list.replaceChildren();
  if (!candidates.length) {
    const p = document.createElement('p');
    p.className = 'hint'; p.textContent = '没有检测到 Codex CLI，请先安装。'; list.append(p);
  }
  for (const candidate of candidates) {
    const row = document.createElement('label');
    row.className = 'cli-candidate'; row.dataset.state = candidate.state;
    row.title = candidate.path;
    const input = document.createElement('input'); input.type = 'radio'; input.name = 'cli'; input.value = candidate.id;
    input.checked = selected === candidate.id;
    input.disabled = candidate.state !== 'ready' || detecting || ['online','busy','starting','reconnecting'].includes(phase);
    input.addEventListener('change', () => { selected = candidate.id; render(); });
    const text = document.createElement('span');
    const title = document.createElement('b');
    title.textContent = candidate.source + (candidate.version ? ' · ' + candidate.version : '');
    const reason = document.createElement('small'); reason.textContent = candidate.reason;
    text.append(title, reason);
    row.append(input, text); list.append(row);
  }
  render();
}
api.onCandidates(drawCandidates);
action('detect', async () => {
  selected = null; detecting = true; drawCandidates(candidates);
  try { await api.detect({ localProvider: byId('localProvider').checked, home: byId('codexHome').value }); }
  finally {
    detecting = false;
    selected = candidates.find(row => row.state === 'ready')?.id || null;
    drawCandidates(candidates);
  }
});
for (const key of ['localProvider','codexHome']) byId(key).addEventListener('change', () => { selected = null; drawCandidates(candidates.map(row => ({...row, state: 'unchecked', reason: '配置已修改，请重新检测'}))); });
action('start', async () => {
  const id = selected;
  selected = null;
  await api.start(id);
});
action('stop', async () => { selected = null; await api.stop(); });
action('reconnect', async () => { selected = null; await api.reconnect(); });
render();
api.onStatus(update);
api.state().then(state => {
  site.value = state.site;
  byId('localProvider').checked = state.codexOptions?.localProvider === true;
  byId('codexHome').value = state.codexOptions?.home || '';
  drawCandidates(state.candidates);
  byId('loginHint').textContent = '点击一键检测，逐个验证 CLI 能否实际回复。';
  update({ message: state.status, phase: state.phase, hasBinding: state.hasBinding });
}).catch(error => { phase = 'error'; notice(error.message); render(); });
