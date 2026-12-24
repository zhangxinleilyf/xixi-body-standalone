import test from 'node:test';
import assert from 'node:assert/strict';
import { exerciseMatchScore, searchExercises, EXERCISE_LOOKUP_PAGE } from '../web/exercise-search.js';

const records = Array.from({ length: 90 }, (_, i) => ({ name: '器械划船变式' + i, muscle: '背', equipment: '器械' }));
records.push({ name: '划船', muscle: '背', equipment: '杠铃' },
  { name: '龙门架绳索Y字侧平举', alias: '绳索Y举、Cable Y Raise', muscle: '肩', equipment: '绳索',
    primary_muscles: ['side_delts'], secondary_muscles: ['traps'] },
  { name: '私人训练动作', alias: '测试别名', equipment: '弹力带' },
  { name: '深蹲', muscle: '腿', equipment: '杠铃' });

test('all matching exercises remain available beyond eight suggestions and the first page', () => {
  const matches = searchExercises(records,'划船');
  assert.equal(matches.length,91);
  assert.equal(matches[0].name,'划船');
  assert.equal(matches[90].name,'器械划船变式89');
  assert.equal(matches.slice(EXERCISE_LOOKUP_PAGE).length,61);
  assert.equal(searchExercises(records,'').length,records.length);
});

test('full-width, partial, alias, equipment, multi-word and specific-muscle matches', () => {
  const labels={side_delts:'三角肌中束',traps:'上斜方肌'};
  for (const query of ['龙门架侧平举','绳索Ｙ举','cable y raise','龙门架 Y 举','绳索 肩','三角肌中束','上斜方肌']) {
    assert.equal(searchExercises(records,query,labels)[0].name,'龙门架绳索Y字侧平举',query);
  }
  assert.equal(searchExercises(records,'器械 划船').length,90);
  assert.equal(searchExercises(records,'测试别名')[0].name,'私人训练动作');
  assert.equal(exerciseMatchScore(records.at(-1),'划船',labels),null);
  assert.equal(searchExercises(records,'不存在的动作').length,0);
});

test('exact selection labels are never changed by fuzzy search',()=>{
  assert.equal(searchExercises(records,'龙门架侧平举')[0],records[91]);
  assert.equal(records[0].name,'器械划船变式0');
});

test('exact names take precedence; complete illustrations and muscle annotations rank next', () => {
  const incomplete={name:'划船', muscle:'背'};
  const noImage={name:'杠铃划船', primary_muscles:['lats']};
  const noMuscles={name:'绳索划船', image:'/image.jpg', muscle_status:'unmapped'};
  const complete={name:'器械划船', image:'/other.jpg', primary_muscles:['lats'], secondary_muscles:['traps']};
  const empty={name:'其他划船'};
  assert.deepEqual(searchExercises([empty,noMuscles,incomplete,noImage,complete],'划船'),
    [incomplete,complete,noMuscles,noImage,empty]);
  assert.equal(searchExercises([empty,incomplete,noImage,complete],'')[0],complete);
});
