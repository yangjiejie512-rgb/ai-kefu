import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createCodeRepairs} from '../server/code-repairs.mjs';
import {createCodeRepairFiles} from '../server/code-repair-files.mjs';

const target='shared/product-shopping-intent.mjs';
const original="export const syntheticRepairValue = () => 'before';\n";
const replacement="export const syntheticRepairValue = () => 'after';\n";
function workspace(t){
  const base=mkdtempSync(join(tmpdir(),'zhiyu-code-repairs-test-')),rootDir=join(base,'project'),jobsDir=join(base,'jobs');
  for(const path of [rootDir,jobsDir,...['server','shared','src','tests'].map(name=>join(rootDir,name))])mkdirSync(path,{recursive:true});
  writeFileSync(join(rootDir,'package.json'),JSON.stringify({name:'synthetic-code-repair-project',version:'1.0.0',private:true,type:'module',scripts:{test:'node --test tests/*.test.mjs',build:'node --check shared/product-shopping-intent.mjs'}}));
  writeFileSync(join(rootDir,'package-lock.json'),JSON.stringify({name:'synthetic-code-repair-project',version:'1.0.0',lockfileVersion:3,packages:{}}));
  writeFileSync(join(rootDir,'vite.config.js'),'export default {};\n');writeFileSync(join(rootDir,'index.html'),'<!doctype html><title>Synthetic isolated project</title>');
  writeFileSync(join(rootDir,target),original);
  writeFileSync(join(rootDir,'tests','baseline.test.mjs'),"import test from 'node:test';\nimport assert from 'node:assert/strict';\n"+Array.from({length:10},(_,index)=>`test('trusted synthetic baseline ${index}',()=>assert.equal(${index}+1,${index+1}));`).join('\n'));
  const cleanup=()=>{const absolute=resolve(base),temp=resolve(tmpdir());assert.ok(absolute.startsWith(temp+sep)&&absolute.includes('zhiyu-code-repairs-test-'));rmSync(absolute,{recursive:true,force:true});};
  return {base,rootDir,jobsDir,source:()=>readFileSync(join(rootDir,target),'utf8'),cleanup};
}
function accessFixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);const owner={id:'code-repair-owner',role:'owner'},support={id:'code-repair-support',role:'support'},members=new Set([owner.id,support.id]);
  for(const person of [owner,support])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(person.id,person.id,person.id,person.role,'synthetic-unused-hash',0,now(),now());
  return {db,owner,support,members};
}

const jobInput=(extra={})=>({description:'修复合成测试函数的返回值，使其从 before 改为 after；不涉及任何真实买家业务。',expected:'syntheticRepairValue() 应当返回 after。',files:[target],requestId:'synthetic-create-1',...extra});
const capabilities=async()=>({canGenerate:true,canRunSandbox:true,canApply:true,canRollback:true,reasons:[],model:'synthetic-code-model',provider:'synthetic-provider'});
const passingReport=()=>({passed:true,beforeRegression:{exitCode:1,passed:false,tests:1,pass:0,fail:1,skipped:0,cancelled:0,assertionFailure:true},afterRegression:{exitCode:0,passed:true,tests:1,pass:1,fail:0,skipped:0,cancelled:0},
  baselineTests:{exitCode:0,passed:true,tests:10,pass:10,fail:0,skipped:0,cancelled:0},fullTests:{exitCode:0,passed:true,tests:10,pass:10,fail:0,skipped:0,cancelled:0},build:{exitCode:0,passed:true},
  isolation:{network:'none',productionDataMounted:false,testUid:65534}});
const patchFor=files=>({summary:'仅修正合成函数返回值，保留其他源文件与业务数据。',files:files.map(file=>({path:file.path,baseSha256:file.sha256,edits:[{old:original,new:replacement}]})),
  regressionTest:{name:'合成返回值修复回归',content:"import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {syntheticRepairValue} from '../shared/product-shopping-intent.mjs';\ntest('synthetic correction',()=>assert.equal(syntheticRepairValue(),'after'));\n"}});

function harness(t,options={}){
  const work=workspace(t),access=accessFixture(t),calls={propose:[],validate:[]};
  const files=createCodeRepairFiles({rootDir:work.rootDir,jobsRoot:work.jobsDir});
  const config={db:access.db,rootDir:work.rootDir,jobsDir:work.jobsDir,isMember:id=>access.members.has(id),capabilities:options.capabilities||capabilities,
    propose:async input=>{calls.propose.push(input);return options.propose?options.propose(input):patchFor(input.files);},
    validate:async input=>{
      calls.validate.push(input);assert.equal(work.source(),original,'Validation may only change its isolated candidate');
      assert.equal(readFileSync(join(input.materialized.candidateDir,target),'utf8'),replacement);
      const distDir=join(input.materialized.candidateDir,'dist');mkdirSync(distDir,{recursive:true});writeFileSync(join(distDir,'index.html'),'<!doctype html><title>Synthetic candidate output</title>');
      const evidence={report:passingReport(),artifact:{validated:true,proposalDigest:input.proposal.digest,baselineDigest:input.snapshot.digest,distDir,
        distManifest:files.inspectDist({jobDir:input.snapshot.jobDir,distDir})}};
      return options.validate?options.validate(input,evidence):evidence;
    }};
  const api=createCodeRepairs(config),instances=[api];t.after(async()=>{for(const instance of instances)await instance.close();access.db.close();work.cleanup();});
  const reopen=async()=>{await instances.at(-1).close();const next=createCodeRepairs(config);instances.push(next);return next;};
  return {...work,...access,api,config,calls,reopen};
}
async function terminal(api,id,actor){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){const result=await api.get(id,actor);if(!['new','generating','testing'].includes(result.job.state))return result.job;await new Promise(resolve=>setTimeout(resolve,5));}
  assert.fail('The isolated code-repair job did not reach a terminal state');
}

test('creating and inspecting a code repair is owner-only, rereads current membership and role, and does not start generation',async t=>{
  const f=harness(t),created=await f.api.create(jobInput(),{...f.owner,role:'support'});assert.equal(created.job.state,'new');assert.equal(f.source(),original);
  assert.equal(f.calls.propose.length,0);assert.equal(f.calls.validate.length,0);const listed=await f.api.list(f.owner);assert.equal(listed.jobs.length,1);assert.ok(Array.isArray(listed.files));
  for(const actor of [{...f.support,role:'owner'},{id:'missing',role:'owner'},{legacyLocal:true,role:'owner'}]){
    await assert.rejects(Promise.resolve().then(()=>f.api.list(actor)),error=>[401,403].includes(error.status));
    await assert.rejects(Promise.resolve().then(()=>f.api.get(created.job.id,actor)),error=>[401,403].includes(error.status));
    await assert.rejects(Promise.resolve().then(()=>f.api.create(jobInput({requestId:'forged-create'}),actor)),error=>[401,403].includes(error.status));
  }
  f.members.delete(f.owner.id);await assert.rejects(Promise.resolve().then(()=>f.api.get(created.job.id,f.owner)),error=>error.status===403);
  f.members.add(f.owner.id);f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.owner.id);
  await assert.rejects(Promise.resolve().then(()=>f.api.list(f.owner)),error=>error.status===401);assert.equal(f.source(),original);
});

test('a duplicate creation request returns its existing job and stale versions cannot start generation',async t=>{
  const f=harness(t),created=await f.api.create(jobInput(),f.owner),again=await f.api.create(jobInput(),f.owner);
  assert.equal(again.job.id,created.job.id);assert.equal((await f.api.list(f.owner)).jobs.length,1);
  await assert.rejects(Promise.resolve().then(()=>f.api.generate(created.job.id,{expectedVersion:created.job.version-1,requestId:'stale-generate'},f.owner)),error=>error.status===409);
  assert.equal(f.calls.propose.length,0);assert.equal(f.source(),original);
});

test('a failed model proposal preserves the live bytes and returns a safe failure rather than a repaired or validated claim',async t=>{
  const secret='synthetic-private-provider-error-DO-NOT-EXPOSE',f=harness(t,{propose:()=>{throw Error(secret);}}),created=await f.api.create(jobInput(),f.owner);
  await f.api.generate(created.job.id,{expectedVersion:created.job.version,requestId:'failed-generate'},f.owner);
  const job=await terminal(f.api,created.job.id,f.owner);assert.equal(job.state,'failed');assert.equal(f.source(),original);assert.equal(f.calls.validate.length,0);
  assert.equal(JSON.stringify(job).includes(secret),false);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
  for(const table of ['training_coach_rules','knowledge'])if(f.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))assert.equal(f.db.prepare('SELECT count(*) n FROM '+table).get().n,0);
});

async function ready(f){
  const created=await f.api.create(jobInput(),f.owner);await f.api.generate(created.job.id,{expectedVersion:created.job.version,requestId:'synthetic-generate-1'},f.owner);
  const job=await terminal(f.api,created.job.id,f.owner);assert.equal(job.state,'ready',job.lastError);return job;
}

test('validated bytes stay isolated until an owner confirms the exact current patch, then apply and rollback are real reversible file operations',async t=>{
  const f=harness(t),job=await ready(f);assert.equal(f.source(),original);assert.equal(f.calls.propose.length,1);assert.equal(f.calls.validate.length,1);assert.match(job.patchHash,/^[a-f0-9]{64}$/);
  for(const input of [{expectedVersion:job.version,patchHash:job.patchHash,confirm:false},{expectedVersion:job.version-1,patchHash:job.patchHash,confirm:true},
    {expectedVersion:job.version,patchHash:'0'.repeat(64),confirm:true}])await assert.rejects(Promise.resolve().then(()=>f.api.apply(job.id,input,f.owner)),error=>[400,409].includes(error.status));
  assert.equal(f.source(),original);
  const applied=(await f.api.apply(job.id,{expectedVersion:job.version,patchHash:job.patchHash,confirm:true},f.owner)).job;
  assert.equal(applied.state,'applied-pending-restart');assert.equal(f.source(),replacement);assert.match(readFileSync(join(f.rootDir,'dist','index.html'),'utf8'),/Synthetic candidate/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);
  const reverted=(await f.api.rollback(job.id,{expectedVersion:applied.version,confirm:true},f.owner)).job;assert.equal(reverted.state,'rolled-back');assert.equal(f.source(),original);
});

test('a source change after validation prevents applying an old reviewed patch rather than overwriting new work',async t=>{
  const f=harness(t),job=await ready(f),later="export const syntheticRepairValue = () => 'changed-by-another-editor';\n";writeFileSync(join(f.rootDir,target),later);
  await assert.rejects(Promise.resolve().then(()=>f.api.apply(job.id,{expectedVersion:job.version,patchHash:job.patchHash,confirm:true},f.owner)),error=>error.status===409);
  assert.equal(f.source(),later);
});

for(const [name,mutate] of [
  ['the baseline regression already passes',value=>Object.assign(value.report.beforeRegression,{exitCode:0,passed:true,fail:0,assertionFailure:false})],
  ['baseline failure is not a reproduced assertion failure',value=>{value.report.beforeRegression.assertionFailure=false;}],
  ['candidate regression fails',value=>Object.assign(value.report.afterRegression,{exitCode:1,passed:false,fail:1})],
  ['the full suite reports zero tests',value=>Object.assign(value.report.fullTests,{tests:0,pass:0})],
  ['a trusted baseline test fails',value=>Object.assign(value.report.baselineTests,{exitCode:1,passed:false,fail:1})],
  ['the build was interrupted',value=>Object.assign(value.report.build,{exitCode:null,signal:'SIGTERM',timedOut:true})],
  ['validation used a network or mounted production data',value=>Object.assign(value.report.isolation,{network:'default',productionDataMounted:true})],
  ['the test process ran as root',value=>{value.report.isolation.testUid=0;}],
  ['the build artifact belongs to a different proposal',value=>{value.artifact.proposalDigest='0'.repeat(64);}],
  ['the build manifest does not match the actual artifact bytes',value=>{value.artifact.distManifest[0].sha256='0'.repeat(64);}],
])test('a success flag alone cannot make a patch ready when '+name,async t=>{
  const f=harness(t,{validate:(_input,evidence)=>{mutate(evidence);return evidence;}}),created=await f.api.create(jobInput(),f.owner);
  await f.api.generate(created.job.id,{expectedVersion:created.job.version,requestId:'invalid-evidence'},f.owner);const job=await terminal(f.api,created.job.id,f.owner);
  assert.notEqual(job.state,'ready');assert.ok(['failed','blocked'].includes(job.state));assert.equal(f.source(),original);assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);
});

test('a repeated generation request does not run the model or isolated validation a second time',async t=>{
  const f=harness(t),job=await ready(f);await f.api.generate(job.id,{expectedVersion:job.version,requestId:'synthetic-generate-1'},f.owner);
  assert.equal(f.calls.propose.length,1);assert.equal(f.calls.validate.length,1);assert.equal(f.source(),original);
});

test('an unavailable sandbox is a blocked capability and never falls back to running candidate code on the host',async t=>{
  const f=harness(t,{capabilities:async()=>({...(await capabilities()),canRunSandbox:false,canApply:false,reasons:['合成环境：隔离执行器不可用']})}),created=await f.api.create(jobInput(),f.owner);
  const result=await f.api.generate(created.job.id,{expectedVersion:created.job.version,requestId:'sandbox-unavailable'},f.owner);
  const job=['new','generating','testing'].includes(result.job.state)?await terminal(f.api,created.job.id,f.owner):result.job;
  assert.equal(job.state,'blocked');assert.equal(f.source(),original);assert.equal(f.calls.validate.length,0);
});

test('apply rereads current owner membership and disabled state after validation instead of trusting the generating actor',async t=>{
  const f=harness(t),job=await ready(f),input={expectedVersion:job.version,patchHash:job.patchHash,confirm:true};
  await assert.rejects(Promise.resolve().then(()=>f.api.apply(job.id,input,{...f.support,role:'owner'})),error=>error.status===403);
  f.members.delete(f.owner.id);await assert.rejects(Promise.resolve().then(()=>f.api.apply(job.id,input,f.owner)),error=>error.status===403);
  f.members.add(f.owner.id);f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.owner.id);
  await assert.rejects(Promise.resolve().then(()=>f.api.apply(job.id,input,f.owner)),error=>error.status===401);assert.equal(f.source(),original);
});

test('a reconstructed service confirms applied hashes after restart while modified applied bytes cannot be labelled active',async t=>{
  for(const tamper of [false,true]){
    const f=harness(t),job=await ready(f);await f.api.apply(job.id,{expectedVersion:job.version,patchHash:job.patchHash,confirm:true},f.owner);
    if(tamper)writeFileSync(join(f.rootDir,target),"export const syntheticRepairValue = () => 'later-edit';\n");
    const restored=await f.reopen(),current=(await restored.get(job.id,f.owner)).job;
    if(tamper){assert.notEqual(current.state,'applied');assert.match(f.source(),/later-edit/);}
    else {assert.equal(current.state,'applied');assert.equal(f.source(),replacement);}
  }
});

test('production-like data and credentials placed outside selected source never enter the proposal request or public job log',async t=>{
  const canaries=['syntheticBuyerPrivateCanary','syntheticEnvironmentCredentialCanary','syntheticDPAPIPrivateCanary'],f=harness(t);
  mkdirSync(join(f.rootDir,'data'));writeFileSync(join(f.rootDir,'data','store.sqlite'),canaries[0]);writeFileSync(join(f.rootDir,'.env'),canaries[1]);writeFileSync(join(f.rootDir,'model-key.dpapi.json'),canaries[2]);
  f.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('private-live-chat','Private buyer',null,'seat-presale','human',0,now());
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('private-live-message','private-live-chat','buyer',canaries[0],'{}',now());
  const before=f.db.prepare('SELECT * FROM messages').all(),job=await ready(f),visible=JSON.stringify({proposals:f.calls.propose,job,list:await f.api.list(f.owner)});
  for(const value of canaries)assert.equal(visible.includes(value),false);assert.deepEqual(f.db.prepare('SELECT * FROM messages').all(),before);assert.equal(f.source(),original);
});

test('closing during validation aborts the job and a late successful result cannot become ready after reconstruction',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),f=harness(t,{validate:(input,evidence)=>{entered.resolve({signal:input.signal,evidence});return release.promise;}});
  const created=await f.api.create(jobInput(),f.owner);await f.api.generate(created.job.id,{expectedVersion:created.job.version,requestId:'close-during-validation'},f.owner);
  const active=await entered.promise;
  try{
    const closing=f.api.close();assert.equal(active.signal.aborted,true);release.resolve(active.evidence);await closing;
    const restored=await f.reopen(),job=(await restored.get(created.job.id,f.owner)).job;
    assert.ok(['failed','blocked'].includes(job.state));assert.equal(f.source(),original);
  }finally{release.resolve(active.evidence);}
});

test('revoking membership during proposal or validation blocks a late result and does not expose the private task',async t=>{
  for(const phase of ['proposal','validation']){
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    const f=harness(t,phase==='proposal'?{propose:input=>{entered.resolve(patchFor(input.files));return release.promise;}}
      :{validate:(_input,evidence)=>{entered.resolve(evidence);return release.promise;}});
    const created=await f.api.create(jobInput(),f.owner);await f.api.generate(created.job.id,{expectedVersion:created.job.version,requestId:'revoke-during-'+phase},f.owner);
    const result=await entered.promise;
    try{
      f.members.delete(f.owner.id);await assert.rejects(f.api.get(created.job.id,f.owner),error=>error.status===403);release.resolve(result);
      const deadline=Date.now()+5000;let raw;
      do {raw=JSON.parse(f.db.prepare('SELECT payload FROM code_repair_jobs WHERE id=?').get(created.job.id).payload);if(!['generating','testing'].includes(raw.state))break;await new Promise(resolve=>setTimeout(resolve,5));}while(Date.now()<deadline);
      assert.equal(raw.state,'blocked');assert.equal(f.source(),original);if(phase==='proposal')assert.equal(f.calls.validate.length,0);
    }finally{release.resolve(result);f.members.add(f.owner.id);}
  }
});

test('two jobs awaiting capability checks cannot both enter generation through the single-runner slot',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),proposalRelease=Promise.withResolvers();let checks=0;
  const f=harness(t,{capabilities:async()=>{checks++;if(checks===2)entered.resolve();await release.promise;return capabilities();},propose:()=>proposalRelease.promise});
  const first=await f.api.create(jobInput(),f.owner),second=await f.api.create(jobInput({requestId:'synthetic-create-2'}),f.owner);
  const one=f.api.generate(first.job.id,{expectedVersion:first.job.version,requestId:'parallel-generate-one'},f.owner),two=f.api.generate(second.job.id,{expectedVersion:second.job.version,requestId:'parallel-generate-two'},f.owner);
  try{
    await entered.promise;release.resolve();const results=await Promise.allSettled([one,two]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(results.filter(result=>result.status==='rejected'&&result.reason.status===409).length,1);
    assert.equal(f.calls.propose.length,1);
  }finally{release.resolve();proposalRelease.resolve(f.calls.propose[0]?patchFor(f.calls.propose[0].files):null);await Promise.allSettled([one,two]);}
});

test('a completed apply journal recovers a ready database row after the file commit happened before its database save',async t=>{
  const f=harness(t),job=await ready(f);await f.api.apply(job.id,{expectedVersion:job.version,patchHash:job.patchHash,confirm:true},f.owner);assert.equal(f.source(),replacement);
  const persisted=JSON.parse(f.db.prepare('SELECT payload FROM code_repair_jobs WHERE id=?').get(job.id).payload);
  persisted.state='ready';persisted.version=job.version;delete persisted.appliedAt;
  f.db.prepare('UPDATE code_repair_jobs SET payload=? WHERE id=?').run(JSON.stringify(persisted),job.id);
  const restored=await f.reopen(),recovered=(await restored.get(job.id,f.owner)).job;assert.equal(recovered.state,'applied');assert.equal(f.source(),replacement);
  const reverted=(await restored.rollback(job.id,{expectedVersion:recovered.version,confirm:true},f.owner)).job;assert.equal(reverted.state,'rolled-back');assert.equal(f.source(),original);
});

test('a completed filesystem rollback is reconciled on restart even when the database still reports an applied job',async t=>{
  const f=harness(t),job=await ready(f);await f.api.apply(job.id,{expectedVersion:job.version,patchHash:job.patchHash,confirm:true},f.owner);
  const persisted=JSON.parse(f.db.prepare('SELECT payload FROM code_repair_jobs WHERE id=?').get(job.id).payload),files=createCodeRepairFiles({rootDir:f.rootDir,jobsRoot:f.jobsDir});
  files.rollback({jobDir:persisted.jobDir});assert.equal(f.source(),original);
  const restored=await f.reopen(),recovered=(await restored.get(job.id,f.owner)).job;assert.equal(recovered.state,'rolled-back');assert.equal(f.source(),original);
});

// Tests are added against the orchestrator's runner-report contract, not an
// invented `passed: true` flag. All workspaces, identities and proposals here
// are synthetic; neither the real source tree nor live reception is executed.
