export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const text = (value, max = 120) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
export const number = (value, lo, hi) => typeof value === 'number' && Number.isFinite(value) && value >= lo && value <= hi;
export const optional = (value, lo, hi) => value == null || number(value, lo, hi);
export const validDate = date => typeof date === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;

export async function readObject(req, limit = 65536) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, '请发送 JSON');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new HttpError(413, '请求内容太大');
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (isObject(value)) return value;
  } catch { /* 空请求和解析失败统一返回 400 */ }
  throw new HttpError(400, '需要有效的 JSON 对象');
}
