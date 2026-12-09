import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {createTrainingDiagnostics} from '../server/training-diagnostics.mjs';

const at=Date.parse('2026-11-28T04:00:00Z'),iso=offset=>new Date(at+offset).toISOString();
const secret='sk-diagnostic-syntheticsecret00000000';
function fixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);
  for(const [id,role] of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'synthetic-unused-hash',0,iso(0),iso(0));
  db.exec(`CREATE TABLE wechat_connections(account_id TEXT PRIMARY KEY,enabled INTEGER,credential_ok INTEGER,relay_ok INTEGER,last_error TEXT);
    CREATE TABLE wechat_outbox(id TEXT PRIMARY KEY,account_id TEXT,status TEXT,created_at TEXT);`);
  createTrainingCoach({db,consult:async()=>assert.fail('Diagnostics must not invoke training'),clock:()=>at});
  let member=true,modelState={configured:true,model:'qwen3.7-flash',provider:'qwen'},modelReads=0;
  const config={db,isMember:()=>member,clock:()=>at,version:'0.3.20',getModelStatus:()=>{modelReads++;return modelState;}};
  const api=createTrainingDiagnostics(config),owner={id:'owner'};
  const account=(id,platform='wechat',enabled=1,credential=1,relay=1,error='')=>{
    db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,platform,'诊断合成店','','',iso(0),iso(0));
    if(platform==='wechat')db.prepare('INSERT INTO wechat_connections VALUES (?,?,?,?,?)').run(id,enabled,credential,relay,error);
  };
  const knowledge=(status='approved')=>db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('knowledge',null,'合成知识','已核实资料','店铺政策',status,iso(0),iso(0));
  const outbox=(id,accountId,status,offset=0)=>db.prepare('INSERT INTO wechat_outbox VALUES (?,?,?,?)').run(id,accountId,status,iso(offset));
  const message=(meta,offset=0)=>{
    if(!db.prepare('SELECT 1 FROM conversations WHERE id=?').get('conversation'))db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('conversation','合成买家',null,'seat-presale','ai',0,iso(0));
    db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('message-'+db.prepare('SELECT COUNT(*) n FROM messages').get().n,'conversation','assistant','PRIVATE-BUYER-TEXT',JSON.stringify(meta),iso(offset));
  };
  const session=id=>db.prepare('INSERT INTO training_coach_sessions VALUES (?,?,?,?,?,?,?,?)').run(id,'私人训练内容',null,null,'owner',0,iso(0),iso(0));
  const training=(id,sid,state,offset=0)=>db.prepare('INSERT INTO training_coach_messages VALUES (?,?,?,?,?,?,?,?)').run(id,sid,'user','PRIVATE-TRAINING-CONTENT',state,'request-'+id,JSON.stringify({error:secret}),iso(offset));
  t.after(()=>db.close());
  return {db,api,owner,config,account,knowledge,outbox,message,session,training,
    read:()=>api.read(owner),model:value=>{modelState=value;},membership:value=>{member=value;},modelReads:()=>modelReads};
}
const check=(report,id)=>{const item=report.checks.find(row=>row.id===id);assert.ok(item,'Missing check '+id);return item;};

test('diagnostics require a live member owner and ignore claimed roles',t=>{
  const f=fixture(t);
  assert.throws(()=>f.api.read(null),e=>e.status===401);
  assert.throws(()=>f.api.read({id:'missing',role:'owner'}),e=>e.status===401);
  assert.throws(()=>f.api.read({id:'support',role:'owner'}),e=>e.status===403);
  f.membership(false);assert.throws(()=>f.read(),e=>e.status===403);
  f.membership(true);f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run();
  assert.throws(()=>f.read(),e=>e.status===401);assert.equal(f.modelReads(),0);
});

test('the report is read-only and configuration is not claimed to prove model availability',t=>{
  const f=fixture(t);f.account('active');f.knowledge();
  const before=f.db.prepare('SELECT total_changes() AS n').get().n,report=f.read();
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n,before);
  assert.equal(report.checkedAt,iso(0));assert.equal(report.version,'0.3.20');assert.equal(report.overall,'ok');
  assert.equal(check(report,'model').status,'info');assert.match(check(report,'model').summary,/未验证余额.*权限.*连通/);
  assert.equal(check(report,'channel:active').status,'ok');assert.equal(check(report,'database').status,'ok');
  assert.deepEqual(report.capabilities,{automaticCodeRepair:false,automaticRuleApproval:false,transientTrainingRetry:true});
});

test('model status is whitelisted and arbitrary credential fields never enter the response',t=>{
  const f=fixture(t);f.knowledge();
  f.model({model:'qwen3.7-flash',provider:'qwen',configured:true,apiKey:secret,keySource:secret,privateError:secret});
  assert.doesNotMatch(JSON.stringify(f.read()),new RegExp(secret));
  f.model({model:secret,provider:secret,configured:true});
  assert.doesNotMatch(JSON.stringify(f.read()),new RegExp(secret));
  f.model({model:'qwen3.7-flash',provider:'qwen',configured:false});
  assert.equal(check(f.read(),'model').status,'warning');
});

test('enabled channel failures are actionable while disabled shops and unconnected channels are informational',t=>{
  const f=fixture(t);f.knowledge();
  f.account('active','wechat',1,0,0,'AppSecret='+secret);
  f.account('disabled','wechat',0,0,0,'old '+secret);
  f.account('doudian','douyin');
  const report=f.read();
  assert.equal(check(report,'channel:active').status,'warning');assert.match(check(report,'channel:active').details.join(' '),/凭据.*回调/);
  assert.equal(check(report,'channel:disabled').status,'info');assert.equal(check(report,'channel:doudian').status,'info');
  assert.doesNotMatch(JSON.stringify(report),new RegExp(secret));
  f.db.prepare("UPDATE wechat_connections SET credential_ok=1,relay_ok=1,last_error='' WHERE account_id='active'").run();
  assert.equal(f.read().overall,'ok');
});

test('an idle channel is not marked broken solely because it has no received messages',t=>{
  const f=fixture(t);f.account('quiet');f.knowledge();
  const report=f.read();assert.equal(check(report,'channel:quiet').status,'ok');assert.equal(report.overall,'ok');
});

test('queue diagnosis distinguishes recent work from stale work and never modifies or resends a row',t=>{
  const f=fixture(t);f.account('active');f.account('disabled','wechat',0);f.knowledge();
  f.outbox('fresh','active','queued',-30_000);f.outbox('disabled-old','disabled','queued',-3600_000);
  f.outbox('historical','active','failed',-2*86400_000);
  const before=f.db.prepare('SELECT * FROM wechat_outbox ORDER BY id').all(),report=f.read();
  assert.equal(check(report,'outbox').status,'info');assert.equal(check(report,'paused-outbox').status,'info');
  assert.deepEqual(f.db.prepare('SELECT * FROM wechat_outbox ORDER BY id').all(),before);
  f.outbox('stale','active','queued',-180_000);f.outbox('new-failed','active','failed',-60_000);
  const warning=check(f.read(),'outbox');assert.equal(warning.status,'warning');assert.match(warning.details.join(' '),/待发送：2条.*失败：1条.*不会重发/);
});

test('no queued work or recent failures means no outbox fault, even with historical failures',t=>{
  const f=fixture(t);f.account('active');f.knowledge();
  f.outbox('historical','active','failed',-2*86400_000);
  assert.equal(check(f.read(),'outbox').status,'ok');
});

test('missing or archived-product knowledge is not counted as usable approved knowledge',t=>{
  const f=fixture(t);assert.equal(check(f.read(),'knowledge').status,'warning');f.knowledge('draft');
  assert.equal(check(f.read(),'knowledge').status,'warning');
  f.db.prepare("UPDATE knowledge SET status='approved'").run();assert.equal(check(f.read(),'knowledge').status,'ok');
  f.db.prepare('INSERT INTO products(id,title,status,created_at,updated_at) VALUES (?,?,?,?,?)').run('archived','归档合成商品','archived',iso(0),iso(0));
  f.db.prepare("UPDATE knowledge SET product_id='archived'").run();assert.equal(check(f.read(),'knowledge').status,'warning');
});

test('failed training is surfaced without its text, and a successful retry supersedes the failure',t=>{
  const f=fixture(t);f.knowledge();f.session('session');f.training('failed','session','failed',-60_000);
  const report=f.read();assert.equal(check(report,'training-tasks').status,'warning');
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE-TRAINING-CONTENT|PRIVATE-BUYER-TEXT|sk-diagnostic/);
  f.training('completed','session','completed',-30_000);assert.equal(check(f.read(),'training-tasks').status,'ok');
});

test('a current training task remains informational but one exceeding five minutes is actionable',t=>{
  const f=fixture(t);f.knowledge();f.session('session');f.training('pending','session','pending',-60_000);
  assert.equal(check(f.read(),'training-tasks').status,'info');
  f.db.prepare('UPDATE training_coach_messages SET created_at=?').run(iso(-360_000));
  assert.equal(check(f.read(),'training-tasks').status,'warning');
});

test('unapproved training rules are reported as waiting rather than applied or repaired',t=>{
  const f=fixture(t);f.knowledge();
  f.db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('draft-rule',null,null,'guidance','规则','待确认内容','[]','','',null,null,'draft',1,null,'owner',null,iso(0),iso(0));
  const report=f.read();assert.equal(check(report,'training-drafts').status,'info');assert.match(check(report,'training-drafts').summary,/1条.*尚未参与/);
  assert.equal(f.db.prepare('SELECT status FROM training_coach_rules').get().status,'draft');
});

test('only safe model-error categories are exposed, and a later success clears the warning',t=>{
  const f=fixture(t);f.knowledge();
  f.message({reason:'模型服务因账户余额或计费状态受限。'+secret});
  let report=f.read();assert.equal(check(report,'model-recent-error').status,'warning');assert.match(check(report,'model-recent-error').summary,/计费状态/);assert.doesNotMatch(JSON.stringify(report),new RegExp(secret));
  f.message({reason:'正常回答',usage:{input:1000,output:100}},1);
  report=f.read();assert.equal(report.checks.some(row=>row.id==='model-recent-error'),false);
});

test('failed integrity checks stop diagnosis without returning raw database errors',t=>{
  const f=fixture(t);
  for(const fail of [()=>[{quick_check:'damaged '+secret}],()=>{throw Error(secret);}]){
    const db={prepare:sql=>sql==='PRAGMA quick_check'?{all:fail}:f.db.prepare(sql)};
    const report=createTrainingDiagnostics({...f.config,db}).read(f.owner);
    assert.equal(report.overall,'error');assert.equal(report.checks.length,1);assert.doesNotMatch(JSON.stringify(report),new RegExp(secret));
  }
});
