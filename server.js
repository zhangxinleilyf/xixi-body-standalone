import http from 'node:http';
import { MAX_REVIEW_REQUEST_BYTES } from './desktop/review-content.mjs';
import { readFileSync } from 'node:fs';
import { createHandler, sameOrigin } from './lib/index.js';
import { open } from './lib/db.js';
import { seedFoods, seedExercises } from './lib/repo.js';
import { HttpError, readObject, send } from './lib/http.js';
import { accounts } from './lib/accounts.js';
import { records } from './lib/records.js';
import { mealTemplates } from './lib/meal-templates.js';
import { bodyMcp } from './lib/body-mcp.js';
import { createLoginGuard, publicOrigin, requirePublicRequest } from './lib/login-guard.js';
import { createPhoneSms } from './lib/phone-sms.js';
import { createPhoneAuth, normalizePhone } from './lib/phone-auth.js';

const publicSite = process.env.BODY_PUBLIC_MODE === 'true' ? publicOrigin(process.env.BODY_PUBLIC_ORIGIN) : null;
const loginGuard = createLoginGuard();
const db = open();
const users = await accounts(db, process.env.BODY_PASSWORD, { hardened: Boolean(publicSite) });
const phoneAuth = createPhoneAuth(createPhoneSms(), loginGuard, users);
const saveRecord = records(db);
const handleMcp = bodyMcp(saveRecord, process.env.BODY_MCP_TOKEN);
const handleMealTemplates = mealTemplates(db);
const panel = createHandler();
seedFoods();
seedExercises();

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/trail.webp', ['trail.webp', 'image/webp']],
  ['/strength.webp', ['strength.webp', 'image/webp']],
  ['/cycle.webp', ['cycle.webp', 'image/webp']],
  ['/mark.svg', ['mark.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
  ['/app-icon-192.png', ['app-icon-192.png', 'image/png']],
  ['/app-icon-512.png', ['app-icon-512.png', 'image/png']]
]);
const localViewHost = process.env.BODY_LOCAL_VIEW_HOST ?? '';
function localBrowserView(req) {
  return /^127\.0\.0\.1:[0-9]{1,5}$/.test(localViewHost) && req.headers.host === localViewHost
    && !req.headers.authorization && !req.headers.forwarded && !req.headers['x-forwarded-for']
    && !req.headers['x-forwarded-host'] && req.headers['sec-fetch-site'] === 'same-origin';
}

const cookieName = publicSite ? '__Host-xixi_session' : 'xixi_session';
function sessionCookie(req, res, token = '', seconds = 0) {
  let cookie = cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict';
  if (seconds !== null) cookie += '; Max-Age=' + seconds;
  if (publicSite || req.socket.encrypted || process.env.BODY_SECURE_COOKIE === 'true') cookie += '; Secure';
  res.setHeader('Set-Cookie', cookie);
}

async function credentials(req, header) {
  const address = req.socket.remoteAddress;
  if (header.startsWith('Bearer ')) return users.verify(address, 'body', header.slice(7));
  if (header.startsWith('Basic ')) {
    const auth = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const separator = auth.indexOf(':');
    if (separator > 0) return users.verify(address, auth.slice(0, separator), auth.slice(separator + 1));
  }
  throw new HttpError(401, '需要有效的认证信息');
}

async function handle(req, res) {
  const { pathname: path } = new URL(req.url, 'http://localhost');
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (path === '/healthz' && get) {
    db.prepare('SELECT 1').get();
    return send(res, 200, { ok: true });
  }
  if (publicSite) {
    requirePublicRequest(req, publicSite);
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (path === '/mcp' || req.headers.authorization) throw new HttpError(404, '未找到接口');
  }
  if (get && files.has(path)) {
    const [file, type] = files.get(path);
    const content = readFileSync(new URL('./web/' + file, import.meta.url));
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': file.endsWith('.webp') ? 'private, max-age=86400' : 'no-cache' });
    return res.end(content);
  }
  if (!sameOrigin(req)) throw new HttpError(403, '只允许同源请求');
  if (path === '/mcp') return handleMcp(req, res);
  const token = req.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const canReadOnly = !publicSite && localBrowserView(req);
  const address = req.socket.remoteAddress;
  if (path === '/api/auth/captcha' && get) {
    return send(res, 200, { ok: true, ...loginGuard.issue(address) });
  }
  if (path === '/api/auth/phone/binding' && get) {
    const user = users.lookup(token);
    if (!user) throw new HttpError(401, '请先登录');
    const maskedPhone = users.maskedPhone(user.owner_id);
    return send(res, 200, { ok: true, enabled: Boolean(phoneAuth), bound: Boolean(maskedPhone), maskedPhone });
  }
  if (path.startsWith('/api/auth/phone/') && post) {
    const action = path.slice('/api/auth/phone/'.length);
    if (!phoneAuth || !['send', 'register', 'login', 'reset', 'bind', 'replace'].includes(action)) throw new HttpError(404, '手机号认证未启用或接口不存在');
    const data = await readObject(req, 4096);
    const purpose = action === 'send' ? data.purpose : action;
    if (['bind', 'replace', 'replace-old', 'replace-new'].includes(purpose)) {
      const user = users.lookup(token);
      if (!user || user.read_only || (req.headers['x-body-user'] && req.headers['x-body-user'] !== user.username)) {
        throw new HttpError(403, '当前会话无法绑定手机号');
      }
      const owner = user.owner_id;
      const bound = users.hasPhone(owner);
      if (purpose === 'bind' && bound) throw new HttpError(409, '当前账号已绑定手机号');
      if (purpose !== 'bind' && !bound) throw new HttpError(409, '当前账号尚未绑定手机号');
      if (action === 'send') {
        const phone = normalizePhone(data.phone);
        if (purpose === 'replace-old' && !users.ownsPhone(owner, phone)) throw new HttpError(422, '请输入当前绑定的手机号');
        if (purpose === 'replace-new' && users.ownsPhone(owner, phone)) throw new HttpError(422, '新手机号须与当前号码不同');
        return send(res, 200, { ok: true, ...await phoneAuth.issue(address, data, owner) });
      }
      if (action === 'replace') {
        const oldPhone = normalizePhone(data.oldPhone);
        if (!users.ownsPhone(owner, oldPhone)) throw new HttpError(422, '请输入当前绑定的手机号');
        await phoneAuth.complete(address, 'replace-old', {
          phone: oldPhone, challengeId: data.oldChallengeId, code: data.oldCode
        }, owner, true);
        const phone = await phoneAuth.complete(address, 'replace-new', data, owner);
        users.replacePhone(token, owner, oldPhone, phone);
      } else {
        const phone = await phoneAuth.complete(address, 'bind', data, owner);
        users.bindPhone(token, owner, phone);
      }
      return send(res, 200, { ok: true, bound: true, maskedPhone: users.maskedPhone(owner) });
    }
    if (action === 'send') return send(res, 200, { ok: true, ...await phoneAuth.issue(address, data) });
    const user = await phoneAuth.complete(address, action, data);
    if (action === 'reset') return send(res, 200, { ok: true });
    const session = users.start(user, false, false);
    users.logout(token);
    sessionCookie(req, res, session.token, null);
    return send(res, 200, { ok: true, user: session.user });
  }
  if (path === '/api/auth/login' && post) {
    const data = await readObject(req, 4096);
    const readOnly = data.readOnly === true;
    if (readOnly && !canReadOnly) throw new HttpError(403, '只读模式仅限配置的本机地址');
    loginGuard.verify(address, data.captchaId, data.captchaAnswer);
    const user = await users.verify(address, data.username, data.password);
    const remember = !publicSite && data.remember === true;
    const session = users.start(user, remember, readOnly);
    users.logout(token);
    sessionCookie(req, res, session.token, remember ? session.lifetime / 1000 : null);
    return send(res, 200, { ok: true, user: session.user });
  }
  if (path === '/api/auth/logout' && post) {
    await readObject(req, 4096);
    users.logout(token);
    sessionCookie(req, res);
    return send(res, 200, { ok: true });
  }
  const isAccount = path.startsWith('/api/auth/') || path === '/api/users' || path.startsWith('/api/users/');
  // 在解析请求后重新获取账号，避免慢请求在停用、重置密码之后继续写入。
  const data = get ? null : await readObject(req, isAccount ? 4096 : path === '/api/plugins/xixi-body/assessment' ? MAX_REVIEW_REQUEST_BYTES : 65536);
  const header = req.headers.authorization;
  const user = !isAccount && header ? await credentials(req, header) : users.lookup(token);
  if (path === '/api/auth/session' && get) {
    return send(res, 200, {
      ok: true, user: user ? users.publicUser(user) : null, canReadOnly,
      captchaRequired: true, canRemember: !publicSite, phoneAuthEnabled: Boolean(phoneAuth)
    });
  }
  if (!user) throw new HttpError(401, '请先登录');
  if (req.headers['x-body-user'] && req.headers['x-body-user'] !== user.username) {
    throw new HttpError(401, '当前账号已切换，请刷新页面');
  }
  if (user.read_only && !get) throw new HttpError(403, '只读模式下无法修改数据');
  if (path === '/api/auth/password' && post) {
    await users.changePassword(token, address, data);
    sessionCookie(req, res);
    return send(res, 200, { ok: true });
  }
  if (path === '/api/auth/profile' && req.method === 'PATCH') {
    return send(res, 200, { ok: true, user: users.rename(user, data.displayName) });
  }
  if (path === '/api/users' || path.startsWith('/api/users/')) {
    users.requireAdmin(token);
    if (path === '/api/users' && get) return send(res, 200, { ok: true, users: users.list() });
    if (path === '/api/users' && post) return send(res, 201, { ok: true, user: await users.create(token, data) });
    const match = path.match(/^\/api\/users\/([a-z0-9._-]+)$/);
    if (match && req.method === 'DELETE') {
      users.removeMember(token, match[1]);
      return send(res, 200, { ok: true });
    }
    if (match && req.method === 'PATCH') {
      await users.edit(token, match[1], data);
      return send(res, 200, { ok: true });
    }
    throw new HttpError(405, '不支持这个操作');
  }
  if (path.startsWith('/api/plugins/xixi-body/')) return panel(req, res, user.owner_id, data);
  if (path === '/api/v1/meal-templates' || path.startsWith('/api/v1/meal-templates/')) {
    return handleMealTemplates(req, res, path, user.owner_id, data);
  }
  if (path.startsWith('/api/v1/')) return saveRecord(req, res, path, user.owner_id, data);
  throw new HttpError(404, '未找到接口');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  try {
    await handle(req, res);
  } catch (error) {
    if (res.headersSent) return res.end();
    if (error instanceof HttpError) return send(res, error.status, { ok: false, error: error.message });
    console.error('Request failed', error.code ?? error.name);
    send(res, 500, { ok: false, error: '暂时无法处理，如已尝试写入，请先核对记录' });
  }
});
server.listen(Number(process.env.PORT ?? 8732), process.env.HOST ?? '127.0.0.1');
