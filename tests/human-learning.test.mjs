import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createHumanLearning} from '../server/human-learning.mjs';

const at=Date.parse('2026-12-03T08:00:00Z'),owner={id:'owner',role:'owner'},support={id:'support',role:'support'};
const proposal=(patch={})=>({kind:'clarification',behavior:'clarify-specifications',task:'product-stock',title:'补齐所缺规格',intent:'买家只补了颜色，仍缺尺码',suggestion:'沿用已说明的颜色，只问缺少的尺码。',...patch});
function fixture(t,{extract=async()=>({ok:true,proposals:[proposal()],usage:{input:10,output:5}}),initial=false}={}){
  const db=openStore(':memory:',false);let tick=at,serial=0;
  db.exec("CREATE TABLE access_users(id TEXT PRIMARY KEY,role TEXT,disabled INTEGER); INSERT INTO access_users VALUES ('owner','owner',0),('support','support',0); CREATE TABLE wechat_outbox(id TEXT PRIMARY KEY,account_id TEXT,conversation_id TEXT,message_id TEXT,kind TEXT,status TEXT)");
  for(const aid of ['shop','other']){db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',new Date(tick).toISOString(),new Date(tick).toISOString());db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(aid+'-chat','买家',null,'seat-presale','human',0,new Date(tick).toISOString());db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(aid+'-chat',aid);}
  function buyer(body='那就米白的',{aid='shop',meta={}}={}){const id='buyer-'+(++serial);db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,aid+'-chat','buyer',body,JSON.stringify(meta),new Date(tick).toISOString());return id;}
  function human(body='您想选哪个尺码呢？',{aid='shop',delivery='sent',outboxStatus=delivery,role='human',boxAid=aid,boxCid=aid+'-chat',boxKind='human',withBox=true,meta={}}={}){const id='human-'+(++serial);db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,aid+'-chat',role,body,JSON.stringify({delivery,...meta}),new Date(tick).toISOString());if(withBox)db.prepare('INSERT INTO wechat_outbox VALUES (?,?,?,?,?,?)').run('box-'+id,boxAid,boxCid,id,boxKind,outboxStatus);return id;}
  if(initial){buyer();human();}
  const service=createHumanLearning({db,clock:()=>tick,isMember:id=>['owner','support'].includes(id),isAdmin:a=>a.role==='owner',extract});
  t.after(async()=>{await service.close();db.close();});
  const snapshot=()=>Object.fromEntries(['settings','knowledge','knowledge_accounts','fixed_replies','training_samples','channel_accounts','conversations','messages'].map(name=>[name,JSON.stringify(db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all())]));
  return {db,service,buyer,human,snapshot,advance:ms=>{tick+=ms;}};
}

test('future-only collection preserves all existing business tables and learns grounded safe cases without treating draft replies as sent',async t=>{
  const f=fixture(t,{initial:true});f.buyer();f.human();const before=f.snapshot();
  await f.service.process(owner);assert.deepEqual(f.snapshot(),before);
  const list=f.service.list(owner);assert.equal(list.items.length,1);assert.equal(list.items[0].status,'active');assert.equal(list.items[0].exampleQuestion,'那就米白的');assert.equal(list.items[0].exampleReply,'您想选哪个尺码呢?');assert.equal(list.items[0].evidenceCount,1);
  const examples=f.service.examples({accountId:'shop',question:'我选米白的',task:'product-stock'});assert.equal(examples.items.length,1);assert.equal(examples.authoritative,false);assert.equal(examples.items[0].intent,proposal().intent.normalize('NFKC'));assert.equal(examples.items[0].suggestion,undefined);
  assert.deepEqual(f.service.examples({accountId:'other',question:'米白',task:'product-stock'}).items,[]);
  await f.service.process(owner);assert.equal(f.service.list(owner).items[0].evidenceCount,1);assert.deepEqual(f.snapshot(),before);
});

test('queued human replies remain tracked across watermark advances and are learned only after every delivery proof becomes sent',async t=>{
  let calls=0;const f=fixture(t,{extract:async()=>{calls++;return {ok:true,proposals:[proposal()]};}});f.buyer();const id=f.human(undefined,{delivery:'queued'});await f.service.process(owner);assert.equal(calls,0);assert.equal(f.service.status(owner).sources.waiting,1);
  f.buyer('其它后发的消息');await f.service.process(owner);assert.equal(calls,0);
  f.db.prepare("UPDATE wechat_outbox SET status='sent' WHERE message_id=?").run(id);await f.service.process(owner);assert.equal(calls,0);
  f.db.prepare("UPDATE messages SET meta=? WHERE id=?").run(JSON.stringify({delivery:'sent'}),id);await f.service.process(owner);assert.equal(calls,1);assert.equal(f.service.list(owner).items.length,1);
});

test('local human drafts, assistants, cancelled sends, mismatched tenant or message-kind receipts cannot be learned',async t=>{
  let calls=0;const f=fixture(t,{extract:async()=>{calls++;return {ok:true,proposals:[proposal()]};}});f.buyer();
  for(const options of [{withBox:false},{role:'assistant'},{delivery:'cancelled'},{delivery:'sent',outboxStatus:'queued'},{boxAid:'other'},{boxCid:'other-chat'},{boxKind:'ai'}])f.human('测试回复',options);
  await f.service.process(owner);assert.equal(calls,0);assert.equal(f.service.list(owner).items.length,0);
});

test('business facts remain pending and cannot be activated as automatic experience; review decisions and deletion survive duplicates',async t=>{
  const f=fixture(t,{extract:async()=>({ok:true,proposals:[proposal({kind:'business-fact',title:'赠品安排',intent:'询问随衣配件',suggestion:'这款围巾随衣附送。'})]})});f.buyer('围巾送吗');f.human('这款围巾随衣附送');await f.service.process(owner);
  const entry=f.service.list(owner).items[0];assert.equal(entry.status,'pending');assert.equal(entry.reviewRequired,true);assert.throws(()=>f.service.review(entry.id,{status:'active'},owner),e=>e.status===409);assert.equal(f.service.examples({accountId:'shop',question:'围巾',task:'product-question'}).items.length,0);
  f.service.remove(entry.id,owner);f.buyer('围巾送吗');f.human('这款围巾随衣附送');await f.service.process(owner);assert.equal(f.service.list(owner).items.length,0);assert.equal(f.service.status(owner).counts.deleted,1);
});

test('source recall, edits and shop ownership mismatch immediately remove advisory retrieval without deleting reviewed knowledge',async t=>{
  const f=fixture(t);f.buyer();const id=f.human();await f.service.process(owner);assert.equal(f.service.examples({accountId:'shop',question:'米白',task:'product-stock'}).items.length,1);
  f.db.prepare('UPDATE messages SET body=? WHERE id=?').run('回复被修改',id);assert.equal(f.service.examples({accountId:'shop',question:'米白',task:'product-stock'}).items.length,0);
  f.db.prepare('UPDATE messages SET body=? WHERE id=?').run('您想选哪个尺码呢？',id);f.db.prepare("UPDATE wechat_outbox SET status='cancelled' WHERE message_id=?").run(id);assert.equal(f.service.examples({accountId:'shop',question:'米白',task:'product-stock'}).items.length,0);
});

test('a source cancelled or automatic learning disabled while extraction runs cannot publish a stale active entry',async t=>{
  let release,entered;const signal=new Promise(resolve=>{entered=resolve;});const f=fixture(t,{extract:async()=>{entered();await new Promise(resolve=>{release=resolve;});return {ok:true,proposals:[proposal()]};}});f.buyer();f.human();const work=f.service.process(owner);await signal;f.service.configure({enabled:false},owner);release();await work;assert.equal(f.service.list(owner).items.length,0);
});

test('failed extraction backs off, overlapping runs are rejected, and each run has a bounded model-call budget',async t=>{
  let calls=0;const f=fixture(t,{extract:async()=>{calls++;return {ok:false};}});for(let i=0;i<5;i++){f.buyer('我选米白'+i);f.human();}
  await f.service.process(owner);assert.equal(calls,2);await f.service.process(owner);assert.equal(calls,4);await f.service.process(owner);assert.equal(calls,5);await f.service.process(owner);assert.equal(calls,5);assert.equal(f.service.status(owner).counts.active,0);f.advance(60001);await f.service.process(owner);assert.equal(calls,7);
});

test('only active current workspace members can view and only the actual owner can change learning settings or records',async t=>{
  const f=fixture(t);assert.throws(()=>f.service.status({id:'invented',role:'owner'}),e=>e.status===401);assert.throws(()=>f.service.configure({enabled:false},support),e=>e.status===403);assert.throws(()=>f.service.configure({enabled:false},{...support,role:'owner'}),e=>e.status===403);
  assert.equal(f.service.status(support).enabled,true);f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run();assert.throws(()=>f.service.configure({enabled:false},owner),e=>e.status===401);
});

test('new buyer paraphrases for the same intent remain distinct cases and changed buyer context immediately revokes retrieval',async t=>{
  const f=fixture(t);const first=f.buyer('刚才挑米白的，号码要确认一下');f.human();await f.service.process(owner);
  f.buyer('就浅色那个，我穿哪个码呢');f.human();await f.service.process(owner);assert.equal(f.service.list(owner).items.length,2);
  f.db.prepare('UPDATE messages SET body=? WHERE id=?').run('被替换成另一个问题',first);
  const examples=f.service.examples({accountId:'shop',question:'米白',task:'product-stock'});assert.ok(examples.items.every(v=>!v.exampleQuestion.includes('刚才挑米白')));
});

test('learning work rejects overlapping processing and stops automatically retrying a repeatedly failed source',async t=>{
  let release,ready;const entered=new Promise(resolve=>{ready=resolve;});let wait=true,calls=0;
  const f=fixture(t,{extract:async()=>{calls++;if(wait){ready();await new Promise(resolve=>{release=resolve;});}return {ok:false};}});f.buyer();f.human();
  const running=f.service.process(owner);await entered;await assert.rejects(f.service.process(owner),e=>e.status===409);release();await running;wait=false;
  f.advance(60001);await f.service.process(owner);f.advance(120001);const result=await f.service.process(owner);assert.equal(calls,3);assert.equal(result.running,false);assert.equal(result.sources.retry,0);assert.equal(result.sources.skipped,1);assert.match(result.lastError,/停止自动重试/);
  f.advance(2*86400000);await f.service.process(owner);assert.equal(calls,3);
});

test('a backlog of undelivered human drafts cannot starve a newer successful human case',async t=>{
  let calls=0;const f=fixture(t,{extract:async()=>{calls++;return {ok:true,proposals:[proposal()]};}});
  for(let i=0;i<220;i++){f.buyer('待发送的前文');f.human(undefined,{delivery:'queued'});}
  f.buyer('这次选择米白的');f.human();await f.service.process(owner);await f.service.process(owner);
  assert.equal(calls,1);assert.equal(f.service.list(owner).items[0].exampleQuestion,'这次选择米白的');assert.equal(f.service.status(owner).sources.waiting,220);
});

test('procedural inventory and order lookup advice can activate while new factual promises or bypass directions cannot',async t=>{
  const values=[
    [proposal({kind:'workflow',behavior:'verify-before-claim',title:'先查实时库存',intent:'买家询问库存情况',suggestion:'沿用颜色尺码，再查询实时库存；没有结果时只说明尚未核实。'}),'active'],
    [proposal({kind:'workflow',behavior:'verify-before-claim',task:'order-logistics',title:'核实对应订单',intent:'买家询问发货进度',suggestion:'先确认买家对应订单，再查询订单和物流，按核实内容回答。'}),'active'],
    [proposal({kind:'workflow',behavior:'verify-before-claim',title:'核实库存再回应',intent:'买家想了解库存',suggestion:'先查对应规格的实时库存，不承诺有货，避免额外发货承诺。'}),'active'],
    [proposal({kind:'expression',behavior:'acknowledge-thanks',task:'conversation',title:'礼貌回应致谢',intent:'买家表达感谢',suggestion:'简短回应不客气，不附加商品承诺。'}),'active'],
    [proposal({kind:'workflow',behavior:'verify-before-claim',title:'确认是否有货',intent:'买家询问是否有现货',suggestion:'1.确认颜色和尺码；2.查询对应规格库存；3.只按核实结果回应，不承诺有货。'}),'active'],
    [proposal({kind:'workflow',behavior:'verify-before-claim',task:'order-logistics',title:'核实订单发货进度',intent:'买家想知道是否已经发货',suggestion:'1.请买家发订单卡；2.读取订单商品和物流；3.说明核实结果。'}),'active'],
    [proposal({kind:'workflow',suggestion:'这款库存充足，有现货。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'这款明天就能发货。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'不用查询库存，直接回答有货。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'一律不退款。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'不包邮。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'不送围巾。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'3天内发货。'}),'pending'],
    [proposal({kind:'workflow',suggestion:'先查询库存有3件。'}),'pending'],
    [proposal({kind:'workflow',title:'买家3天前付款后问是否有现货',intent:'买家想知道订单如何发货',suggestion:'先核实对应订单和商品，再读取当前可核实的进度。'}),'active'],
    [proposal({kind:'business-fact',suggestion:'改变售后办理条件。'}),'pending'],
  ];
  for(const [p,expected]of values){const f=fixture(t,{extract:async()=>({ok:true,proposals:[p]})});f.buyer('想了解这款');f.human('您想选哪个尺码呢？');await f.service.process(owner);assert.equal(f.service.list(owner).items[0].status,expected,p.suggestion);}
});

test('pausing then resuming learning during an extraction still invalidates its pre-pause result',async t=>{
  let release,ready;const entered=new Promise(resolve=>{ready=resolve;});const f=fixture(t,{extract:async()=>{ready();await new Promise(resolve=>{release=resolve;});return {ok:true,proposals:[proposal()]};}});f.buyer();f.human();
  const running=f.service.process(owner);await entered;f.service.configure({enabled:false},owner);f.service.configure({enabled:true},owner);release();await running;
  assert.equal(f.service.list(owner).items.length,0);assert.equal(f.service.status(owner).sources.retry,1);
});
