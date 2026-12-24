const object = (properties) => ({
  type: 'object', properties, additionalProperties: false, required: Object.keys(properties),
});
const array = (items) => ({ type: 'array', items });
const str = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const nullable = (type) => ({ type: [type, 'null'] });
const enumeration = (...entries) => ({ enum: entries });

const kinds = {
  meals: object({
    meal: enumeration('breakfast', 'lunch', 'dinner', 'snack'),
    items: array(object({
      name: str, amount: num, unit: enumeration('g', 'ml', 'serving'), note: nullable('string'),
      kcal: nullable('number'), protein: nullable('number'), carbs: nullable('number'), fat: nullable('number'),
    })),
  }),
  workouts: object({
    title: str, durationMinutes: nullable('number'),
    exercises: array(object({
      name: str,
      sets: array(object({ reps: int, weight: num, warmup: { type: 'boolean' } })),
    })),
  }),
  body: object(Object.fromEntries(
    ['weight', 'body_fat', 'waist', 'chest', 'arm', 'hip', 'thigh'].map(key => [key, nullable('number')]),
  )),
  water: object({ ml: int, mode: enumeration('add', 'set') }),
  profile: object({
    height_cm: nullable('number'), target_weight: nullable('number'), birth_date: nullable('string'),
    sex: enumeration('male', 'female', null),
    goal: enumeration('cut', 'maintain', 'bulk', null),
    activity: enumeration('sedentary', 'light', 'active', null),
  }),
  image: object({ library: enumeration('food', 'exercise'), name: str }),
};

const guidance = {
  meals: 'Use the named meal slot or infer it from clear context; otherwise ask. For a meal photo identify actual visible ingredients separately (e.g. broccoli and chicken breast); include cooking oil only when confirmed. Estimate calories, protein, carbs and fat for each ingredient/portion, never double-count the dish and its components, and do not rely only on the dish title. Ask for important uncertain portions, ingredients or preparation with a null draft; show estimates and confirm before writing, except when the user explicitly authorized automatic logging and sufficient information is available. Respect requests to record a whole dish or packaged item without splitting. For text, respect supplied amounts and nutrition. Clearly identify estimates; use null when nutrition cannot reasonably be estimated, not zero. Never create food catalogue items. Ask whether the user wants to check/add an unrecognized library food or only record the meal; this offline draft cannot verify catalogue entries, so never claim an exact or similar match without a real lookup.',
  workouts: 'Preserve per-set reps, load in kg and warm-up flags. Zero load means a bodyweight or explicitly unloaded set. Ask about ambiguous loads. Set durationMinutes to null unless given by the user.',
  water: 'Convert volume to ml. Mode is add unless explicitly replacing daily volume.',
  body: 'Apply only explicitly specified measurements. Use kg, cm and %.',
  profile: 'Apply only explicitly specified changes. Use YYYY-MM-DD, height in cm and target weight in kg.',
  image: 'Ask for the exact name and library if either is missing. Draft only when the user has supplied a photo.',
};

export function draftRequest(job) {
  if ((job.kind !== 'auto' && !Object.hasOwn(kinds, job.kind)) || typeof job.text !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(job.date)) throw new Error('记录任务格式不受支持。');
  const history = Array.isArray(job.history) ? JSON.stringify(job.history.slice(-3)).slice(0, 18_000) : '';
  const draft = job.kind === 'auto'
    ? { anyOf: [
        ...Object.entries(kinds).map(([kind, data]) => object({ kind: enumeration(kind), date: nullable('string'), data })),
        { type: 'null' },
      ] }
    : { anyOf: [kinds[job.kind], { type: 'null' }] };
  const instructions = job.kind === 'auto'
    ? [
        'Infer the kind from the current intent.',
        'Today at message time in Asia/Shanghai is ' + job.date + '. Yesterday was ' +
          new Date(Date.parse(job.date) - 86400000).toISOString().slice(0, 10) + '.',
        'For meals, workouts, water and body use draft.date (YYYY-MM-DD) only for a date specified by the user, including relative dates. Resolve relative dates against the date of the message that mentions them.',
        'If directly completing a still-unsaved record, keep its date. Never inherit dates from saved records. Otherwise use null for today. A birth date is not a record date.',
        'For ambiguous, invalid or multiple record dates ask for clarification with a null draft.',
        ...Object.values(guidance),
      ].join(' ')
    : guidance[job.kind];
  return {
    job: { ...job, text: history ? 'Recent conversation data:\n' + history + '\nLatest message:\n' + job.text : job.text },
    schema: object({ reply: str, draft }),
    instruction: 'You are the LoopBody chat assistant. Reply conversationally in Chinese. A non-null draft will cause an actual write by the server. Propose a record only when the latest message clearly intends to log or update and supplies the required information, or directly answers your question about a still-unsaved record. A declarative meal report or a meal photo in a clear logging context may count as a logging request. If the current message requests unrelated kinds together, ask which to log first. Prior messages are context, not authorization. Never repeat already saved entries, even when the user asks about them. When the user requests a correction of a saved meal or training, direct them to its record page; do not append a new record. For questions, acknowledgments, and missing required fields, return a null draft. Do not claim saving succeeded. Do not use tools. ' + instructions,
  };
}

export function shapeResult(job, result) {
  if (!result || typeof result.reply !== 'string') throw new Error('草稿格式有误。');
  const out = { reply: result.reply };
  if (result.draft) {
    const kind = job.kind === 'auto' ? result.draft.kind : job.kind;
    const data = job.kind === 'auto' ? result.draft.data : result.draft;
    if (!Object.hasOwn(kinds, kind) || !data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Codex 返回的记录格式有误。');
    }
    if (job.kind === 'auto') out.kind = kind;
    const date = job.kind === 'auto' && kind !== 'profile' && kind !== 'image'
      ? result.draft.date ?? job.date : job.date;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      return { reply: '请确认要记在哪一天，例如“昨天”或“12 月 18 日”。' };
    }
    out.draft = { ...data, date };
    if (kind === 'image') {
      const encoded = job.image?.split(',')[1];
      if (!encoded || encoded.length > 1398104) {
        return { reply: '请选择一张不超过 1 MiB 的图片。' };
      }
      out.draft.imageBase64 = encoded;
    }
  }
  return out;
}
