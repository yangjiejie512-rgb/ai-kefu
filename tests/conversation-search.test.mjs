import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createBuyerContext} from '../server/buyer-context.mjs';
import {createConversationSearch,conversationSearchExcerpt} from '../server/conversation-search.mjs';

function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const time='2026-11-25T01:00:00.000Z';
  for(const [id,platform]of [['wx-a','wechat'],['wx-b','wechat'],['dy-a','douyin']])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,platform,'店铺'+id,'','',time,time);
  db.exec('CREATE TABLE wechat_buyers(account_id TEXT,open_id TEXT,conversation_id TEXT); CREATE TABLE aftersales_plans(conversation_id TEXT,account_id TEXT,order_ref TEXT,summary TEXT,description TEXT,created_at TEXT);');
  const conversation=(id,accountId,buyer='微信买家 · '+id)=>{db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(id,buyer,null,'seat-presale','human',0,time);if(accountId)db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(id,accountId);};
  conversation('a','wx-a');conversation('b','wx-b');conversation('c','dy-a','买家Alice');conversation('local',null,'本地测试');
  db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?)').run('wx-a','original-openid-a','a');
  const buyerContext=createBuyerContext(db);
  db.prepare('INSERT INTO conversation_profiles(conversation_id,remark,updated_by,updated_at) VALUES (?,?,?,?)').run('a','回头客小丽','owner',time);
  const message=(id,cid,body,meta={},createdAt=time,role='buyer')=>db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,typeof meta==='string'?meta:JSON.stringify(meta),createdAt);
  const search=createConversationSearch({db,buyerContext,assertMember:actor=>['owner','support'].includes(actor.id)}).search;
  const find=(q,options={})=>search({id:'support'},{q,...options});
  return {db,message,find,search};
}

test('search finds original buyer labels, staff remarks and platform identifiers across shared authorized stores',t=>{
  const f=fixture(t);
  for(const q of ['回头客','微信买家 · a','original-openid-a']){const result=f.find(q,{type:'buyer'});assert.equal(result.total,1);assert.equal(result.items[0].conversationId,'a');assert.equal(result.items[0].buyer,'回头客小丽');assert.equal(result.items[0].matchedBy,'buyer');}
  assert.equal(f.find('ALICE',{type:'buyer'}).items[0].conversationId,'c');
  assert.equal(f.find('本地测试').total,0);assert.equal(f.find('本地测试',{accountId:'unassigned',platform:'local'}).items[0].conversationId,'local');
});

test('structured order cards retain exact long order IDs and results target the matching message',t=>{
  const f=fixture(t),id='9223372036854775807';f.message('order-a','a','[买家发送了订单卡片]',{orderCard:{id}});
  const result=f.find(id,{type:'order'});assert.equal(result.total,1);assert.equal(result.items[0].messageId,'order-a');assert.equal(result.items[0].matchedBy,'order');assert.equal(result.items[0].excerpt,'订单 '+id);
  f.message('received-order','b','[订单]',{receivedCard:{type:'order',order:{id:'order-verified-788'}}});assert.equal(f.find('order-verified-788',{type:'order'}).items[0].conversationId,'b');
  f.message('typed-order','c','我的订单号是1234567890123456');assert.equal(f.find('1234567890123456',{type:'order'}).items[0].messageId,'typed-order');
});

test('saved aftersales order info is searchable without network calls and stays scoped to its account',t=>{
  const f=fixture(t);f.db.prepare('INSERT INTO aftersales_plans VALUES (?,?,?,?,?,?)').run('a','wx-a','3740647098887092224','订单商品：白色羊毛衫','掉毛处理','2026-11-25T02:00:00.000Z');
  for(const q of ['3740647098887092224','羊毛衫','掉毛']){const r=f.find(q,{type:'order'});assert.equal(r.total,1);assert.equal(r.items[0].conversationId,'a');assert.equal(r.items[0].messageId,null);}
  assert.equal(f.find('羊毛衫',{type:'order',accountId:'wx-b'}).total,0);
  f.db.prepare('INSERT INTO aftersales_plans VALUES (?,?,?,?,?,?)').run('b','wx-a','999999999','misbound record','wrong shop','2026-11-25T02:00:00.000Z');
  assert.equal(f.find('misbound record',{type:'order'}).total,0);
});

test('keyword search covers conversation text, quoted text and product titles but excludes arbitrary metadata',t=>{
  const f=fixture(t);f.message('buyer','a','这件衣服领口起球了');f.message('agent','b','关于领口的处理建议',{},'2026-11-25T02:00:00.000Z','human');f.message('quoted','c','[引用]',{reference:{text:'领口尺码详情'}});
  const result=f.find('领口',{type:'message'});assert.equal(result.total,3);assert.equal(result.items[0].conversationId,'b');
  f.message('card','a','[卡片]',{productCard:{id:'10000',title:'紫色长款棉衣'}});assert.equal(f.find('长款棉衣',{type:'message'}).items[0].messageId,'card');
  f.message('private-meta','b','公开消息',{raw:{token:'never-search-this-token'},mediaUrl:'https://example.com/never-search-this-url'});
  assert.equal(f.find('never-search-this').total,0);
});

test('account and channel filters never return another store or include unassigned local data by default',t=>{
  const f=fixture(t);for(const cid of ['a','b','c','local'])f.message('shared-'+cid,cid,'共同关键词');
  assert.deepEqual(f.find('共同关键词',{accountId:'wx-a'}).items.map(row=>row.conversationId),['a']);
  assert.deepEqual(f.find('共同关键词',{platform:'wechat'}).items.map(row=>row.conversationId),['a','b']);
  assert.deepEqual(f.find('共同关键词',{platform:'douyin'}).items.map(row=>row.conversationId),['c']);
  assert.equal(f.find('共同关键词').total,3);
  assert.equal(f.find('共同关键词',{accountId:'unassigned',platform:'local'}).total,1);
  assert.throws(()=>f.find('共同关键词',{accountId:'wx-a',platform:'douyin'}),e=>e.status===400);
  assert.throws(()=>f.find('共同关键词',{accountId:'missing'}),e=>e.status===404);
});

test('LIKE wildcard characters and SQL syntax are literal and cannot broaden results',t=>{
  const f=fixture(t);f.message('literal','a',"优惠100%_sale\\price OR 1=1 --");f.message('normal','b','优惠100元其他');
  for(const query of ['%','_','\\','%_sale\\price','OR 1=1 --'])assert.deepEqual(f.find(query).items.map(row=>row.conversationId),['a']);
  assert.equal(f.find("' OR 1=1 --").total,0);
});

test('search returns one latest match per conversation and paginates consistently without truncating total',t=>{
  const f=fixture(t);f.message('old','a','同一个关键词',{},'2026-11-25T01:00:00.000Z');f.message('new','a','较新的关键词',{},'2026-11-25T03:00:00.000Z');f.message('second','b','关键词',{},'2026-11-25T02:00:00.000Z');
  const first=f.find('关键词',{limit:'1'}),second=f.find('关键词',{limit:'1',offset:'1'});
  assert.equal(first.total,2);assert.equal(first.hasMore,true);assert.equal(first.items[0].messageId,'new');assert.equal(second.items[0].messageId,'second');assert.equal(second.hasMore,false);
  assert.equal(f.find('关键词',{offset:'40'}).items.length,0);
});

test('invalid JSON metadata does not break text search or leak raw malformed data',t=>{
  const f=fixture(t);f.message('invalid','a','仍然可以搜索','{not-json');f.message('null','b','仍然可以搜索','null');
  const result=f.find('仍然可以');assert.equal(result.total,2);assert.equal(JSON.stringify(result).includes('not-json'),false);
});

test('membership and bounded query checks run before reading saved history',t=>{
  const f=fixture(t);for(const actor of [null,{id:'pending'},{id:'deleted'}])assert.throws(()=>f.search(actor,{q:'微信买家'}),e=>e.status===403);
  for(const q of [undefined,null,123,'','   ','x'.repeat(161),'有\n换行'])assert.throws(()=>f.find(q),e=>e.status===400);
  for(const options of [{type:'unknown'},{limit:31},{limit:0},{offset:-1},{offset:1.5},{offset:100001}])assert.throws(()=>f.find('买家',options),e=>e.status===400);
});

test('snippets show the matching portion of long messages with bounded plain text',()=>{
  const result=conversationSearchExcerpt('前'.repeat(300)+'<script>领口详情</script>'+'后'.repeat(300),'领口');
  assert.ok(result.length<=182);assert.match(result,/^…/);assert.match(result,/领口详情/);assert.ok(result.endsWith('…'));assert.match(result,/<script>/);
});
