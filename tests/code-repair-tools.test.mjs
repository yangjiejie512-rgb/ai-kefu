import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createCodeRepairFiles} from '../server/code-repair-files.mjs';
import {recoverLastCodeRepair} from '../scripts/recover-code-repair.mjs';
import {prepareCodeRepair} from '../scripts/prepare-code-repair.mjs';

const target='shared/product-shopping-intent.mjs';
function fixture(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'support-repair-tools-')),root=path.join(base,'app'),jobs=path.join(root,'data','code-repairs');
  const write=(relative,value)=>{const file=path.join(root,...relative.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);};
  const read=relative=>fs.readFileSync(path.join(root,...relative.split('/')),'utf8');
  for(const [name,value]of Object.entries({'package.json':'{"type":"module"}','package-lock.json':'{"lockfileVersion":3}','vite.config.js':'export default {};','index.html':'<div/>',[target]:'export const synthetic=1;\n','tests/trusted.test.mjs':'// trusted baseline','dist/index.html':'<p>before</p>','data/store.sqlite':'CUSTOMER DATA NEVER OPENED BY RECOVERY','data/model-key.dpapi.json':'SYNTHETIC-SECRET-NEVER-LOGGED'}))write(name,value);
  let now=Date.parse('2026-11-30T12:00:00Z');const clock=()=>now;
  function apply(id,value){
    const jobDir=path.join(jobs,id),files=createCodeRepairFiles({rootDir:root,jobsRoot:jobs,clock}),snapshot=files.snapshot({jobDir,selectedPaths:[target]}),proposal={files:[{path:target,baseSha256:files.readSelected(snapshot)[0].sha256,edits:[{old:read(target),new:'export const synthetic='+value+';\n'}]}],regressionTest:{name:'synthetic',content:'// isolated regression fixture'}};
    const normalized=files.validateProposal(snapshot,proposal),distDir=path.join(jobDir,'artifact','dist');fs.mkdirSync(distDir,{recursive:true});fs.writeFileSync(path.join(distDir,'index.html'),'<p>candidate '+value+'</p>');files.apply(snapshot,proposal,{validated:true,proposalDigest:normalized.digest,baselineDigest:snapshot.digest,distDir,distManifest:files.inspectDist({jobDir,distDir})});return jobDir;
  }
  t.after(()=>{const absolute=path.resolve(base),temp=path.resolve(os.tmpdir());assert.ok(absolute.startsWith(temp+path.sep)&&path.basename(absolute).startsWith('support-repair-tools-'));fs.rmSync(absolute,{recursive:true,force:true});});
  return {root,jobs,clock,advance:()=>{now+=1000;},read,write,apply};
}

test('standalone recovery restores the most recent application only and leaves customer DB/keys unchanged',t=>{
  const f=fixture(t),first=f.apply('first-job',2);f.advance();const second=f.apply('second-job',3);
  const result=recoverLastCodeRepair({rootDir:f.root,clock:f.clock});assert.equal(result.restored,true);assert.equal(result.jobId,'second-job');assert.equal(f.read(target),'export const synthetic=2;\n');assert.equal(f.read('dist/index.html'),'<p>candidate 2</p>');assert.equal(JSON.parse(fs.readFileSync(path.join(first,'apply.json'))).state,'applied-pending-restart');assert.equal(JSON.parse(fs.readFileSync(path.join(second,'apply.json'))).state,'rolled-back');
  assert.equal(f.read('data/store.sqlite'),'CUSTOMER DATA NEVER OPENED BY RECOVERY');assert.equal(f.read('data/model-key.dpapi.json'),'SYNTHETIC-SECRET-NEVER-LOGGED');assert.equal(result.logSaved,true);const log=f.read('logs/code-repair-recovery.log');assert.match(log,/second-job/);assert.doesNotMatch(log,/SYNTHETIC-SECRET|CUSTOMER DATA|beforeSha256|afterSha256/);
});

test('an interrupted applying journal can be restored without requiring a running app or database connection',t=>{
  const f=fixture(t),job=f.apply('interrupted-job',2),journal=JSON.parse(fs.readFileSync(path.join(job,'apply.json')));journal.state='applying';fs.writeFileSync(path.join(job,'apply.json'),JSON.stringify(journal));
  const result=recoverLastCodeRepair({rootDir:f.root});assert.equal(result.restored,true);assert.equal(f.read(target),'export const synthetic=1;\n');assert.equal(f.read('dist/index.html'),'<p>before</p>');
});

test('the latest partially restored rolling-back task resumes instead of rolling back an older application',t=>{
  const f=fixture(t),older=f.apply('older-applied-job',2);f.advance();const latest=f.apply('latest-half-restored-job',3),journalPath=path.join(latest,'apply.json'),journal=JSON.parse(fs.readFileSync(journalPath));
  journal.state='rolling-back';journal.rollbackStartedAt=new Date(f.clock()).toISOString();fs.writeFileSync(journalPath,JSON.stringify(journal));
  f.write(target,'export const synthetic=2;\n');
  assert.equal(f.read('dist/index.html'),'<p>candidate 3</p>');
  const result=recoverLastCodeRepair({rootDir:f.root,clock:f.clock});assert.equal(result.jobId,'latest-half-restored-job');assert.equal(result.restored,true);assert.equal(f.read(target),'export const synthetic=2;\n');assert.equal(f.read('dist/index.html'),'<p>candidate 2</p>');assert.equal(JSON.parse(fs.readFileSync(journalPath)).state,'rolled-back');assert.equal(JSON.parse(fs.readFileSync(path.join(older,'apply.json'))).state,'applied-pending-restart');assert.match(f.read('logs/code-repair-recovery.log'),/"previousState":"rolling-back"/);
});

test('recovery refuses source/dist changes after apply and never falls back to an older recoverable job',t=>{
  for(const changed of [target,'dist/index.html']){const f=fixture(t);f.apply('older-job',2);f.advance();f.apply('newest-job',3);f.write(changed,'LATER USER CHANGE');assert.throws(()=>recoverLastCodeRepair({rootDir:f.root}),error=>error.code==='CODE_REPAIR_ROLLBACK_CONFLICT');assert.equal(f.read(changed),'LATER USER CHANGE');assert.equal(JSON.parse(fs.readFileSync(path.join(f.jobs,'older-job','apply.json'))).state,'applied-pending-restart');assert.match(f.read('logs/code-repair-recovery.log'),/CODE_REPAIR_ROLLBACK_CONFLICT/);}
});

test('missing records are an honest no-op while damaged records and ambiguous latest timestamps stop recovery',t=>{
  const f=fixture(t);assert.deepEqual(recoverLastCodeRepair({rootDir:f.root}),{ok:true,restored:false,logSaved:true});
  const first=f.apply('first-job',2);f.apply('same-time-job',3);assert.throws(()=>recoverLastCodeRepair({rootDir:f.root}),/时间相同/);assert.equal(f.read(target),'export const synthetic=3;\n');
  fs.writeFileSync(path.join(first,'apply.json'),'{not JSON');assert.throws(()=>recoverLastCodeRepair({rootDir:f.root}),/记录损坏/);assert.equal(f.read(target),'export const synthetic=3;\n');
});

test('recovery rejects linked journals/directories and hardlinks rather than following out-of-scope backups',t=>{
  const f=fixture(t),job=f.apply('linked-job',2),journal=path.join(job,'apply.json'),outside=path.join(path.dirname(f.root),'outside-journal.json');fs.copyFileSync(journal,outside);fs.unlinkSync(journal);fs.linkSync(outside,journal);
  assert.throws(()=>recoverLastCodeRepair({rootDir:f.root}),/独立文件/);assert.equal(f.read(target),'export const synthetic=2;\n');fs.unlinkSync(journal);fs.copyFileSync(outside,journal);
  const linked=path.join(f.jobs,'linked-external');try{fs.symlinkSync(path.dirname(f.root),linked,process.platform==='win32'?'junction':'dir');}catch(error){if(['EPERM','EACCES'].includes(error.code)){t.diagnostic('Host does not allow creating junction fixture');return;}throw error;}
  assert.throws(()=>recoverLastCodeRepair({rootDir:f.root}),/链接/);assert.equal(f.read(target),'export const synthetic=2;\n');
});

test('prepare delegates to the actual runner prepare method and only reports success when image availability is verified',async t=>{
  const f=fixture(t),calls=[];const createRunner=options=>{calls.push(options);return {prepare:async()=>({available:true,imageId:'synthetic-image-not-returned'})};};
  assert.deepEqual(await prepareCodeRepair({rootDir:f.root,createRunner}),{ok:true,available:true});assert.deepEqual(calls,[{rootDir:f.root,jobsDir:f.jobs}]);
  await assert.rejects(prepareCodeRepair({rootDir:f.root,createRunner:()=>({prepare:async()=>({available:false})})}),/尚未可用/);
  await assert.rejects(prepareCodeRepair({rootDir:f.root,createRunner:()=>({prepare:async()=>{throw Error('Docker is unavailable');}})}),/Docker is unavailable/);
  await assert.rejects(prepareCodeRepair({rootDir:'relative-project',createRunner}),/项目文件夹/);
});
