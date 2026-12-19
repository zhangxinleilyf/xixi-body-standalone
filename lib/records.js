import { createHash } from 'node:crypto';
import { addMeal, addWater, logBody, logWorkout } from './repo.js';
import { HttpError, isObject, text, number, optional, validDate, send } from './http.js';

const list = (items, max) => Array.isArray(items) && items.length >= 1 && items.length <= max;
const note = value => value == null || (typeof value === 'string' && value.length <= 1000);
const mealTypes = ['breakfast', 'lunch', 'dinner', 'snack'];
const units = ['g', 'ml', 'serving'];
const optionalText = (value, max) => value == null || (typeof value === 'string' && value.length <= max);

export function validMealEdit(item) {
  return (item.name == null || text(item.name)) && optional(item.amount, 0.01, 15000)
    && (item.unit == null || units.includes(item.unit)) && note(item.note)
    && (item.meal == null || mealTypes.includes(item.meal))
    && ['kcal', 'protein', 'carbs', 'fat', 'sodium_mg', 'sugar_g', 'grams'].every(k => optional(item[k], 0, 30000));
}

export function validSet(item, partial = false) {
  return isObject(item) && (partial && item.weight == null || number(item.weight, 0, 2000))
    && (partial && item.reps == null || Number.isInteger(item.reps) && number(item.reps, 0, 5000))
    && optional(item.rpe, 0, 10) && note(item.note) && (item.warmup == null || typeof item.warmup === 'boolean');
}

const routes = {
  meals: {
    valid: data => mealTypes.includes(data.meal) && list(data.items, 30) && data.items.every(item =>
      isObject(item) && text(item.name) && number(item.amount, 0.01, 15000) && units.includes(item.unit)
      && (item.foodId == null || Number.isSafeInteger(item.foodId)) && validMealEdit(item)),
    save: (owner, data, key) => addMeal(owner, { ...data, source: 'standalone', sessionId: 'standalone:' + key })
  },
  workouts: {
    valid: data => text(data.title) && list(data.exercises, 30)
      && optional(data.startedAt, 0, 8640000000000000) && optional(data.endedAt, 0, 8640000000000000)
      && optional(data.feeling, 0, 10) && data.exercises.every(item => isObject(item) && text(item.name)
        && optionalText(item.muscle, 40) && optionalText(item.equipment, 40)
        && list(item.sets, 100) && item.sets.every(set => validSet(set))),
    save: (owner, data) => logWorkout(owner, data)
  },
  body: {
    valid: data => [data.weight, data.body_fat, data.waist].some(value => value != null)
      && optional(data.weight, 20, 500) && optional(data.body_fat, 0, 90) && optional(data.waist, 20, 350),
    save: (owner, data) => logBody(owner, data.date, data)
  },
  water: {
    valid: data => Number.isInteger(data.ml) && number(data.ml, 0, 30000) && ['add', 'set'].includes(data.mode ?? 'add'),
    save: (owner, data) => addWater(owner, data)
  }
};

export function records(db) {
  db.exec('CREATE TABLE IF NOT EXISTS standalone_request (key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT)');
  const get = db.prepare('SELECT digest,result FROM standalone_request WHERE key=?');
  const begin = db.prepare('INSERT INTO standalone_request(key,digest) VALUES(?,?)');
  const finish = db.prepare('UPDATE standalone_request SET result=? WHERE key=?');
  return (req, res, path, owner, data) => {
    const kind = path.slice('/api/v1/'.length);
    if (!Object.hasOwn(routes, kind)) throw new HttpError(404, '未找到接口');
    if (req.method !== 'POST') throw new HttpError(405, '请用 POST');
    const key = req.headers['idempotency-key'];
    if (!text(key, 128) || !/^[-:\w.]+$/.test(key)) throw new HttpError(400, '需要有效的 Idempotency-Key');
    if (!validDate(data.date) || !note(data.note) || !routes[kind].valid(data)) throw new HttpError(422, '请检查日期、记录内容和单位');

    // 保留旧主账号的键。斜线不在外部键的字母表中，避免与历史键碰撞。
    const scoped = owner === 'master' ? key : owner + '/' + key;
    const digest = createHash('sha256').update(path + '\n' + JSON.stringify(data)).digest('hex');
    const old = get.get(scoped);
    if (old) {
      if (old.digest !== digest || !old.result) throw new HttpError(409, '记录内容冲突或上次结果未知，请先核对记录');
      return send(res, 200, JSON.parse(old.result));
    }
    // 中断时保留 pending，避免重放整组训练。
    begin.run(scoped, digest);
    const result = { ok: true, kind, date: data.date, result: routes[kind].save(owner, data, key) };
    finish.run(JSON.stringify(result), scoped);
    return send(res, 201, result);
  };
}
