export function basisLabel(food) {
  return food?.base_unit === 'serving' ? '每份' : food?.base_unit === 'ml' ? '每 100 ml' : '每 100 g';
}

export function nutrientFactor(food, amount, unit) {
  const n=Number(amount)||0;
  if(food?.base_unit==='serving') {
    if(unit==='serving')return n;
    if(unit==='g' && food.serving_grams>0)return n/food.serving_grams;
    return null;
  }
  return unit==='serving' ? n*(food?.serving_grams||1)/100 : n/100;
}

export function validateFoodNutrition(values, basis, serving) {
  const total=Number(values.carbs)+Number(values.protein)+Number(values.fat);
  if(basis==='serving') {
    if(total>15000 || serving>0 && total>serving*1.01)throw new Error('每份三大营养素不可超过已填写的每份克重');
  } else if(total>101 || ['carbs','protein','fat'].some(k=>Number(values[k])>100) || Number(values.kcal)>1000) {
    throw new Error('每100克或毫升的营养数据超出合理范围');
  }
}
