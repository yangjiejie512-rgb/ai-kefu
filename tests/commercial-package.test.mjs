import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {buildCommercialPackage,verifyCommercialPackage} from '../scripts/package-commercial.mjs';
import {openStore,readSettings} from '../server/store.mjs';

const requiredCloudFiles=[
  'ai-kefu-wechat.service','ai-kefu.env.example','ai-kefu.service','backup.mjs',
  'compose.yaml.example','Dockerfile','nginx-wechat-callback.conf.example',
  'nginx.conf.example','preflight.mjs','prepare-instance.mjs',
  'wechat-gateway.env.example','wechat-gateway.mjs','README.md',
  'maintenance-runner.py','maintenance-restore-check.mjs',
  'maintenance-capacity.service','maintenance-capacity.timer','maintenance-backup.service','maintenance-backup.timer',
  'chat-retention-runner.py','chat-retention.mjs','chat-retention-compact.mjs','enable-chat-retention.py','chat-retention.service','chat-retention.timer',
].map(file=>'deploy/cloud/'+file);
const requiredCloudDocs=['docs/cloud-rollout-plan.md','docs/portable-secret-storage.md'];

function fixture(t){
  const tempBase=path.resolve(tmpdir()),folder=fs.mkdtempSync(path.join(tempBase,'zhiyu-commercial-test-'));
  t.after(()=>{const target=path.resolve(folder);if(!target.startsWith(tempBase+path.sep)||!path.basename(target).startsWith('zhiyu-commercial-test-'))throw Error('Test cleanup path invalid');fs.rmSync(target,{recursive:true,force:true});});
  const sourceRoot=path.join(folder,'source'),outputParent=path.join(folder,'packages');
  const write=(relative,body)=>{const file=path.join(sourceRoot,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);};
  write('package.json',JSON.stringify({name:'package-test',version:'0.3.0'}));write('package-lock.json','{}');write('index.html','<html></html>');
  for(const file of ['src/main.jsx','server/index.mjs','shared/policy.mjs','tests/example.test.mjs'])write(file,'// public application source');
  write('dist/index.html','<html>__LOCAL_TOKEN__</html>');write('dist/assets/app.js','console.log("public app")');
  write('README.md','PRIVATE customer snapshot must never ship');write('VALIDATION.md','PRIVATE original merchant validation');
  write('docs/commercial-package.md','Generic customer setup instructions.');
  write('deploy/wechat-gateway/nginx.example.conf','server_name kf.example.com;');
  for(const file of [...requiredCloudFiles,...requiredCloudDocs])write(file,'Public deployment instructions: '+file);
  return {sourceRoot,outputParent,write,date:new Date('2026-11-25T07:02:03.000Z')};
}

test('commercial package copies only approved application assets and no customer database or credential files',t=>{
  const f=fixture(t);
  for(const file of ['data/store.sqlite','data/model-key.dpapi.json','data/channel-secrets.dpapi.json','data/users.json','logs/server.log','.env','cpolar.yml','deploy/wechat-gateway/private.env','server/accidental.dpapi.json','src/.env.local','server/backup.sqlite-wal','deploy/cloud/ai-kefu.env','deploy/cloud/master.key','deploy/cloud/bootstrap.token','deploy/cloud/private.mjs','deploy/cloud/deployment-tools.test.mjs','deploy/cloud/data/store.sqlite','deploy/cloud/logs/server.log'])f.write(file,'PRIVATE-DATA-SENTINEL');
  const result=buildCommercialPackage(f),manifest=JSON.parse(fs.readFileSync(path.join(result.directory,'MANIFEST.json')));
  assert.equal(path.basename(result.directory),'AI客服-销售安装包-20261125150203');assert.equal(result.kind,'commercial-clean');assert.equal(result.credentialsIncluded,false);assert.equal(result.customerDataIncluded,false);
  for(const row of manifest.files){assert.doesNotMatch(row.path,/(?:^|\/)data\/|\.sqlite|\.dpapi\.json|\.env(?!\.example$)|cpolar\.yml/);assert.equal(fs.readFileSync(path.join(result.directory,row.path)).includes(Buffer.from('PRIVATE')),false);}
  assert.equal(fs.existsSync(path.join(result.directory,'deploy/wechat-gateway/nginx.example.conf')),true);
  assert.deepEqual(manifest.files.filter(row=>row.path.startsWith('deploy/cloud/')).map(row=>row.path).sort(),[...requiredCloudFiles].sort());
  for(const file of requiredCloudDocs)assert.equal(fs.existsSync(path.join(result.directory,file)),true,file);
  assert.equal(fs.existsSync(path.join(result.directory,'data')),false);
  assert.match(fs.readFileSync(path.join(result.directory,'启动查看.cmd'),'utf8'),/SUPPORT_SEED_DEMO=0/);
  assert.match(fs.readFileSync(path.join(result.directory,'启动服务.sh'),'utf8'),/SUPPORT_SEED_DEMO=0/);
  assert.match(fs.readFileSync(path.join(result.directory,'README.md'),'utf8'),/没有预设用户名或密码/);
  assert.match(fs.readFileSync(path.join(result.directory,'README.md'),'utf8'),/不是Windows原生EXE/);
  assert.equal(verifyCommercialPackage(result.directory).verifiedFiles,manifest.files.length);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.sourceRoot,'docs/latest-commercial-package.json'))).directory,result.directory);
  assert.throws(()=>buildCommercialPackage(f),/不会覆盖/);
});

test('validation refuses changed files, unlisted customer data and merchant identifiers',t=>{
  const f=fixture(t),result=buildCommercialPackage(f),file=path.join(result.directory,'src/main.jsx'),original=fs.readFileSync(file);
  fs.writeFileSync(file,'changed');assert.throws(()=>verifyCommercialPackage(result.directory),/校验失败/);fs.writeFileSync(file,original);
  fs.mkdirSync(path.join(result.directory,'data'));fs.writeFileSync(path.join(result.directory,'data/store.sqlite'),'private');assert.throws(()=>verifyCommercialPackage(result.directory),/未允许/);
  const other=fixture(t);other.write('src/merchant.js',"export const appId='"+'wx'+'9988776655443322'+"';");assert.throws(()=>buildCommercialPackage(other),/AppID/);assert.equal(fs.existsSync(other.outputParent),false);
  const template=fixture(t);template.write('deploy/cloud/ai-kefu.env.example','APP_ID='+'wx'+'9988776655443322');assert.throws(()=>buildCommercialPackage(template),/AppID/);assert.equal(fs.existsSync(template.outputParent),false);
});

test('required cloud deployment files and migration instructions cannot silently disappear',t=>{
  for(const file of ['deploy/cloud/preflight.mjs','deploy/cloud/maintenance-runner.py','docs/portable-secret-storage.md']){
    const f=fixture(t);fs.unlinkSync(path.join(f.sourceRoot,file));
    assert.throws(()=>buildCommercialPackage(f),error=>error.message.includes('必需文件')&&error.message.includes(file));
    assert.equal(fs.existsSync(f.outputParent),false);
  }
});

test('isolated web build maps to dist without copying the source dist or private build files',t=>{
  const f=fixture(t),distRoot=path.resolve(f.outputParent,'../isolated-build');
  fs.mkdirSync(path.join(distRoot,'assets'),{recursive:true});
  fs.writeFileSync(path.join(distRoot,'index.html'),'<html>isolated build</html>');
  fs.writeFileSync(path.join(distRoot,'assets/app.js'),'console.log("isolated asset")');
  for(const relative of ['.env','master.key','data/private.json','logs/server.log','assets/model.dpapi.json']){
    const file=path.join(distRoot,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'PRIVATE-BUILD-SENTINEL');
  }
  const result=buildCommercialPackage({...f,distRoot}),manifest=JSON.parse(fs.readFileSync(path.join(result.directory,'MANIFEST.json')));
  assert.equal(fs.readFileSync(path.join(result.directory,'dist/index.html'),'utf8'),'<html>isolated build</html>');
  assert.equal(fs.readFileSync(path.join(result.directory,'dist/assets/app.js'),'utf8'),'console.log("isolated asset")');
  assert.equal(fs.readFileSync(path.join(f.sourceRoot,'dist/index.html'),'utf8'),'<html>__LOCAL_TOKEN__</html>');
  assert.deepEqual(manifest.files.filter(row=>row.path.startsWith('dist/')).map(row=>row.path).sort(),['dist/assets/app.js','dist/index.html']);
  assert.equal(manifest.files.some(row=>row.path.includes('isolated-build')),false);
  assert.equal(verifyCommercialPackage(result.directory).credentialsIncluded,false);
});

test('historical test deployment IPs become documentation addresses while local tests stay local',t=>{
  const f=fixture(t);f.write('tests/network.test.mjs',"const remote='https://203.0.113.10:8443';const local='127.0.0.1';const privateIp='192.168.1.1';");const result=buildCommercialPackage(f),copied=fs.readFileSync(path.join(result.directory,'tests/network.test.mjs'),'utf8');assert.doesNotMatch(copied,/83\.222\.41\.17/);assert.match(copied,/203\.0\.113\.10/);assert.match(copied,/127\.0\.0\.1/);assert.match(copied,/192\.168\.1\.1/);
});

test('clean runtime initialization creates only settings and seats, without example or customer records',t=>{
  const db=openStore(':memory:',false);t.after(()=>db.close());
  assert.equal(db.prepare('SELECT count(*) n FROM seats').get().n,2);assert.equal(!!readSettings(db).model,true);
  for(const table of ['products','knowledge','conversations','messages','channel_accounts','training_samples','fixed_replies'])assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0,table);
});
