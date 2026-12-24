import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createCliDetector } from '../desktop/cli-detection.mjs';

const options = {localProvider:false, home:''};
const installations = ['first','second','third'].map(path => ({path, source:path}));
function fixture(probe, now) {
  const visited=[], results=[], updates=[];
  const detector=createCliDetector({
    discover: async function* (signal) {
      for(const row of installations){
        if(signal.aborted)return;
        visited.push(row.path); yield row;
      }
    },
    probe: async (row,config,signal,update) => {
      results.push(row.path); return probe(row,config,signal,update);
    },
    onUpdate: state=>updates.push(state), now,
  });
  return {detector, visited, results, updates};
}

test('检测首个通过即暂停，不扫描或请求后续安装；手动继续不重复检测', async()=>{
  const {detector,visited,results,updates}=fixture(async (row,config,signal,update)=>{
    update({version:'v1'});
    if(row.path==='first')throw Error('未登录：先登录');
    return {...config,home:'home',providerFingerprint:row.path};
  });
  await detector.run(options);
  assert.deepEqual(visited,['first','second']);
  assert.deepEqual(results,['first','second']);
  const paused=detector.snapshot();
  assert.equal(paused.scanning,false);
  assert.equal(paused.canContinue,true);
  assert.equal(paused.rows[0].state,'failed');
  assert.equal(paused.rows[1].state,'ready');
  assert.equal(detector.choice(paused.rows[1].id).codexOptions.providerFingerprint,'second');
  assert.ok(updates.some(s=>s.scanning && s.rows.some(r=>r.state==='ready')));
  await detector.run(options);
  assert.deepEqual(results,['first','second','third']);
  assert.equal(detector.snapshot().rows.filter(r=>r.state==='ready').length,2);
  await detector.run(options);
  assert.equal(detector.snapshot().canContinue,false);
  assert.deepEqual(results,['first','second','third']);
});

test('续扫时取消会等待清理、保留原可用项且不让已取消的探针变为可用',async()=>{
  let entered, release;
  const started=new Promise(r=>{entered=r});
  const cleanup=new Promise(r=>{release=r});
  const {detector,results}=fixture(async (row,config,signal,update)=>{
    if(row.path==='second'){
      entered(); await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      await cleanup; update({reason:'stale result'});
    }
    return {...config,home:'home'};
  });
  await detector.run(options);
  const ready=detector.snapshot().rows[0];
  const next=detector.run(options); await started;
  let stopped=false; const stop=detector.stop().then(()=>{stopped=true;});
  await wait(10); assert.equal(stopped,false); assert.ok(detector.running);
  release(); await stop; await next;
  assert.ok(detector.choice(ready.id)); assert.equal(detector.snapshot().rows[1].state,'unchecked');
  assert.equal(detector.choice(detector.snapshot().rows[1].id),undefined);
  assert.deepEqual(results,['first','second']);
});

test('修改模式或配置目录会重新探测且废弃上次通过凭据，过期结果不能连接',async()=>{
  let time=0;
  const {detector,results}=fixture(async (row,config)=>({...config,home:config.home||'default'}),()=>time);
  await detector.run(options);
  const id=detector.snapshot().rows[0].id;
  time=300001;assert.equal(detector.choice(id),undefined);
  await detector.run({...options,localProvider:true,home:'other'});
  assert.deepEqual(results,['first','first']);
  assert.equal(detector.choice(id).codexOptions.home,'other');
  detector.clear();
  assert.equal(detector.choice(id),undefined);
  assert.equal(detector.snapshot().searched,false);
});

test('手动停止未发现可用 CLI 时不标记失败，允许继续',async()=>{
  let start;const entered=new Promise(r=>{start=r});
  const {detector}=fixture(async (row,config,signal)=>{start();await new Promise(r=>signal.addEventListener('abort',r,{once:true}));throw Error('cancelled')});
  const run=detector.run(options);await entered;await detector.stop();await run;
  const state=detector.snapshot();assert.equal(state.rows[0].state,'unchecked');assert.equal(state.canContinue,true);
});
