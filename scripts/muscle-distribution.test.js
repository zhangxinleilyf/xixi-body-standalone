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
      import { AppContext } from './web/api';
      import { DistributionBody, MuscleTags, ExerciseMuscleMap, MuscleDistribution, periodRange, MUSCLE_LABELS } from './web/muscle-distribution';
      import { MuscleSelect } from './web/catalog-form';
      export { MUSCLE_LABELS };
      export function picker() { return renderToStaticMarkup(createElement(MuscleSelect,{title:'主肌群', selected:[], excluded:[], onChange(){}})); }
      export { periodRange };
      export function render(mode, selected = 'chest') {
        const distribution = selected === 'teres_major' ? {
          muscles: { primary: {lats: 6}, secondary: {teres_major: 6, biceps: 6} },
          groups: { primary: {back:6}, secondary: {back:6,arms:6} },
          sets:6,mappedSets:6,unmappedSets:0,excludedCardioSets:0,unmappedExercises:[]
        } : {
          muscles: { primary: {chest: 4,side_delts: 3}, secondary: {triceps: 4} },
          groups: { primary: {chest:4,shoulders:3}, secondary: {arms:4} },
          sets:9,mappedSets:7,unmappedSets:2,excludedCardioSets:1,
          unmappedExercises:[{name:'未知动作',sets:2}]
        };
        return renderToStaticMarkup(createElement(DistributionBody,{distribution,mode,selected,setSelected(){}}));
      }
      export function actionMap(row) { return renderToStaticMarkup(createElement(ExerciseMuscleMap,{exercise:row})); }
      export function tags(row) { return renderToStaticMarkup(createElement(MuscleTags,{exercise:row})); }
      export function entry() {
        return renderToStaticMarkup(createElement(AppContext.Provider,{value:{revision:0}},createElement(MuscleDistribution)));
      }
    `,
    resolveDir:root, loader:'jsx'
  },
  bundle:true, platform:'node', format:'cjs', write:false, jsx:'automatic',
  loader:{'.svg':'dataurl','.css':'empty'}
});
const compiled = {exports:{}};
new Function('module','exports','require',outputFiles[0].text)(compiled,compiled.exports,createRequire(import.meta.url));
const {render,tags,entry,periodRange,actionMap,picker,MUSCLE_LABELS} = compiled.exports;

test('正背肌群图按主辅模式显示实际组数及待标注组', ()=>{
  const primary=render('primary'), secondary=render('secondary');
  assert.match(primary,/正面肌群训练分布/); assert.match(primary,/背面肌群训练分布/);
  assert.match(primary,/胸大肌 4组/); assert.match(primary,/三角肌中束 3组/);
  assert.match(secondary,/胸大肌 0组/); assert.match(secondary,/肱三头肌 4组/);
  assert.match(primary,/有 2 组待标注/); assert.match(primary,/未知动作 · 2 组/);
  assert.match(primary,/排除有氧 1 组/); assert.match(primary,/muscle-level-5/);
  assert.match(primary,/大肌群/); assert.match(primary,/小肌群/);
});
test('动作详情显示各自主辅标签及未标注提示', ()=>{
  assert.match(tags({muscle_status:'unmapped'}),/具体肌群待标注/);
  const html=tags({primary_muscles:['side_delts'],secondary_muscles:['traps']});
  assert.match(html,/主要训练/); assert.match(html,/辅助参与/);
  assert.match(html,/三角肌中束/); assert.match(html,/上斜方肌/);
});
test('周期区间截止今天、周一开始并支持季年边界', ()=>{
  assert.deepEqual(periodRange('week',0,'2026-12-23'),['2026-12-21','2026-12-23']);
  assert.deepEqual(periodRange('week',-1,'2026-12-23'),['2026-12-14','2026-12-20']);
  assert.deepEqual(periodRange('month',-1,'2026-01-02'),['2025-12-01','2025-12-31']);
  assert.deepEqual(periodRange('quarter',-1,'2026-01-02'),['2025-10-01','2025-12-31']);
  assert.deepEqual(periodRange('year',-1,'2025-01-02'),['2024-01-01','2024-12-31']);
});
test('趋势入口包含周期与主辅切换控件', ()=>{
  const html=entry();
  assert.match(html,/肌群训练分布/); assert.match(html,/肌群统计周期/);
  assert.match(html,/上一时段/); assert.match(html,/下一时段/);
  assert.match(html,/主要训练/); assert.match(html,/辅助参与/);
});


test('创建动作可选大小圆肌和上斜方肌，背面图可区分主辅标注', ()=>{
  const form=picker();
  for(const label of ['大圆肌','小圆肌','上斜方肌']) assert.match(form,new RegExp(label));
  const html=actionMap({name:'测试动作', primary_muscles:['teres_major'], secondary_muscles:['teres_minor','traps']});
  assert.match(html,/muscle-area muscle-role-primary[^>]*aria-label="大圆肌 · 主要训练"/);
  assert.match(html,/muscle-area muscle-role-secondary[^>]*aria-label="小圆肌 · 辅助参与"/);
  assert.match(html,/muscle-area muscle-role-secondary[^>]*aria-label="上斜方肌 · 辅助参与"/);
});

test('单动作正背面同时标注主肌群和辅助肌群', ()=>{
  const html=actionMap({name:'卧推',muscle_status:'mapped',primary_muscles:['chest'],secondary_muscles:['triceps','front_delts']});
  assert.match(html,/正面动作训练部位/); assert.match(html,/背面动作训练部位/);
  assert.match(html,/muscle-area muscle-role-primary[^>]*aria-label="胸大肌 · 主要训练"/);
  assert.match(html,/muscle-area muscle-role-secondary[^>]*aria-label="肱三头肌 · 辅助参与"/);
  assert.match(html,/muscle-area muscle-role-neutral/);
  assert.match(html,/点击图中的肌肉查看名称/);
});
test('未标注和无指定肌群动作显示中性图，不猜测肌肉', ()=>{
  const unknown=actionMap({name:'未知动作',muscle_status:'unmapped',primary_muscles:[],secondary_muscles:[]});
  const cardio=actionMap({name:'跑步',muscle_status:'mapped',primary_muscles:[],secondary_muscles:[]});
  assert.match(unknown,/具体肌群待标注/);
  assert.match(cardio,/暂无指定力量训练肌群/);
  for (const html of [unknown,cardio]) {
    assert.doesNotMatch(html,/muscle-area muscle-role-primary/);
    assert.doesNotMatch(html,/muscle-area muscle-role-secondary/);
    assert.match(html,/muscle-area muscle-role-neutral/);
  }
});

test('全部肌群有矢量区域，正背图使用相同解剖轮廓坐标', async ()=>{
  const { frontMuscles, backMuscles, anatomyViewBox, anatomyMirror } = await import('../web/muscle-anatomy.js');
  const groups=Object.keys(MUSCLE_LABELS);
  assert.deepEqual([...new Set([...Object.keys(frontMuscles),...Object.keys(backMuscles)])].sort(),groups.sort());
  for(const path of [...Object.values(frontMuscles).flat(),...Object.values(backMuscles).flat()]) assert.match(path,/^M.*Z$/);
  const html=actionMap({name:'卧推',primary_muscles:['chest'],secondary_muscles:['triceps','front_delts']});
  assert.ok(html.includes('viewBox="'+anatomyViewBox+'"'));
  assert.ok(html.includes('transform="'+anatomyMirror+'"'));
  assert.match(html,/muscle-body-detail/);
  assert.doesNotMatch(html,/<image\b/);
});
// A grey muscle in the primary view can still have secondary training sets.
test('主练灰色时仍可清楚查看辅助参与组数', ()=>{
  const primary=render('primary','teres_major');
  const secondary=render('secondary','teres_major');
  assert.match(primary,/muscle-area muscle-level-0 muscle-selected[^>]*aria-label="大圆肌 0组"/);
  assert.match(secondary,/muscle-area muscle-level-5 muscle-selected[^>]*aria-label="大圆肌 6组"/);
  assert.match(primary,/当前类型 0 组/);
  assert.match(primary,/灰色仅表示当前主练或辅助类型为 0 组/);
  assert.doesNotMatch(primary,/未训练/);
  for(const html of [primary, secondary]) assert.match(html,/<strong>大圆肌<\/strong> · 主要训练 0 组 · 辅助参与 6 组/);
});
