import { HttpError, text, validDate, send } from './http.js';

const path = '/api/v1/meal-templates';
const meals = ['breakfast', 'lunch', 'dinner', 'snack'];

export function mealTemplates(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS meal_template (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    meal TEXT NOT NULL,
    items TEXT NOT NULL,
    UNIQUE (owner_id, name, meal)
  )`);
  const all = db.prepare('SELECT id, name, meal, items FROM meal_template WHERE owner_id=? ORDER BY id DESC');
  const choose = db.prepare(`SELECT food_name AS name, food_id AS foodId, amount, unit, grams,
    carbs, protein, fat, kcal, sodium_mg, sugar_g, note FROM meal_entry
    WHERE owner_id=? AND local_date=? AND meal=? AND deleted_at IS NULL ORDER BY id LIMIT 31`);
  const add = db.prepare('INSERT OR IGNORE INTO meal_template (owner_id,name,meal,items) VALUES (?,?,?,?)');
  const remove = db.prepare('DELETE FROM meal_template WHERE owner_id=? AND id=?');
  return (req, res, pathname, owner, data) => {
    if (pathname === path && req.method === 'GET') {
      const templates = all.all(owner).map(row => ({ ...row, items: JSON.parse(row.items) }));
      return send(res, 200, { ok: true, templates });
    }
    if (pathname === path && req.method === 'POST') {
      const { date, meal } = data;
      if (!text(data.name, 60) || !validDate(date) || !meals.includes(meal)) throw new HttpError(422, '请检查模板名称、日期和餐次');
      const name = data.name.trim();
      const items = choose.all(owner, date, meal);
      if (!items.length) throw new HttpError(404, '这餐还没有食物可以保存');
      if (items.length > 30) throw new HttpError(422, '每个模板最多保存 30 项食物');
      const result = add.run(owner, name, meal, JSON.stringify(items));
      if (!result.changes) throw new HttpError(409, '这个餐次已有同名模板，请换个名称');
      return send(res, 201, { ok: true, template: { id: Number(result.lastInsertRowid), name, meal, items } });
    }
    const id = pathname.slice(path.length + 1);
    if (req.method === 'DELETE' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) {
      if (!remove.run(owner, Number(id)).changes) throw new HttpError(404, '找不到该模板');
      return send(res, 200, { ok: true });
    }
    throw new HttpError(405, '不支持这个操作');
  };
}
