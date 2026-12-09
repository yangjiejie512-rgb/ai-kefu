import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createApp} from '../server/app.mjs';
import {createCodeRepairFiles} from '../server/code-repair-files.mjs';

const password='synthetic-code-repair-http-password-2026';
const target='shared/product-shopping-intent.mjs',original="export const syntheticRepairValue = () => 'before';\n",replacement="export const syntheticRepairValue = () => 'after';\n";
const jobInput=extra=>({description:'仅修复合成项目测试函数的返回值，从 before 改为 after；不要改动真实客服或数据。',expected:'syntheticRepairValue 返回 after。',files:[target],requestId:'synthetic-http-create',...extra});
const available=async()=>({canGenerate:true,canRunSandbox:true,canApply:true,canRollback:true,reasons:[],model:'synthetic-http-code-model',provider:'synthetic-provider'});
async function fixture(t,options={}){
  const baseDir=mkdtempSync(join(tmpdir(),'zhiyu-code-repairs-http-')),rootDir=join(baseDir,'project'),jobsDir=join(baseDir,'jobs');
  for(const path of [rootDir,jobsDir,...['server','shared','src','tests'].map(name=>join(rootDir,name))])mkdirSync(path,{recursive:true});
  writeFileSync(join(rootDir,'package.json'),JSON.stringify({name:'synthetic-code-repair-http',version:'1.0.0',private:true,type:'module',scripts:{test:'node --test tests/*.test.mjs',build:'node --check shared/product-shopping-intent.mjs'}}));
  writeFileSync(join(rootDir,'package-lock.json'),JSON.stringify({name:'synthetic-code-repair-http',version:'1.0.0',lockfileVersion:3,packages:{}}));
  writeFileSync(join(rootDir,'vite.config.js'),'export default {};\n');writeFileSync(join(rootDir,'index.html'),'<!doctype html><title>Synthetic baseline</title>');writeFileSync(join(rootDir,target),original);
  writeFileSync(join(rootDir,'tests','baseline.test.mjs'),"import test from 'node:test';\nimport assert from 'node:assert/strict';\n"+Array.from({length:10},(_,index)=>`test('trusted synthetic baseline ${index}',()=>assert.equal(${index}+1,${index+1}));`).join('\n'));
  const files=createCodeRepairFiles({rootDir,jobsRoot:jobsDir}),calls={propose:[],validate:[]};
  const codeRepairOptions={rootDir,jobsDir,capabilities:options.capabilities||available,propose:async input=>{
    calls.propose.push(input);if(options.propose)return options.propose(input);
    return {summary:'修正合成函数并新增回归。',files:input.files.map(file=>({path:file.path,baseSha256:file.sha256,edits:[{old:original,new:replacement}]})),
      regressionTest:{name:'合成返回值回归',content:"import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {syntheticRepairValue} from '../shared/product-shopping-intent.mjs';\ntest('synthetic regression',()=>assert.equal(syntheticRepairValue(),'after'));\n"}};
  },validate:async input=>{
    calls.validate.push(input);assert.equal(readFileSync(join(rootDir,target),'utf8'),original);assert.equal(readFileSync(join(input.materialized.candidateDir,target),'utf8'),replacement);
    const distDir=join(input.materialized.candidateDir,'dist');mkdirSync(distDir,{recursive:true});writeFileSync(join(distDir,'index.html'),'<!doctype html><title>Synthetic candidate</title>');
    const suite={exitCode:0,passed:true,tests:10,pass:10,fail:0,skipped:0,cancelled:0};
    return {report:{passed:true,beforeRegression:{exitCode:1,passed:false,tests:1,pass:0,fail:1,skipped:0,cancelled:0,assertionFailure:true},afterRegression:{exitCode:0,passed:true,tests:1,pass:1,fail:0,skipped:0,cancelled:0},
      baselineTests:suite,fullTests:{...suite},build:{exitCode:0,passed:true},isolation:{network:'none',productionDataMounted:false,testUid:65534}},
      artifact:{validated:true,proposalDigest:input.proposal.digest,baselineDigest:input.snapshot.digest,distDir,distManifest:files.inspectDist({jobDir:input.snapshot.jobDir,distDir})}};
  }};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',fetchImpl:()=>assert.fail('Code repair API fixtures must never call a model, platform, order or delivery endpoint'),codeRepairOptions});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();const absolute=resolve(baseDir);assert.ok(absolute.startsWith(resolve(tmpdir())+sep)&&absolute.includes('zhiyu-code-repairs-http-'));rmSync(absolute,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body,session,extra={})=>{
    const response=await fetch(base+'/api/training/code-repairs'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',
      ...(session?.cookie?{Cookie:session.cookie.split(';')[0]}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  };
  const localRequest={headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({username:'code_repair_http_owner',password,setupToken:app.access.status(localRequest).setupToken},{localTrusted:true});
  await app.access.createUser(owner.user,{username:'code_repair_http_support',displayName:'合成客服',password});
  const support=await app.access.login({username:'code_repair_http_support',password});
  return {...app,owner,support,request,calls,rootDir,jobsDir,source:()=>readFileSync(join(rootDir,target),'utf8')};
}

async function terminal(f,id){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){const result=await f.request('/'+id,'GET',undefined,f.owner);assert.equal(result.status,200);if(!['new','generating','testing'].includes(result.data.job.state))return result.data.job;await new Promise(resolve=>setTimeout(resolve,5));}
  assert.fail('Synthetic repair did not finish');
}

test('the owner can review an isolated validated diff, explicitly apply its exact hash without killing the app, and roll it back',async t=>{
  const f=await fixture(t),listed=await f.request('','GET',undefined,f.owner);assert.equal(listed.status,200);assert.equal(listed.data.capabilities.canRunSandbox,true);
  assert.ok(listed.data.files.some(file=>(file.path||file)===target));
  const created=await f.request('','POST',jobInput(),f.owner);assert.equal(created.status,201);assert.equal(created.data.job.state,'new');assert.equal(f.calls.propose.length,0);
  const id=created.data.job.id,generated=await f.request('/'+id+'/generate','POST',{expectedVersion:created.data.job.version,requestId:'synthetic-http-generate'},f.owner);
  assert.ok([200,202].includes(generated.status));const ready=await terminal(f,id);assert.equal(ready.state,'ready',ready.lastError);assert.equal(f.source(),original);
  assert.equal(f.calls.propose.length,1);assert.equal(f.calls.validate.length,1);assert.ok(ready.changes.some(change=>change.path===target&&change.before===original&&change.after===replacement));
  const missing=await f.request('/'+id+'/apply','POST',{expectedVersion:ready.version,patchHash:ready.patchHash,confirm:false},f.owner);assert.equal(missing.status,409);assert.equal(f.source(),original);
  const applied=await f.request('/'+id+'/apply','POST',{expectedVersion:ready.version,patchHash:ready.patchHash,confirm:true},f.owner);assert.equal(applied.status,200);assert.equal(applied.data.job.state,'applied-pending-restart');assert.equal(f.source(),replacement);
  assert.equal((await f.request('','GET',undefined,f.owner)).status,200,'Applying never kills the running app from inside the repair request');
  const rolled=await f.request('/'+id+'/rollback','POST',{expectedVersion:applied.data.job.version,confirm:true},f.owner);assert.equal(rolled.status,200);assert.equal(rolled.data.job.state,'rolled-back');assert.equal(f.source(),original);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM wechat_outbox').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge').get().n,0);
});

test('repair inspection and mutations require a real current owner and CSRF, not a body-supplied owner role',async t=>{
  const f=await fixture(t),created=await f.request('','POST',jobInput(),f.owner),id=created.data.job.id;
  for(const path of ['', '/'+id]){
    assert.equal((await f.request(path,'GET',undefined)).status,401);assert.equal((await f.request(path,'GET',undefined,f.support)).status,403);
  }
  for(const [path,body] of [['',jobInput({requestId:'forged-create',role:'owner'})],['/'+id+'/generate',{expectedVersion:created.data.job.version,requestId:'forged-generate',role:'owner'}],
    ['/'+id+'/apply',{expectedVersion:created.data.job.version,patchHash:'0'.repeat(64),confirm:true,role:'owner'}],['/'+id+'/rollback',{expectedVersion:created.data.job.version,confirm:true,role:'owner'}]]){
    assert.equal((await f.request(path,'POST',body,f.support)).status,403);assert.equal((await f.request(path,'POST',body,f.owner,{'X-Local-Token':''})).status,403);
  }
  f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.owner.user.id);assert.equal((await f.request('/'+id,'GET',undefined,f.owner)).status,401);
  assert.equal(f.calls.propose.length,0);assert.equal(f.calls.validate.length,0);assert.equal(f.source(),original);
});

test('duplicate requests and stale versions cannot trigger a second repair or overwrite the reviewed source',async t=>{
  const f=await fixture(t),created=await f.request('','POST',jobInput(),f.owner),again=await f.request('','POST',jobInput(),f.owner);assert.equal(again.data.job.id,created.data.job.id);
  const id=created.data.job.id;assert.equal((await f.request('/'+id+'/generate','POST',{expectedVersion:created.data.job.version-1,requestId:'stale-http-generate'},f.owner)).status,409);
  await f.request('/'+id+'/generate','POST',{expectedVersion:created.data.job.version,requestId:'synthetic-http-generate'},f.owner);const ready=await terminal(f,id);assert.equal(ready.state,'ready');
  const repeated=await f.request('/'+id+'/generate','POST',{expectedVersion:ready.version,requestId:'synthetic-http-generate'},f.owner);assert.ok([200,202].includes(repeated.status));assert.equal(f.calls.propose.length,1);assert.equal(f.calls.validate.length,1);
  assert.equal((await f.request('/'+id+'/apply','POST',{expectedVersion:ready.version,patchHash:'f'.repeat(64),confirm:true},f.owner)).status,409);assert.equal(f.source(),original);
});

test('unavailable isolation is reported as blocked and does not call a live model, host test command or reception operation',async t=>{
  const f=await fixture(t,{capabilities:async()=>({...await available(),canRunSandbox:false,canApply:false,reasons:['合成隔离器不可用']})}),created=await f.request('','POST',jobInput(),f.owner);
  const result=await f.request('/'+created.data.job.id+'/generate','POST',{expectedVersion:created.data.job.version,requestId:'blocked-http-generate'},f.owner);assert.ok([200,202].includes(result.status));
  const job=await terminal(f,created.data.job.id);assert.equal(job.state,'blocked');assert.equal(f.calls.validate.length,0);assert.equal(f.source(),original);assert.equal(f.db.prepare('SELECT count(*) n FROM wechat_outbox').get().n,0);
});
