import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, text } from './http.js';
import { seedFoods, seedExercises } from './repo.js';

const derive = promisify(scrypt);
const cost = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const hour = 3600000;
const digest = token => createHash('sha256').update(token).digest('hex');
const usernameOf = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validName = value => text(value, 32) && !/[\u0000-\u001f\u007f]/.test(value);
const invalid = message => new HttpError(422, message);
const denied = () => new HttpError(401, '用户名或密码不正确，或账号已停用');
const publicFields = 'username, display_name AS displayName, role, active, created_at AS createdAt, last_login AS lastLogin';
const publicUser = row => ({
  username: row.username, displayName: row.display_name, role: row.role, readOnly: Boolean(row.read_only)
});

function validateBootstrap(password) {
  if (!password || password.length < 24 || password.length > 256 || password === 'replace-with-a-long-random-password') {
    throw Error('Set a random BODY_PASSWORD of 24 to 256 characters.');
  }
}

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 256 || !password.trim()) {
    throw invalid('密码需要 10 至 256 个字符，不能全为空格');
  }
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64, cost);
  return 'scrypt-v1:' + salt.toString('hex') + ':' + hash.toString('hex');
}

async function matches(password, encoded) {
  const [format, salt, hash] = encoded.split(':');
  if (format !== 'scrypt-v1') return false;
  const actual = await derive(password, Buffer.from(salt, 'hex'), 64, cost);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function accounts(db, bootstrap) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS standalone_user (
      owner_id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      created_at INTEGER NOT NULL,
      last_login INTEGER
    );
    CREATE TABLE IF NOT EXISTS standalone_session (
      token_hash TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES standalone_user(owner_id) ON DELETE CASCADE,
      read_only INTEGER NOT NULL CHECK(read_only IN (0, 1)),
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_owner ON standalone_session(owner_id);
  `);

  const byName = db.prepare('SELECT * FROM standalone_user WHERE username=?');
  const byOwner = db.prepare('SELECT * FROM standalone_user WHERE owner_id=?');
  const insert = db.prepare('INSERT INTO standalone_user (owner_id, username, display_name, password_hash, role, created_at) VALUES (?,?,?,?,?,?)');
  const revoke = db.prepare('DELETE FROM standalone_session WHERE owner_id=?');
  // 只在建库或单用户升级时使用环境变量。网页改密后重启不会重新启用旧密码。
  if (!byOwner.get('master')) {
    validateBootstrap(bootstrap);
    insert.run('master', 'body', 'Body', await hashPassword(bootstrap), 'admin', Date.now());
  }
  const cleanup = db.prepare('DELETE FROM standalone_session WHERE expires_at <= ?');
  cleanup.run(Date.now());

  // 单机服务按来源限速，未知用户名也做相同代价的校验。
  const failures = new Map();
  let busy = 0;
  async function verify(address, username, password) {
    const now = Date.now();
    for (const [ip, entry] of failures) if (entry.until <= now) failures.delete(ip);
    const attempts = failures.get(address) ?? { count: 0, until: now + 5 * 60000 };
    if (attempts.count >= 10 || busy >= 3) throw new HttpError(429, '尝试次数过多，请稍后再试');
    if (typeof password !== 'string' || !password || password.length > 256) throw denied();
    const user = byName.get(usernameOf(username));
    busy++;
    let match;
    try {
      match = await matches(password, (user ?? byOwner.get('master')).password_hash);
    } finally {
      busy--;
    }
    const current = user && byOwner.get(user.owner_id);
    if (!match || !current?.active || current.password_hash !== user.password_hash) {
      attempts.count++;
      failures.set(address, attempts);
      throw denied();
    }
    failures.delete(address);
    return current;
  }

  const session = db.prepare('SELECT u.*, s.read_only FROM standalone_user u JOIN standalone_session s ON u.owner_id=s.owner_id ' +
    'WHERE u.active=1 AND s.token_hash=? AND s.expires_at>?');
  function lookup(token) {
    return token ? session.get(digest(token), Date.now()) : undefined;
  }

  function start(user, remember, readOnly) {
    const lifetime = remember ? 30 * 24 * hour : 12 * hour;
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    transaction(db, () => {
      cleanup.run(now);
      db.prepare('INSERT INTO standalone_session VALUES (?,?,?,?)').run(digest(token), user.owner_id, Number(readOnly), now + lifetime);
      db.prepare('UPDATE standalone_user SET last_login=? WHERE owner_id=?').run(now, user.owner_id);
    });
    return { token, lifetime, user: publicUser({ ...user, read_only: readOnly }) };
  }

  function logout(token) {
    if (token) db.prepare('DELETE FROM standalone_session WHERE token_hash=?').run(digest(token));
  }

  function requireAdmin(token) {
    const user = lookup(token);
    if (!user || user.read_only || user.role !== 'admin') throw new HttpError(403, '仅管理员可以管理用户');
    return user;
  }

  async function create(token, data) {
    const username = usernameOf(data.username);
    const displayName = data.displayName === undefined ? username : data.displayName;
    if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) throw invalid('用户名为 3 至 32 位，请使用字母、数字、点、短横线或下划线，以字母或数字开头');
    if (!validName(displayName)) throw invalid('请填写 1 至 32 个字符的昵称');
    const role = data.role ?? 'member';
    if (!['admin', 'member'].includes(role)) throw invalid('请选择用户角色');
    const hash = await hashPassword(data.password);
    const owner = randomUUID();
    requireAdmin(token);
    if (byName.get(username)) throw new HttpError(409, '用户名已被使用');
    transaction(db, () => {
      insert.run(owner, username, displayName.trim(), hash, role, Date.now());
      seedExercises(owner);
      seedFoods(owner);
    });
    return publicUser(byOwner.get(owner));
  }

  async function edit(token, username, data) {
    const hash = data.password === undefined ? undefined : await hashPassword(data.password);
    const admin = requireAdmin(token);
    const user = byName.get(username);
    if (!user) throw new HttpError(404, '找不到这个用户');
    if (user.owner_id === 'master' || user.owner_id === admin.owner_id) {
      throw new HttpError(403, '主管理员和当前账号只能在个人设置中修改');
    }
    if (data.active !== undefined && typeof data.active !== 'boolean') throw invalid('无效的用户状态');
    if (data.displayName !== undefined && !validName(data.displayName)) throw invalid('请填写 1 至 32 个字符的昵称');
    if (data.role !== undefined && !['admin', 'member'].includes(data.role)) throw invalid('请选择用户角色');
    const active = Number(data.active ?? user.active);
    const role = data.role ?? user.role;
    transaction(db, () => {
      db.prepare('UPDATE standalone_user SET display_name=?, role=?, active=?, password_hash=? WHERE owner_id=?')
        .run(data.displayName?.trim() ?? user.display_name, role, active, hash ?? user.password_hash, user.owner_id);
      if (hash || !active || role !== user.role) revoke.run(user.owner_id);
    });
  }

  function rename(user, displayName) {
    if (!validName(displayName)) throw invalid('请填写 1 至 32 个字符的昵称');
    db.prepare('UPDATE standalone_user SET display_name=? WHERE owner_id=?').run(displayName.trim(), user.owner_id);
    return publicUser(byOwner.get(user.owner_id));
  }

  async function changePassword(token, address, data) {
    const user = lookup(token);
    if (!user || user.read_only) throw new HttpError(403, '请重新登录');
    await verify(address, user.username, data.currentPassword);
    if (data.currentPassword === data.password) throw invalid('新密码不能和当前密码相同');
    const hash = await hashPassword(data.password);
    if (!lookup(token)) throw new HttpError(401, '登录已失效，请重新登录');
    transaction(db, () => {
      db.prepare('UPDATE standalone_user SET password_hash=? WHERE owner_id=?').run(hash, user.owner_id);
      revoke.run(user.owner_id);
    });
  }

  return {
    verify, lookup, start, logout, rename, changePassword, create, edit, requireAdmin, publicUser,
    list: () => db.prepare('SELECT ' + publicFields + ' FROM standalone_user ORDER BY created_at, username').all()
      .map(row => ({ ...row, active: Boolean(row.active) }))
  };
}

// 仅供本机维护脚本使用，不注册 HTTP 路由。
export async function resetAdmin(db, bootstrap) {
  validateBootstrap(bootstrap);
  const hash = await hashPassword(bootstrap);
  transaction(db, () => {
    const row = db.prepare("UPDATE standalone_user SET password_hash=? WHERE owner_id='master'").run(hash);
    if (row.changes !== 1) throw Error('No primary administrator found.');
    db.exec("DELETE FROM standalone_session WHERE owner_id='master'");
  });
}
