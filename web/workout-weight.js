export const KG_PER_LB = 0.45359237;
export const MAX_WEIGHT_KG = 2000;

export function weightToKg(value, unit = 'kg') {
  if (value === '' || value == null) return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return unit === 'lb' ? number * KG_PER_LB : number;
}

export function weightFromKg(kg, unit = 'kg') {
  if (kg === '' || kg == null) return '';
  const value = unit === 'lb' ? Number(kg) / KG_PER_LB : Number(kg);
  // Only format display. The saved canonical kg value retains full precision.
  return String(Number(value.toFixed(3)));
}

export function weightInput(kg, unit = 'kg') {
  return { kg, unit, raw: weightFromKg(kg, unit) };
}

export function changeWeightInput(raw, unit) {
  return { kg: weightToKg(raw, unit), unit, raw };
}

export function shownWeight(entry, unit) {
  return entry.unit === unit ? entry.raw : weightFromKg(entry.kg, unit);
}
