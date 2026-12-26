import test from 'node:test';
import assert from 'node:assert/strict';
import { basisLabel, validateFoodNutrition, nutrientFactor } from '../web/food-basis.js';
const bowl={base_unit:'serving',kcal:550,carbs:76,protein:29,fat:14};
test('整份营养可超过100g宏量且不必虚构克重，百克校验保持',()=>{
 assert.doesNotThrow(()=>validateFoodNutrition(bowl,'serving',null));
 assert.throws(()=>validateFoodNutrition(bowl,'g',null));
 assert.throws(()=>validateFoodNutrition(bowl,'serving',100));
 assert.equal(basisLabel(bowl),'每份');
});
test('按份直接换算，未知克重禁止换克，已知克重和旧百克均准确',()=>{
 assert.equal(nutrientFactor(bowl,1,'serving'),1);
 assert.equal(nutrientFactor(bowl,0.5,'serving'),0.5);
 assert.equal(nutrientFactor(bowl,100,'g'),null);
 assert.equal(nutrientFactor({...bowl,serving_grams:600},300,'g'),0.5);
 assert.equal(nutrientFactor({base_unit:'g',serving_grams:40},1,'serving'),0.4);
});
