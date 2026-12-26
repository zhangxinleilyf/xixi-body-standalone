import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ExerciseLibraryLayout } from './web/exercise-library-layout';
      export * from './web/exercise-library-layout';
      export const render = (exercises, readOnly) => renderToStaticMarkup(
        createElement(ExerciseLibraryLayout, { exercises, readOnly })
      );
    `,
    resolveDir: root, loader: 'jsx'
  },
  jsx: 'automatic', loader: { '.svg': 'dataurl', '.css': 'empty' },
  bundle: true, platform: 'node', format: 'cjs', write: false
});
const compiled = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  compiled, compiled.exports, createRequire(import.meta.url)
);
const { exerciseLibraryGroups, exerciseLibraryEquipment, filterExerciseLibrary, render } = compiled.exports;

const exercises = [
  { id: 1, name: '卧推', alias: '卧举，平板卧推', muscle: '胸', equipment: '杠铃',
    primary_muscles: ['chest'], secondary_muscles: ['triceps', 'front_delts'], image: '/ui/img/卧推.jpg' },
  { id: 2, name: '哑铃推肩', muscle: '肩', equipment: '哑铃',
    primary_muscles: ['front_delts'], secondary_muscles: ['triceps'] },
  { id: 3, name: '悬垂举腿', muscle: '核心', equipment: '自重', primary_muscles: ['abs'] },
  { id: 4, name: '个人动作', muscle: '康复', equipment: '弹力带' }
];

test('大肌群、指定肌肉与器械检索可以组合，细分肌肉包含主要与辅助', () => {
  const ids = list => list.map(item => item.id);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { group: '肩' })), [2]);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { group: '肩', fine: 'front_delts' })), [1, 2]);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { fine: 'front_delts', equipment: '杠铃' })), [1]);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { group: '肩', equipment: '杠铃' })), []);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { query: ' 平板卧推 ' })), [1]);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { query: '三角肌前束' })), [1, 2]);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { query: '弹力带' })), [4]);
  assert.deepEqual(ids(filterExerciseLibrary(exercises, { group: '康复' })), [4]);
});

test('背部筛选及名称搜索支持大圆肌与小圆肌', () => {
  const back = exerciseLibraryGroups(exercises).find(x => x.id === '背');
  for (const id of ['teres_major', 'teres_minor', 'traps']) assert.ok(back.muscles.includes(id));
  const shoulder=exerciseLibraryGroups(exercises).find(x=>x.id==='肩');
  assert.ok(shoulder.muscles.includes('teres_minor'));
  assert.ok(shoulder.muscles.includes('teres_major'));
  const row={id:5,name:'器械大剪刀下拉',muscle:'背',equipment:'器械',primary_muscles:['teres_major','lats'],secondary_muscles:['teres_minor','traps']};
  assert.deepEqual(filterExerciseLibrary([...exercises,row],{group:'背',fine:'teres_major'}),[row]);
  assert.deepEqual(filterExerciseLibrary([...exercises,row],{query:'小圆肌'}),[row]);
});

test('自定义部位与器械不会被遗漏，现有图片、搜索、卡片与新增权限正确展示', () => {
  assert.ok(exerciseLibraryGroups(exercises).some(group => group.id === '康复'));
  assert.deepEqual(exerciseLibraryEquipment(exercises), ['哑铃', '杠铃', '自重', '弹力带']);
  const html = render(exercises, false);
  assert.match(html, /aria-label="搜索动作"/);
  assert.match(html, /aria-label="训练部位"/);
  assert.match(html, /aria-label="器械筛选"/);
  assert.match(html, /查看卧推/);
  assert.match(html, /data-src="api\/plugins\/xixi-body\/ui\/img\/卧推.jpg"/);
  assert.match(html, /新增动作/);
  assert.doesNotMatch(render(exercises, true), /新增动作/);
});

test('细分肌群改为按钮标签，移除原生下拉', () => {
  const html=render(exercises,false);
  assert.match(html,/role="group" aria-label="细分肌群（含主要和辅助参与）"/);
  assert.match(html,/aria-label="三角肌前束"/);
  assert.doesNotMatch(html,/<select\b/);
  assert.match(html,/exercise-browser__chips exercise-browser__equipment/);
});