import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createHandler, sameOrigin } from './lib/index.js';
import { open } from './lib/db.js';
import { addMeal, logWorkout, logBody, seedFoods, seedExercises } from './lib/repo.js';
const password=process.env.BODY_PASSWORD??'';
if(password.length<24 || password==='replace-with-a-long-random-password') throw Error('Set a random BODY_PASSWORD of at least 24 characters.');
const hash=s=>createHash('sha256').update(s).digest();
const expected=[hash('Basic '+Buffer.from('body:'+password).toString('base64')),hash('Bearer '+password)];
const auth=req=>expected.some(v=>timingSafeEqual(v,hash(req.headers.authorization??'')));
const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
const routes={
 '/api/v1/meals': x=>addMeal('master',{...x,source:'standalone',sessionId:'standalone:'+x.key}),
 '/api/v1/workouts': x=>logWorkout('master',x),
 '/api/v1/body': x=>logBody('master',x.date,x)
};
const str=(x,max=120)=>typeof x==='string'&&x.trim().length>0&&x.length<=max;
const num=(x,lo,hi)=>typeof x==='number'&&Number.isFinite(x)&&x>=lo&&x<=hi;
const optional=(x,lo,hi)=>x==null||num(x,lo,hi);
const list=(x,limit)=>Array.isArray(x)&&x.length>=1&&x.length<=limit;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const note=x=>x==null||typeof x==='string'&&x.length<=1000;
function validate(path,x){
 if(!object(x)||typeof x.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x.date)||Number.isNaN(Date.parse(x.date))||new Date(x.date).toISOString().slice(0,10)!==x.date||!note(x.note))return false;
 if(path.endsWith('/meals'))return ['breakfast','lunch','dinner','snack'].includes(x.meal)&&list(x.items,30)&&x.items.every(i=>object(i)&&str(i.name)&&num(i.amount,.01,15000)&&['g','ml','serving'].includes(i.unit)&&['kcal','protein','carbs','fat','sodium_mg','sugar_g','grams'].every(k=>optional(i[k],0,30000)));
 if(path.endsWith('/workouts'))return str(x.title)&&list(x.exercises,30)&&x.exercises.every(e=>object(e)&&str(e.name)&&list(e.sets,100)&&e.sets.every(s=>object(s)&&num(s.weight,0,2000)&&Number.isInteger(s.reps)&&num(s.reps,0,5000)&&optional(s.rpe,0,10)&&note(s.note)));
 return [x.weight,x.body_fat,x.waist].some(v=>v!=null)&&optional(x.weight,20,500)&&optional(x.body_fat,0,90)&&optional(x.waist,20,350);
}
const db=open();
db.exec('CREATE TABLE IF NOT EXISTS standalone_request (key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT)');
seedFoods();seedExercises();
const panel=createHandler();
const get=db.prepare('SELECT digest,result FROM standalone_request WHERE key=?');
const begin=db.prepare('INSERT INTO standalone_request(key,digest) VALUES(?,?)');
const finish=db.prepare('UPDATE standalone_request SET result=? WHERE key=?');
async function json(req){let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>65536)throw Error('Request too large');chunks.push(c);} return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
const pages=new Map([['/',['index.html','text/html; charset=utf-8']],['/app.js',['app.js','text/javascript; charset=utf-8']]]);
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
 try{
 const path=new URL(req.url,'http://localhost').pathname;
 if(path==='/healthz'&&req.method==='GET'){db.prepare('SELECT 1').get();return send(res,200,{ok:true});}
 if(!auth(req)){res.setHeader('WWW-Authenticate','Basic realm="Body Record", charset="UTF-8"');return send(res,401,{ok:false,error:'需要登录'});}
 if(!sameOrigin(req))return send(res,403,{ok:false,error:'只允许同源请求'});
 if(req.method==='GET'&&pages.has(path)){const [file,type]=pages.get(path);res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});return res.end(readFileSync(new URL('./web/'+file,import.meta.url)));}
 if(path.startsWith('/api/plugins/xixi-body/'))return await panel(req,res);
 if(!Object.hasOwn(routes,path))return send(res,404,{ok:false,error:'未找到'});
 if(req.method!=='POST')return send(res,405,{ok:false,error:'请用 POST'});
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))return send(res,415,{ok:false,error:'请发送 JSON'});
 const key=req.headers['idempotency-key'];
 if(!str(key,128)||!/^[-:\w.]+$/.test(key))return send(res,400,{ok:false,error:'需要有效的 Idempotency-Key'});
 let data;try{data=await json(req);}catch{return send(res,400,{ok:false,error:'JSON 无效或太大'});}
 if(!validate(path,data))return send(res,422,{ok:false,error:'请检查日期、记录内容和单位'});
 const digest=hash(path+'\n'+JSON.stringify(data)).toString('hex');
 const old=get.get(key);
 if(old){if(old.digest!==digest||!old.result)return send(res,409,{ok:false,error:'记录内容冲突或上次结果未知；先核对，不要直接重试'});return send(res,200,JSON.parse(old.result));}
 // 保留 pending：即使写入成功后进程中断，也不会误重放一整组训练。
 begin.run(key,digest);
 const result={ok:true,kind:path.split('/').at(-1),date:data.date,result:routes[path]({...data,key})};
 finish.run(JSON.stringify(result),key);
 return send(res,201,result);
 }catch{if(!res.headersSent)send(res,500,{ok:false,error:'暂时无法处理；如已尝试写入，请先核对记录'});else res.end();}
});
server.listen(Number(process.env.PORT??8732),process.env.HOST??'127.0.0.1');
