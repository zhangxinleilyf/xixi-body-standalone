import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { canRetryBinding, createConnectionSupervisor, retryableConnectionError } from '../desktop/reconnect.mjs';

const http = status => Object.assign(new Error('request failed'), {status});
const waitFor = async condition => {
  for(let i=0;i<100;i++){if(condition())return;await delay(5);}
  assert.fail('condition not reached');
};
const untilAbort = signal => signal.aborted ? Promise.resolve() : new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));

test('network timeout, NAS 503 and Codex failure retry; authorization and invalid config stop',()=>{
  for(const error of [new TypeError('fetch failed'), new Error('Codex exited (code 1).'),http(429),http(503),http(409)])
    assert.equal(retryableConnectionError(error),true);
  for(const error of [http(401),http(403),http(404),http(422),new Error('请先登录 Codex。'),
    new Error('本机 Codex 代理配置已变更，请重新检测。'),new Error('请先在 LoopBody 桌面版中登录账号。'),new Error('此 Codex 版本不能确认远程会话安全限制')])
    assert.equal(retryableConnectionError(error),false);
});

test('backoff increases and success resets it; new attempts wait for old runtime cleanup',async()=>{
  let attempts=0,active=0,maxActive=0;const delays=[],errors=[];
  const s=createConnectionSupervisor({delays:[4,8,12],onRetry:ms=>delays.push(ms),onError:e=>errors.push(e),
    attempt:async(signal,ready)=>{
      active++;maxActive=Math.max(maxActive,active);
      try{attempts++;if(attempts===1)throw new TypeError('network');
        if(attempts===2)throw http(503);
        if(attempts===3){ready();throw new Error('Codex exited (code 1).');}
        ready();await untilAbort(signal);
      }finally{await delay(3);active--;}
    }});
  assert.equal(s.start(),true);assert.equal(s.start(),false);
  await waitFor(()=>attempts===4 && active===1);
  await s.stop();
  assert.deepEqual(delays,[4,8,4]);assert.equal(maxActive,1);assert.equal(active,0);assert.deepEqual(errors,[]);
  assert.equal(s.running,false);
});

test('manual reconnect skips backoff, explicit disconnect cancels timer with no later retry',async()=>{
  let attempts=0;const s=createConnectionSupervisor({delays:[60000],onRetry(){},onError(){assert.fail('unexpected fatal')},
    attempt:async(signal,ready)=>{attempts++;if(attempts===1 || attempts===3)throw http(503);ready();await untilAbort(signal);}});
  s.start();await waitFor(()=>s.waiting);
  assert.equal(s.retryNow(),true);await waitFor(()=>attempts===2);await s.stop();assert.equal(attempts,2);
  s.start();await waitFor(()=>s.waiting);await s.stop();await delay(30);assert.equal(attempts,3);assert.equal(s.waiting,false);
  assert.equal(s.retryNow(),true);await waitFor(()=>attempts===4);await s.stop();
});

test('authorization failure stops automatic recovery and explicit retry uses same attempt',async()=>{
  let attempts=0, fatal=[];const s=createConnectionSupervisor({delays:[2],onRetry(){assert.fail('must not retry 401')},onError:e=>fatal.push(e.status),
    attempt:async()=>{attempts++;throw http(401);}});
  s.start();await waitFor(()=>!s.running);assert.deepEqual(fatal,[401]);assert.equal(attempts,1);
  assert.equal(s.retryNow(),true);await waitFor(()=>!s.running);assert.deepEqual(fatal,[401,401]);assert.equal(attempts,2);
});

test('outer reconnect state only permits an existing eligible binding',()=>{
  const base={phase:'offline',hasBinding:true};
  assert.equal(canRetryBinding(base),true);
  assert.equal(canRetryBinding({...base,phase:'reconnecting'}),true);
  assert.equal(canRetryBinding({...base,phase:'error'}),true);
  for(const phase of ['online','busy','starting','loading'])assert.equal(canRetryBinding({...base,phase}),false);
  for(const flag of ['starting','detecting','stopping','requesting','quitting'])assert.equal(canRetryBinding({...base,[flag]:true}),false);
  assert.equal(canRetryBinding({...base,hasBinding:false}),false);
});

test('manual retry only exposes a gesture-gated request with no arbitrary binding values',async()=>{
  const preload=readFileSync(new URL('../desktop/preload.cjs',import.meta.url),'utf8');
  const webBridge=readFileSync(new URL('../desktop/connector-preload.cjs',import.meta.url),'utf8');
  const panel=readFileSync(new URL('../desktop/panel.html',import.meta.url),'utf8');
  const main=readFileSync(new URL('../desktop/main.mjs',import.meta.url),'utf8');
  assert.match(preload,/reconnect: call\('reconnect'\)/);
  assert.match(panel,/id="reconnect"[^>]*>手动重连/);
  assert.match(main,/handle\('reconnect', \(\) => retryExistingBinding\(\)/);
  assert.match(main,/event.sender !== bodyWindow\?\.webContents \|\| frame !== event.sender.mainFrame[\s\S]*?!isSiteUrl\(frame.url\)/);
  assert.match(main,/if \(name === 'reconnect'\) return retryExistingBinding\(\)/);
  assert.match(main,/await reconnect\.stop\(\);\s*try \{ await saveAutoReconnect\(false\)/);
  assert.match(main,/heartbeatFailure = error;\s*turn\.abort\(\);\s*controller\.abort\(error\)/);
  const invoked=[],gesture={isActive:false};let bridge;
  runInNewContext(webBridge,{
    require:()=>({contextBridge:{exposeInMainWorld:(_,value)=>{bridge=value;}},ipcRenderer:{invoke:(...args)=>{invoked.push(args);return Promise.resolve(true);}}}),
    window:{addEventListener(){}},process:{isMainFrame:true,platform:'win32'},navigator:{userActivation:gesture},
  });
  await assert.rejects(bridge.reconnect(),/请点击手动重连按钮/);
  assert.deepEqual(invoked,[]);
  gesture.isActive=true;assert.equal(await bridge.reconnect({token:'untrusted',binary:'untrusted'}),true);
  assert.deepEqual(invoked,[['connector:reconnect']]);
  assert.equal(bridge.detect,undefined);assert.equal(bridge.start,undefined);
});
