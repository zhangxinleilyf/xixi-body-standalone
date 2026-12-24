/**
 * repo.js —— 身体记录的唯一读写入口：页面（HTTP）和助手（工具）都走这里。
 * 计算口径只在这里发生一次，避免两个入口算出两个数。
 */
import { readFileSync } from 'node:fs';
import { open } from './db.js';

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round0 = (n) => Math.round(Number(n) || 0);

export function now() { return Date.now(); }

export function localDate(ms = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(ms));
}

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + n * 86400000;
  const dt = new Date(t);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function weekRange(date = localDate()) {
  const dow = new Date(date + 'T00:00:00Z').getUTCDay(); // 0 = 周日
  const back = (dow + 6) % 7;                            // 距周一几天
  const monday = addDays(date, -back);
  return { from: monday, to: addDays(monday, 6), monday };
}

/** 动作库：首次运行时把 data/exercise.csv 灌进 exercise 表。 */
export function seedExercises(owner = 'master') {
  const db = open();
  let rows = [];
  try {
    const text = readFileSync(new URL('../data/exercise.csv', import.meta.url), 'utf8');
    rows = text.trim().split(/\r?\n/).slice(1).map((line) => {
      const [name, alias, muscle, equipment, met, kind] = line.split(',');
      return { name, alias, muscle, equipment, met: Number(met), kind };
    });
  } catch { return 0; }
  const insert = db.prepare('INSERT OR IGNORE INTO exercise (owner_id, name, alias, muscle, equipment, met, created_at) VALUES (?,?,?,?,?,?,?)');
  const fill = db.prepare("UPDATE exercise SET muscle = ?, equipment = ?, alias = CASE WHEN alias = '' THEN ? ELSE alias END WHERE owner_id=? AND name = ? AND (muscle IS NULL OR muscle = '')");
  db.exec('SAVEPOINT seed_exercises');
  try {
    for (const r of rows) {
      insert.run(owner, r.name, r.alias || '', r.muscle || '', r.equipment || '', r.met || 5, now());
      fill.run(r.muscle || '', r.equipment || '', r.alias || '', owner, r.name);
    }
    db.exec('RELEASE seed_exercises');
  } catch (e) { db.exec('ROLLBACK TO seed_exercises; RELEASE seed_exercises'); throw e; }
  return rows.length;
}

export function seedFoods(owner = 'master') {
  const db = open();
  const n = db.prepare('SELECT COUNT(*) AS n FROM food WHERE owner_id=?').get(owner).n;
  if (n > 0) return n;
  let rows = [];
  try {
    const text = readFileSync(new URL('../data/food.csv', import.meta.url), 'utf8');
    rows = text.trim().split(/\r?\n/).slice(1).map((line) => {
      const [name, alias, base_unit, serving, carbs, protein, fat, kcal] = line.split(',');
      return { name, alias, base_unit, serving: Number(serving), carbs: Number(carbs), protein: Number(protein), fat: Number(fat), kcal: Number(kcal) };
    });
  } catch { return 0; }
  const insert = db.prepare(`INSERT OR IGNORE INTO food
    (owner_id, name, alias, base_unit, serving_grams, carbs, protein, fat, kcal, source, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,'builtin',?,?)`);
  const at = now();
  db.exec('SAVEPOINT seed_foods');
  try {
    for (const r of rows) insert.run(owner, r.name, r.alias || '', r.base_unit || 'g', r.serving || null, r.carbs, r.protein, r.fat, r.kcal, at, at);
    db.exec('RELEASE seed_foods');
  } catch (e) { db.exec('ROLLBACK TO seed_foods; RELEASE seed_foods'); throw e; }
  return rows.length;
}

const DEFAULT_TARGET = { kcal: 1800, carbs: 200, protein: 90, fat: 60 };

export function getTarget(owner = 'master') {
  const row = open().prepare('SELECT kcal, carbs, protein, fat FROM diet_target WHERE owner_id = ?').get(owner);
  const { kcal, carbs, protein, fat } = row ?? suggestTargets(owner) ?? DEFAULT_TARGET;
  const preferences = open().prepare('SELECT workout_refill FROM diet_preferences WHERE owner_id = ?').get(owner);
  return { kcal, carbs, protein, fat, protected: Boolean(row), workoutRefill: preferences?.workout_refill !== 0 };
}

function setWorkoutRefill(owner, enabled) {
  open().prepare(`INSERT INTO diet_preferences (owner_id, workout_refill) VALUES (?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET workout_refill=excluded.workout_refill`).run(owner, Number(enabled));
}

function useAutomaticTarget(owner) {
  open().prepare('DELETE FROM diet_target WHERE owner_id = ?').run(owner);
}

export function setTarget(owner, target) {
  const baseWeight = target.baseWeight ?? latestWeight(owner)?.weight_kg ?? null;
  open().prepare(`INSERT INTO diet_target (owner_id, kcal, carbs, protein, fat, base_weight, set_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_id) DO UPDATE SET kcal=excluded.kcal, carbs=excluded.carbs,
      protein=excluded.protein, fat=excluded.fat, base_weight=excluded.base_weight,
      set_at=excluded.set_at, updated_at=excluded.updated_at`)
    .run(owner, target.kcal, target.carbs, target.protein, target.fat, baseWeight, now(), now());
}

export function updateTarget(owner, { manual, protect, workoutRefill }) {
  const db = open();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (protect === false) useAutomaticTarget(owner);
    else if (manual) setTarget(owner, manual);
    if (workoutRefill !== undefined) setWorkoutRefill(owner, workoutRefill);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 按当前体重和意图算一版建议值。 */
export function suggestTargets(owner) {
  const profile = getProfile(owner);
  if (!['male', 'female'].includes(profile?.sex)) return null;
  const e = energy(owner);
  if (!e) return null;
  const weight = e.weight;
  const goal = profile.goal ?? 'maintain';
  const factor = { cut: 0.8, maintain: 1, bulk: 1.1 }[goal] ?? 1;
  const kcal = Math.round(e.tdee * factor);
  const protein = Math.round(weight * (goal === 'cut' ? 2.0 : 1.6));
  const fat = Math.round(weight * 0.8);
  const carbs = Math.round((kcal - protein * 4 - fat * 9) / 4);
  if (kcal <= 0 || carbs < 0) return null;
  return { kcal, carbs, protein, fat, weight, goal };
}

export function getProfile(owner = 'master') {
  return open().prepare('SELECT * FROM profile WHERE owner_id = ?').get(owner) ?? null;
}

export function setProfile(owner, patch, weight) {
  const db = open();
  const cur = getProfile(owner) ?? { sex: null, birth_year: null, height_cm: null, activity: null, goal: null, target_weight: null };
  const next = { ...cur, ...patch };
  const update = db.prepare(`INSERT INTO profile (owner_id, sex, birth_year, height_cm, activity, goal, target_weight, updated_at)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_id) DO UPDATE SET sex=excluded.sex, birth_year=excluded.birth_year,
      height_cm=excluded.height_cm, activity=excluded.activity, goal=excluded.goal,
      target_weight=excluded.target_weight, updated_at=excluded.updated_at`);
  db.exec('BEGIN IMMEDIATE');
  try {
    update.run(owner, next.sex, next.birth_year, next.height_cm, next.activity, next.goal, next.target_weight, now());
    if (weight != null) logWeight(owner, localDate(), weight);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getProfile(owner);
}

export function latestWeight(owner = 'master', date = localDate()) {
  return open().prepare('SELECT weight_kg, local_date FROM body_metric WHERE owner_id = ? AND weight_kg IS NOT NULL AND local_date<=? ORDER BY local_date DESC LIMIT 1').get(owner, date) ?? null;
}

export function bodyAt(owner, date) {
  const db = open();
  const body = db.prepare('SELECT weight_kg AS weight, body_fat, waist_cm AS waist, note FROM body_metric WHERE owner_id=? AND local_date=?').get(owner, date);
  const latest = db.prepare('SELECT weight_kg AS weight, local_date AS date FROM body_metric WHERE owner_id=? AND local_date<=? AND weight_kg IS NOT NULL ORDER BY local_date DESC LIMIT 2').all(owner, date);
  return { body: body ?? null, weighIns: latest };
}

export function logWeight(owner, date, weight) {
  logBody(owner, date, { weight });
}

/** 身体指标：体重 / 体脂 / 腰围 / 备注，一天一条，覆盖不新增。 */
export function logBody(owner, date, patch = {}) {
  const db = open();
  const cur = db.prepare('SELECT * FROM body_metric WHERE owner_id = ? AND local_date = ?').get(owner, date);
  const next = {
    weight: patch.weight != null ? round1(patch.weight) : (cur?.weight_kg ?? null),
    fat: patch.body_fat != null ? round1(patch.body_fat) : (cur?.body_fat ?? null),
    waist: patch.waist != null ? round1(patch.waist) : (cur?.waist_cm ?? null),
    note: patch.note != null ? String(patch.note) : (cur?.note ?? '')
  };
  db.prepare(`INSERT INTO body_metric (owner_id, local_date, weight_kg, body_fat, waist_cm, note, created_at)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(owner_id, local_date) DO UPDATE SET weight_kg=excluded.weight_kg,
      body_fat=excluded.body_fat, waist_cm=excluded.waist_cm, note=excluded.note`)
    .run(owner, date, next.weight, next.fat, next.waist, next.note, now());
  return { date, ...next };
}

export function deleteBody(owner, date) {
  const db = open();
  const row = db.prepare('SELECT id FROM body_metric WHERE owner_id = ? AND local_date = ?').get(owner, date);
  if (!row) return { ok: false, error: '这天没有身体记录' };
  db.prepare('DELETE FROM body_metric WHERE id = ?').run(row.id);
  return { ok: true };
}

export function bodySeries(owner, days = 30) {
  const end = localDate();
  const from = addDays(end, 1 - Math.max(1, days));
  return open().prepare(`SELECT local_date, weight_kg, body_fat, waist_cm FROM body_metric
    WHERE owner_id = ? AND local_date BETWEEN ? AND ? ORDER BY local_date`).all(owner, from, end)
    .map((r) => ({ date: r.local_date, kg: r.weight_kg, fat: r.body_fat, waist: r.waist_cm }));
}

/** 本周三大营养素合计（供能占比用）。 */
export function weekMacros(owner) {
  const end = localDate();
  const rows = rangeTotals(owner, weekRange(end).from, end);
  const sum = (k) => round1(rows.reduce((a, r) => a + (r[k] ?? 0), 0));
  return { carbs: sum('carbs'), protein: sum('protein'), fat: sum('fat'), days: rows.length };
}

/** 体重只记实测点：返回按日期排的点，以及相邻两次的差。 */
export function weightSeries(owner = 'master', days = 30) {
  const end = localDate();
  const from = addDays(end, 1 - Math.max(1, days));
  const rows = open().prepare(`SELECT local_date, weight_kg FROM body_metric
    WHERE owner_id = ? AND weight_kg IS NOT NULL AND local_date BETWEEN ? AND ? ORDER BY local_date`).all(owner, from, end);
  const points = rows.map((r) => ({ date: r.local_date, kg: r.weight_kg }));
  let delta = null;
  if (points.length >= 2) {
    const a = points[points.length - 2], b = points[points.length - 1];
    const daysBetween = Math.max(1, Math.round((Date.parse(b.date) - Date.parse(a.date)) / 86400000));
    delta = { from: a.kg, to: b.kg, diff: round1(b.kg - a.kg), days: daysBetween, perWeek: round1((b.kg - a.kg) / daysBetween * 7) };
  }
  return { points, delta, count: points.length };
}

/** Mifflin-St Jeor + 活动系数 + 训练消耗。profile 缺项时返回 null。 */
function dayDiff(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** 按意图和体重推一版目标：热量 → 蛋白 → 脂肪 → 碳水补余量。 */
export function suggestedTarget(weight, tdee, goal = 'cut') {
  const f = goal === 'bulk' ? 1.1 : goal === 'maintain' ? 1.0 : 0.8;
  const kcal = round0(tdee * f);
  const protein = round0(weight * (goal === 'cut' ? 1.9 : goal === 'bulk' ? 1.8 : 1.6));
  const fat = round0(weight * (goal === 'cut' ? 0.8 : goal === 'bulk' ? 1.0 : 0.9));
  const carbs = Math.max(0, round0((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, carbs, protein, fat };
}

export function energy(owner = 'master', date = localDate()) {
  const profile = getProfile(owner);
  const weighIn = latestWeight(owner, date);
  if (!profile?.height_cm || !profile?.birth_year || !weighIn?.weight_kg) return null;
  const w = weighIn.weight_kg;
  const age = Number(date.slice(0, 4)) - profile.birth_year;
  const bmr = 10 * w + 6.25 * profile.height_cm - 5 * age + (profile.sex === 'female' ? -161 : 5);
  // 非训练日基线涵盖静息、轻量日常活动和消化；不得叠加另一份静息代谢。
  const baseline = round0(bmr * 1.2);
  return { bmr: round0(bmr), tdee: baseline, formula: baseline, source: 'formula', weight: w, weightDate: weighIn.local_date };
}

function statedMinutes(note) {
  const m = String(note ?? '').match(/(\d{1,3}(?:\.\d+)?)\s*(?:分钟|min(?:utes?)?\b)/i);
  const n = Number(m?.[1]);
  return n > 0 && n <= 300 ? n : 0;
}

/** 运动只算高于静息的净消耗。按单次训练分配实记时长，不跨训练摊时长。 */
export function trainingBurn(owner, date) {
  const db = open();
  const workouts = db.prepare('SELECT id,title,note,started_at,ended_at FROM workout WHERE owner_id = ? AND local_date = ?').all(owner, date);
  if (!workouts.length) return null;
  const getSets = db.prepare(`SELECT e.name,e.muscle,e.met,s.note FROM workout_set s JOIN exercise e ON e.id=s.exercise_id
    WHERE s.workout_id=? AND s.is_warmup=0 ORDER BY s.id`);
  const weight = latestWeight(owner, date)?.weight_kg;
  let sets = 0, minutes = 0, netMetMinutes = 0, estimatedDuration = false;
  for (const workout of workouts) {
    const rows = getSets.all(workout.id);
    if (!rows.length) continue;
    sets += rows.length;
    const actual = workout.started_at && workout.ended_at && workout.ended_at > workout.started_at
      ? (workout.ended_at - workout.started_at) / 60000 : 0;
    const aerobic = rows.filter(row => row.muscle === '有氧');
    const sessionMinutes = statedMinutes(workout.note);
    const known = rows.map(row => row.muscle === '有氧'
      ? statedMinutes(row.note) || (aerobic.length === 1 ? sessionMinutes : 0) : 0);
    const fixed = known.reduce((sum, n) => sum + n, 0);
    const missing = known.filter(n => !n).length;
    const duration = actual || (!aerobic.length ? sessionMinutes : 0);
    if (missing && !(duration > fixed)) estimatedDuration = true;
    rows.forEach((row, i) => {
      const time = known[i] || (duration > fixed ? (duration - fixed) / missing : 3);
      minutes += time;
      netMetMinutes += Math.max(0, (row.met || 5) - 1) * time;
    });
  }
  if (!sets) return null;
  return { kcal: weight ? round0(netMetMinutes * 3.5 * weight / 200) : null,
    minutes: round0(minutes), sets, estimatedDuration };
}

/** 今日未结束；过往只有一餐的日期不能视为全天。 */
function balanceStatus(date, mainMeals, baseline) {
  if (date >= localDate()) return 'day-open';
  if (mainMeals < 2) return 'insufficient-meals';
  return baseline ? 'estimated' : 'missing-baseline';
}

function expenditure(owner, date, intake, mainMeals, base = energy(owner, date), burn = trainingBurn(owner, date)) {
  const status = balanceStatus(date, mainMeals, base);
  const exercise = burn?.kcal ?? 0;
  const tdee = base ? base.tdee + exercise : null;
  return { status, intake: round1(intake), bmr: base?.bmr ?? null, tdee,
    base: base?.tdee ?? null, burn: exercise, weightDate: base?.weightDate ?? null,
    diff: status === 'estimated' ? round1(intake - tdee) : null };
}

function averageBalance(owner, rows) {
  const usable = rows.filter(row => row.mainMeals >= 2 && row.local_date < localDate())
    .map(row => expenditure(owner, row.local_date, row.kcal, row.mainMeals).diff)
    .filter(value => value != null);
  return { value: usable.length ? round1(usable.reduce((total, value) => total + value, 0) / usable.length) : null,
    days: usable.length };
}

export function listExercises(owner, q = '') {
  const like = `%${String(q).trim()}%`;
  return open().prepare(`SELECT name, alias, muscle, equipment, met FROM exercise
    WHERE owner_id = ? AND COALESCE(archived, 0) = 0 AND (? = '' OR name LIKE ? OR alias LIKE ?)
    ORDER BY muscle, name`).all(owner, String(q).trim(), like, like);
}

/** 区间内的训练消耗合计（逐日算，最多 31 天）。 */
export function burnForRange(owner, from, to) {
  let total = 0;
  let days = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const b = trainingBurn(owner, d);
    if (b?.kcal) { total += b.kcal; days += 1; }
  }
  return { kcal: total, days };
}

/** 食物库：名字/别名包含匹配。 */
export function searchFoods(owner, q, limit = 20) {
  const like = `%${String(q ?? '').trim()}%`;
  return open().prepare(`SELECT id, name, alias, base_unit, serving_grams, carbs, protein, fat, kcal
    FROM food WHERE owner_id = ? AND (name LIKE ? OR alias LIKE ?) ORDER BY name LIMIT ?`)
    .all(owner, like, like, limit);
}

function resolveFood(owner, item) {
  const db = open();
  if (item.foodId) return db.prepare('SELECT * FROM food WHERE id = ? AND owner_id = ?').get(item.foodId, owner) ?? null;
  const name = String(item.name ?? '').trim();
  if (!name) return null;
  const exact = db.prepare('SELECT * FROM food WHERE owner_id = ? AND name = ? LIMIT 1').get(owner, name);
  if (exact) return exact;
  const alias = db.prepare('SELECT * FROM food WHERE owner_id = ? AND alias LIKE ? ORDER BY LENGTH(name) LIMIT 1').get(owner, `%${name}%`);
  return alias ?? null;
}

export function toGrams(item, food) {
  const amount = Number(item.amount ?? item.grams ?? 0);
  const unit = item.unit ?? 'g';
  if (unit === 'serving') {
    const sg = food?.serving_grams ?? null;
    return sg ? round1(amount * sg) : round1(amount);
  }
  return round1(amount);
}

export function macrosFor(food, grams) {
  const c = round1((food.carbs ?? 0) * grams / 100);
  const p = round1((food.protein ?? 0) * grams / 100);
  const f = round1((food.fat ?? 0) * grams / 100);
  const kcal = food.kcal > 0 ? round1(food.kcal * grams / 100) : round1(4 * c + 4 * p + 9 * f);
  return { carbs: c, protein: p, fat: f, kcal };
}

/** 记饮食：foodId/名字 命中库就按每 100g 折算，否则用她给的绝对营养值。 */
export function addMeal(owner, { date, meal, items, note = '', source = 'xixi', sessionId = null }) {
  const db = open();
  const day = date ?? localDate();
  const at = now();
  const ids = [];
  const unknown = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare(`INSERT INTO meal_entry
      (owner_id, local_date, eaten_at, meal, food_id, food_name, amount, unit, grams,
       carbs, protein, fat, kcal, sodium_mg, sugar_g, note, source, session_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const item of items) {
      const food = resolveFood(owner, item);
      const grams = item.grams ?? toGrams(item, food);
      const hasOwn = item.kcal != null || item.carbs != null || item.protein != null || item.fat != null;
      const macro = food && !hasOwn
        ? macrosFor(food, grams)
        : {
            carbs: round1(item.carbs ?? 0), protein: round1(item.protein ?? 0), fat: round1(item.fat ?? 0),
            kcal: item.kcal != null ? round1(item.kcal) : round1(4 * (item.carbs ?? 0) + 4 * (item.protein ?? 0) + 9 * (item.fat ?? 0))
          };
      if (!food && !hasOwn) unknown.push(item.name ?? '');
      const info = insert.run(owner, day, at, meal, food?.id ?? null, item.name ?? food?.name ?? '未命名',
        Number(item.amount ?? grams), item.unit ?? 'g', grams,
        macro.carbs, macro.protein, macro.fat, macro.kcal,
        round1(item.sodium_mg ?? 0), round1(item.sugar_g ?? 0), item.note ?? note, source, sessionId, at, at);
      ids.push(Number(info.lastInsertRowid));
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { ids, unknown, day: daySummary(owner, day) };
}

export function fixMeal(owner, { id, action, amount, unit, meal, note, name, carbs, protein, fat, kcal, sodium_mg, sugar_g }) {
  const db = open();
  const row = db.prepare('SELECT * FROM meal_entry WHERE id = ? AND owner_id = ?').get(id, owner);
  if (!row) return { ok: false, error: '没有这条记录' };
  if (action === 'delete') {
    db.prepare('UPDATE meal_entry SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
    return { ok: true, day: daySummary(owner, row.local_date) };
  }
  const food = row.food_id ? db.prepare('SELECT * FROM food WHERE id = ? AND owner_id = ?').get(row.food_id, owner) : null;
  const nextAmount = amount ?? row.amount;
  const nextUnit = unit ?? row.unit;
  const grams = toGrams({ amount: nextAmount, unit: nextUnit }, food);
  const explicit = carbs != null || protein != null || fat != null || kcal != null;
  const macro = explicit
    ? {
        carbs: round1(carbs ?? row.carbs), protein: round1(protein ?? row.protein),
        fat: round1(fat ?? row.fat),
        kcal: kcal != null ? round1(kcal) : round1(4 * (carbs ?? row.carbs) + 4 * (protein ?? row.protein) + 9 * (fat ?? row.fat))
      }
    : food ? macrosFor(food, grams) : { carbs: row.carbs, protein: row.protein, fat: row.fat, kcal: row.kcal };
  db.prepare(`UPDATE meal_entry SET amount=?, unit=?, grams=?, carbs=?, protein=?, fat=?, kcal=?,
    sodium_mg=COALESCE(?, sodium_mg), sugar_g=COALESCE(?, sugar_g),
    food_name=COALESCE(?, food_name), meal=COALESCE(?, meal), note=COALESCE(?, note), updated_at=? WHERE id=?`)
    .run(nextAmount, nextUnit, grams, macro.carbs, macro.protein, macro.fat, macro.kcal,
      sodium_mg ?? null, sugar_g ?? null, name ?? null, meal ?? null, note ?? null, now(), id);
  return { ok: true, day: daySummary(owner, row.local_date) };
}

const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];

export function daySummary(owner, date) {
  const rows = open().prepare(`SELECT id, meal, food_name, amount, unit, grams, carbs, protein, fat, kcal, sodium_mg, sugar_g, source, created_at, note
    FROM meal_entry WHERE owner_id = ? AND local_date = ? AND deleted_at IS NULL ORDER BY id`).all(owner, date);
  const meals = {};
  for (const key of MEALS) meals[key] = { items: [], kcal: 0, carbs: 0, protein: 0, fat: 0 };
  const totals = { kcal: 0, carbs: 0, protein: 0, fat: 0, sodium_mg: 0, sugar_g: 0 };
  for (const r of rows) {
    const bucket = meals[r.meal] ?? meals.snack;
    bucket.items.push(r);
    for (const k of ['kcal', 'carbs', 'protein', 'fat', 'sodium_mg', 'sugar_g']) { bucket[k] = round1(bucket[k] + (r[k] ?? 0)); totals[k] = round1(totals[k] + (r[k] ?? 0)); }
  }
  const energyInfo = energy(owner, date);
  const burn = trainingBurn(owner, date);
  const water = open().prepare('SELECT ml FROM water_log WHERE owner_id = ? AND local_date = ?').get(owner, date)?.ml ?? 0;
  const baseTarget = getTarget(owner);
  const added = baseTarget.workoutRefill ? Math.min(round0((burn?.kcal ?? 0) * 0.5), 400) : 0;
  const target = {
    ...baseTarget,
    kcal: round1(baseTarget.kcal + added),
    carbs: round1(baseTarget.carbs + added / 4),
    added
  };
  const mainMeals = ['breakfast', 'lunch', 'dinner'].filter(key => meals[key].items.length).length;
  const estimate = expenditure(owner, date, totals.kcal, mainMeals, energyInfo, burn);
  return {
    date, meals, totals, target, baseTarget, count: rows.length, burn, water,
    source: energyInfo?.source ?? 'formula',
    remaining: round1(target.kcal - totals.kcal),
    expenditure: estimate,
    balance: estimate.diff == null ? null : estimate,
    energy: energyInfo
  };
}

function rangeTotals(owner, from, to) {
  const rows = open().prepare(`SELECT local_date, SUM(kcal) kcal, SUM(carbs) carbs, SUM(protein) protein, SUM(fat) fat, COUNT(*) n,
    COUNT(DISTINCT CASE WHEN meal IN ('breakfast', 'lunch', 'dinner') THEN meal END) mainMeals
    FROM meal_entry WHERE owner_id = ? AND local_date BETWEEN ? AND ? AND deleted_at IS NULL
    GROUP BY local_date ORDER BY local_date`).all(owner, from, to);
  return rows;
}

export function weekSummary(owner, endDate = localDate()) {
  const { from, to } = weekRange(endDate);
  const cutoff = endDate < to ? endDate : to;   // 本周只算到今天
  const prevFrom = addDays(from, -7);
  const prevTo = addDays(cutoff, -7);           // 上周同一区间，避免拿半周比整周
  const sum = (rows, k) => round1(rows.reduce((a, r) => a + (r[k] ?? 0), 0));
  const cur = rangeTotals(owner, from, cutoff);
  const prev = rangeTotals(owner, prevFrom, prevTo);
  const daysCur = Math.max(1, cur.length), daysPrev = Math.max(1, prev.length);
  const avg = (rows, k, d) => round1(sum(rows, k) / d);
  const out = {
    from, to,
    days: cur.length,
    intake: avg(cur, 'kcal', daysCur),
    prevIntake: avg(prev, 'kcal', daysPrev),
    carbs: avg(cur, 'carbs', daysCur),
    protein: avg(cur, 'protein', daysCur),
    fat: avg(cur, 'fat', daysCur),
    prevCarbs: avg(prev, 'carbs', daysPrev),
    prevProtein: avg(prev, 'protein', daysPrev),
    prevFat: avg(prev, 'fat', daysPrev)
  };
  const currentBalance = averageBalance(owner, cur);
  const previousBalance = averageBalance(owner, prev);
  out.burn = burnForRange(owner, from, cutoff).kcal;
  out.source = 'formula';
  out.balance = currentBalance.value;
  out.balanceDays = currentBalance.days;
  out.prevBalance = previousBalance.value;
  out.pct = (a, b) => (b > 0 ? round1((a - b) / b * 100) : null);
  return out;
}

function e1rm(weight, reps) {
  if (!reps) return 0;
  return round1(weight * (1 + Math.min(reps, 10) / 30));
}

export function resolveExercise(owner, name, muscle = '', equipment = '', met = null) {
  const db = open();
  const n = String(name ?? '').trim();
  if (!n) return null;
  const exact = db.prepare('SELECT * FROM exercise WHERE owner_id = ? AND name = ? LIMIT 1').get(owner, n);
  if (exact) {
    if (muscle && !exact.muscle) db.prepare('UPDATE exercise SET muscle = ? WHERE id = ?').run(muscle, exact.id);
    if (equipment && !exact.equipment) db.prepare('UPDATE exercise SET equipment = ? WHERE id = ?').run(equipment, exact.id);
    return db.prepare('SELECT * FROM exercise WHERE id = ?').get(exact.id);
  }
  const alias = db.prepare('SELECT * FROM exercise WHERE owner_id = ? AND alias LIKE ? ORDER BY LENGTH(name) LIMIT 1').get(owner, `%${n}%`);
  if (alias) return alias;
  const info = db.prepare('INSERT INTO exercise (name, alias, muscle, equipment, met, owner_id, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(n, '', muscle || '', equipment || '', met ?? 5.0, owner, now());
  return db.prepare('SELECT * FROM exercise WHERE id = ?').get(Number(info.lastInsertRowid));
}

const MUSCLES = ['胸', '背', '腿', '肩', '臂', '核心', '有氧', '全身'];

/** 给她改动作归类用：说「器械单边划船算背」就调这里。 */
export function setExerciseCategory(owner, { name, muscle, equipment, alias, met }) {
  const db = open();
  const ex = resolveExercise(owner, name, muscle, equipment, met);
  if (!ex) return { ok: false, error: '动作名空着' };
  if (muscle !== undefined && !MUSCLES.includes(muscle)) {
    return { ok: false, error: `部位只能是 ${MUSCLES.join(' / ')}` };
  }
  if (met !== undefined && met !== null && (Number(met) < 3 || Number(met) > 12)) {
    return { ok: false, error: 'MET 一般在 3–12 之间' };
  }
  const nextMuscle = muscle ?? ex.muscle;
  const nextEquip = equipment ?? ex.equipment;
  const nextMet = met ?? ex.met;
  const nextAlias = alias ? [ex.alias, alias].filter(Boolean).join('、') : ex.alias;
  db.prepare('UPDATE exercise SET muscle = ?, equipment = ?, alias = ?, met = ? WHERE id = ?')
    .run(nextMuscle, nextEquip, nextAlias, nextMet, ex.id);
  return { ok: true, exercise: { name: ex.name, muscle: nextMuscle, equipment: nextEquip, met: nextMet } };
}

function findWorkout(owner, date, title) {
  const db = open();
  const row = db.prepare('SELECT * FROM workout WHERE owner_id = ? AND local_date = ? AND title = ? ORDER BY id DESC LIMIT 1').get(owner, date, title ?? '');
  return row ?? null;
}

export function logWorkout(owner, { date, title = '', startedAt = null, endedAt = null, feeling = null, note = '', exercises = [] }) {
  const db = open();
  const day = date ?? localDate();
  let workout = findWorkout(owner, day, title);
  if (!workout) {
    const info = db.prepare(`INSERT INTO workout (owner_id, local_date, title, started_at, ended_at, feeling, note, source, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(owner, day, title, startedAt, endedAt, feeling, note, 'xixi', now(), now());
    workout = db.prepare('SELECT * FROM workout WHERE id = ?').get(Number(info.lastInsertRowid));
  }
  const out = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const ex of exercises) {
      const exercise = resolveExercise(owner, ex.name, ex.muscle, ex.equipment);
      if (!exercise) continue;
      const prev = db.prepare('SELECT COALESCE(MAX(set_index),0) m FROM workout_set WHERE workout_id = ? AND exercise_id = ?').get(workout.id, exercise.id).m;
      let idx = prev;
      const isBodyweight = exercise.equipment === '自重';
      const bodyWeight = isBodyweight ? (latestWeight(owner)?.weight_kg ?? null) : null;
      const ins = db.prepare('INSERT INTO workout_set (workout_id, exercise_id, set_index, weight_kg, bodyweight_kg, reps, rpe, is_warmup, note) VALUES (?,?,?,?,?,?,?,?,?)');
      for (const s of ex.sets ?? []) {
        idx += 1;
        ins.run(workout.id, exercise.id, idx, round1(s.weight ?? 0), bodyWeight, Number(s.reps ?? 0), s.rpe ?? null, s.warmup ? 1 : 0, s.note ?? '');
      }
      out.push({ exercise: exercise.name, added: idx - prev, muscle: exercise.muscle });
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { workoutId: workout.id, exercises: out, day: workoutDay(owner, day) };
}

export function workoutDay(owner, date) {
  const db = open();
  const workouts = db.prepare('SELECT * FROM workout WHERE owner_id = ? AND local_date = ? ORDER BY id').all(owner, date);
  const result = { date, workouts: [], volume: 0, sets: 0 };
  for (const w of workouts) {
    const rows = db.prepare(`SELECT s.id, s.set_index, s.weight_kg, s.bodyweight_kg, s.reps, s.rpe, s.is_warmup,
        s.exercise_id, e.name, e.muscle, e.equipment, e.met
      FROM workout_set s JOIN exercise e ON e.id = s.exercise_id
      WHERE s.workout_id = ? ORDER BY e.name, s.set_index`).all(w.id);
    const byEx = new Map();
    for (const r of rows) {
      if (r.is_warmup) continue;
      const key = r.name;
      if (!byEx.has(key)) byEx.set(key, { exercise_id: r.exercise_id, name: r.name, muscle: r.muscle, equipment: r.equipment, met: r.met, sets: [], volume: 0, e1rm: 0 });
      const ex = byEx.get(key);
      const effective = round1((r.weight_kg ?? 0) + (r.bodyweight_kg ?? 0));
      r.effective_kg = effective;
      ex.sets.push(r);
      ex.volume += effective * r.reps;
      ex.e1rm = Math.max(ex.e1rm, e1rm(effective, r.reps));
      result.volume += round1((r.weight_kg ?? 0) + (r.bodyweight_kg ?? 0)) * r.reps;
      result.sets += 1;
    }
    for (const ex of byEx.values()) {
      ex.volume = round0(ex.volume);
      const prior = db.prepare(`SELECT s.weight_kg, s.bodyweight_kg, s.reps FROM workout_set s
        JOIN workout w2 ON w2.id = s.workout_id JOIN exercise e2 ON e2.id = s.exercise_id
        WHERE e2.name = ? AND w2.owner_id = ? AND w2.local_date < ? AND s.is_warmup = 0`).all(ex.name, owner, date);
      const priorBest = prior.length ? Math.max(...prior.map((r) => e1rm((r.weight_kg ?? 0) + (r.bodyweight_kg ?? 0), r.reps))) : 0;
      ex.isPr = prior.length > 0 && ex.e1rm > priorBest && ex.e1rm > 0;
      ex.prevBest = round1(priorBest);
      const bw = latestWeight(owner)?.weight_kg;
      ex.burn = bw ? Math.round((ex.met || 5) * 3.5 * bw / 200 * (ex.sets.length * 3)) : null;
    }
    result.workouts.push({ ...w, exercises: [...byEx.values()] });
  }
  result.volume = round1(result.volume / 1000 * 1000) / 1000; // 吨
  result.burn = trainingBurn(owner, date);
  return result;
}

function weekStarts(endDate, weeks) {
  const { monday } = weekRange(endDate);
  const out = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const from = addDays(monday, -7 * i);
    const sunday = addDays(from, 6);
    out.push({ from, to: i === 0 && endDate < sunday ? endDate : sunday });
  }
  return out;
}

export function partVolume(owner, endDate = localDate(), weeks = 8) {
  const starts = weekStarts(endDate, weeks);
  return starts.map(({ from, to }) => {
    const rows = open().prepare(`SELECT e.muscle muscle, COUNT(*) sets FROM workout_set s
      JOIN workout w ON w.id = s.workout_id JOIN exercise e ON e.id = s.exercise_id
      WHERE w.owner_id = ? AND w.local_date BETWEEN ? AND ? AND s.is_warmup = 0
      GROUP BY e.muscle`).all(owner, from, to);
    const parts = {};
    for (const r of rows) parts[r.muscle || '其他'] = r.sets;
    return { from, to, parts, total: Object.values(parts).reduce((a, b) => a + b, 0) };
  });
}

export function weekKpi(owner, endDate = localDate()) {
  const { from, to } = weekRange(endDate);
  const cutoff = endDate < to ? endDate : to;
  const prevFrom = addDays(from, -7), prevTo = addDays(cutoff, -7);
  const w = (a, b) => open().prepare(`SELECT COUNT(*) sets, COALESCE(SUM((s.weight_kg+COALESCE(s.bodyweight_kg,0))*s.reps),0) vol
    FROM workout_set s JOIN workout w ON w.id = s.workout_id
    WHERE w.owner_id = ? AND w.local_date BETWEEN ? AND ? AND s.is_warmup = 0`).get(owner, a, b);
  const sessions = (a, b) => open().prepare('SELECT COUNT(*) n FROM workout WHERE owner_id = ? AND local_date BETWEEN ? AND ?').get(owner, a, b).n;
  const cur = w(from, cutoff), prev = w(prevFrom, prevTo);
  const currentBalance = averageBalance(owner, rangeTotals(owner, from, cutoff));
  const previousBalance = averageBalance(owner, rangeTotals(owner, prevFrom, prevTo));
  const burn = burnForRange(owner, from, cutoff);
  const durations = open().prepare(`SELECT started_at, ended_at FROM workout WHERE owner_id = ? AND local_date BETWEEN ? AND ?`).all(owner, from, cutoff)
    .map((w) => (w.started_at && w.ended_at && w.ended_at > w.started_at ? (w.ended_at - w.started_at) / 60000 : null))
    .filter((v) => v != null);
  const avgMinutes = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null;
  const rpes = open().prepare(`SELECT s.rpe FROM workout_set s JOIN workout w ON w.id = s.workout_id
    WHERE w.owner_id = ? AND w.local_date BETWEEN ? AND ? AND s.rpe IS NOT NULL`).all(owner, from, cutoff).map((r) => r.rpe);
  const avgRpe = rpes.length ? round1(rpes.reduce((a, b) => a + b, 0) / rpes.length) : null;
  return {
    from, to: cutoff, weekTo: to,
    burn: burn.kcal,
    source: 'formula',
    avgMinutes,
    avgRpe,
    volume: round1(cur.vol / 1000), prevVolume: round1(prev.vol / 1000),
    sets: cur.sets, prevSets: prev.sets,
    sessions: sessions(from, cutoff), prevSessions: sessions(prevFrom, prevTo),
    balance: currentBalance.value,
    balanceDays: currentBalance.days,
    prevBalance: previousBalance.value
  };
}

export function exerciseProgress(owner, weeks = 8) {
  const end = localDate();
  const from = addDays(end, 1 - 7 * weeks);
  const rows = open().prepare(`SELECT e.name, e.muscle, s.weight_kg, s.bodyweight_kg, s.reps, w.local_date
    FROM workout_set s JOIN workout w ON w.id = s.workout_id JOIN exercise e ON e.id = s.exercise_id
    WHERE w.owner_id = ? AND w.local_date BETWEEN ? AND ? AND s.is_warmup = 0 ORDER BY w.local_date`).all(owner, from, end);
  const byEx = new Map();
  for (const r of rows) {
    if (!byEx.has(r.name)) byEx.set(r.name, []);
    byEx.get(r.name).push(r);
  }
  const out = [];
  for (const [name, sets] of byEx) {
    const best = (arr) => Math.max(...arr.map((s) => e1rm((s.weight_kg ?? 0) + (s.bodyweight_kg ?? 0), s.reps)));
    const all = best(sets);
    const cutoff = addDays(localDate(), -28);
    const recent = sets.filter((s) => s.local_date <= cutoff);
    const base = recent.length ? best(recent) : best(sets.slice(0, Math.ceil(sets.length / 2)));
    const last = sets[sets.length - 1];
    const delta = base > 0 ? round1((all - base) / base * 100) : 0;
    out.push({
      name, muscle: sets[0].muscle, e1rm: round1(all), delta,
      last: { weight: round1((last.weight_kg ?? 0) + (last.bodyweight_kg ?? 0)), reps: last.reps, date: last.local_date },
      status: delta > 1.5 ? 'up' : delta < -1.5 ? 'down' : 'flat'
    });
  }
  return out.sort((a, b) => b.e1rm - a.e1rm).slice(0, 8);
}

export function history(owner, month) {
  // month: '2026-11'
  const from = `${month}-01`, to = `${month}-31`;
  const days = new Map();
  const meals = rangeTotals(owner, from, to);
  for (const m of meals) days.set(m.local_date, { date: m.local_date, kcal: round0(m.kcal), meals: m.n, volume: 0, title: '', sets: 0, weight: null });
  const workouts = open().prepare(`SELECT w.local_date, w.title, COUNT(s.id) sets, COALESCE(SUM((s.weight_kg+COALESCE(s.bodyweight_kg,0))*s.reps),0) vol
    FROM workout w LEFT JOIN workout_set s ON s.workout_id = w.id AND s.is_warmup = 0
    WHERE w.owner_id = ? AND w.local_date BETWEEN ? AND ? GROUP BY w.local_date`).all(owner, from, to);
  for (const w of workouts) {
    const d = days.get(w.local_date) ?? { date: w.local_date, kcal: 0, meals: 0, volume: 0, title: '', sets: 0, weight: null };
    d.title = w.title; d.sets = w.sets; d.volume = round1(w.vol / 1000);
    days.set(w.local_date, d);
  }
  const weights = open().prepare('SELECT local_date, weight_kg, body_fat, waist_cm FROM body_metric WHERE owner_id = ? AND local_date BETWEEN ? AND ?').all(owner, from, to);
  for (const w of weights) {
    const d = days.get(w.local_date) ?? { date: w.local_date, kcal: 0, meals: 0, volume: 0, title: '', sets: 0, weight: null };
    d.weight = w.weight_kg; d.fat = w.body_fat; d.waist = w.waist_cm; days.set(w.local_date, d);
  }
  const water = open().prepare('SELECT local_date, ml FROM water_log WHERE owner_id=? AND local_date BETWEEN ? AND ? AND ml>0').all(owner, from, to);
  for (const w of water) {
    const d = days.get(w.local_date) ?? { date: w.local_date, kcal: 0, meals: 0, volume: 0, title: '', sets: 0, weight: null };
    d.water = w.ml;
    days.set(w.local_date, d);
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

export function assessmentFacts(owner, range = 'week') {
  const end = localDate();
  const from = range === 'month' ? `${end.slice(0, 7)}-01` : weekRange(end).from;
  const meals = rangeTotals(owner, from, end);
  const intake = meals.length ? round1(meals.reduce((a, m) => a + m.kcal, 0) / meals.length) : 0;
  const e = energy(owner);
  const groups = open().prepare(`SELECT e.muscle, COUNT(*) AS sets FROM workout_set s
    JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
    WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ? AND s.is_warmup=0 GROUP BY e.muscle`).all(owner, from, end);
  const parts = Object.fromEntries(groups.map(row => [row.muscle || '其他', row.sets]));
  const weight = weightSeries(owner, dayDiff(from, end) + 1);
  const burn = burnForRange(owner, from, end);
  const balance = averageBalance(owner, meals);
  return {
    range, from, to: end,
    days: meals.length,
    intake,
    burn: burn.kcal,
    source: e?.source ?? 'formula',
    balance: balance.value,
    balanceDays: balance.days,
    energy: e,
    parts,
    progress: exerciseProgress(owner).slice(0, 5),
    weight: { latest: weight.points.at(-1) ?? null, delta: weight.delta, count: weight.count }
  };
}

export function factsText(facts) {
  const lines = [];
  lines.push(`区间 ${facts.from} 至 ${facts.to}，有饮食记录 ${facts.days} 天。`);
  if (facts.intake) lines.push(`日均摄入 ${facts.intake} kcal${facts.balance != null ? `，热量差 ${facts.balance} kcal` : ''}。`);
  if (facts.energy) lines.push(`BMR ${facts.energy.bmr}，TDEE ${facts.energy.tdee}（估算）。`);
  const parts = Object.entries(facts.parts).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v} 组`).join('、');
  if (parts) lines.push(`期间部位组数：${parts}。`);
  if (facts.weight?.latest) lines.push(`最近体重 ${facts.weight.latest.kg} kg（${facts.weight.latest.date}）${facts.weight.delta ? `，上次以来 ${facts.weight.delta.diff} kg / ${facts.weight.delta.days} 天` : ''}。`);
  for (const p of facts.progress ?? []) lines.push(`${p.name} e1RM ${p.e1rm}（${p.delta >= 0 ? '+' : ''}${p.delta}%）。`);
  return lines.join('\n');
}

export function saveAssessment(owner, { kind, from, to, facts, content, model = null }) {
  const info = open().prepare(`INSERT INTO assessment (owner_id, kind, range_from, range_to, facts, content, model, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(owner, kind, from, to, JSON.stringify(facts), content, model, now());
  return Number(info.lastInsertRowid);
}

export function assessmentHistory(owner, limit = 12) {
  return open().prepare(`SELECT id, kind, range_from, range_to, content, model, created_at
    FROM assessment WHERE owner_id = ? ORDER BY id DESC LIMIT ?`).all(owner, limit);
}

export function latestAssessment(owner) {
  return assessmentHistory(owner, 1)[0] ?? null;
}

export function fixWorkoutSet(owner, { id, action, weight, reps, rpe }) {
  const db = open();
  const row = db.prepare(`SELECT s.id, s.workout_id, w.local_date FROM workout_set s
    JOIN workout w ON w.id = s.workout_id WHERE s.id = ? AND w.owner_id = ?`).get(id, owner);
  if (!row) return { ok: false, error: '没有这组记录' };
  if (action === 'delete') {
    db.prepare('DELETE FROM workout_set WHERE id = ?').run(id);
    return { ok: true, day: workoutDay(owner, row.local_date) };
  }
  db.prepare('UPDATE workout_set SET weight_kg = COALESCE(?, weight_kg), reps = COALESCE(?, reps), rpe = CASE WHEN ? THEN ? ELSE rpe END WHERE id = ?')
    .run(weight ?? null, reps ?? null, Number(rpe !== undefined), rpe ?? null, id);
  return { ok: true, day: workoutDay(owner, row.local_date) };
}

export function addSet(owner, { workoutId, name, weight, reps, rpe }) {
  const db = open();
  const w = db.prepare('SELECT id, local_date FROM workout WHERE id = ? AND owner_id = ?').get(workoutId, owner);
  if (!w) return { ok: false, error: '没有这次训练' };
  const ex = resolveExercise(owner, name);
  if (!ex) return { ok: false, error: '动作名空着' };
  const idx = db.prepare('SELECT COALESCE(MAX(set_index),0) m FROM workout_set WHERE workout_id = ? AND exercise_id = ?').get(w.id, ex.id).m;
  const bodyWeight = ex.equipment === '自重' ? (latestWeight(owner)?.weight_kg ?? null) : null;
  db.prepare('INSERT INTO workout_set (workout_id, exercise_id, set_index, weight_kg, bodyweight_kg, reps, rpe, is_warmup) VALUES (?,?,?,?,?,?,?,0)')
    .run(w.id, ex.id, idx + 1, round1(weight ?? 0), bodyWeight, Number(reps ?? 0), rpe ?? null);
  return { ok: true, day: workoutDay(owner, w.local_date) };
}

export function deleteWorkoutExercise(owner, workoutId, exerciseId) {
  const db = open();
  db.exec('BEGIN IMMEDIATE');
  try {
    const w = db.prepare('SELECT id, local_date FROM workout WHERE id = ? AND owner_id = ?').get(workoutId, owner);
    const ex = db.prepare('SELECT id FROM exercise WHERE id = ? AND owner_id = ?').get(exerciseId, owner);
    if (!w || !ex) { db.exec('ROLLBACK'); return { ok: false, error: '本次训练没有这个动作' }; }
    const sets = db.prepare('SELECT id FROM workout_set WHERE workout_id = ? AND exercise_id = ?').all(workoutId, exerciseId);
    if (!sets.length) { db.exec('ROLLBACK'); return { ok: false, error: '本次训练没有这个动作' }; }
    db.prepare('DELETE FROM pr_event WHERE owner_id = ? AND set_id IN (SELECT id FROM workout_set WHERE workout_id = ? AND exercise_id = ?)').run(owner, workoutId, exerciseId);
    db.prepare('DELETE FROM workout_set WHERE workout_id = ? AND exercise_id = ?').run(workoutId, exerciseId);
    const result = { ok: true, deletedSets: sets.length, day: workoutDay(owner, w.local_date) };
    db.exec('COMMIT');
    return result;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function deleteWorkout(owner, id) {
  const db = open();
  const w = db.prepare('SELECT id, local_date FROM workout WHERE id = ? AND owner_id = ?').get(id, owner);
  if (!w) return { ok: false, error: '没有这次训练' };
  db.prepare('DELETE FROM workout_set WHERE workout_id = ?').run(id);
  db.prepare('DELETE FROM workout WHERE id = ?').run(id);
  return { ok: true, day: workoutDay(owner, w.local_date) };
}

/** 饮水：默认累加，mode='set' 时覆盖。 */
export function addWater(owner, { date, ml, mode = 'add' }) {
  const db = open();
  const day = date ?? localDate();
  const cur = db.prepare('SELECT ml FROM water_log WHERE owner_id = ? AND local_date = ?').get(owner, day)?.ml ?? 0;
  const next = mode === 'set' ? Math.max(0, Number(ml) || 0) : Math.max(0, cur + (Number(ml) || 0));
  db.prepare(`INSERT INTO water_log (owner_id, local_date, ml, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(owner_id, local_date) DO UPDATE SET ml = excluded.ml, updated_at = excluded.updated_at`)
    .run(owner, day, Math.round(next), now());
  return { day, water: Math.round(next) };
}

export function getWater(owner, date = localDate()) {
  return open().prepare('SELECT ml FROM water_log WHERE owner_id = ? AND local_date = ?').get(owner, date)?.ml ?? 0;
}

/** 近 N 天的摄入/消耗/差值（没有记录的天 intake=0，diff=null）。 */
export function dailySeries(owner, days = 14, end = localDate()) {
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = addDays(end, -i);
    const row = rangeTotals(owner, d, d)[0];
    out.push({ date: d, logged: Boolean(row), ...expenditure(owner, d, row?.kcal ?? 0, row?.mainMeals ?? 0) });
  }
  return out;
}

/** 餐次热量分布（区间内）。 */
export function mealSplit(owner, from, to) {
  const rows = open().prepare(`SELECT meal, SUM(kcal) kcal FROM meal_entry
    WHERE owner_id = ? AND local_date BETWEEN ? AND ? AND deleted_at IS NULL GROUP BY meal`).all(owner, from, to);
  const out = { breakfast: 0, lunch: 0, dinner: 0, snack: 0 };
  let total = 0;
  for (const r of rows) { out[r.meal] = round0(r.kcal); total += r.kcal; }
  return { ...out, total: round0(total) };
}

/** 删动作：没用过的直接删；有训练记录的归档（历史保留，库里不再显示）。 */
export function deleteExercise(owner, name) {
  const db = open();
  const ex = resolveExercise(owner, name);
  if (!ex) return { ok: false, error: '没有这个动作' };
  const used = db.prepare('SELECT COUNT(*) n FROM workout_set WHERE exercise_id = ?').get(ex.id).n;
  if (used > 0) {
    db.prepare('UPDATE exercise SET archived = 1 WHERE id = ?').run(ex.id);
    return { ok: true, archived: true, name: ex.name, sets: used };
  }
  db.prepare('DELETE FROM exercise WHERE id = ?').run(ex.id);
  return { ok: true, archived: false, name: ex.name, sets: 0 };
}
