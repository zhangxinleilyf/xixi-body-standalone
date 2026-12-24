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
      import { ExerciseHistoryTabs, HistoryRows, Statistics } from './web/exercise-history';
      export { historyPath, metricAvailable, metricSeries } from './web/exercise-history';
      export function entry(exercise) {
        return renderToStaticMarkup(createElement(AppContext.Provider, {value:{revision:0}},
          createElement(ExerciseHistoryTabs, {exercise}, createElement('div',null,'原动作详情'))));
      }
      export function history(data) { return renderToStaticMarkup(createElement(HistoryRows,{data,onNavigate(){}})); }
      export function stats(data) { return renderToStaticMarkup(createElement(Statistics,{data})); }
    `,
    resolveDir: root, loader: 'jsx'
  },
  jsx: 'automatic', loader: { '.svg': 'dataurl', '.css': 'empty' }, bundle: true,
  platform: 'node', format: 'cjs', write: false
});
const compiled = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  compiled, compiled.exports, createRequire(import.meta.url)
);
const { entry, history, stats, historyPath, metricAvailable, metricSeries } = compiled.exports;
const bench = {name:'杠铃卧推',muscle:'胸',equipment:'杠铃'};
const self = {name:'引体向上',muscle:'背',equipment:'自重'};
const cardio = {name:'跑步',muscle:'有氧',equipment:'跑步机'};

test('动作详情入口保留原有内容并渲染三个页签，路径正确转义名称', () => {
  const html=entry(bench);
  assert.match(html,/动作详情/); assert.match(html,/训练历史/); assert.match(html,/统计图表/);
  assert.match(html,/原动作详情/);
  const path=historyPath('测试&卧推','stats','2026',2);
  const query=new URLSearchParams(path.split('?')[1]);
  assert.equal(query.get('name'),'测试&卧推'); assert.equal(query.get('year'),'2026');
  assert.equal(query.get('view'),'stats'); assert.equal(query.get('page'),'2');
});

test('训练历史显示实际组、热身标记和训练跳转，不把缺失自重当成0', () => {
  const data={exercise:self,total:1,rows:[{workoutId:5,date:'2026-12-23',title:'背训',workingSets:1,volumeKg:750,
    sets:[{index:1,weightKg:0,bodyweightKg:null,effectiveKg:null,reps:5,rpe:null,warmup:true},
      {index:2,weightKg:10,bodyweightKg:65,effectiveKg:75,reps:10,rpe:8,warmup:false,note:'备注'}]}]};
  const html=history(data);
  for (const text of ['热身','查看训练','体重未记录','自重 65kg + 10kg负重','备注','2026-12-23']) assert.ok(html.includes(text));
  assert.match(history({exercise:self,total:0,rows:[]}),/暂无此动作/);
});

test('有氧历史与图表只显示训练次数、时长、净消耗及真实分段参数', () => {
  const row={workoutId:1,date:'2026-12-23',title:'有氧训练',sessions:1,recordedMinutes:20,
    estimatedMinutes:5,durationMinutes:25,netKcal:130,incompleteDurationSessions:0,
    incompleteEnergySessions:0,notes:['坡度12'],segments:[{metrics:{incline_percent:12,speed_kmh:5,distance_km:1.667,pace_sec_per_km:720,avg_heart_rate_bpm:130},durationMinutes:20,estimated:false,estimateSource:'acsm_walk'}],parameters:{incline_percent:12,speed_kmh:5,distance_km:1.667,pace_sec_per_km:720,avg_heart_rate_bpm:130},estimateSources:['acsm_walk']};
  const html=history({exercise:cardio,total:1,rows:[row]});
  assert.match(html,/20/); assert.match(html,/坡度12/); assert.match(html,/坡度 <b>12%/); assert.match(html,/速度 <b>5 km\/h/); assert.match(html,/1.667 km/);assert.match(html,/12:00 \/km/);
  assert.match(html,/估算时长/); assert.match(html,/估算净消耗/);
  assert.doesNotMatch(html,/有效重量|正式组|容量|1RM/);
  assert.equal(metricAvailable(cardio,'volumeKg'),false);
  assert.equal(metricAvailable(self,'e1rmKg'),false);
  assert.equal(metricAvailable(cardio,'workingSets'),false);
  assert.equal(metricAvailable(cardio,'durationMinutes'),true);
  let chart=stats({exercise:cardio,year:'all',summary:{days:1,...row},points:[row]});
  for(const label of ["训练次数","累计时长","估算净消耗","坡度","速度","每公里配速","平均心率"])assert.ok(chart.includes(label));
  assert.doesNotMatch(chart,/平均实际功率|踏频|设备阻力档位/);
  assert.doesNotMatch(chart,/容量|组数|最大重量|1RM|正式组/);
});

test('真实点排序，缺失点不补0，实际的0保留', () => {
  const series=metricSeries([{date:'2026-12-24',volumeKg:null},{date:'2026-12-25',volumeKg:20},
    {date:'2026-12-23',volumeKg:0}], 'volumeKg');
  assert.deepEqual(series.map(p=>p.date),['2026-12-23','2026-12-25']);
});

test('只有真实数据才画曲线，单点不虚构连线，容量/最大重量/1RM标签齐全', () => {
  const data={exercise:bench,year:'all',summary:{days:1,workingSets:1,volumeKg:500,maxWeightKg:100,e1rmKg:116.7},
    points:[{date:'2026-12-23',volumeKg:500,workingSets:1,maxWeightKg:100,e1rmKg:116.7}]};
  let html=stats(data);
  for (const text of ['容量','组数','最大重量','1RM预测','2026-12-23','仅对 1–10 次']) assert.ok(html.includes(text));
  assert.doesNotMatch(html,/<polyline/);
  html=stats({...data,points:[...data.points,{date:'2026-12-25',volumeKg:400}]});
  assert.match(html,/<polyline/);
  html=stats({...data,summary:{days:0,workingSets:0},points:[]});
  assert.match(html,/暂无正式训练组/);
  assert.doesNotMatch(html,/<polyline/);
});
