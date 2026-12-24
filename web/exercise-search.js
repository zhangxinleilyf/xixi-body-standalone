// Shared search for the full exercise library; never use fuzzy matches to write records.
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const compact = value => normalize(value).replace(/\s+/g, '');
const aliases = value => normalize(value).split(/[,，、;；|／/]+/).filter(Boolean);
function subsequence(text, query) {
  if (query.length < 3 || !/^[\p{Script=Han}a-z0-9]+$/u.test(query) || !/\p{Script=Han}/u.test(query)) return false;
  let i = 0;
  for (const char of text) if (char === query[i] && ++i === query.length) return true;
  return false;
}

export function exerciseMatchScore(exercise, query, muscleLabels = {}) {
  const term = normalize(query);
  if (!term) return 0;
  const joined = compact(term);
  const name = compact(exercise.name);
  const aliasList = aliases(exercise.alias).map(compact);
  const muscleIds = [...(exercise.primary_muscles || []), ...(exercise.secondary_muscles || [])];
  const fields = [exercise.name, exercise.alias, exercise.muscle, exercise.equipment,
    ...muscleIds.flatMap(id => [id, muscleLabels[id]])].map(compact);
  // Prefer the exact exercise name, then clearer name / alias matches.
  if (name === joined) return 0;
  if (aliasList.includes(joined)) return 1;
  if (name.startsWith(joined)) return 2;
  if (name.includes(joined)) return 3;
  if (aliasList.some(alias => alias.startsWith(joined))) return 4;
  if (aliasList.some(alias => alias.includes(joined))) return 5;
  const tokens = term.split(/\s+/).map(compact).filter(Boolean);
  if (tokens.every(token => fields.some(field => field.includes(token)))) return 6;
  // Chinese abbreviated phrases can omit intervening descriptive words, e.g.
  // "龙门架侧平举" also finds "龙门架绳索Y字侧平举".
  if ([name, ...aliasList].some(field => subsequence(field, joined))) return 7;
  return null;
}

export function exerciseCompleteness(exercise) {
  const hasImage = Boolean(exercise.image);
  const defined = exercise.muscle_status !== 'unmapped' &&
    [...(exercise.primary_muscles || []), ...(exercise.secondary_muscles || [])].length > 0;
  return Number(hasImage) + Number(defined);
}

export function searchExercises(exercises = [], query = '', muscleLabels = {}) {
  const hasQuery = Boolean(normalize(query));
  return exercises.map((exercise,index) => {
    const score = exerciseMatchScore(exercise, query, muscleLabels);
    return { exercise, index, score, exact: Number(hasQuery && score === 0), completeness: exerciseCompleteness(exercise) };
  }).filter(item => item.score !== null)
    .sort((a,b) => b.exact-a.exact || b.completeness-a.completeness || a.score-b.score || a.index-b.index)
    .map(item => item.exercise);
}

export const EXERCISE_LOOKUP_PAGE = 30;
