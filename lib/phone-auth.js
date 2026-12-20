import { randomUUID } from 'node:crypto';
import { HttpError } from './http.js';
import { validatePassword } from './accounts.js';

const minute = 60000;
export const phoneCodeLifetime = 300;
const lifetime = phoneCodeLifetime * 1000;

export function normalizePhone(value) {
  const phone = typeof value === 'string' ? value.trim() : '';
  if (!/^(?:\+86)?1[3-9]\d{9}$/.test(phone)) throw new HttpError(422, '请输入中国大陆手机号');
  return phone.startsWith('+86') ? phone : '+86' + phone;
}

export function createPhoneAuth(sms, captcha, users, now = Date.now) {
  if (!sms) return null;
  const challenges = new Map();
  const sends = new Map();

  async function issue(address, data, bindingOwner) {
    const phone = normalizePhone(data.phone);
    const purpose = data.purpose;
    if (purpose !== 'login' && purpose !== 'register' && purpose !== 'reset' &&
        !(bindingOwner && ['bind', 'replace-old', 'replace-new'].includes(purpose))) throw new HttpError(422, '请选择有效的短信验证用途');
    captcha.verify(address, data.captchaId, data.captchaAnswer);
    if (purpose === 'register' && users.isPhoneRegistered(phone)) {
      throw new HttpError(409, '该手机号已有账号，请使用短信验证码登录');
    }
    const time = now();
    for (const [id, entry] of challenges) if (entry.expires <= time) challenges.delete(id);
    for (const [id, entry] of sends) if (entry.until <= time) sends.delete(id);
    const keys = [
      ['all', 60, 60 * minute], ['daily', 100, 24 * 60 * minute],
      ['address:' + address, 15, 60 * minute], ['phone:' + phone, 5, 60 * minute]
    ];
    const budgets = keys.map(([key, max, window]) => ({
      key, max, entry: sends.get(key) ?? { count: 0, until: time + window, next: 0 }
    }));
    if (challenges.size >= 256 || budgets.some(({ entry, max }) => entry.count >= max || entry.next > time)) {
      throw new HttpError(429, '短信发送过于频繁，请稍后重试');
    }
    for (const { key, entry } of budgets) {
      entry.count++;
      if (key === 'phone:' + phone) entry.next = time + minute;
      sends.set(key, entry);
    }
    const id = randomUUID();
    const resetOwner = purpose === 'reset' ? users.findPhone(phone)?.owner_id : undefined;
    if (purpose !== 'reset' || resetOwner) await sms.send(phone, id);
    for (const [key, entry] of challenges) if (entry.phone === phone) challenges.delete(key);
    challenges.set(id, { phone, purpose, address, bindingOwner, resetOwner, expires: time + lifetime, attempts: 0, busy: false });
    return { challengeId: id, expiresIn: lifetime / 1000 };
  }

  async function complete(address, purpose, data, bindingOwner, retain = false) {
    const phone = normalizePhone(data.phone);
    if (purpose === 'register' && (typeof data.displayName !== 'string' ||
        !data.displayName.trim() || data.displayName.trim().length > 32)) {
      throw new HttpError(422, '请填写 1 至 32 个字符的昵称');
    }
    if (purpose === 'register' || purpose === 'reset') validatePassword(data.password);
    const id = data.challengeId;
    const entry = typeof id === 'string' && challenges.get(id);
    if (!entry || entry.phone !== phone || entry.purpose !== purpose || entry.address !== address || entry.bindingOwner !== bindingOwner ||
        entry.expires <= now() || typeof data.code !== 'string' || !/^\d{6}$/.test(data.code)) {
      throw new HttpError(422, '短信验证码无效或已过期，请重新获取');
    }
    if (entry.busy) throw new HttpError(429, '正在验证，请稍后再试');
    entry.busy = true;
    entry.attempts++;
    try {
      const match = entry.verified || ((purpose !== 'reset' || entry.resetOwner) && await sms.verify(phone, id, data.code));
      if (challenges.get(id) !== entry || entry.expires <= now()) {
        throw new HttpError(422, '短信验证码无效或已过期，请重新获取');
      }
      if (!match) throw new HttpError(422, '短信验证码错误');
      if (retain) entry.verified = true;
      else challenges.delete(id);
      if (bindingOwner) return phone;
      if (purpose === 'register') return await users.registerPhone(phone, data.displayName, data.password);
      if (purpose === 'reset') return await users.resetPhonePassword(phone, entry.resetOwner, data.password);
      const user = users.findPhone(phone);
      if (!user) throw new HttpError(422, '该手机号尚未注册或账号不可用');
      return user;
    } finally {
      entry.busy = false;
      if (entry.attempts >= 5 && !entry.verified) challenges.delete(id);
    }
  }

  return { issue, complete };
}
