import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {fixedCandidates,fixedReply} from '../server/fixed-replies.mjs';
import {makePreview} from '../server/assistant.mjs';

const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGN89uEXAwMDEwMYQCkANbAC1jAV+VQAAAAASUVORK5CYII=';
const knowledge=(overrides={})=>({productId:'sample-cardigan',title:'重复检查专用尺寸',body:'本测试商品胸围为96厘米，手工测量。',kind:'尺码版型',status:'approved',scopeType:'global',...overrides});
const fixed=(overrides={})=>({keywords:['重复检查专用关键词'],reply:'这是已核对的固定回答。',matchMode:'exact',enabled:true,...overrides});

async function fixture(t){
  const app=createApp({dbPath:':memory:',apiKey:'',providerApiKeys:{kimi:'',doubao:''},fetchImpl:()=>assert.fail('Duplicate HTTP checks must not access models or platforms')});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',input)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(input===undefined?{}:{body:JSON.stringify(input)})});
    return {status:response.status,data:await response.json()};
  };
  const count=table=>app.db.prepare('SELECT count(*) n FROM '+table).get().n;
  return {...app,request,count};
}

function warned(response){
  assert.equal(response.status,409,JSON.stringify(response.data));
  assert.equal(response.data.code,'DUPLICATE_CONTENT');
  assert.match(response.data.error,/重复/);
  assert.ok(response.data.details.duplicates.length>0);
  assert.ok(response.data.details.duplicateCount>=response.data.details.duplicates.length);
  const token=response.data.details.confirmationToken;
  assert.equal(typeof token,'string');assert.ok(token.length>30);
  return token;
}

test('knowledge duplicate POST warns without any writes, and only an explicit exact-payload confirmation creates another entry',async t=>{
  const f=await fixture(t),original=knowledge();
  assert.equal((await f.request('/knowledge','POST',original)).status,201);
  const before={knowledge:f.count('knowledge'),events:f.count('events'),accounts:f.count('knowledge_accounts'),platforms:f.count('knowledge_platforms')};
  const repeated=knowledge({title:' 重复检查，专用尺寸！ ',body:'本测试商品胸围为９６厘米，手工测量！'});
  const response=await f.request('/knowledge','POST',repeated),token=warned(response);
  assert.deepEqual({knowledge:f.count('knowledge'),events:f.count('events'),accounts:f.count('knowledge_accounts'),platforms:f.count('knowledge_platforms')},before);
  assert.ok(response.data.details.duplicates[0].reasons.some(reason=>reason.includes('标题')));
  assert.ok(response.data.details.duplicates[0].reasons.some(reason=>reason.includes('正文')));
  assert.equal((await f.request('/knowledge','POST',{...repeated,duplicationConfirmation:token})).status,201);
  assert.equal(f.count('knowledge'),before.knowledge+1);
  // A previous confirmation is not permission to create an arbitrary number
  // of copies: the newly created duplicate changes the reviewed row set.
  warned(await f.request('/knowledge','POST',{...repeated,duplicationConfirmation:token}));
  assert.equal(f.count('knowledge'),before.knowledge+1);
});

test('knowledge duplicate confirmation is bound to its payload and refreshed when existing duplicate evidence changes',async t=>{
  const f=await fixture(t),entry=knowledge();
  const original=await f.request('/knowledge','POST',entry);assert.equal(original.status,201);
  const duplicate=knowledge({title:'另一个标题，但正文相同'}),initial=await f.request('/knowledge','POST',duplicate),token=warned(initial),count=f.count('knowledge');
  warned(await f.request('/knowledge','POST',{...duplicate,status:'draft',duplicationConfirmation:token}));
  assert.equal(f.count('knowledge'),count);
  assert.equal((await f.request('/knowledge/'+original.data.id,'PUT',{...entry,status:'draft'})).status,200);
  const stale=await f.request('/knowledge','POST',{...duplicate,duplicationConfirmation:token}),refreshed=warned(stale);
  assert.notEqual(refreshed,token);assert.equal(f.count('knowledge'),count);
  warned(await f.request('/knowledge','POST',{...duplicate,duplicationConfirmation:refreshed.slice(0,-1)+'!'}));
  assert.equal((await f.request('/knowledge','POST',{...duplicate,duplicationConfirmation:refreshed})).status,201);
});

test('knowledge PUT excludes itself, preserves the original on a warning, and confirms only the reviewed edit',async t=>{
  const f=await fixture(t),first=knowledge(),other=knowledge({title:'另一条知识',body:'这条记录是独立的面料核实说明。',kind:'面料洗护'});
  const created=await f.request('/knowledge','POST',first),second=await f.request('/knowledge','POST',other);
  assert.equal(created.status,201);assert.equal(second.status,201);
  assert.equal((await f.request('/knowledge/'+created.data.id,'PUT',first)).status,200);
  const token=warned(await f.request('/knowledge/'+second.data.id,'PUT',first));
  assert.equal(f.db.prepare('SELECT body FROM knowledge WHERE id=?').get(second.data.id).body,other.body);
  warned(await f.request('/knowledge/'+second.data.id,'PUT',{...first,title:'修改过的待确认标题',duplicationConfirmation:token}));
  assert.equal((await f.request('/knowledge/'+second.data.id,'PUT',{...first,duplicationConfirmation:token})).status,200);
  assert.equal(f.db.prepare('SELECT body FROM knowledge WHERE id=?').get(second.data.id).body,first.body);
});

test('duplicates across different products and store/channel scopes include enough context for review',async t=>{
  const f=await fixture(t);
  const account=await f.request('/accounts','POST',{platform:'wechat',name:'重复检查的微信甲店'});assert.equal(account.status,201);
  const product=await f.request('/products','POST',{title:'重复检查第二商品',category:'外套',sku:'DUP-SECOND'});assert.equal(product.status,201);
  const first=knowledge({scopeType:'account',accountId:account.data.id,platformId:'wechat'});
  const original=await f.request('/knowledge','POST',first);assert.equal(original.status,201);
  const duplicate=knowledge({productId:product.data.id,title:'跨商品的相同内容',scopeType:'platform',platformId:'douyin'});
  const warnedResponse=await f.request('/knowledge','POST',duplicate),token=warned(warnedResponse);
  const detail=warnedResponse.data.details.duplicates.find(row=>row.id===original.data.id);
  assert.match(detail.productTitle,/云感针织开衫/);assert.match(detail.scopeLabel,/重复检查的微信甲店/);assert.equal(detail.status,'approved');assert.equal(detail.bodyPreview,first.body);
  const saved=await f.request('/knowledge','POST',{...duplicate,duplicationConfirmation:token});assert.equal(saved.status,201);
  assert.equal(f.db.prepare('SELECT product_id FROM knowledge WHERE id=?').get(saved.data.id).product_id,product.data.id);
  assert.equal(f.db.prepare('SELECT platform_id FROM knowledge_platforms WHERE knowledge_id=?').get(saved.data.id).platform_id,'douyin');
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(original.data.id).account_id,account.data.id);
});

test('size-chart duplicate warnings are atomic and do not leak an image asset before explicit confirmation',async t=>{
  const f=await fixture(t),chart={productId:'sample-cardigan',title:'单独上传的重复尺码表',text:'尺码M：胸围96厘米，衣长58厘米。',image:{name:'重复核对图.png',data:png,mimeType:'image/png'},status:'draft',scopeType:'global'};
  assert.equal((await f.request('/size-charts','POST',chart)).status,201);
  const before={knowledge:f.count('knowledge'),assets:f.count('chat_images'),images:f.count('size_chart_images'),events:f.count('events')};
  const token=warned(await f.request('/size-charts','POST',chart));
  assert.deepEqual({knowledge:f.count('knowledge'),assets:f.count('chat_images'),images:f.count('size_chart_images'),events:f.count('events')},before);
  warned(await f.request('/size-charts','POST',{...chart,image:{...chart.image,name:'另一张核对图.png'},duplicationConfirmation:token}));
  assert.equal(f.count('chat_images'),before.assets);
  assert.equal((await f.request('/size-charts','POST',{...chart,duplicationConfirmation:token})).status,201);
  assert.equal(f.count('knowledge'),before.knowledge+1);assert.equal(f.count('chat_images'),before.assets+1);assert.equal(f.count('size_chart_images'),before.images+1);
});

test('conflicting active fixed keywords may be explicitly saved, but cannot drive a direct or semantic answer',async t=>{
  const f=await fixture(t),first=fixed({keywords:['如何核对专用测试','第一条独有别名'],reply:'先核对第一份已保存的资料。'}),second=fixed({keywords:['如何核对专用测试','第二条独有别名'],reply:'先核对第二份不同的已保存资料。'});
  const a=await f.request('/fixed-replies','POST',first);assert.equal(a.status,201);
  const count=f.count('fixed_replies'),warning=await f.request('/fixed-replies','POST',second),token=warned(warning);
  assert.equal(warning.data.details.activeKeywordConflict,true);assert.equal(f.count('fixed_replies'),count);
  const b=await f.request('/fixed-replies','POST',{...second,duplicationConfirmation:token});assert.equal(b.status,201);
  const candidates=fixedCandidates(f.db,'第一条独有别名');
  assert.equal(candidates.some(row=>row.id===a.data.id||row.id===b.data.id),false);
  for(const question of ['如何核对专用测试','第一条独有别名','第二条独有别名']){
    assert.equal(fixedReply(f.db,question),null);
    const result=await makePreview({db:f.db,question,apiKey:'synthetic-key-that-must-not-be-used',fetchImpl:()=>assert.fail('Conflicting fixed replies must hand off before model selection')});
    assert.equal(result.action,'handoff');assert.match(result.reason,/冲突/);assert.match(result.reply,/稍等/);
  }
});

test('identical fixed replies can be explicitly kept and continue replying with their unchanged saved text',async t=>{
  const f=await fixture(t),input=fixed({keywords:['相同回答核对'],reply:'这段固定原文必须保持：核对完成。'});
  assert.equal((await f.request('/fixed-replies','POST',input)).status,201);
  const token=warned(await f.request('/fixed-replies','POST',input));
  assert.equal((await f.request('/fixed-replies','POST',{...input,duplicationConfirmation:token})).status,201);
  const response=await f.request('/preview','POST',{question:'相同回答核对'});assert.equal(response.status,200);
  assert.equal(response.data.mode,'fixed');assert.equal(response.data.action,'answer');assert.equal(response.data.reply,input.reply);
});

test('paused duplicates still warn, remain out of runtime selection, and an individual fixed edit does not conflict with itself',async t=>{
  const f=await fixture(t),enabled=fixed({keywords:['暂停重复检查'],reply:'启用中的正确回答。'});
  const first=await f.request('/fixed-replies','POST',enabled);assert.equal(first.status,201);
  assert.equal((await f.request('/fixed-replies/'+first.data.id,'PUT',enabled)).status,200);
  const paused={...enabled,enabled:false,reply:'暂停中的不同回答。'},warning=await f.request('/fixed-replies','POST',paused),token=warned(warning);
  assert.equal(warning.data.details.activeKeywordConflict,false);
  const second=await f.request('/fixed-replies','POST',{...paused,duplicationConfirmation:token});assert.equal(second.status,201);
  assert.equal(fixedCandidates(f.db,'暂停重复检查').some(row=>row.id===second.data.id),false);
  assert.equal(fixedReply(f.db,'暂停重复检查').reply,enabled.reply);
  const unchanged=await f.request('/fixed-replies/'+first.data.id,'PUT',enabled),editToken=warned(unchanged);
  assert.deepEqual(unchanged.data.details.duplicates.map(row=>row.id),[second.data.id]);
  assert.equal((await f.request('/fixed-replies/'+first.data.id,'PUT',{...enabled,duplicationConfirmation:editToken})).status,200);
});

test('repeated aliases within one fixed reply require an explicit duplicate decision instead of failing silently',async t=>{
  const f=await fixture(t),input=fixed({keywords:['ＡＢ测试','ab 测试！']});
  const before=f.count('fixed_replies'),warning=await f.request('/fixed-replies','POST',input),token=warned(warning);
  assert.equal(f.count('fixed_replies'),before);
  assert.ok(warning.data.details.duplicates.some(row=>row.id==='__input_keywords__'));
  assert.equal((await f.request('/fixed-replies','POST',{...input,duplicationConfirmation:token})).status,201);
  assert.equal(fixedReply(f.db,'ab测试').reply,input.reply);
});
