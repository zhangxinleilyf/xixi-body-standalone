import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpError } from './http.js';

const digits = [
  'M10 2C0 2 0 28 10 28S20 2 10 2Z', 'M4 8l7-6v26m-6 0h12',
  'M3 8C5-1 19 0 17 9c-1 6-9 10-14 19h15', 'M4 4c14-7 19 8 7 10 12 0 10 17-8 13',
  'M13 2 2 19h17M14 8v20', 'M17 2H5L3 14c16-7 21 17 0 13',
  'M16 3C4-1 1 11 3 21c2 10 15 9 15-1 0-8-10-10-15-4', 'M3 2h15C13 10 9 16 8 28',
  'M10 14C-1 11 2 2 10 2s11 9 0 12C-3 18 0 28 10 28s13-10 0-14Z',
  'M4 27c12 5 17-9 13-20C14-1 2 0 2 9c0 8 9 11 16 4'
];

function image(code) {
  const glyphs = Array.from(code, (value, i) => {
    const x = 13 + i * 30 + randomInt(-2, 3);
    const y = randomInt(12, 17);
    return '<path d="' + digits[Number(value)] + '" fill="none" stroke="' + (i % 2 ? '#334c65' : '#253950')
      + '" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round" transform="translate('
      + x + ' ' + y + ') rotate(' + randomInt(-10, 11) + ' 10 15)"/>';
  });
  const specks = Array.from({ length: 24 }, () => '<circle cx="' + randomInt(134)
    + '" cy="' + randomInt(56) + '" r=".8" fill="#67839c" opacity=".26"/>');
  const sweeps = Array.from({ length: 2 }, () => '<path d="M0 ' + randomInt(8, 49)
    + 'Q67 ' + randomInt(56) + ' 134 ' + randomInt(8, 49) + '" fill="none" stroke="#7891aa" opacity=".42"/>');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 134 56"><rect width="134" height="56" fill="#f4f6f8"/>'
    + specks.join('') + glyphs.join('') + sweeps.join('') + '</svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

export function publicOrigin(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && u.origin === value) return u;
  } catch { /* 配置缺失或格式无效 */ }
  throw new Error('BODY_PUBLIC_ORIGIN 必须是完整 HTTPS 源，不含路径及结尾斜杠');
}

export function requirePublicRequest(req, origin) {
  // 只有受信任的反代可连接回环端口；它必须覆盖而非透传这个头。
  if (req.headers.host !== origin.host ||
      !(req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https') ||
      (req.method === 'GET' || req.method === 'HEAD'
        ? Boolean(req.headers.origin && req.headers.origin !== origin.origin)
        : req.headers.origin !== origin.origin)) {
    throw new HttpError(403, '公网模式只接受配置域名的 HTTPS 同源请求');
  }
}

export function createLoginGuard({
  now = Date.now,
  makeCode = () => String(randomInt(10000)).padStart(4, '0')
} = {}) {
  const challenges = new Map();
  const budgets = new Map();
  const ttl = 2 * 60_000;
  function take(action, addr, maximum) {
    const time = now();
    for (const [key, budget] of budgets) if (budget.until <= time) budgets.delete(key);
    const key = action + ':' + addr;
    const budget = budgets.get(key) ?? { count: 0, until: time + 60_000 };
    if (budget.count >= maximum || (!budgets.has(key) && budgets.size >= 2048)) {
      throw new HttpError(429, '请求过于频繁，请稍后再试');
    }
    budget.count++;
    budgets.set(key, budget);
  }
  function issue(addr) {
    take('issue', addr, 30);
    const time = now();
    for (const [key, value] of challenges) if (value.expires <= time) challenges.delete(key);
    if (challenges.size >= 512) throw new HttpError(429, '验证码请求较多，请稍后再试');
    const id = randomBytes(24).toString('base64url');
    const code = makeCode();
    challenges.set(id, { code, addr, expires: time + ttl });
    return { id, image: image(code), expiresIn: ttl / 1000 };
  }
  function verify(addr, id, answer) {
    take('attempt', addr, 15);
    const entry = typeof id === 'string' && id.length === 32 ? challenges.get(id) : undefined;
    if (entry?.addr === addr) challenges.delete(id);
    if (!entry || entry.addr !== addr || now() >= entry.expires ||
        typeof answer !== 'string' || !/^\d{4}$/.test(answer) ||
        !timingSafeEqual(Buffer.from(answer), Buffer.from(entry.code))) {
      throw new HttpError(422, '验证码错误或已过期，请换一张');
    }
  }
  return { issue, verify };
}
