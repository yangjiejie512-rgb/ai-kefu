import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, now } from '../server/store.mjs';
import { ensureKnowledgeScopes, getKnowledgeScope, validateKnowledgeScope, saveKnowledgeScope, applicableKnowledge, readApprovedKnowledgeImage } from '../server/knowledge-scope.mjs';

function setup(t) {
  const db=openStore(':memory:');ensureKnowledgeScopes(db);t.after(()=>db.close());
  for(const [id,platform] of [['wx-a','wechat'],['wx-b','wechat'],['dy-a','douyin']])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,platform,id,'','',now(),now());
  function add(id,{status='approved',productId=null,scope}={}){
    db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id,productId,id,'已核实商品资料','常见问答',status,now(),now());
    if(scope)saveKnowledgeScope(db,id,scope);
    return id;
  }
  return {db,add};
}
const ids=rows=>rows.map(row=>row.id).sort();

test('adding channel knowledge scope preserves all legacy global and account associations',t=>{
  const {db,add}=setup(t);add('global');add('legacy-shop');
  db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('legacy-shop','wx-a');
  ensureKnowledgeScopes(db);
  assert.deepEqual(getKnowledgeScope(db,'global'),{scopeType:'global',platformId:'',accountId:''});
  assert.deepEqual(getKnowledgeScope(db,'legacy-shop'),{scopeType:'account',platformId:'wechat',accountId:'wx-a'});
  saveKnowledgeScope(db,'legacy-shop',{title:'只修改标题时没有范围字段'});
  assert.equal(db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get('legacy-shop').account_id,'wx-a');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM knowledge_platforms').get().n,0);
});

test('company, channel and shop knowledge inherit without leaking into another channel or account',t=>{
  const {db,add}=setup(t);
  add('company');add('wx-common',{scope:{scopeType:'platform',platformId:'wechat'}});add('dy-common',{scope:{scopeType:'platform',platformId:'douyin'}});
  add('shop-a',{scope:{scopeType:'account',accountId:'wx-a'}});add('shop-b',{scope:{scopeType:'account',accountId:'wx-b'}});
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-a'})),['company','shop-a','wx-common']);
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-b'})),['company','shop-b','wx-common']);
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'dy-a'})),['company','dy-common']);
  assert.deepEqual(ids(applicableKnowledge(db)),['company']);
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'missing'})),['company']);
});

test('scope validation rejects mismatched accounts and invalid scope without changing saved access',t=>{
  const {db,add}=setup(t);add('entry',{scope:{scopeType:'account',accountId:'wx-a'}});
  for(const input of [{scopeType:'unknown'},{scopeType:'platform',platformId:'unknown'},{scopeType:'global',accountId:'wx-a'},{scopeType:'platform',platformId:'wechat',accountId:'wx-a'},{scopeType:'account',platformId:'douyin',accountId:'wx-a'},{scopeType:'account',accountId:'missing'},{scopeType:'account'},{accountId:[]},{platformId:{}}]){
    assert.throws(()=>saveKnowledgeScope(db,'entry',input));
    assert.equal(getKnowledgeScope(db,'entry').accountId,'wx-a');
  }
  assert.throws(()=>saveKnowledgeScope(db,'missing',{scopeType:'global'}),error=>error.status===404);
  assert.equal(validateKnowledgeScope(db,{scopeType:'account',accountId:'wx-a'}).platformId,'wechat');
});

test('scope changes replace associations atomically and respect the surrounding transaction',t=>{
  const {db,add}=setup(t);add('entry',{scope:{scopeType:'account',accountId:'wx-a'}});
  db.exec('BEGIN IMMEDIATE');saveKnowledgeScope(db,'entry',{scopeType:'platform',platformId:'wechat'});
  assert.equal(getKnowledgeScope(db,'entry').scopeType,'platform');db.exec('ROLLBACK');
  assert.equal(getKnowledgeScope(db,'entry').accountId,'wx-a');
  saveKnowledgeScope(db,'entry',{scopeType:'platform',platformId:'wechat'});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM knowledge_accounts WHERE knowledge_id=?').get('entry').n,0);
  saveKnowledgeScope(db,'entry',{scopeType:'global'});
  assert.deepEqual(getKnowledgeScope(db,'entry'),{scopeType:'global',platformId:'',accountId:''});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM knowledge_platforms WHERE knowledge_id=?').get('entry').n,0);
});

test('product, approval and image delivery checks use the same account and channel boundaries',t=>{
  const {db,add}=setup(t);
  add('scoped-product',{productId:'sample-cardigan',scope:{scopeType:'platform',platformId:'wechat'}});
  add('draft',{status:'draft',scope:{scopeType:'platform',platformId:'wechat'}});
  db.prepare('INSERT INTO knowledge_images VALUES (?,?,?,?,?)').run('chart','scoped-product','尺码表',Buffer.from('png'),now());
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-a'})),[]);
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-a',productId:'sample-cardigan'})),['scoped-product']);
  assert.equal(readApprovedKnowledgeImage(db,'chart','wx-a').kind,'image');
  assert.equal(readApprovedKnowledgeImage(db,'chart','dy-a'),undefined);
  assert.equal(readApprovedKnowledgeImage(db,'chart'),undefined);
  db.prepare("UPDATE knowledge SET status='draft' WHERE id='scoped-product'").run();
  assert.equal(readApprovedKnowledgeImage(db,'chart','wx-a'),undefined);
  db.prepare("UPDATE knowledge SET status='approved' WHERE id='scoped-product'").run();
  db.prepare("UPDATE products SET status='archived' WHERE id='sample-cardigan'").run();
  assert.equal(readApprovedKnowledgeImage(db,'chart','wx-a'),undefined);
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-a',productId:'sample-cardigan'})),[]);
});

test('contradictory stored scopes are excluded and an edit without scope fields cannot widen them',t=>{
  const {db,add}=setup(t);add('conflicting',{scope:{scopeType:'account',accountId:'wx-a'}});
  db.prepare('INSERT INTO knowledge_platforms VALUES (?,?)').run('conflicting','douyin');
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-a'})),[]);
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'dy-a'})),[]);
  saveKnowledgeScope(db,'conflicting',{});
  assert.equal(db.prepare('SELECT platform_id FROM knowledge_platforms WHERE knowledge_id=?').get('conflicting').platform_id,'douyin');
  assert.deepEqual(ids(applicableKnowledge(db,{accountId:'wx-a'})),[]);
});
