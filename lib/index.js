/** 独立版通过已认证账号调用面板。原插件工具保留默认的 master 归属。 */
import { MAX_REVIEW_LENGTH, MAX_REVIEW_REQUEST_BYTES, validReviewContent } from '../desktop/review-content.mjs';
import { HttpError, readObject, text, number, optional, validDate } from './http.js';
import { validMealEdit, validSet } from './records.js';
import { bodyAt } from './repo.js';
import { physiqueTrend, reviewDraft } from './fitness-insights.js';
import {
  daySummary, weekSummary, workoutDay, history, weekKpi, partVolume, exerciseProgress,
  weightSeries, dailySeries, mealSplit, weekRange, assessmentFacts, factsText, saveAssessment, assessmentHistory, latestAssessment,
  addMeal, fixMeal, logWorkout, setProfile, fixWorkoutSet, addSet, deleteWorkout, deleteWorkoutExercise, addWater, deleteExercise, logBody, deleteBody, bodySeries, weekMacros,
  getProfile, getTarget, setTarget, updateTarget, latestWeight, searchFoods, seedExercises, seedFoods, localDate, energy, setExerciseCategory, listExercises
} from './repo.js';
import { loadPrompt } from './prompt.js';
import { close, stats } from './db.js';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const IMG_DIR = fileURLToPath(new URL('../data/img/', import.meta.url));
const LOCAL_IMG_DIR = process.env.BODY_LIBRARY_IMAGE_DIR ? resolve(process.env.BODY_LIBRARY_IMAGE_DIR) : null;

/**
 * 文件名索引：macOS 的文件名是 NFD，中文名直接用字符串比对会失配（图就没了）。
 * 统一用 NFC 作为 key，值保留磁盘上的原始名字，取文件时再用原名字。
 */
function fileIndex(dir, localDir) {
  const map = new Map();
  for (const root of [dir, localDir].filter(Boolean)) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jpg')) continue;
        map.set(entry.name.normalize('NFC'), { name: entry.name, path: join(root, entry.name) });
      }
    } catch { /* 目录不在就跳过 */ }
  }
  return map;
}

const IMG_FILES = fileIndex(IMG_DIR, LOCAL_IMG_DIR);
const FOOD_FILES = fileIndex(join(IMG_DIR, 'food'), LOCAL_IMG_DIR && join(LOCAL_IMG_DIR, 'food'));
const imgFile = (name) => IMG_FILES.get(String(name).normalize('NFC'))?.name || null;
const exerciseImageFile = (name) => {
  const value = String(name);
  const exact = imgFile(value + '.jpg');
  if (exact) return exact;
  return /^跑步机坡走\s*[（(]/u.test(value) ? imgFile('跑步机坡走.jpg') : null;
};
const foodFile = (name) => FOOD_FILES.get(String(name).normalize('NFC'))?.name || null;
const FOOD_STEMS = new Map([...FOOD_FILES.values()].map(({ name }) => [name.slice(0, -4).normalize('NFC'), name.slice(0, -4)]));
const FOOD_REFERENCE = JSON.parse(readFileSync(new URL('../data/food-reference.json', import.meta.url), 'utf8')).foods;
const foodKey = name => String(name).normalize('NFKC').trim().toLowerCase();
const macroFields = ['kcal', 'protein', 'carbs', 'fat'];
const foodOrder = new Intl.Collator('zh-CN', { numeric: true });
function foodCatalog(owner, term, page, filter) {
  const rows = new Map();
  for (const food of searchFoods(owner, '', -1)) {
    rows.set(foodKey(food.name), { ...food, nutritionSource: '系统原有参考值' });
  }
  for (const [name, values] of Object.entries(FOOD_REFERENCE)) {
    if (!rows.has(foodKey(name))) rows.set(foodKey(name), { name, ...values });
  }
  for (const name of FOOD_STEMS.keys()) {
    const key = foodKey(name);
    if (!rows.has(key)) rows.set(key, { name });
    const file = foodFile(name + '.jpg');
    if (file) rows.get(key).image = '/ui/img/food/' + encodeURIComponent(file);
  }
  const query = foodKey(term);
  const matches = [...rows.values()].map(row => ({
    ...row, catalogKey: foodKey(row.name),
    hasNutrition: macroFields.every(field => Number.isFinite(row[field]))
  })).filter(row => [row.name, row.alias].some(value => value && foodKey(value).includes(query)));
  const counts = { all: matches.length, pending: matches.filter(row => !row.hasNutrition).length,
    noImage: matches.filter(row => !row.image).length };
  const results = matches.filter(row => filter === 'all' || (filter === 'pending' ? !row.hasNutrition : !row.image));
  results.sort((a, b) => foodOrder.compare(a.name, b.name));
  const total = results.length;
  const pages = Math.max(1, Math.ceil(total / 24));
  const current = Math.min(page, pages);
  return { foods: results.slice((current - 1) * 24, current * 24), page: current, pages, total, counts };
}
const FOOD_ALIAS = { 卤蛋: '鸡蛋', 咸蛋: '鸡蛋', 蒸蛋: '鸡蛋', 炖蛋: '鸡蛋', 茶叶蛋: '鸡蛋', 水煮蛋: '鸡蛋' };

function normalizeFood(name) {
  return String(name || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/^(瑞幸|星巴克|麦当劳|肯德基|必胜客)/, '')
    .replace(/(超大杯|大杯|中杯|小杯|无糖|不加糖|加冰|去冰)/g, '')
    .replace(/[\s·,，、]/g, '')
    .replace(/[丁片丝块份杯碗个根张]$/, '');
}

const IMG_CACHE = new Map();
function foodImage(name) {
  if (IMG_CACHE.has(name)) return IMG_CACHE.get(name);
  const raw = String(name || '');
  const norm = normalizeFood(raw);
  const nfc = (v) => String(v).normalize('NFC');
  let hit = null;
  for (const c of [raw, norm]) if (c && FOOD_STEMS.has(nfc(c))) { hit = FOOD_STEMS.get(nfc(c)); break; }
  if (!hit && /蛋白粉|蛋白棒|蛋白饮|增肌粉/.test(norm)) { IMG_CACHE.set(name, null); return null; }
  if (!hit && FOOD_ALIAS[norm]) hit = FOOD_STEMS.get(nfc(FOOD_ALIAS[norm])) ?? null;
  if (!hit) {
    let best = null, bestScore = 0;
    const a = nfc(norm);
    for (const [stKey, st] of FOOD_STEMS) {
      for (let i = 0; i < a.length; i += 1) {
        for (let len = Math.min(6, a.length - i); len >= 2; len -= 1) {
          const sub = a.slice(i, i + len);
          if (stKey.includes(sub) && (len > bestScore || (len === bestScore && best && st.length < best.length))) {
            bestScore = len; best = st;
          }
        }
      }
    }
    if (bestScore >= 2) hit = best;
  }
  const file = hit ? foodFile(hit + '.jpg') : null;
  const result = file ? `/ui/img/food/${encodeURIComponent(file)}` : null;
  IMG_CACHE.set(name, result);
  return result;
}

export const name = 'dsh-xixi-body';
export const inject = ['webServer', 'tools'];

const PREFIX = '/api/plugins/xixi-body';
const OWNER = 'master';

export function sameOrigin(req) {
  const headers = req.headers ?? {};
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (headers.origin) {
    try {
      const origin = new URL(headers.origin);
      if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== headers.host) return false;
    } catch { return false; }
  }
  return true;
}

function json(res, value, status = 200) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(JSON.stringify(value));
}

function ok(fn) { return { ok: true, ...fn }; }

export function createHandler() {
  return async (req, res, owner = OWNER, suppliedBody) => {
    if (!sameOrigin(req)) return json(res, { ok: false, error: '只接受同源请求' }, 403);
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    const q = url.searchParams;
    const date = q.get('date') || localDate();
    if (!validDate(date)) throw new HttpError(422, '无效日期');

    if (req.method !== 'GET') {
      const body = suppliedBody ?? await readObject(req, p === PREFIX + "/assessment" ? MAX_REVIEW_REQUEST_BYTES : 65536);
      const entry = p.match(new RegExp('^' + PREFIX + '/entries/(\\d+)$'));
      const set = p.match(new RegExp('^' + PREFIX + '/sets/(\\d+)$'));
      const change = req.method === 'PATCH' || req.method === 'DELETE';
      const action = req.method === 'DELETE' ? 'delete' : 'update';
      const respond = r => json(res, r, r.ok ? 200 : 404);
      if (entry && change) {
        if (!validMealEdit(body)) throw new HttpError(422, '请检查食物份量和单位');
        return respond(fixMeal(owner, { ...body, id: Number(entry[1]), action }));
      }
      if (set && change) {
        if (!validSet(body, true)) throw new HttpError(422, '请检查重量、次数和 RPE');
        return respond(fixWorkoutSet(owner, { ...body, id: Number(set[1]), action }));
      }
      if (p === PREFIX + '/sets' && req.method === 'POST') {
        if (!Number.isSafeInteger(body.workoutId) || !text(body.name) || !validSet(body)) throw new HttpError(422, '请检查训练组信息');
        return respond(addSet(owner, body));
      }
      if (p === PREFIX + '/target' && req.method === 'PUT') {
        const { kcal, protein, carbs, fat, protected: protect, workoutRefill } = body;
        const manual = protect === true || [kcal, protein, carbs, fat].some(value => value !== undefined);
        if ((protect !== undefined && typeof protect !== 'boolean') ||
            (workoutRefill !== undefined && typeof workoutRefill !== 'boolean') ||
            (protect === undefined && workoutRefill === undefined && !manual) ||
            (protect !== false && manual && (!number(kcal, 1, 30000) || ![protein, carbs, fat].every(value => number(value, 0, 5000))))) {
          throw new HttpError(422, '请填写有效的热量和营养目标');
        }
        updateTarget(owner, { manual: manual ? { kcal, protein, carbs, fat } : null, protect, workoutRefill });
        return json(res, ok({ target: getTarget(owner) }));
      }
      if (p === PREFIX + '/profile' && req.method === 'PATCH') {
        const { sex, birth_year, height_cm, goal, target_weight, weight_kg } = body;
        if ((sex != null && !['female', 'male'].includes(sex)) ||
            (goal != null && !['cut', 'maintain', 'bulk'].includes(goal)) ||
            (birth_year != null && !Number.isInteger(birth_year)) || !optional(birth_year, 1900, new Date().getFullYear()) ||
            !optional(height_cm, 50, 280) || !optional(target_weight, 20, 500) ||
            !optional(weight_kg, 20, 500)) throw new HttpError(422, '请检查个人资料');
        const fields = Object.entries({ sex, birth_year, height_cm, goal, target_weight }).filter(([, v]) => v !== undefined);
        return json(res, ok({ profile: setProfile(owner, Object.fromEntries(fields), weight_kg), target: getTarget(owner) }));
      }
      if (p === PREFIX + '/assessment/draft' && req.method === 'POST') {
        if (!['week', 'month'].includes(body.range)) throw new HttpError(422, '请选择周或月');
        return json(res, ok(await reviewDraft(owner, body.range)));
      }
      if (p === PREFIX + '/assessment' && req.method === 'POST') {
        if (!['week', 'month'].includes(body.range) || !validReviewContent(body.content)) throw new HttpError(422, `请输入 1 至 ${MAX_REVIEW_LENGTH} 字的复盘`);
        const facts = assessmentFacts(owner, body.range);
        const id = saveAssessment(owner, { kind: body.range, from: facts.from, to: facts.to, facts, content: body.content.trim(), model: ['local-ai', 'local-summary'].includes(body.source) ? body.source : null });
        return json(res, ok({ id }), 201);
      }
      if (p === PREFIX + '/body' && req.method === 'DELETE') return respond(deleteBody(owner, date));
      const exercise = p.match(new RegExp('^' + PREFIX + '/workouts/(\\d+)/exercises/(\\d+)$'));
      if (exercise && req.method === 'DELETE') {
        const ids = exercise.slice(1).map(Number);
        if (!ids.every(id => Number.isSafeInteger(id) && id > 0)) throw new HttpError(422, '无效的训练或动作编号');
        return respond(deleteWorkoutExercise(owner, ...ids));
      }
      const workout = p.match(new RegExp('^' + PREFIX + '/workouts/(\\d+)$'));
      if (workout && req.method === 'DELETE') return respond(deleteWorkout(owner, Number(workout[1])));
      throw new HttpError(405, '不支持这个操作');
    }
    try {
      if (p === PREFIX + '/health') {
        return json(res, { ok: true, ...stats(owner) });
      }
      if (p === PREFIX + '/day') {
        const d = daySummary(owner, date);
        for (const m of Object.values(d.meals)) {
          for (const it of m.items) {
            it.image = foodImage(it.food_name);
          }
        }
        return json(res, ok({ day: d, ...bodyAt(owner, date), recent: dailySeries(owner, 7, date) }));
      }
      if (p === PREFIX + '/week') return json(res, ok({ week: weekSummary(owner, date) }));
      if (p === PREFIX + '/workout') {
        const wd = workoutDay(owner, date);
        for (const w of wd.workouts) {
          for (const ex of w.exercises) {
            const file = exerciseImageFile(ex.name);
            ex.image = file ? `/ui/img/${encodeURIComponent(file)}` : null;
          }
        }
        return json(res, ok({ workout: wd }));
      }
      if (p === PREFIX + '/history' && q.has('month') && !validDate(q.get('month') + '-01')) throw new HttpError(422, '无效月份');
      if (p === PREFIX + '/history') return json(res, ok({ month: q.get('month') || localDate().slice(0, 7), days: history(owner, q.get('month') || localDate().slice(0, 7)) }));
      if (p === PREFIX + '/weight') return json(res, ok({ weight: weightSeries(owner, Math.min(3650, Math.max(1, parseInt(q.get('days'), 10) || 30))) }));
      if (p === PREFIX + '/exercises') {
        const rows = listExercises(owner, q.get('q') ?? '').map((e) => {
          const file = exerciseImageFile(e.name);
          const image = file ? `/ui/img/${encodeURIComponent(file)}` : null;
          return { ...e, image };
        });
        return json(res, ok({ exercises: rows }));
      }
      if (p.startsWith(PREFIX + '/ui/img/')) {
        const raw = decodeURIComponent(p.slice((PREFIX + '/ui/img/').length));
        const segs = raw.split('/');
        const okName = /^[^/\\]+\.jpg$/i.test(segs[segs.length - 1]);
        const okPath = segs.length === 1 || (segs.length === 2 && segs[0] === 'food');
        if (!okName || !okPath || raw.includes('..')) return json(res, { ok: false, error: '没有这张图' }, 404);
        const files = segs.length === 2 ? FOOD_FILES : IMG_FILES;
        const file = files.get(segs.at(-1).normalize('NFC'))?.path;
        if (!file || !existsSync(file)) return json(res, { ok: false, error: '没有这张图' }, 404);
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
        return res.end(readFileSync(file));
      }
      if (p === PREFIX + '/foods') return json(res, ok({ foods: searchFoods(owner, q.get('q') ?? '', 50).map(f => ({ ...f, image: foodImage(f.name) })) }));
      if (p === PREFIX + '/food-library') {
        const term = (q.get('q') ?? '').trim();
        const page = q.get('page') ?? '1';
        const filter = q.get('filter') ?? 'all';
        if (term.length > 120 || !/^[1-9]\d{0,5}$/.test(page) || !['all', 'pending', 'noImage'].includes(filter)) {
          throw new HttpError(422, '请检查搜索词、筛选条件或页码');
        }
        return json(res, ok(foodCatalog(owner, term, Number(page), filter)));
      }
      if (p === PREFIX + '/profile') return json(res, ok({ profile: getProfile(owner), weight_kg: latestWeight(owner)?.weight_kg ?? null, target: getTarget(owner), energy: energy(owner) }));
      if (p === PREFIX + '/stats') {
        const weeks = Math.min(52, Math.max(2, parseInt(q.get('weeks'), 10) || 8));
        return json(res, ok({
          kpi: weekKpi(owner, date),
          parts: partVolume(owner, date, weeks),
          progress: exerciseProgress(owner, weeks),
          weight: weightSeries(owner, 30),
          energy: energy(owner),
          profile: getProfile(owner),
          target: getTarget(owner),
          days: dailySeries(owner, 14),
          macros: weekMacros(owner),
          body: bodySeries(owner, 30),
          physique: physiqueTrend(owner),
          meals: mealSplit(owner, weekRange(localDate()).from, localDate())
        }));
      }
      if (p === PREFIX + '/assessment') {
        const range = q.get('range') === 'month' ? 'month' : 'week';
        const facts = assessmentFacts(owner, range);
        return json(res, ok({ facts, text: factsText(facts), saved: latestAssessment(owner), history: assessmentHistory(owner) }));
      }
      return json(res, { ok: false, error: '未知接口' }, 404);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return json(res, { ok: false, error: '读取记录失败，请稍后重试' }, 500);
    }
  };
}

// ── 工具 ────────────────────────────────────────────────
const textOut = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] };

function tool(exec) {
  return {
    output: textOut,
    async execute(args = {}, toolCtx = {}) {
      try { return await exec(args, toolCtx); } catch (error) { return `没记上：${String(error?.message ?? error).slice(0, 120)}`; }
    }
  };
}

const MEAL_LABEL = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' };

function mealSummaryText(day) {
  const lines = [];
  for (const [key, label] of Object.entries(MEAL_LABEL)) {
    const m = day.meals[key];
    if (!m?.items.length) continue;
    lines.push(`${label}：${m.items.map((i) => `#${i.id} ${i.food_name} ${i.grams}g`).join('、')}（${m.kcal} kcal）`);
  }
  lines.push(`今日合计 ${day.totals.kcal} kcal（碳 ${day.totals.carbs} / 蛋 ${day.totals.protein} / 脂 ${day.totals.fat}），目标 ${day.target.kcal}，${day.remaining >= 0 ? `还剩 ${day.remaining}` : `超了 ${Math.abs(day.remaining)}`}。`);
  lines.push(`钠 ${day.totals.sodium_mg} mg · 糖 ${day.totals.sugar_g} g · 饮水 ${day.water ?? 0} ml。`);
  return lines.join('\n');
}

export const tools = {
  diet_log: {
    description: '把用户说的饮食记到饮食记录里（和长期记忆分开）。用户说吃了/喝了什么就用这个，不要用 remember 代替。没说克数按常见份量估，并在 note 写「估」。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD，缺省今天（UTC+8）' },
        meal: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack'], description: '缺省按当前时间推断' },
        items: {
          type: 'array', minItems: 1, maxItems: 20,
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              name: { type: 'string' }, amount: { type: 'number' },
              unit: { type: 'string', enum: ['g', 'ml', 'serving'] },
              grams: { type: 'number' },
              carbs: { type: 'number' }, protein: { type: 'number' }, fat: { type: 'number' }, kcal: { type: 'number' },
              sodium_mg: { type: 'number', description: '估的钠，单位 mg；没有就省略' },
              sugar_g: { type: 'number', description: '估的糖，单位 g；没有就省略' }
            },
            required: ['name']
          }
        },
        note: { type: 'string' }
      },
      required: ['items']
    },
    ...tool(async (args, ctx) => {
      const bogus = (args.items ?? []).filter((i) => /合计|总计|小计|汇总/.test(String(i.name ?? '')));
      if (bogus.length) {
        return `「${bogus.map((i) => i.name).join('、')}」不是食物，别记成条目。钠/糖填在每条食物的 sodium_mg / sugar_g 里；喝水用 water_log。`;
      }
      const meal = args.meal ?? (new Date().getHours() < 10 ? 'breakfast' : new Date().getHours() < 15 ? 'lunch' : new Date().getHours() < 20 ? 'dinner' : 'snack');
      const { day, unknown } = addMeal(OWNER, { date: args.date, meal, items: args.items, note: args.note ?? '', source: 'xixi', sessionId: ctx?.sessionId ?? null });
      const warn = unknown.length ? `\n（「${unknown.join('、')}」不在食物库，营养按 0 记了；要准的话告诉我每 100g 的碳蛋脂热量。）` : '';
      return mealSummaryText(day) + warn;
    })
  },

  body_fix: {
    description: '改或删某一天的身体记录（体重/体脂/腰围）。用户说「昨天体脂记错了」「把 11 号的体重删掉」时用这个。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        date: { type: 'string' },
        action: { type: 'string', enum: ['update', 'delete'] },
        weight: { type: 'number' }, body_fat: { type: 'number' }, waist: { type: 'number' }, note: { type: 'string' }
      },
      required: ['date', 'action']
    },
    ...tool(async (args) => {
      if (args.action === 'delete') {
        const r = deleteBody(OWNER, args.date);
        return r.ok ? `删掉了 ${args.date} 的身体记录。` : r.error;
      }
      const r = logBody(OWNER, args.date, { weight: args.weight, body_fat: args.body_fat, waist: args.waist, note: args.note });
      return `改好了，${args.date}：${[r.weight ? `${r.weight} kg` : null, r.fat ? `体脂 ${r.fat}%` : null, r.waist ? `腰围 ${r.waist} cm` : null].filter(Boolean).join('、') || '空记录'}。`;
    })
  },

  target_set: {
    description: '设置每日营养目标（热量/碳水/蛋白/脂肪）。只有用户确认后才调；先按体重和意图算好四个数一起报，再等她点头。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        kcal: { type: 'number' }, carbs: { type: 'number' }, protein: { type: 'number' }, fat: { type: 'number' }
      },
      required: ['kcal', 'carbs', 'protein', 'fat']
    },
    ...tool(async (args) => {
      const t = { kcal: Math.round(args.kcal), carbs: Math.round(args.carbs), protein: Math.round(args.protein), fat: Math.round(args.fat) };
      setTarget(OWNER, t);
      return `目标改成：${t.kcal} kcal，碳水 ${t.carbs}g / 蛋白 ${t.protein}g / 脂肪 ${t.fat}g。`;
    })
  },

  water_log: {
    description: '记饮水量。用户说「喝了 500 毫升水」「今天喝了两瓶水」时用这个；默认累加，说「今天一共 1800」时 mode 用 set。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        date: { type: 'string' },
        ml: { type: 'number', description: '毫升；一瓶矿泉水约 550，一杯约 250' },
        mode: { type: 'string', enum: ['add', 'set'] }
      },
      required: ['ml']
    },
    ...tool(async (args) => {
      const r = addWater(OWNER, { date: args.date, ml: args.ml, mode: args.mode ?? 'add' });
      return `记上了，${r.day} 饮水 ${r.water} ml。`;
    })
  },

  diet_query: {
    description: '查饮食记录：某天吃了什么、今天还剩多少热量。回答前必须先查，不能凭印象。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { date: { type: 'string', description: 'YYYY-MM-DD，缺省今天' } }
    },
    ...tool(async (args) => mealSummaryText(daySummary(OWNER, args.date ?? localDate())))
  },

  diet_fix: {
    description: '改或删一条饮食记录。先用 diet_query 拿到 id，再调用；改份量会重算营养。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'number' }, action: { type: 'string', enum: ['update', 'delete'] },
        amount: { type: 'number' }, unit: { type: 'string', enum: ['g', 'ml', 'serving'] },
        meal: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack'] }, note: { type: 'string' },
        name: { type: 'string', description: '食物名记错了就改这个' },
        carbs: { type: 'number' }, protein: { type: 'number' }, fat: { type: 'number' },
        kcal: { type: 'number', description: '她估的热量不对，直接给正确的' },
        sodium_mg: { type: 'number' }, sugar_g: { type: 'number' }
      },
      required: ['id', 'action']
    },
    ...tool(async (args) => {
      const r = fixMeal(OWNER, args);
      if (!r.ok) return r.error;
      return `${args.action === 'delete' ? '删掉了' : '改好了'}，${mealSummaryText(r.day)}`;
    })
  },

  workout_log: {
    description: '记一次训练：动作 + 每组重量/次数/RPE。同一动作分几次说就追加组，不要新建训练。动作名用常见叫法即可。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        date: { type: 'string' }, title: { type: 'string', description: '胸 / 背 / 肩 / 腿 / 手臂，或她自己的叫法' },
        exercises: {
          type: 'array', minItems: 1, maxItems: 20,
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              name: { type: 'string' },
              muscle: { type: 'string', enum: ['胸', '背', '腿', '肩', '臂', '核心', '有氧', '全身'], description: '这个动作练哪；新动作或库里没有时按常识填' },
              equipment: { type: 'string', description: '杠铃/哑铃/器械/绳索/自重' },
              sets: {
                type: 'array', minItems: 1, maxItems: 30,
                items: {
                  type: 'object', additionalProperties: false,
                  properties: { weight: { type: 'number' }, reps: { type: 'integer' }, rpe: { type: 'number' }, warmup: { type: 'boolean' } },
                  required: ['weight', 'reps']
                }
              }
            },
            required: ['name', 'sets']
          }
        },
        note: { type: 'string' }
      },
      required: ['exercises']
    },
    ...tool(async (args) => {
      const { day } = logWorkout(OWNER, { date: args.date, title: args.title ?? '', note: args.note ?? '', exercises: args.exercises });
      const lines = day.workouts.map((w) => `${w.title || '训练'}：${w.exercises.map((e) => `${e.name} ${e.sets.length} 组`).join('、')}，容量 ${day.volume} t`);
      return lines.join('\n') || '记上了。';
    })
  },

  workout_query: {
    description: '查某一天练了什么、每个动作的组数和 e1RM；也可以问某个动作最近的变化。',
    parameters: { type: 'object', additionalProperties: false, properties: { date: { type: 'string' } } },
    ...tool(async (args) => {
      const day = workoutDay(OWNER, args.date ?? localDate());
      if (!day.workouts.length) return '这天没有训练记录。';
      const lines = day.workouts.map((w) => `${w.title || '训练'}：${w.exercises.map((e) => `${e.name} ${e.sets.length} 组（e1RM ${e.e1rm}）：${e.sets.map((st) => `#${st.id} ${st.weight_kg}kg×${st.reps}`).join('、')}`).join('；')}`);
      lines.push(`总容量 ${day.volume} t，共 ${day.sets} 组。`);
      return lines.join('\n');
    })
  },

  body_log: {
    description: '记身体数据：体重，或基础信息（身高、出生年、性别、活动量、目标）。体重一天一条，覆盖不新增；不要每天追问。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        date: { type: 'string' }, weight: { type: 'number' },
        body_fat: { type: 'number', description: '体脂率，百分数，比如 18 表示 18%' },
        waist: { type: 'number', description: '腰围 cm' },
        note: { type: 'string' },
        height_cm: { type: 'number' }, birth_year: { type: 'integer' },
        sex: { type: 'string', enum: ['male', 'female'] },
        activity: { type: 'string', enum: ['sedentary', 'light', 'moderate', 'high'] },
        goal: { type: 'string', enum: ['cut', 'maintain', 'bulk'] },
        target_weight: { type: 'number' }
      }
    },
    ...tool(async (args) => {
      const day = args.date ?? localDate();
      const previousTarget = getTarget(OWNER);
      const metrics = {};
      if (args.weight != null) metrics.weight = args.weight;
      if (args.body_fat != null) metrics.body_fat = args.body_fat;
      if (args.waist != null) metrics.waist = args.waist;
      if (args.note != null) metrics.note = args.note;
      if (Object.keys(metrics).length) logBody(OWNER, day, metrics);
      const profileKeys = ['height_cm', 'birth_year', 'sex', 'activity', 'goal', 'target_weight'];
      if (profileKeys.some((k) => args[k] != null)) {
        setProfile(OWNER, Object.fromEntries(profileKeys.filter((k) => args[k] != null).map((k) => [k, args[k]])));
      }
      const e = energy(OWNER);
      if (args.weight == null) return '身体信息更新了。';
      const target = getTarget(OWNER);
      const changed = ['kcal', 'carbs', 'protein', 'fat'].some(key => previousTarget[key] !== target[key]);
      const extra = changed ? ` 目标已按新体重自动调到 ${target.kcal} kcal（碳 ${target.carbs} / 蛋 ${target.protein} / 脂 ${target.fat}）。` : '';
      const detail = [args.weight != null ? `${args.weight} kg` : null, args.body_fat != null ? `体脂 ${args.body_fat}%` : null, args.waist != null ? `腰围 ${args.waist} cm` : null].filter(Boolean).join('、');
      return `记上了，${day} ${detail}。${e ? `按现在的资料，BMR ${e.bmr}、TDEE ${e.tdee}（估算）。` : ''}${extra}`;
    })
  },

  workout_fix: {
    description: '改或删一组训练记录。先用 workout_query 拿到 #id，再调用；改重量/次数会重算 e1RM 和容量。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'number', description: '组的 id，来自 workout_query 的 #编号' },
        workoutId: { type: 'number', description: '整次训练的 id，删整次时用' },
        action: { type: 'string', enum: ['update', 'delete', 'delete_workout'] },
        weight: { type: 'number' }, reps: { type: 'integer' }, rpe: { type: 'number' }
      },
      required: ['action']
    },
    ...tool(async (args) => {
      if (args.action === 'delete_workout') {
        if (!args.workoutId) return '要删整次训练的话，把 workoutId 给我（workout_query 里有）。';
        const r = deleteWorkout(OWNER, args.workoutId);
        return r.ok ? `删掉整次训练了，这天剩 ${r.day.sets} 组。` : r.error;
      }
      if (!args.id) return '要改哪一组？先 workout_query 拿 #编号。';
      const r = fixWorkoutSet(OWNER, args);
      if (!r.ok) return r.error;
      if (args.action === 'delete') return `删掉那组了，这天剩 ${r.day.sets} 组。`;
      return `改好了：${r.day.sets} 组，容量 ${r.day.volume} t。`;
    })
  },

  exercise_fix: {
    description: '给动作归类、新增或删除动作：用户说「器械单边划船算背」「这个新动作是练肩的」「把这个动作删掉」时用这个。新动作自动建库；已用过的动作不会真删，只归档，历史记录保留。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string', description: '动作名，例如 器械单边划船' },
        action: { type: 'string', enum: ['update', 'delete'], description: '缺省 update；delete 删除/归档这个动作' },
        muscle: { type: 'string', enum: ['胸', '背', '腿', '肩', '臂', '核心', '有氧', '全身'] },
        equipment: { type: 'string' },
        alias: { type: 'string', description: '顺手加个别名，比如「单边划船机」' },
        met: { type: 'number', description: '代谢当量，3–12；力量动作 3.5–6，有氧 6–11' }
      },
      required: ['name']
    },
    ...tool(async (args) => {
      if (args.action === 'delete') {
        const d = deleteExercise(OWNER, args.name);
        if (!d.ok) return d.error;
        return d.archived
          ? `动作「${d.name}」还有 ${d.sets} 组历史记录，已归档：动作库不再显示，训练历史保留。`
          : `动作「${d.name}」没有用过，已经从动作库删除。`;
      }
      const r = setExerciseCategory(OWNER, args);
      if (!r.ok) return r.error;
      return `记下了：${r.exercise.name} → ${r.exercise.muscle || '还没归类'}${r.exercise.equipment ? ` · ${r.exercise.equipment}` : ''}${r.exercise.met ? ` · MET ${r.exercise.met}` : ''}。历史记录会跟着重新归类。`;
    })
  },

  assessment: {
    description: '生成这周/这个月的评估数据：热量差、部位组数、动作 e1RM、体重变化。不带 summary 时只返回数字；写完结论文后再调一次并带上 summary，把这次评估存进历史。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        range: { type: 'string', enum: ['week', 'month'] },
        summary: { type: 'string', description: '写给她看的那段结论；带上就会存快照' }
      }
    },
    ...tool(async (args) => {
      const range = args.range ?? 'week';
      const facts = assessmentFacts(OWNER, range);
      const head = `${factsText(facts)}\n\n数据够不够：${facts.days >= 5 ? '够写结论' : '少于 5 天，建议先别下结论'}`;
      if (!args.summary) return head;
      const id = saveAssessment(OWNER, { kind: range, from: facts.from, to: facts.to, facts, content: args.summary });
      return `${head}\n\n（这次评估已存为 #${id}，页面上能看到。）`;
    })
  }
};

export function apply(ctx) {
  seedExercises();
  seedFoods();
  const handler = createHandler();
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler }), 'xixi-body: api');

  for (const [toolName, spec] of Object.entries(tools)) {
    ctx.effect(() => ctx.tools.register({ name: toolName, ...spec }), `xixi-body: tool ${toolName}`);
  }

  // 提示词：文件在 ~/.dsh/xixi-body/prompt.md（首次从插件目录复制），宿主没有该服务就只靠工具描述
  try {
    const sp = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : null;
    if (sp?.section) {
      ctx.effect(() => sp.section({
        name: 'xixi-body', order: 89500, interpolate: false, text: () => loadPrompt()
      }), 'xixi-body: prompt');
    }
  } catch { /* 可选服务，拿不到就跳过 */ }

  ctx.effect(() => () => close(), 'xixi-body: close db');
}
