import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openStore, now } from '../server/store.mjs';
import { createApp } from '../server/app.mjs';
import { retrieve, makePreview } from '../server/assistant.mjs';
import { parseTrainingText, maskTrainingText } from '../server/training-import.mjs';
import { importTraining, updateTraining, trainingList, exportTraining } from '../server/training.mjs';
import { pendingHandoffs } from '../src/handoff-state.mjs';

function store(t){const db=openStore(':memory:');t.after(()=>db.close());return db;}
function account(db,id){db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'douyin',id,'','',now(),now());}
function imported(db,overrides={}){
  return importTraining(db,{filename:'对话.json',platform:'douyin',text:JSON.stringify([{question:'这款怎么收纳',answer:'平铺折叠，放在干燥处。'}]),...overrides});
}
const samples=db=>trainingList(db,new URLSearchParams()).samples;
async function appFor(t,options={}){
  const app=createApp({dbPath:':memory:',...options});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const raw=(path,method='GET',value)=>fetch(base+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});
  const request=async(...args)=>{const response=await raw(...args);return {status:response.status,data:await response.json()};};
  return {...app,raw,request};
}

test('training parsers support CSV quotes, TSV, JSON, JSONL and split buyer TXT messages',()=>{
  const csv=parseTrainingText('\uFEFF问题,回答\r\n"怎么收纳,防潮？","平铺\n折叠收纳"\r\n','对话.csv');
  assert.equal(csv.samples[0].question,'怎么收纳,防潮？');assert.equal(csv.samples[0].answer,'平铺\n折叠收纳');
  assert.equal(parseTrainingText('问题\t回答\n怎么收纳\t平铺折叠','对话.tsv').samples.length,1);
  assert.equal(parseTrainingText('{"question":"怎么收纳","answer":"平铺"}','对话.json').samples.length,1);
  const jsonl='{"messages":[{"role":"user","content":"140多斤"},{"role":"user","content":"穿几个加"},{"role":"assistant","content":"参考XL一加。"}]}';
  assert.equal(parseTrainingText(jsonl,'对话.jsonl').samples[0].question,'140多斤\n穿几个加');
  assert.equal(parseTrainingText('买家：140多斤\n买家：穿几个加\n客服：参考XL一加。','对话.txt').samples[0].question,'140多斤\n穿几个加');
  assert.throws(()=>parseTrainingText('问题,回答\n"坏格式','对话.csv'),/引号/);
  assert.throws(()=>parseTrainingText('{broken}','对话.jsonl'),/第1行/);
});

test('separate conversations keep context isolated while common personal fields are masked',()=>{
  const rows=[{会话ID:'a',角色:'买家',内容:'140多斤'},{会话ID:'b',角色:'买家',内容:'怎么收纳'},{会话ID:'a',角色:'客服',内容:'参考XL'},{会话ID:'b',角色:'客服',内容:'平铺'},{会话ID:'a',角色:'买家',内容:'还有别的建议吗'},{会话ID:'a',角色:'客服',内容:'请说明内搭厚薄'}];
  const result=parseTrainingText(JSON.stringify(rows),'记录.json');
  assert.deepEqual(result.samples[1].context,[{role:'buyer',body:'140多斤'},{role:'assistant',body:'参考XL'}]);
  assert.equal(result.samples[2].context.length,0);
  assert.equal(maskTrainingText('电话13812345678 邮箱 buyer@example.com 订单1234567890123456\n收货地址：浙江某处\n收件人：张三'),'电话[手机号] 邮箱 [邮箱] 订单[长编号]\n[收件信息]\n[收件信息]');
  const privacy=parseTrainingText(JSON.stringify({messages:[{role:'buyer',content:'手机号13812345678'},{role:'assistant',content:'收到'},{role:'buyer',content:'邮箱 buyer@example.com'},{role:'assistant',content:'知道了'}]}),'记录.json');
  assert.doesNotMatch(JSON.stringify(privacy),/13812345678|buyer@example.com/);
});

test('bulk validation reports invalid rows and rejects oversized batches without persisting',t=>{
  const db=store(t);
  const result=imported(db,{text:JSON.stringify([{question:'',answer:'空问题'},{question:'怎么收纳',answer:'平铺折叠'}])});
  assert.equal(result.imported,1);assert.equal(result.rejected,1);assert.equal(result.total,2);
  assert.throws(()=>imported(db,{text:JSON.stringify(Array.from({length:5001},()=>({question:'怎么收纳',answer:'平铺'})))}),/5000/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM training_batches').get().n,1);
  assert.throws(()=>imported(db,{accountId:'missing'}),/店铺/);
});

test('repeat imports preserve edits and approval while duplicate pairs are counted per scope',t=>{
  const db=store(t),first=imported(db);const original=samples(db)[0];
  updateTraining(db,[{id:original.id,status:'approved',answer:'核实后的收纳回答'}]);
  assert.equal(imported(db).reused,true);
  assert.equal(samples(db)[0].answer,'核实后的收纳回答');assert.equal(samples(db)[0].status,'approved');
  const duplicate=imported(db,{text:JSON.stringify([{question:original.question,answer:'核实后的收纳回答'},{question:'第二个问题',answer:'另一个回答'}])});
  assert.equal(duplicate.imported,1);assert.equal(duplicate.duplicates,1);assert.ok(first.id);
  account(db,'shop-a');assert.equal(imported(db,{accountId:'shop-a'}).imported,1);
});

test('review publishing and pausing enforce account and product scope and reuse knowledge IDs',t=>{
  const db=store(t);account(db,'shop-a');account(db,'shop-b');
  imported(db,{accountId:'shop-a',productId:'sample-cardigan'});
  const sample=samples(db)[0];assert.deepEqual(retrieve(db,sample.question,'sample-cardigan','shop-a'),[]);
  updateTraining(db,[{id:sample.id,status:'approved'}]);const knowledgeId=samples(db)[0].knowledge_id;
  assert.equal(retrieve(db,sample.question,'sample-cardigan','shop-a')[0].id,knowledgeId);
  assert.deepEqual(retrieve(db,sample.question,'sample-cardigan','shop-b'),[]);
  assert.deepEqual(retrieve(db,sample.question,'sample-cardigan'),[]);
  assert.deepEqual(retrieve(db,sample.question,null,'shop-a'),[]);
  updateTraining(db,[{id:sample.id,status:'paused'}]);assert.deepEqual(retrieve(db,sample.question,'sample-cardigan','shop-a'),[]);
  updateTraining(db,[{id:sample.id,status:'approved',accountId:'shop-b'}]);
  assert.equal(samples(db)[0].knowledge_id,knowledgeId);assert.equal(retrieve(db,sample.question,'sample-cardigan','shop-b').length,1);
  assert.deepEqual(retrieve(db,sample.question,'sample-cardigan','shop-a'),[]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM knowledge WHERE kind='训练问答'").get().n,1);
});

test('failed bulk reviews roll back publishing and edits that collide are rejected',t=>{
  const db=store(t);imported(db,{text:JSON.stringify([{question:'问题一',answer:'回答一'},{question:'问题二',answer:'回答二'}])});const [a,b]=samples(db);
  assert.throws(()=>updateTraining(db,[{id:a.id,status:'approved'},{id:'missing',status:'approved'}]),/不存在/);
  assert.equal(samples(db).every(s=>s.status==='draft'),true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM knowledge WHERE kind='训练问答'").get().n,0);
  assert.throws(()=>updateTraining(db,[{id:a.id,question:b.question,answer:b.answer}]),/已经存在/);
  assert.throws(()=>updateTraining(db,[{id:a.id},{id:a.id}]),/重复/);
});

test('mandatory handoff training stays out of reply knowledge and exports a waiting response',async t=>{
  const db=store(t);
  imported(db,{text:JSON.stringify({messages:[{role:'buyer',content:'我想开'},{role:'assistant',content:'您继续说'},{role:'buyer',content:'发票'},{role:'assistant',content:'已为您开好'}]})});
  const invoice=samples(db).find(s=>s.question==='发票');assert.equal(invoice.route,'invoice');assert.equal(invoice.context[0].body,'我想开');
  updateTraining(db,[{id:invoice.id,status:'approved'}]);assert.equal(samples(db).find(s=>s.id===invoice.id).knowledge_id,null);
  const exported=[...exportTraining(db)].map(line=>JSON.parse(line));assert.equal(exported.length,1);
  assert.match(exported[0].messages.at(-1).content,/请您稍等.*发票/);assert.doesNotMatch(exported[0].messages.at(-1).content,/已为您开好/);
  const reply=await makePreview({db,question:invoice.question,history:invoice.context,apiKey:'fake',fetchImpl:()=>assert.fail('handoff wins')});
  assert.equal(reply.handoffCategory,'invoice');
});

test('approved training answers are supplied as evidence to the current model',async t=>{
  const db=store(t);account(db,'shop-a');imported(db,{accountId:'shop-a',productId:'sample-cardigan'});const sample=samples(db)[0];updateTraining(db,[{id:sample.id,status:'approved'}]);
  const result=await makePreview({db,question:sample.question,accountId:'shop-a',productId:'sample-cardigan',apiKey:'fake',fetchImpl:async(_url,options)=>{
    const context=JSON.parse(JSON.parse(options.body).messages[1].content);assert.match(context.knowledge[0].body,/平铺折叠/);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply:sample.answer,sourceIds:[context.knowledge[0].id]})}}]}));
  }});
  assert.equal(result.action,'answer');assert.equal(result.sources[0].id,samples(db)[0].knowledge_id);
});

test('training API supports import, review, scoped conversation, export and missing-info alerts',async t=>{
  const {request,raw}=await appFor(t,{apiKey:''});
  const state=(await request('/api/bootstrap')).data;assert.deepEqual(state.channels.map(c=>c.id),['wechat','douyin','kuaishou','xiaohongshu','pinduoduo','baidu']);
  const pdd=await request('/api/accounts','POST',{platform:'pinduoduo',name:'拼多多测试账号',externalId:'pdd-test-store'});
  assert.equal(pdd.status,201);assert.equal(pdd.data.status,'pending_authorization');
  const registered=await request('/api/accounts','POST',{platform:'douyin',name:'测试店铺',status:'connected'});assert.equal(registered.status,201);assert.equal(registered.data.status,'pending_authorization');
  const accountId=registered.data.id;
  const batch=await request('/api/training/import','POST',{filename:'记录.csv',text:'问题,回答\n怎么收纳,平铺折叠',platform:'douyin',accountId,productId:'sample-cardigan'});assert.equal(batch.status,201);
  const list=(await request('/api/training/samples')).data;assert.equal(list.total,1);
  const id=list.samples[0].id;assert.equal((await request('/api/training/review','POST',{ids:[id],status:'approved'})).status,200);
  const kid=(await request('/api/training/samples')).data.samples[0].knowledge_id;
  assert.equal((await request('/api/knowledge/'+kid,'PUT',{title:'绕过训练审核',body:'错误回答',status:'approved'})).status,409);
  assert.equal((await raw('/api/training/export')).headers.get('Content-Type').includes('ndjson'),true);
  const exported=await (await raw('/api/training/export')).text();assert.equal(JSON.parse(exported).messages.at(-1).content,'平铺折叠');
  const created=await request('/api/conversations','POST',{buyer:'隔离测试',seatId:'seat-presale',productId:'sample-cardigan',accountId});assert.equal(created.status,201);
  const path='/api/conversations/'+created.data.id;await request(path+'/messages','POST',{role:'buyer',body:'怎么收纳'});
  const known=await request(path+'/preview','POST',{});assert.equal(known.data.action,'review');assert.equal(known.data.sources.length,1);
  await request('/api/training/review','POST',{ids:[id],status:'paused'});
  await request(path+'/messages','POST',{role:'buyer',body:'怎么收纳'});
  const missing=await request(path+'/preview','POST',{});assert.equal(missing.data.action,'handoff');assert.match(missing.data.reply,/请您稍等/);
  const updated=(await request('/api/bootstrap')).data;const alert=pendingHandoffs(updated).find(a=>a.id===created.data.id);
  assert.ok(alert);const assistant=updated.messages.findLast(m=>m.conversation_id===created.data.id&&m.role==='assistant');assert.match(assistant.body,/请您稍等/);
  assert.equal(updated.conversations.find(c=>c.id===created.data.id).account_id,accountId);
  assert.equal(updated.provider.channelConnected,false);
});

test('training pause invalidates an answer already in flight',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {request,db}=await appFor(t,{apiKey:'fake',fetchImpl:async(_url,options)=>{
    const source=JSON.parse(JSON.parse(options.body).messages[1].content).knowledge[0];entered.resolve();await release.promise;
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',reply:'平铺折叠',sourceIds:[source.id]})}}]}));
  }});
  imported(db,{productId:'sample-cardigan'});const sample=samples(db)[0];updateTraining(db,[{id:sample.id,status:'approved'}]);
  const path='/api/conversations/demo-conversation';const pending=request(path+'/preview','POST',{});await entered.promise;
  try{assert.equal((await request('/api/training/review','POST',{ids:[sample.id],status:'paused'})).status,200);}finally{release.resolve();}
  assert.equal((await pending).status,409);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM messages WHERE role='assistant'").get().n,0);
});

test('archived product samples can be paused and are excluded from export',t=>{
  const db=store(t);imported(db,{productId:'sample-cardigan'});const sample=samples(db)[0];updateTraining(db,[{id:sample.id,status:'approved'}]);
  db.prepare("UPDATE products SET status='archived' WHERE id='sample-cardigan'").run();
  assert.deepEqual([...exportTraining(db)],[]);updateTraining(db,[{id:sample.id,status:'paused'}]);assert.equal(samples(db)[0].status,'paused');
  assert.throws(()=>updateTraining(db,[{id:sample.id,status:'approved'}]),/已归档/);
});

test('large batches page predictably and malformed scopes are rejected',t=>{
  const db=store(t);const rows=Array.from({length:55},(_,i)=>({question:'第'+i+'个收纳问题',answer:'平铺折叠'}));
  imported(db,{text:JSON.stringify(rows)});
  assert.equal(samples(db).length,50);const last=trainingList(db,new URLSearchParams({offset:'9999'}));assert.equal(last.offset,50);assert.equal(last.samples.length,5);
  assert.throws(()=>imported(db,{accountId:{bad:true}}),/格式/);
  assert.throws(()=>updateTraining(db,[{id:{bad:true}}]),/格式/);
});


test('AI actions are approved and scoped; foreign or forged action sources and missing assets are blocked',async t=>{
  const app=await appFor(t);const db=app.db;
  account(db,'shop-a');account(db,'shop-b');
  const asset=(await app.request('/api/chat-assets','POST',{kind:'file',name:'核实说明.txt',data:Buffer.from('已审核说明').toString('base64')})).data;
  imported(db,{accountId:'shop-a',productId:'sample-cardigan'});const sample=samples(db)[0];
  updateTraining(db,[{id:sample.id,status:'approved',actions:[{type:'asset',id:asset.id}]}]);const kid=samples(db)[0].knowledge_id;
  let evidence=[];
  const fetchImpl=async(url,init)=>{evidence=JSON.parse(JSON.parse(init.body).messages[1].content).knowledge;return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply:'临时文字',sourceIds:[kid],actionSourceId:kid})}}]}));};
  const result=await makePreview({db,question:sample.question,productId:'sample-cardigan',accountId:'shop-a',apiKey:'test',fetchImpl});assert.equal(result.mode,'learned-actions');assert.equal(result.reply,sample.answer);assert.equal(evidence.find(k=>k.id===kid).replyActions[0].id,asset.id);
  const foreign=await makePreview({db,question:sample.question,productId:'sample-cardigan',accountId:'shop-b',apiKey:'test',fetchImpl});assert.equal(foreign.action,'handoff');
  assert.throws(()=>updateTraining(db,[{id:sample.id,actions:[{type:'asset',id:'forged'}]}]),/不存在/);
  assert.throws(()=>updateTraining(db,[{id:sample.id,actions:[{type:'product',id:'10001827983826'}]}]),/核验/);
  db.prepare('DELETE FROM chat_images WHERE id=?').run(asset.id);
  assert.equal((await makePreview({db,question:sample.question,productId:'sample-cardigan',accountId:'shop-a',apiKey:'test',fetchImpl})).action,'handoff');
  assert.equal((await makePreview({db,question:'我要退货，顺便给我视频',productId:'sample-cardigan',accountId:'shop-a',apiKey:'test',fetchImpl:()=>assert.fail('hard handoff must win')})).handoffCategory,'after-sales');
});


test('citing an action example without selecting its delivery cannot claim that media was sent',async t=>{
  const app=await appFor(t),db=app.db;
  const asset=(await app.request('/api/chat-assets','POST',{kind:'file',name:'说明.txt',data:Buffer.from('test').toString('base64')})).data;
  imported(db);const sample=samples(db)[0];updateTraining(db,[{id:sample.id,status:'approved',actions:[{type:'asset',id:asset.id}]}]);const kid=samples(db)[0].knowledge_id;
  const reply=await makePreview({db,question:sample.question,apiKey:'test',fetchImpl:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',reply:'已发送说明，请查收。',sourceIds:[kid]})}}]}))});assert.equal(reply.action,'handoff');assert.match(reply.reply,/稍等/);
});
