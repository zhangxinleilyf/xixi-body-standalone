import { open } from './db.js';
import { addDays, assessmentFacts, bodySeries, localDate } from './repo.js';

const round = value => Number(value.toFixed(2));
const average = rows => rows.length ? round(rows.reduce((sum, row) => sum + row.kg, 0) / rows.length) : null;
const setInfo = row => ({ date: row.date, weight: round(row.weight), reps: row.reps, bodyweight: row.bodyweight != null });

function liftComparisons(owner, from, to, currentFrom = from) {
  const sets = open().prepare(`SELECT e.id exercise, e.name, w.local_date date,
    s.weight_kg+COALESCE(s.bodyweight_kg,0) weight, s.bodyweight_kg bodyweight, s.reps
    FROM workout_set s JOIN workout w ON w.id=s.workout_id JOIN exercise e ON e.id=s.exercise_id
    WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ? AND s.is_warmup=0 AND s.reps>0
      AND COALESCE(e.muscle,'')!='有氧' AND s.weight_kg+COALESCE(s.bodyweight_kg,0)>0
    ORDER BY w.local_date DESC, weight DESC, s.reps DESC, s.id DESC`).all(owner, from, to);
  const groups = new Map();
  for (const row of sets) {
    if (!groups.has(row.exercise)) groups.set(row.exercise, []);
    groups.get(row.exercise).push(row);
  }
  return [...groups.values()].map(rows => {
    const current = rows[0];
    if (current.date < currentFrom) return null;
    const previous = rows.find(row => row.date < current.date && row.reps === current.reps &&
      (row.bodyweight == null) === (current.bodyweight == null));
    return { name: current.name, current: setInfo(current), previous: previous ? setInfo(previous) : null };
  }).filter(Boolean).sort((a, b) => Number(!a.previous) - Number(!b.previous)
    || b.current.date.localeCompare(a.current.date)).slice(0, 6);
}

export function physiqueTrend(owner, end = localDate()) {
  const raw = bodySeries(owner, 30);
  const weights = raw.filter(point => point.kg != null && point.date <= end);
  const waist = raw.filter(point => point.waist != null && point.date <= end).slice(-2);
  const recent = weights.filter(point => point.date >= addDays(end, -6));
  const previous = weights.filter(point => point.date >= addDays(end, -13) && point.date < addDays(end, -6));
  const sufficient = recent.length >= 3;
  return {
    weight: { average: sufficient ? average(recent) : null, count: recent.length, previousCount: previous.length,
      delta: sufficient && previous.length >= 3 ? round(average(recent) - average(previous)) : null },
    waist: { current: waist.at(-1) ?? null, previous: waist.length > 1 ? waist[0] : null,
      delta: waist.length > 1 ? round(waist[1].waist - waist[0].waist) : null },
    lifts: liftComparisons(owner, addDays(end, -29), end)
  };
}

function reviewData(owner, facts) {
  const { from, to } = facts;
  const db = open();
  const complete = db.prepare(`SELECT COUNT(*) days, AVG(kcal) kcal, AVG(protein) protein FROM (
    SELECT SUM(kcal) kcal, SUM(protein) protein FROM meal_entry
    WHERE owner_id=? AND local_date>=? AND local_date<? AND deleted_at IS NULL GROUP BY local_date
    HAVING COUNT(DISTINCT CASE WHEN meal IN ('breakfast','lunch','dinner') THEN meal END)>=2
  )`).get(owner, from, to);
  const sessions = db.prepare('SELECT COUNT(*) n FROM workout WHERE owner_id=? AND local_date BETWEEN ? AND ?').get(owner, from, to).n;
  const cardio = db.prepare(`SELECT COUNT(DISTINCT w.id) n FROM workout w JOIN workout_set s ON s.workout_id=w.id
    JOIN exercise e ON e.id=s.exercise_id WHERE w.owner_id=? AND w.local_date BETWEEN ? AND ?
    AND e.muscle='有氧' AND s.is_warmup=0`).get(owner, from, to).n;
  return { complete, sessions, cardio, physique: physiqueTrend(owner, to),
    matchedLifts: liftComparisons(owner, addDays(from, -28), to, from).filter(lift => lift.previous) };
}

const nextSteps = {
  logging: '最值得做的是先把饮食记全：当天记完再比较日均摄入，不根据少记的一餐调整热量目标。',
  measurement: '最值得做的是固定条件记录晨重和腰围：晨起同一时段称重，腰围用同一个位置和松紧度。',
  training: '最值得做的是挑一个关键力量动作，用相同次数、相近动作标准记录工作组，看看表现是否保持。',
  consistency: '最值得做的是先维持能恢复的训练强度，用腰围、晨重均值和同次数的力量记录一起复核，不被单日体重牵着走。'
};
const model = () => process.env.BODY_REVIEW_MODEL?.trim() || '';
const pending = new Set();

async function modelChoice(keys, signals) {
  const modelName = model();
  if (!modelName) return null;
  const response = await fetch('http://model-runner.docker.internal/engines/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(30000), body: JSON.stringify({
      model: modelName, max_tokens: 32, temperature: 0,
      messages: [
        { role: 'system', content: '你是复盘教练。根据输入判断下一阶段的首要行动，只返回一个允许的英文键，不要解释。logging=改善饮食记录；measurement=补足体重腰围；training=建立可比的力量记录；consistency=维持节奏。' },
        { role: 'user', content: '允许的键：' + keys.join(',') + '。数据：' + JSON.stringify(signals) }
      ]
    })
  });
  if (!response.ok) return null;
  const output = (await response.json())?.choices?.[0]?.message?.content;
  const choice = typeof output === 'string' ? output.trim().toLowerCase().match(/^["`]?([a-z]+)["`。.]?$/)?.[1] : null;
  return keys.includes(choice) ? choice : null;
}

const deltaText = (value, unit) => value === 0 ? '持平' : (value > 0 ? '上升 ' : '下降 ') + Math.abs(value) + ' ' + unit;

export async function reviewDraft(owner, range) {
  const f = assessmentFacts(owner, range);
  const d = reviewData(owner, f);
  const excluded = f.days - d.complete.days;
  const lines = [
    f.from + ' 至 ' + f.to + ' · ' + (range === 'week' ? '周复盘' : '月复盘'),
    d.complete.days ? '饮食：按 ' + d.complete.days + ' 个可比较日（已结束、至少两顿正餐），日均 ' +
      Math.round(d.complete.kcal) + ' kcal，蛋白质 ' + Math.round(d.complete.protein) + ' g。' :
      '饮食：没有满足条件的已结束记录日，暂不判断日均摄入。',
    (excluded > 0 ? excluded + ' 个未结束或记录偏少的日期未纳入摄入平均。' : '') +
      (f.balanceDays ? '热量差仅按 ' + f.balanceDays + ' 天估算，平均 ' + f.balance + ' kcal/天，不等于实际脂肪变化。' :
        '没有可估算全天热量差的日期。'),
    '训练：记录了 ' + d.sessions + ' 次训练，其中 ' + d.cardio + ' 次含已标记的有氧。'
  ];
  const { weight, waist } = d.physique;
  lines.push('体型：' + (weight.delta == null ? '两个 7 日窗口的体重样本不足，暂不判断趋势。' :
    '近 7 日体重均值 ' + weight.average + ' kg，较前 7 日' + deltaText(weight.delta, 'kg') + '。') +
    (waist.delta == null ? '腰围暂无两次可比记录。' : '最近两次腰围' + deltaText(waist.delta, 'cm') + '，请确认测量位置一致。'));
  lines.push(d.matchedLifts.length ? '同次数动作对照：' + d.matchedLifts.slice(0, 3).map(l =>
    l.name + '（' + l.current.reps + ' 次）：' + l.previous.weight + ' → ' + l.current.weight + ' kg').join('；') + '。' :
    '力量：本期没有同动作、同次数且可对照的记录，暂不判断力量涨跌。');
  const keys = [];
  if (d.complete.days < 3 || excluded > d.complete.days) keys.push('logging');
  if (weight.delta == null || waist.delta == null) keys.push('measurement');
  if (!d.matchedLifts.length) keys.push('training');
  keys.push('consistency');
  let choice = null;
  if (model() && !pending.has(owner)) {
    pending.add(owner);
    try {
      choice = await modelChoice(keys, { comparableFoodDays: d.complete.days, excludedDays: excluded, workouts: d.sessions,
        aerobicSessions: d.cardio, hasWeightComparison: weight.delta != null, hasWaistComparison: waist.delta != null,
        hasComparableLifts: d.matchedLifts.length > 0 });
    } catch { /* 本地模型不可用时仍可生成可用草稿。 */ }
    finally { pending.delete(owner); }
  }
  lines.push('下一步：' + nextSteps[choice ?? keys[0]]);
  return { content: lines.join('\n\n'), generator: choice ? 'local-ai' : 'local-summary' };
}
