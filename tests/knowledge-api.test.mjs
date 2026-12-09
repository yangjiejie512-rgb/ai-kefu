import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';
import { retrieve } from '../server/assistant.mjs';
import { importTraining, trainingList, updateTraining } from '../server/training.mjs';

async function fixture(t){
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:async()=>assert.fail('Knowledge checks must not call a model or external platform')});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});
    const data=await response.json();
    // These scope regressions deliberately reuse identical facts across stores.
    // Explicitly confirm that reuse; duplicate warnings are tested separately.
    if(data.code==='DUPLICATE_CONTENT'&&value&&!value.duplicationConfirmation)return request(path,method,{...value,duplicationConfirmation:data.details.confirmationToken});
    return {status:response.status,data};
  };
  const account=async(platform,name)=>(await request('/accounts','POST',{platform,name})).data.id;
  const wxA=await account('wechat','微信账号A'),wxB=await account('wechat','微信账号B'),douyin=await account('douyin','抖音账号A');
  const entry=(overrides={})=>({title:'衣长说明',body:'此款衣长60厘米，以实际商品测量为准。',kind:'常见问答',status:'approved',productId:'',...overrides});
  return {...app,request,entry,wxA,wxB,douyin};
}

test('knowledge POST and PUT atomically roll back invalid scope and preserve old account scope',async t=>{
  const f=await fixture(t),initial=f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n;
  const invalid=await f.request('/knowledge','POST',f.entry({title:'不得落库的错误范围',scopeType:'account',platformId:'douyin',accountId:f.wxA}));
  assert.equal(invalid.status,400);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,initial);
  assert.equal(f.db.prepare('SELECT id FROM knowledge WHERE title=?').get('不得落库的错误范围'),undefined);
  const created=await f.request('/knowledge','POST',f.entry({scopeType:'account',accountId:f.wxA}));assert.equal(created.status,201);const kid=created.data.id;
  const failed=await f.request('/knowledge/'+kid,'PUT',f.entry({title:'修改也必须回滚',scopeType:'account',platformId:'douyin',accountId:f.wxA}));assert.equal(failed.status,400);
  assert.equal(f.db.prepare('SELECT title FROM knowledge WHERE id=?').get(kid).title,'衣长说明');
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(kid).account_id,f.wxA);
  const legacy=await f.request('/knowledge/'+kid,'PUT',f.entry({title:'旧版编辑只改正文'}));assert.equal(legacy.status,200);
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(kid).account_id,f.wxA);
  assert.equal(retrieve(f.db,'衣长多少',null,f.wxA).some(row=>row.id===kid),true);
  assert.equal(retrieve(f.db,'衣长多少',null,f.wxB).some(row=>row.id===kid),false);
});

test('channel-common knowledge appears in snapshot and only the matching channel preview and retrieval',async t=>{
  const f=await fixture(t),create=async(scope)=>(await f.request('/knowledge','POST',f.entry(scope))).data.id;
  const company=await create({title:'公司共同说明',scopeType:'global'}),channel=await create({title:'微信渠道衣长说明',scopeType:'platform',platformId:'wechat'}),shop=await create({title:'微信账号A衣长说明',scopeType:'account',platformId:'wechat',accountId:f.wxA});
  const ids=accountId=>retrieve(f.db,'衣长多少',null,accountId).map(row=>row.id).sort();
  assert.deepEqual(ids(f.wxA),[company,channel,shop].sort());assert.deepEqual(ids(f.wxB),[company,channel].sort());assert.deepEqual(ids(f.douyin),[company]);assert.deepEqual(ids(null),[company]);
  const state=(await f.request('/bootstrap')).data;
  assert.equal(state.knowledge.find(row=>row.id===channel).platform_id,'wechat');assert.equal(state.knowledge.find(row=>row.id===channel).account_id,null);
  assert.equal(state.knowledge.find(row=>row.id===shop).account_id,f.wxA);
  const previewA=await f.request('/preview','POST',{question:'这件的衣长多少厘米',accountId:f.wxA});assert.equal(previewA.status,200);
  assert.equal(previewA.data.sources.some(row=>row.id===channel),true);
  const previewOther=await f.request('/preview','POST',{question:'这件的衣长多少厘米',accountId:f.douyin});assert.equal(previewOther.status,200);
  assert.equal(previewOther.data.sources.some(row=>row.id===channel||row.id===shop),false);
});

test('explicitly changing a knowledge scope clears the previous association without affecting other entries',async t=>{
  const f=await fixture(t);
  const first=(await f.request('/knowledge','POST',f.entry({scopeType:'account',accountId:f.wxA}))).data.id;
  const second=(await f.request('/knowledge','POST',f.entry({title:'账号B专属',scopeType:'account',accountId:f.wxB}))).data.id;
  assert.equal((await f.request('/knowledge/'+first,'PUT',f.entry({scopeType:'platform',platformId:'wechat'}))).status,200);
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(first),undefined);
  assert.equal(f.db.prepare('SELECT platform_id FROM knowledge_platforms WHERE knowledge_id=?').get(first).platform_id,'wechat');
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(second).account_id,f.wxB);
  assert.equal((await f.request('/knowledge/'+first,'PUT',f.entry({scopeType:'global'}))).status,200);
  assert.equal(f.db.prepare('SELECT platform_id FROM knowledge_platforms WHERE knowledge_id=?').get(first),undefined);
  assert.equal(retrieve(f.db,'衣长',null,f.douyin).some(row=>row.id===first),true);
});

test('training-derived knowledge still requires its training review entry for edit or archive',async t=>{
  const f=await fixture(t);
  importTraining(f.db,{filename:'范围检查.json',platform:'wechat',accountId:f.wxA,text:JSON.stringify([{question:'这个怎么收纳',answer:'洗净晾干后放在干燥处。'}])});
  const sample=trainingList(f.db,new URLSearchParams()).samples[0];updateTraining(f.db,[{id:sample.id,status:'approved'}]);
  const kid=f.db.prepare('SELECT knowledge_id FROM training_samples WHERE id=?').get(sample.id).knowledge_id;
  const edited=await f.request('/knowledge/'+kid,'PUT',f.entry({scopeType:'global'}));assert.equal(edited.status,409);
  assert.equal((await f.request('/knowledge/'+kid,'DELETE')).status,409);
  assert.equal(f.db.prepare('SELECT status FROM knowledge WHERE id=?').get(kid).status,'approved');
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(kid).account_id,f.wxA);
});
