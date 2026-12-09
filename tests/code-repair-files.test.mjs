import test from'node:test';
import assert from'node:assert/strict';
import * as fs from'node:fs';
import os from'node:os';
import path from'node:path';
import {createCodeRepairFiles}from'../server/code-repair-files.mjs';

const target='shared/product-shopping-intent.mjs',second='server/product-stock.mjs';
function fixture(t,{io=fs}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'support-code-files-')),root=path.join(dir,'app');fs.mkdirSync(root);
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(name,value)=>{const file=path.join(root,...name.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);};
  for(const name of ['server','shared','src','tests'])fs.mkdirSync(path.join(root,name));
  for(const [name,value]of Object.entries({'package.json':'{"type":"module","scripts":{"test":"node --test tests/*.test.mjs","build":"vite build"}}','package-lock.json':'{"lockfileVersion":3}','vite.config.js':'export default {};','index.html':'<div id="root"></div>',[target]:'export const result = 1;\n',[second]:'export const stock = 1;\n','tests/trusted.test.mjs':'// trusted baseline test\n','dist/index.html':'<p>original</p>','data/store.sqlite':'NEW CUSTOMER ORDERS','data/model-key.dpapi.json':'PRIVATE_KEY','logs/private.log':'PRIVATE_LOG','.env':'PRIVATE_ENV','maintenance/code-repair/runner.mjs':'// trusted runner'}))write(name,value);
  const jobs=path.join(root,'data','code-repairs'),files=createCodeRepairFiles({rootDir:root,jobsRoot:jobs,fsImpl:io,clock:()=>Date.parse('2026-11-30T12:00:00Z')}),jobDir=path.join(jobs,'job-one');
  const snapshot=selectedPaths=>files.snapshot({jobDir,selectedPaths:selectedPaths||[target]});
  const proposal=base=>({files:[{path:target,baseSha256:base.manifest.find(row=>row.path===target).sha256,edits:[{old:'result = 1',new:'result = 2'}]}],regressionTest:{name:'result is two',content:"import test from 'node:test';import assert from 'node:assert/strict';test('result',()=>assert.equal(2,2));\n"}});
  function artifact(base,input){const prepared=files.validateProposal(base,input),candidate=files.materialize(base,prepared,{jobDir}),distDir=path.join(jobDir,'artifact','dist');fs.mkdirSync(distDir,{recursive:true});fs.writeFileSync(path.join(distDir,'index.html'),'<p>verified candidate</p>');return {prepared,candidate,artifact:{validated:true,proposalDigest:prepared.digest,baselineDigest:base.digest,distDir,distManifest:files.inspectDist({jobDir,distDir})}};}
  return {root,dir,jobs,jobDir,write,files,snapshot,proposal,artifact,read:name=>fs.readFileSync(path.join(root,...name.split('/')),'utf8')};
}

test('catalog offers only fixed existing business files and never auth, app, source of repair or package/test files',t=>{
  const f=fixture(t);for(const name of ['server/access.mjs','server/app.mjs','server/store.mjs','server/index.mjs','server/code-repair-files.mjs','server/erp/kuaimai-inventory.mjs'])f.write(name,'// protected');
  const names=f.files.catalog().map(row=>row.path);assert.ok(names.includes(target));assert.ok(names.includes(second));assert.equal(names.some(name=>/access\.mjs|app\.mjs|store\.mjs|index\.mjs|code-repair|package|tests\//.test(name)),false);
  assert.equal(f.files.catalog().find(row=>row.path===target).label,'买家购物偏好与换款识别');
});

test('baseline copies trusted sources, tests and runner but excludes every live database, key, log and environment',t=>{
  const f=fixture(t),base=f.snapshot();
  assert.ok(base.manifest.some(row=>row.path==='tests/trusted.test.mjs'));assert.ok(base.manifest.some(row=>row.path==='maintenance/code-repair/runner.mjs'));
  for(const name of ['data/store.sqlite','data/model-key.dpapi.json','logs/private.log','.env','dist/index.html'])assert.equal(fs.existsSync(path.join(base.baselineDir,...name.split('/'))),false,name);
  assert.deepEqual(f.files.readSelected(base).map(row=>row.path),[target]);assert.match(f.files.readSelected(base)[0].content,/result = 1/);
});

test('fixed preparation and recovery launchers plus regular regression fixtures are read-only baseline inputs',t=>{
  const f=fixture(t);for(const name of ['恢复上次程序.cmd','准备程序修复.cmd'])f.write(name,'@echo off\r\nrem trusted recovery entry\r\n');
  f.write('scripts/fixtures/office-client-schema1.zip',Buffer.from('synthetic ZIP bytes'));f.write('tests/fixtures/case.json','{"fixture":true}');f.write('deploy/private-build.zip',Buffer.from('not source'));
  const base=f.snapshot(),names=base.manifest.map(row=>row.path),editable=f.files.catalog().map(row=>row.path);
  for(const name of ['恢复上次程序.cmd','准备程序修复.cmd','scripts/fixtures/office-client-schema1.zip','tests/fixtures/case.json']){assert.ok(names.includes(name),name);assert.equal(editable.includes(name),false,name);assert.ok(fs.existsSync(path.join(base.baselineDir,name)),name);}
  assert.equal(names.includes('deploy/private-build.zip'),false);assert.equal(names.some(name=>name.startsWith('data/')||name.startsWith('logs/')||name==='.env'),false);
});

test('a minimal source project may omit optional directories while build manifests remain mandatory',t=>{
  const f=fixture(t);fs.rmSync(path.join(f.root,'server'),{recursive:true});fs.rmSync(path.join(f.root,'src'),{recursive:true});assert.ok(f.snapshot().digest);
  const other=fixture(t);fs.unlinkSync(path.join(other.root,'package-lock.json'));assert.throws(()=>other.snapshot(),/构建文件/);
});

test('path aliases, traversal, absolute drives, UNC and files outside the user selection cannot become a patch',t=>{
  const f=fixture(t),base=f.snapshot(),good=f.proposal(base);
  for(const name of ['../shared/product-shopping-intent.mjs','C:/Windows/x.mjs','C:x.mjs','//server/share/x','shared\\product-shopping-intent.mjs','shared/product-shopping-intent.mjs:stream','shared/product-shopping-intent.mjs.','shared/Product-shopping-intent.mjs','server/access.mjs',second])assert.throws(()=>f.files.validateProposal(base,{...good,files:[{...good.files[0],path:name}]}),name);
  assert.throws(()=>f.files.snapshot({jobDir:path.join(f.jobs,'..','escape'),selectedPaths:[target]}),/目录/);
  assert.throws(()=>createCodeRepairFiles({rootDir:f.root,jobsRoot:path.join(f.root,'shared','jobs')}),/源码/);
});

test('replacement text is uniquely anchored in immutable original bytes and overlapping edits are rejected',t=>{
  const f=fixture(t),base=f.snapshot(),good=f.proposal(base);
  assert.equal(f.files.validateProposal(base,good).files[0].content,'export const result = 2;\n');
  for(const edits of [[{old:'not present',new:'x'}],[{old:'result = 1',new:'x'},{old:'1;',new:'y'}],[{old:'result = 1',new:'result = 1'}]])assert.throws(()=>f.files.validateProposal(base,{...good,files:[{...good.files[0],edits}]}));
  assert.throws(()=>f.files.validateProposal(base,{...good,files:[{...good.files[0],baseSha256:'0'.repeat(64)}]}),/版本/);
  const duplicate=fixture(t);duplicate.write(target,'const result=1; const result=1;');const b=duplicate.snapshot(),p=duplicate.proposal(b);p.files[0].edits=[{old:'result=1',new:'result=2'}];assert.throws(()=>duplicate.files.validateProposal(b,p),/一次/);
});

test('file, edit, patch-character and separate regression-test budgets are enforced',t=>{
  const f=fixture(t),base=f.snapshot(),good=f.proposal(base);
  assert.throws(()=>f.files.validateProposal(base,{...good,files:Array(7).fill(good.files[0])}));
  assert.throws(()=>f.files.validateProposal(base,{...good,files:[{...good.files[0],edits:Array(7).fill(good.files[0].edits[0])}]}));
  assert.throws(()=>f.files.validateProposal(base,{...good,files:[{...good.files[0],edits:[{old:'result = 1',new:'新'.repeat(64001)}]}]}),/超过限制/);
  assert.throws(()=>f.files.validateProposal(base,{...good,regressionTest:{name:'too long',content:'a'.repeat(20001)}}),/测试/);
});

test('materialization changes a new candidate only, preserves trusted baseline tests and creates a server-named regression',t=>{
  const f=fixture(t),base=f.snapshot(),p=f.proposal(base),normal=f.files.validateProposal(base,p),candidate=f.files.materialize(base,normal);
  assert.equal(f.read(target),'export const result = 1;\n');assert.equal(fs.readFileSync(path.join(candidate.candidateDir,target),'utf8'),'export const result = 2;\n');
  assert.equal(fs.readFileSync(path.join(candidate.candidateDir,'tests/trusted.test.mjs'),'utf8'),f.read('tests/trusted.test.mjs'));
  assert.equal(candidate.regressionTestPath,normal.regressionTestPath);assert.ok(candidate.regressionTestPath.startsWith('tests/code-repair-regression-'));
});

test('source, trusted test, lockfile or built-artifact drift blocks apply before changing any live file',t=>{
  for(const name of [target,'tests/trusted.test.mjs','package-lock.json']){const f=fixture(t),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p);f.write(name,f.read(name)+'\nmanual edit');assert.throws(()=>f.files.apply(base,p,a.artifact),error=>error.code==='CODE_REPAIR_CONFLICT');assert.match(f.read('dist/index.html'),/original/);}
  const f=fixture(t),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p);fs.writeFileSync(path.join(a.artifact.distDir,'index.html'),'changed after verification');assert.throws(()=>f.files.apply(base,p,a.artifact),error=>error.code==='CODE_REPAIR_CONFLICT');assert.match(f.read(target),/result = 1/);
});

test('verifySnapshot accepts unchanged baseline and rejects any source or dist drift',t=>{
  for(const name of [target,'tests/trusted.test.mjs','dist/index.html']){const f=fixture(t),base=f.snapshot();assert.equal(f.files.verifySnapshot(base),true);f.write(name,f.read(name)+'\nchanged');assert.throws(()=>f.files.verifySnapshot(base),error=>error.code==='CODE_REPAIR_CONFLICT');}
});

test('a matching verified artifact applies source, a new regression and dist, then rollback restores only those files',t=>{
  const f=fixture(t),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p);f.write('data/store.sqlite','CUSTOMER ORDERS RECEIVED AFTER SNAPSHOT');
  const applied=f.files.apply(base,p,a.artifact);assert.equal(applied.state,'applied-pending-restart');assert.match(f.read(target),/result = 2/);assert.match(f.read('dist/index.html'),/verified candidate/);assert.equal(f.files.checkActivation({jobDir:f.jobDir}).sameAppliedHashes,true);
  assert.equal(f.read('data/store.sqlite'),'CUSTOMER ORDERS RECEIVED AFTER SNAPSHOT');assert.equal(f.read('.env'),'PRIVATE_ENV');
  const restored=f.files.rollback({jobDir:f.jobDir});assert.equal(restored.state,'rolled-back');assert.match(f.read(target),/result = 1/);assert.match(f.read('dist/index.html'),/original/);assert.equal(fs.existsSync(path.join(f.root,a.candidate.regressionTestPath)),false);
  assert.equal(f.read('data/store.sqlite'),'CUSTOMER ORDERS RECEIVED AFTER SNAPSHOT');assert.equal(f.read('data/model-key.dpapi.json'),'PRIVATE_KEY');assert.equal(f.files.rollback({jobDir:f.jobDir}).state,'rolled-back');
});

test('rollback refuses later human changes to an applied source or dist instead of overwriting them',t=>{
  for(const name of [target,'dist/index.html']){const f=fixture(t),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p);f.files.apply(base,p,a.artifact);f.write(name,'LATER HUMAN CHANGE');assert.throws(()=>f.files.rollback({jobDir:f.jobDir}),error=>error.code==='CODE_REPAIR_ROLLBACK_CONFLICT');assert.equal(f.read(name),'LATER HUMAN CHANGE');assert.equal(f.files.checkActivation({jobDir:f.jobDir}).sameAppliedHashes,false);}
});

test('a failed second source rename restores the first file, original dist and added test from durable backups',t=>{
  let armed=false;const io={...fs,renameSync(from,to){if(armed&&to.endsWith(path.join('server','product-stock.mjs'))){armed=false;throw Error('synthetic rename failure');}return fs.renameSync(from,to);}};
  const f=fixture(t,{io}),base=f.snapshot([target,second]),p=f.proposal(base);p.files.push({path:second,baseSha256:base.manifest.find(row=>row.path===second).sha256,edits:[{old:'stock = 1',new:'stock = 2'}]});const a=f.artifact(base,p);armed=true;
  assert.throws(()=>f.files.apply(base,p,a.artifact),/synthetic rename failure/);assert.match(f.read(target),/result = 1/);assert.match(f.read(second),/stock = 1/);assert.match(f.read('dist/index.html'),/original/);assert.equal(fs.existsSync(path.join(f.root,a.candidate.regressionTestPath)),false);assert.equal(JSON.parse(fs.readFileSync(path.join(f.jobDir,'apply.json'))).state,'rolled-back');
});

test('a staged-dist activation failure restores source and the original page without touching the customer database',t=>{
  let armed=false;const io={...fs,renameSync(from,to){if(armed&&path.basename(from)==='staged-dist'){armed=false;throw Error('synthetic dist activation failure');}return fs.renameSync(from,to);}};
  const f=fixture(t,{io}),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p);armed=true;assert.throws(()=>f.files.apply(base,p,a.artifact),/synthetic dist activation failure/);assert.match(f.read(target),/result = 1/);assert.match(f.read('dist/index.html'),/original/);assert.equal(f.read('data/store.sqlite'),'NEW CUSTOMER ORDERS');
});

test('an interrupted second-file rollback durably records recovery and a later retry completes expected mixed hashes',t=>{
  let armed=false;const io={...fs,renameSync(from,to){if(armed&&to.endsWith(path.join('server','product-stock.mjs'))){armed=false;throw Error('synthetic interrupted rollback');}return fs.renameSync(from,to);}};
  const f=fixture(t,{io}),base=f.snapshot([target,second]),p=f.proposal(base);p.files.push({path:second,baseSha256:base.manifest.find(row=>row.path===second).sha256,edits:[{old:'stock = 1',new:'stock = 2'}]});const a=f.artifact(base,p);f.files.apply(base,p,a.artifact);armed=true;
  assert.throws(()=>f.files.rollback({jobDir:f.jobDir}),/synthetic interrupted rollback/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.jobDir,'apply.json'))).state,'rolling-back');assert.match(f.read(target),/result = 1/);assert.match(f.read(second),/stock = 2/);assert.match(f.read('dist/index.html'),/verified candidate/);
  assert.equal(f.files.checkActivation({jobDir:f.jobDir}).state,'rolling-back');assert.equal(f.files.checkActivation({jobDir:f.jobDir}).sameAppliedHashes,false);
  const restarted=createCodeRepairFiles({rootDir:f.root,jobsRoot:f.jobs});assert.equal(restarted.rollback({jobDir:f.jobDir}).state,'rolled-back');assert.match(f.read(target),/result = 1/);assert.match(f.read(second),/stock = 1/);assert.match(f.read('dist/index.html'),/original/);assert.equal(fs.existsSync(path.join(f.root,a.candidate.regressionTestPath)),false);assert.equal(f.read('data/store.sqlite'),'NEW CUSTOMER ORDERS');
});

test('resuming an interrupted rollback still refuses a third-party hash instead of treating every mixed file as recoverable',t=>{
  let armed=false;const io={...fs,renameSync(from,to){if(armed&&to.endsWith(path.join('server','product-stock.mjs'))){armed=false;throw Error('synthetic interrupted rollback');}return fs.renameSync(from,to);}};
  const f=fixture(t,{io}),base=f.snapshot([target,second]),p=f.proposal(base);p.files.push({path:second,baseSha256:base.manifest.find(row=>row.path===second).sha256,edits:[{old:'stock = 1',new:'stock = 2'}]});const a=f.artifact(base,p);f.files.apply(base,p,a.artifact);armed=true;assert.throws(()=>f.files.rollback({jobDir:f.jobDir}),/interrupted/);
  f.write(target,'THIRD PARTY CHANGE DURING RECOVERY');assert.throws(()=>f.files.rollback({jobDir:f.jobDir}),error=>error.code==='CODE_REPAIR_ROLLBACK_CONFLICT');assert.equal(f.read(target),'THIRD PARTY CHANGE DURING RECOVERY');assert.match(f.read(second),/stock = 2/);assert.match(f.read('dist/index.html'),/verified candidate/);
});

test('a damaged backup is rejected before any live source is restored',t=>{
  const f=fixture(t),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p);f.files.apply(base,p,a.artifact);fs.writeFileSync(path.join(f.jobDir,'backup','source',target),'damaged');assert.throws(()=>f.files.rollback({jobDir:f.jobDir}),/备份损坏/);assert.match(f.read(target),/result = 2/);assert.match(f.read('dist/index.html'),/verified candidate/);
});

test('an active filesystem apply lock also blocks another file-service instance',t=>{
  const f=fixture(t),base=f.snapshot(),p=f.proposal(base),a=f.artifact(base,p),lock=path.join(f.jobs,'.code-repair-apply.lock');
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token:'synthetic-active-worker'}));
  const other=createCodeRepairFiles({rootDir:f.root,jobsRoot:f.jobs});
  assert.throws(()=>other.apply(base,p,a.artifact),error=>error.code==='CODE_REPAIR_BUSY');assert.match(f.read(target),/result = 1/);assert.match(f.read('dist/index.html'),/original/);
  fs.unlinkSync(lock);assert.equal(other.apply(base,p,a.artifact).state,'applied-pending-restart');assert.equal(fs.existsSync(lock),false);
});

test('linked or hard-linked source paths are never copied into a trusted baseline',t=>{
  const f=fixture(t),outside=path.join(f.dir,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'x.mjs'),'private outside');
  try{fs.symlinkSync(outside,path.join(f.root,'shared','junction'),process.platform==='win32'?'junction':'dir');}catch(error){if(['EPERM','EACCES'].includes(error.code)){t.skip('Host does not permit symlink creation');return;}throw error;}
  assert.throws(()=>f.snapshot(),/链接|联接/);
  const other=fixture(t);fs.linkSync(path.join(other.root,target),path.join(other.root,'shared','alias.mjs'));assert.throws(()=>other.snapshot(),/普通文件/);
});
