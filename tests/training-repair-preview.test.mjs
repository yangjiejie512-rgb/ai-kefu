import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createTrainingRepairPreview} from '../server/training-repair-preview.mjs';

function fixture(t){
 const db=openStore(':memory:',false);t.after(()=>db.close());const time=now();
 db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop','wechat','合成复测店','','',time,time);
 db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('case','合成买家',null,'seat-presale','human',0,time);
 db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('case','shop');
 const add=(id,role,body,meta={})=>db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,'case',role,body,JSON.stringify(meta),time);
 let request,calls=0;const preview=createTrainingRepairPreview({db,preview:async value=>{request=value;calls++;return {action:'clarify',reply:'预览结果'};}});
 return {db,add,preview,request:()=>request,calls:()=>calls};
}

test('replay preserves original native card IDs and split buyer messages but excludes the wrong and later replies',async t=>{
 const f=fixture(t);f.add('before','assistant','您想了解哪款？',{action:'clarify'});
 f.add('card','buyer','[商品卡片] 12345678901234567',{msgType:'product_share',productCard:{id:'12345678901234567'}});
 f.add('weight','buyer','我90斤');f.add('size','buyer','穿多大');
 f.add('wrong','assistant','需要人工',{replyTo:'size',action:'handoff'});f.add('later','buyer','后来我想改地址');
 const before=f.db.prepare('SELECT COUNT(*) n FROM messages').get().n;
 await f.preview({conversationId:'case',sourceMessageId:'wrong',accountId:'shop',productId:'historical-product',question:'UNTRUSTED FORM QUESTION'});
 const r=f.request();assert.equal(r.question,'[商品卡片] 12345678901234567\n我90斤\n穿多大');
 assert.deepEqual(r.currentMessages.map(row=>row.id),['card','weight','size']);assert.equal(JSON.parse(r.currentMessages[0].meta).productCard.id,'12345678901234567');
 assert.deepEqual(r.history.map(row=>row.id),['before']);assert.equal(r.fallbackProductId,'historical-product');
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,before);assert.equal(f.db.prepare('SELECT mode FROM conversations').get().mode,'human');
});

test('changed shop scope, cross-conversation sources and invalid replyTo fail closed before preview',async t=>{
 const f=fixture(t);f.add('buyer','buyer','原问题');f.add('wrong','assistant','原回复',{replyTo:'nonexistent'});
 for(const input of [{accountId:'other',sourceMessageId:'wrong'},{accountId:'shop',sourceMessageId:'buyer'},{accountId:'shop',sourceMessageId:'wrong'}])await assert.rejects(f.preview({conversationId:'case',...input}),error=>[404,409].includes(error.status));
 assert.equal(f.calls(),0);
});

test('manual examples preview without pretending to have a real buyer conversation or tool context',async t=>{
 const f=fixture(t);await f.preview({question:'如何收纳？',accountId:null,productId:null,history:[]});
 assert.deepEqual(f.request().currentMessages,[]);assert.equal(f.request().conversationId,undefined);assert.equal(f.calls(),1);
});

test('a real unresolved human task survives the limited language context in a historical replay',async t=>{
 const f=fixture(t);f.add('invoice','buyer','我要开发票');f.add('wait','assistant','请稍等',{action:'handoff',handoffCategory:'invoice',handoffBlocking:true,replyTo:'invoice'});
 for(let i=0;i<140;i++)f.add('clarify-'+i,'assistant','正在等候人工',{action:'clarify'});
 f.add('hello','buyer','你好');f.add('target','assistant','错误的问候',{action:'answer',replyTo:'hello'});
 await f.preview({conversationId:'case',sourceMessageId:'target',accountId:'shop'});assert.equal(f.request().requiredCategory,'invoice');
});

test('manual resolution and cancelled soft waits do not manufacture a historical human lock',async t=>{
 const f=fixture(t);f.add('invoice','buyer','我要开发票');f.add('wait','assistant','请稍等',{action:'handoff',handoffCategory:'invoice',handoffBlocking:true,replyTo:'invoice'});
 f.add('human','human','已经处理并说明');f.add('hello','buyer','你好');f.add('target','assistant','您好',{action:'answer',replyTo:'hello'});
 await f.preview({conversationId:'case',sourceMessageId:'target',accountId:'shop'});assert.equal(f.request().requiredCategory,null);
});
