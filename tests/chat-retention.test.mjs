import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createApp} from '../server/app.mjs';
import {retentionCutoff,planChatRetention,applyChatRetention} from '../server/chat-retention.mjs';

const stamp='2026-12-05T04:05:06.789Z',clock=()=>Date.parse(stamp),old='2026-09-01T03:00:00.000Z';
const config={enabled:true,keepMonths:2,permanentDeletionAcknowledged:true};
function fixture(t,{db:provided}={}){
  const db=provided||openStore(':memory:',false);if(!provided)t.after(()=>db.close());let serial=0;
  const options={clock,config};
  const message=(cid,role,body='合成普通咨询',meta={},at=old)=>{
    const id='retention-message-'+(++serial);db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,JSON.stringify(meta),at);return id;
  };
  const conversation=(name='conversation-'+(++serial),{mode='ai',at=old,meta={},platform='wechat'}={})=>{
    const account='account-'+name;
    db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(account,platform,'合成店铺','','',old,old);
    db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(name,'合成买家',null,'seat-presale',mode,0,old);
    db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(name,account);
    const ids=[message(name,'buyer','这款是什么面料？',{},at),message(name,'assistant','合成面料说明。',{action:'answer',delivery:'sent'},at),message(name,'buyer','谢谢',{},at),message(name,'assistant','不客气',{action:'answer',delivery:'sent',remote:true,...meta},at)];
    return {id:name,account,ids};
  };
  const plan=()=>planChatRetention(db,options);
  const apply=(value=plan())=>applyChatRetention(db,{...options,expectedPlanHash:value.planHash});
  return {db,message,conversation,plan,apply,options};
}
function images(db){db.exec('CREATE TABLE IF NOT EXISTS chat_images(id TEXT PRIMARY KEY,name TEXT,mime_type TEXT,image BLOB,is_sticker INTEGER,created_at TEXT);');}
function image(db,{id=randomUUID(),sticker=0,at=old}={}){images(db);db.prepare('INSERT INTO chat_images(id,name,mime_type,image,is_sticker,created_at) VALUES (?,?,?,?,?,?)').run(id,'合成素材','application/octet-stream',Buffer.alloc(8192,7),sticker,at);return id;}
function bindImages(db,id,assets){db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({images:assets.map(value=>({id:value}))}),id);}
function content(db){return JSON.stringify(db.prepare('SELECT rowid,* FROM messages ORDER BY rowid').all());}

test('calendar cutoff uses China time, clamps short months and retains exact boundary',()=>{
  assert.equal(retentionCutoff(Date.parse('2026-12-05T04:05:06.789Z')),'2026-10-05T04:05:06.789Z');
  assert.equal(retentionCutoff(Date.parse('2027-01-31T12:00:00.000Z')),'2026-11-30T12:00:00.000Z');
  assert.equal(retentionCutoff(Date.parse('2026-12-31T20:00:00.000Z')),'2026-10-31T20:00:00.000Z');
  assert.throws(()=>retentionCutoff(Date.now(),1),/RETENTION_CLOCK_INVALID/);
});

test('planning is read-only and apply removes only older ended messages while preserving rows and high-water IDs',t=>{
  const f=fixture(t),a=f.conversation(),b=f.conversation('recent',{at:'2026-11-05T00:00:00.000Z'}),boundary=f.conversation('boundary',{at:'2026-10-05T04:05:06.789Z'});
  const before=content(f.db),high=f.db.prepare('SELECT MAX(rowid) n FROM messages').get().n;
  const plan=f.plan();assert.equal(content(f.db),before);assert.equal(plan.counts.messages,3);assert.equal(plan.counts.conversations,1);
  assert.equal(JSON.stringify(plan).includes(a.id),false);assert.equal(JSON.stringify(plan).includes('合成'),false);
  const receipt=f.apply(plan);assert.equal(receipt.complete,true);assert.equal(receipt.physicalSpaceReclaimed,false);
  assert.deepEqual(f.db.prepare('SELECT id FROM messages WHERE conversation_id=? ORDER BY rowid').all(a.id).map(row=>row.id),[a.ids.at(-1)]);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id IN (?,?)').get(b.id,boundary.id).n,8);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations').get().n,3);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_accounts').get().n,3);
  const next=f.message(a.id,'buyer','再次询问');assert.ok(f.db.prepare('SELECT rowid n FROM messages WHERE id=?').get(next).n>high);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('a new current message or changed plan is not silently deleted after dry run',t=>{
  const f=fixture(t),c=f.conversation(),plan=f.plan();f.message(c.id,'buyer','我还有问题',{},stamp);
  const before=content(f.db);assert.throws(()=>f.apply(plan),/RETENTION_PLAN_CHANGED/);assert.equal(content(f.db),before);assert.equal(f.plan().counts.messages,0);
});

test('deletion requires the exact enabled two-month policy and explicit permanent-deletion acknowledgement',t=>{
  const f=fixture(t);f.conversation();const before=content(f.db);
  for(const value of [undefined,{}, {...config,enabled:false},{...config,keepMonths:60},{...config,permanentDeletionAcknowledged:false}])assert.throws(()=>planChatRetention(f.db,{clock,config:value}),/RETENTION_NOT_AUTHORIZED/);
  assert.throws(()=>applyChatRetention(f.db,f.options),/RETENTION_PLAN_REQUIRED/);assert.equal(content(f.db),before);
});

test('all configured platform chats use the same conservative preservation boundary',t=>{
  const f=fixture(t);for(const platform of ['wechat','kuaishou','pinduoduo','baidu','douyin','xiaohongshu'])f.conversation(platform,{platform});
  const plan=f.plan();assert.equal(plan.counts.conversations,6);assert.equal(plan.counts.messages,18);f.apply(plan);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations').get().n,6);
});

test('colloquial already-purchased messages retain their complete order conversation',t=>{
  const f=fixture(t);
  for(const body of ['我刚拍了这件','昨天买的这件','我已经买了','我上周下的单']){
    const c=f.conversation();f.db.prepare('UPDATE messages SET body=? WHERE id=?').run(body,c.ids[0]);
  }
  const before=content(f.db),plan=f.plan();assert.equal(plan.counts.messages,0);f.apply(plan);assert.equal(content(f.db),before);
});

test('manual mode, explicit unread state, pending assignments and unresolved replies remain untouched',t=>{
  const f=fixture(t);f.db.exec('CREATE TABLE conversation_assignments(conversation_id TEXT PRIMARY KEY,state TEXT);CREATE TABLE conversation_read_states(conversation_id TEXT PRIMARY KEY,mark_kind TEXT,buyer_rowid INTEGER,buyer_message_id TEXT);');
  f.conversation('human',{mode:'human'});const unread=f.conversation('unread'),assigned=f.conversation('assigned'),resolved=f.conversation('resolved');
  f.db.prepare('INSERT INTO conversation_read_states VALUES (?,?,?,?)').run(unread.id,'unread',0,null);
  f.db.prepare('INSERT INTO conversation_assignments VALUES (?,?)').run(assigned.id,'waiting');f.db.prepare('INSERT INTO conversation_assignments VALUES (?,?)').run(resolved.id,'resolved');
  for(const meta of [{action:'clarify'},{action:'handoff'},{delivery:'failed'},{handoffBlocking:true},{pendingCategory:'after-sales'}])f.conversation('pending-'+randomUUID(),{meta});
  assert.equal(f.plan().counts.conversations,1);assert.equal(f.plan().counts.messages,3);
});

test('buyer-only or unacknowledged remote replies are not inferred to be resolved',t=>{
  const f=fixture(t),c=f.conversation();f.message(c.id,'buyer','还有问题',{},old);
  f.conversation('remote-unsent',{meta:{remote:true,delivery:undefined}});
  f.conversation('stale-answer',{meta:{replyTo:'a-different-buyer-message'}});assert.equal(f.plan().counts.messages,0);
});

test('invalid dates, malformed metadata, unfamiliar roles and recent messages fail closed for the entire conversation',t=>{
  for(const mutate of [
    (f,c)=>f.db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-02-30T00:00:00.000Z',c.ids[0]),
    (f,c)=>f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run('{broken',c.ids[0]),
    (f,c)=>f.db.prepare('UPDATE messages SET role=? WHERE id=?').run('unknown',c.ids[0]),
    (f,c)=>f.db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(stamp,c.ids[0]),
  ]){const f=fixture(t),c=f.conversation();mutate(f,c);assert.equal(f.plan().counts.messages,0);}
});

test('order cards, order facts and aftersale language protect historical order lookup evidence and whole conversations',t=>{
  for(const [body,meta]of [['订单号1234567890123456789',{}],['买家消息',{orderCard:{id:'1234567890123456789'}}],['买家消息',{msgType:'order_share'}],['退货已经寄回了',{}],['合成说明',{logistics:{orderId:'1234567890123456789'}}]]){
    const f=fixture(t),c=f.conversation();f.db.prepare('UPDATE messages SET body=?,meta=? WHERE id=?').run(body,JSON.stringify(meta),c.ids[0]);const before=content(f.db);
    assert.equal(f.plan().counts.messages,0);f.apply();assert.equal(content(f.db),before);
  }
});

test('aftersale, note, training and learning source records preserve the entire related chat',t=>{
  for(const table of ['aftersales_plans','aftersales_evidence','order_note_links','order_note_plans','training_repairs','human_learning_sources']){
    const f=fixture(t),c=f.conversation();f.db.exec('CREATE TABLE '+table+'(conversation_id TEXT PRIMARY KEY)');f.db.prepare('INSERT INTO '+table+' VALUES (?)').run(c.id);
    assert.equal(f.plan().counts.messages,0,table);
  }
});

test('unknown message foreign-key children preserve their referenced conversations',t=>{
  const f=fixture(t),c=f.conversation();f.db.exec('CREATE TABLE future_message_evidence(source TEXT REFERENCES messages(id))');f.db.prepare('INSERT INTO future_message_evidence VALUES (?)').run(c.ids[0]);
  assert.equal(f.plan().counts.messages,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('retained quoted messages and read-state IDs protect the complete reference chain',t=>{
  const f=fixture(t),c=f.conversation();f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({action:'answer',delivery:'sent',quote:{id:c.ids[1]}}),c.ids[3]);
  f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({action:'answer',delivery:'sent',replyTo:c.ids[0]}),c.ids[1]);
  const plan=f.plan();assert.equal(plan.counts.messages,1);f.apply(plan);
  assert.deepEqual(f.db.prepare('SELECT id FROM messages WHERE conversation_id=? ORDER BY rowid').all(c.id).map(row=>row.id),[c.ids[0],c.ids[1],c.ids[3]]);
});

test('only uniquely owned obsolete message assets are deleted; shared assets, stickers and recent uploads survive',t=>{
  const f=fixture(t),c=f.conversation(),recent=f.conversation('recent',{at:stamp});
  const unique=image(f.db),shared=image(f.db),sticker=image(f.db,{sticker:1}),newUpload=image(f.db,{at:stamp});
  bindImages(f.db,c.ids[0],[unique,shared,sticker,newUpload]);bindImages(f.db,recent.ids[0],[shared]);
  f.db.exec('CREATE TABLE chat_transcripts(asset_id TEXT PRIMARY KEY REFERENCES chat_images(id),text TEXT,model TEXT,created_at TEXT)');f.db.prepare('INSERT INTO chat_transcripts VALUES (?,?,?,?)').run(unique,'合成转写','fake',old);
  const plan=f.plan();assert.equal(plan.assetCleanupSkippedUnknownSchema,false);assert.equal(plan.counts.chatAssets,1);assert.equal(plan.counts.chatAssetBytes,8192);
  f.apply(plan);assert.equal(f.db.prepare('SELECT 1 FROM chat_images WHERE id=?').get(unique),undefined);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM chat_images').get().n,3);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM chat_transcripts').get().n,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('profile, knowledge and arbitrary retained JSON references keep shared media',t=>{
  const f=fixture(t),c=f.conversation(),asset=image(f.db);bindImages(f.db,c.ids[0],[asset]);
  f.db.exec('CREATE TABLE conversation_profiles(conversation_id TEXT PRIMARY KEY,avatar_asset_id TEXT)');f.db.prepare('INSERT INTO conversation_profiles VALUES (?,?)').run(c.id,asset);
  assert.equal(f.plan().counts.chatAssets,0);f.apply();assert.ok(f.db.prepare('SELECT 1 FROM chat_images WHERE id=?').get(asset));
});

test('unknown schemas skip asset reclamation while safe old message cleanup remains available',t=>{
  const f=fixture(t),c=f.conversation(),asset=image(f.db);bindImages(f.db,c.ids[0],[asset]);f.db.exec('CREATE TABLE future_store(payload TEXT)');
  const plan=f.plan();assert.equal(plan.counts.messages,3);assert.equal(plan.counts.chatAssets,0);assert.equal(plan.assetCleanupSkippedUnknownSchema,true);f.apply(plan);
  assert.ok(f.db.prepare('SELECT 1 FROM chat_images WHERE id=?').get(asset));
});

test('pending transport rows preserve a chat and old terminal delivery rows are deleted atomically with their messages',t=>{
  const f=fixture(t),c=f.conversation();f.db.exec('CREATE TABLE wechat_outbox(id TEXT PRIMARY KEY,account_id TEXT,conversation_id TEXT,message_id TEXT REFERENCES messages(id),payload TEXT,reply_to TEXT,status TEXT,created_at TEXT)');
  f.db.prepare('INSERT INTO wechat_outbox VALUES (?,?,?,?,?,?,?,?)').run('fake-box',c.account,c.id,c.ids[1],'{}',null,'queued',old);
  assert.equal(f.plan().counts.messages,0);f.db.prepare("UPDATE wechat_outbox SET status='sent'").run();const plan=f.plan();assert.equal(plan.counts.outboxRows,1);f.apply(plan);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_outbox').get().n,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('a foreign or recently accessed media cache is protected, while matching expired BLOB caches can be removed',t=>{
  for(const [account,recent,expected]of [['same',false,3],['foreign',false,0],['same',true,0]]){
    const f=fixture(t),c=f.conversation();f.db.exec('CREATE TABLE wechat_buyer_media(message_id TEXT PRIMARY KEY REFERENCES messages(id),conversation_id TEXT,account_id TEXT,created_at TEXT,accessed_at TEXT,media BLOB)');
    f.db.prepare('INSERT INTO wechat_buyer_media VALUES (?,?,?,?,?,?)').run(c.ids[0],c.id,account==='same'?c.account:'foreign',old,recent?stamp:old,Buffer.alloc(9000,1));
    const plan=f.plan();assert.equal(plan.counts.messages,expected);if(expected){assert.equal(plan.counts.buyerMediaBytes,9000);f.apply(plan);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_buyer_media').get().n,0);}
  }
});

test('transaction errors roll back every selected message and cache deletion',t=>{
  const f=fixture(t);f.conversation();const before=content(f.db),plan=f.plan();let deletes=0;
  const wrapped=new Proxy(f.db,{get(target,key){
    if(key==='prepare')return sql=>{
      const statement=target.prepare(sql);if(!sql.startsWith('DELETE FROM messages'))return statement;
      return {run(...args){if(++deletes===2)throw new Error('synthetic-stop');return statement.run(...args);}};
    };
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  assert.throws(()=>applyChatRetention(wrapped,{...f.options,expectedPlanHash:plan.planHash}),/synthetic-stop/);
  assert.equal(deletes,2);assert.equal(content(f.db),before);assert.equal(f.db.isTransaction,false);
});

test('unknown deletion triggers cannot mutate unrelated financial or knowledge records',t=>{
  const f=fixture(t);f.conversation();const before=content(f.db);
  f.db.exec("CREATE TRIGGER unsafe_cleanup AFTER DELETE ON messages BEGIN DELETE FROM knowledge;END;");
  assert.throws(()=>f.plan(),/RETENTION_SCHEMA_UNSUPPORTED/);assert.equal(content(f.db),before);
});

test('one apply batch is bounded to one hundred conversations and never deletes the retained high-water rows',t=>{
  const f=fixture(t);for(let index=0;index<101;index++)f.conversation('c-'+String(index).padStart(3,'0'));
  const plan=f.plan();assert.equal(plan.counts.conversations,100);assert.equal(plan.counts.messages,300);assert.equal(plan.batchLimited,true);f.apply(plan);
  assert.equal(f.plan().counts.messages,3);
});

test('bounded daily rotation reaches eligible chats behind a thousand preserved order conversations',t=>{
  const f=fixture(t);for(let index=0;index<1000;index++){
    const c=f.conversation('a-protected-'+String(index).padStart(4,'0'));
    f.db.prepare('UPDATE messages SET body=? WHERE id=?').run('这笔订单需要继续保存。',c.ids[0]);
  }
  const c=f.conversation('z-eligible');let reached=false;
  for(let day=0;day<3;day++){
    const plan=planChatRetention(f.db,{config,clock:()=>clock()+day*86400000});
    assert.equal(plan.batchLimited,true);assert.ok(plan.scannedConversations<=1000);
    if(plan.counts.messages===3){reached=true;break;}
  }
  assert.equal(reached,true);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id=?').get(c.id).n,4);
});

test('the complete app schema permits safe private BLOB cleanup and preserves real knowledge/profile references without any network',async t=>{
  let requests=0;const app=createApp({dbPath:':memory:',seed:false,fetchImpl:async()=>{requests++;assert.fail('No network is permitted in retention tests.');}});t.after(()=>app.close());
  const f=fixture(t,{db:app.db}),c=f.conversation(),asset=image(f.db),avatar=image(f.db),knowledge=image(f.db);bindImages(f.db,c.ids[0],[asset,avatar,knowledge]);
  f.db.prepare('INSERT INTO conversation_profiles(conversation_id,remark,updated_by,updated_at,avatar_asset_id) VALUES (?,?,?,?,?)').run(c.id,'合成备注',null,old,avatar);
  f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('safe-knowledge',null,'合成知识','合成业务规则','常见问答','approved',old,old);
  f.db.prepare('INSERT INTO size_chart_images(id,knowledge_id,asset_id,caption,width,height,created_at) VALUES (?,?,?,?,?,?,?)').run('chart','safe-knowledge',knowledge,'合成图',2,2,old);
  const beforeSettings=f.db.prepare('SELECT value FROM settings').get().value;
  const plan=f.plan();assert.equal(plan.assetCleanupSkippedUnknownSchema,false);assert.equal(plan.counts.chatAssets,1);assert.equal(plan.counts.messages,3);f.apply(plan);
  assert.equal(f.db.prepare('SELECT 1 FROM chat_images WHERE id=?').get(asset),undefined);assert.ok(f.db.prepare('SELECT 1 FROM chat_images WHERE id=?').get(avatar));assert.ok(f.db.prepare('SELECT 1 FROM chat_images WHERE id=?').get(knowledge));
  assert.equal(f.db.prepare('SELECT value FROM settings').get().value,beforeSettings);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,1);assert.equal(requests,0);
});
