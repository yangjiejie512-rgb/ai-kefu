import test from 'node:test';import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {buyerEventContext,createBuyerContext} from '../server/buyer-context.mjs';
import {createChatMediaStore} from '../server/chat-media.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAssignmentStore} from '../server/assignment.mjs';

function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.exec(`CREATE TABLE wechat_buyers(account_id TEXT NOT NULL,open_id TEXT NOT NULL,conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id),last_buyer_time INTEGER NOT NULL DEFAULT 0,sent_count INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account_id,open_id));
    CREATE TABLE wechat_callbacks(account_id TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,received_at TEXT NOT NULL,PRIMARY KEY(account_id,fingerprint));`);
  for(const aid of ['shop-a','shop-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  for(const [cid,aid,openid,label] of [['buyer-a','shop-a','openid-a','微信买家 · 111aaa'],['buyer-b','shop-a','openid-b','微信买家 · 222bbb'],['buyer-c','shop-b','openid-a','微信买家 · 333ccc']]){
    db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,label,null,'seat-presale','human',0,now());
    db.prepare('INSERT INTO wechat_buyers(account_id,open_id,conversation_id) VALUES (?,?,?)').run(aid,openid,cid);
  }
  const context=createBuyerContext(db);
  const message=(id,cid,meta={},role='buyer')=>db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,'[平台卡片]',JSON.stringify({remote:true,wechatMsgId:'shared-msg',preserve:'original',...meta}),now());
  let serial=0;
  const callback=(aid,value,status='processed')=>db.prepare('INSERT INTO wechat_callbacks VALUES (?,?,?,?,?)').run(aid,'callback-'+(++serial),typeof value==='string'?value:JSON.stringify(value),status,now());
  const read=id=>JSON.parse(db.prepare('SELECT meta FROM messages WHERE id=?').get(id).meta);
  return {db,context,message,callback,read};
}
const event=(overrides={})=>({Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',FromUserName:'openid-a',msg_id:'shared-msg',msg_type:'product_share',product_share:{product_id:'10001827983826'},...overrides});

test('platform product/order identifiers preserve string precision and reject unsafe numeric values',()=>{
  assert.deepEqual(buyerEventContext({msg_type:'product_share',product_share:{product_id:'10001827983826'}}),{productCard:{id:'10001827983826'}});
  assert.deepEqual(buyerEventContext({msg_type:'order_share',order_share:{order_id:'9223372036854775807'}}),{orderCard:{id:'9223372036854775807'}});
  assert.deepEqual(buyerEventContext({msg_type:'order_share',order_share:{order_id:12345}}),{orderCard:{id:'12345'}});
  for(const id of [Number.MAX_SAFE_INTEGER+1,-1,1.5,null,{},'not-an-id','1'.repeat(33)])assert.deepEqual(buyerEventContext({msg_type:'order_share',order_share:{order_id:id}}),{});
  assert.deepEqual(buyerEventContext({msg_type:'image',image:{cos_url:'https://example.com'}}),{});
});
test('buyer reference metadata is bounded, literal data and not an account nickname',()=>{
  const value=buyerEventContext({msg_type:'reference',nickname:'不可信外部字段',receiver_name:'收货人',reference:{content:'这条为新回复',ref_msg:{msg_id:'native-reference',content:'<script>literal text</script>'+'x'.repeat(1100),from_name:'买家昵称'.repeat(30),msg_type:2}}});
  assert.equal(value.reference.id,'native-reference');assert.equal(value.reference.msgType,2);assert.equal(value.reference.text.length,1000);assert.match(value.reference.text,/^<script>literal text<\/script>/);assert.equal(value.reference.fromName.length,80);
  assert.deepEqual(Object.keys(value),['reference']);assert.equal(value.platform_nickname,undefined);assert.equal(value.buyer,undefined);
});
test('historical backfill only enriches a matching account, openid, message ID and buyer role',t=>{
  const f=fixture(t);f.message('a','buyer-a');f.message('b','buyer-b');f.message('c','buyer-c');f.message('human','buyer-a',{},'human');
  f.callback('shop-a',event());assert.equal(f.context.backfill(),1);
  assert.equal(f.read('a').productCard.id,'10001827983826');for(const id of ['b','c','human'])assert.equal(f.read(id).productCard,undefined);
  assert.equal(f.read('a').preserve,'original');assert.equal(f.context.backfill(),0);
});
test('unverified callback statuses, other event types and unmatched identifiers cannot backfill messages',t=>{
  const f=fixture(t);f.message('a','buyer-a');
  for(const status of ['received','failed','pending'])f.callback('shop-a',event(),status);
  f.callback('shop-a',event({Event:'other-event'}));f.callback('shop-a',event({msg_event:'EVENT_TYPE_EVALUATE_RESULT'}));f.callback('shop-a',event({FromUserName:'someone-else'}));f.callback('shop-a',event({msg_id:'different-msg'}));
  assert.equal(f.context.backfill(),0);assert.equal(f.read('a').productCard,undefined);
});
test('backfill fills missing order/reference fields and never overwrites existing metadata',t=>{
  const f=fixture(t);f.message('a','buyer-a',{productCard:{id:'123'}});f.message('b','buyer-b');
  f.callback('shop-a',event());f.callback('shop-a',event({msg_type:'order_share',order_share:{order_id:'9223372036854775807'}}));
  f.callback('shop-a',event({FromUserName:'openid-b',msg_type:'reference',reference:{content:'新消息',ref_msg:{msg_id:'ref-2',content:'原始消息',from_name:'买家B',msg_type:1}}}));
  assert.equal(f.context.backfill(),2);assert.equal(f.read('a').productCard.id,'123');assert.equal(f.read('a').orderCard.id,'9223372036854775807');assert.equal(f.read('b').reference.text,'原始消息');assert.equal(f.context.backfill(),0);
});
test('malformed historical payloads and missing identity fields are skipped without stopping recovery',t=>{
  const f=fixture(t);f.message('a','buyer-a');
  f.callback('shop-a','{invalid-json');f.callback('shop-a','null');f.callback('shop-a','[]');
  const missingBuyer=event();delete missingBuyer.FromUserName;f.callback('shop-a',missingBuyer);
  const missingMessage=event();delete missingMessage.msg_id;f.callback('shop-a',missingMessage);
  f.callback('shop-a',event({msg_id:123}));f.callback('shop-a',event());
  assert.equal(f.context.backfill(),1);assert.equal(f.read('a').productCard.id,'10001827983826');
});
test('remarks update atomically, preserve original buyer labels and restore them when cleared',t=>{
  const f=fixture(t),owner={id:'owner-id'},original=f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a');
  const first=f.context.save('buyer-a','  老顾客小林  ',owner);assert.equal(first.buyer,'老顾客小林');assert.equal(first.buyer_remark,'老顾客小林');assert.equal(first.buyer_original,original.buyer);assert.equal(first.platform_nickname,null);assert.equal(first.buyer_identifier,'111aaa');
  assert.equal(f.db.prepare('SELECT buyer FROM conversations WHERE id=?').get('buyer-a').buyer,original.buyer);assert.equal(f.db.prepare('SELECT updated_by FROM conversation_profiles WHERE conversation_id=?').get('buyer-a').updated_by,owner.id);
  for(const remark of ['x'.repeat(81),'有\n控制字符',123,null])assert.throws(()=>f.context.save('buyer-a',remark,owner),/最多80/);
  assert.equal(f.context.decorate([original])[0].buyer,'老顾客小林');assert.equal(f.db.prepare('SELECT count(*) n FROM conversation_profiles').get().n,1);assert.throws(()=>f.context.save('missing','备注',owner),e=>e.status===404);
  const cleared=f.context.save('buyer-a','   ',owner);assert.equal(cleared.buyer,original.buyer);assert.equal(cleared.buyer_remark,'');assert.equal(f.context.decorate([f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-b')])[0].buyer,'微信买家 · 222bbb');
});
test('recipient names and order data are never repurposed as buyer nicknames',t=>{
  const f=fixture(t);f.message('a','buyer-a');f.callback('shop-a',event({msg_type:'order_share',order_share:{order_id:'1234567890123456'},nickname:'未提供的昵称',receiver_name:'收件人张三',order:{receiver:{name:'收货人李四'}}}));
  f.context.backfill();const row=f.context.decorate([f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a')])[0];assert.equal(row.buyer,'微信买家 · 111aaa');assert.equal(row.platform_nickname,null);assert.doesNotMatch(JSON.stringify(row),/收件人张三|收货人李四|未提供的昵称/);
});

test('a documented quoted-sender nickname is used only after both messages match the same shop and buyer',t=>{
  const f=fixture(t);f.message('original','buyer-a',{wechatMsgId:'native-original'});f.message('reference','buyer-a',{wechatMsgId:'native-reference'});
  f.callback('shop-a',event({msg_id:'native-reference',msg_type:'reference',reference:{content:'引用了买家自己的消息',ref_msg:{msg_id:'native-original',from_name:'真实引用发送者昵称',msg_type:1}}}));
  const original=f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a'),row=f.context.decorate([original])[0];
  assert.equal(row.platform_nickname,'真实引用发送者昵称');assert.equal(row.platform_nickname_source,'wechat-reference-sender');assert.equal(row.buyer,'真实引用发送者昵称');assert.equal(row.buyer_original,'微信买家 · 111aaa');assert.equal(row.buyer_avatar,null);
  const remarked=f.context.save('buyer-a','本店备注名',{id:'owner-id'});assert.equal(remarked.buyer,'本店备注名');assert.equal(remarked.platform_nickname,'真实引用发送者昵称');
  assert.equal(f.context.save('buyer-a','',{id:'owner-id'}).buyer,'真实引用发送者昵称');
  assert.equal(f.context.decorate([f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-c')])[0].platform_nickname,null);
});

test('a quoted seller, another buyer, another shop or unprocessed callback cannot supply the current nickname',t=>{
  const f=fixture(t);f.message('current','buyer-a',{wechatMsgId:'current-reference'});f.message('seller','buyer-a',{wechatMsgId:'seller-original'},'human');f.message('other-buyer','buyer-b',{wechatMsgId:'other-original'});f.message('other-shop','buyer-c',{wechatMsgId:'shop-original'});
  const reference=id=>event({msg_id:'current-reference',msg_type:'reference',reference:{ref_msg:{msg_id:id,from_name:'不应变成当前买家昵称',msg_type:1}}});
  for(const id of ['seller-original','other-original','shop-original','missing-original'])f.callback('shop-a',reference(id));
  f.message('valid-original','buyer-a',{wechatMsgId:'valid-original'});
  f.callback('shop-a',reference('valid-original'),'received');f.callback('shop-b',reference('valid-original'));
  f.callback('shop-a',{...reference('valid-original'),msg_id:'missing-current'});
  f.callback('shop-a',{...reference('valid-original'),msg_event:'EVENT_TYPE_EVALUATE_RESULT'});
  assert.equal(f.context.decorate([f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a')])[0].platform_nickname,null);
});

function avatarFixture(t){
  const f=fixture(t);createAccessControl(f.db);const media=createChatMediaStore(f.db),assignments=createAssignmentStore({db:f.db});
  for(const [id,role]of [['owner','owner'],['support-a','support'],['support-b','support']]){f.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'synthetic-avatar-test-hash',0,now(),now());f.db.prepare("INSERT INTO access_memberships(user_id,status,joined_at) VALUES (?,'active',?)").run(id,now());}
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=','base64');
  const image=media.saveAsset({kind:'image',name:'工作台识别头像.png',mimeType:'image/png',data:png.toString('base64')});
  return {...f,media,assignments,png,image,owner:{id:'owner',role:'owner'},one:{id:'support-a',role:'support'},two:{id:'support-b',role:'support'}};
}

test('workspace avatars are scoped private image assets and keep their explicit remark source',t=>{
  const f=avatarFixture(t);f.context.save('buyer-a','已有买家备注',f.owner);
  const saved=f.context.saveAvatar('buyer-a',f.image.id,f.owner);assert.deepEqual(saved.buyer_avatar,{source:'remark',assetId:f.image.id,revision:f.image.id});assert.equal(saved.buyer,'已有买家备注');assert.equal(saved.platform_nickname,null);
  assert.equal(JSON.stringify(saved).includes(f.png.toString('base64')),false);
  const image=f.context.avatar('buyer-a');assert.equal(image.data,f.png.toString('base64'));assert.equal(image.mimeType,'image/png');assert.equal(image.source,'remark');assert.equal(image.bytes,f.png.length);
  assert.throws(()=>f.context.avatar('buyer-b'),e=>e.status===404);assert.throws(()=>f.context.avatar('missing'),e=>e.status===404);
  f.context.save('buyer-a','修改备注不丢头像',f.owner);assert.equal(f.context.avatar('buyer-a').data,image.data);
  const removed=f.context.saveAvatar('buyer-a',null,f.owner);assert.equal(removed.buyer_avatar,null);assert.equal(removed.buyer,'修改备注不丢头像');assert.throws(()=>f.context.avatar('buyer-a'),e=>e.status===404);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM messages').get().n,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_callbacks').get().n,0);
});

test('avatar changes check the current stored login and assigned colleague, not a supplied owner role',t=>{
  const f=avatarFixture(t);
  assert.throws(()=>f.context.saveAvatar('buyer-a',f.image.id,f.one),e=>e.status===409);
  f.assignments.claim('buyer-a',f.one);assert.ok(f.context.saveAvatar('buyer-a',f.image.id,f.one).buyer_avatar);
  assert.throws(()=>f.context.saveAvatar('buyer-a',null,{...f.two,role:'owner'}),e=>e.status===409);
  assert.throws(()=>f.context.saveAvatar('buyer-a',null,{id:'missing',role:'owner'}),e=>e.status===401);
  f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.one.id);assert.throws(()=>f.context.saveAvatar('buyer-a',null,f.one),e=>e.status===401);
  assert.ok(f.context.saveAvatar('buyer-a',f.image.id,f.owner).buyer_avatar);
});

test('pending, invited, revoked and missing memberships cannot write buyer remarks or avatars through internal calls',t=>{
  const f=avatarFixture(t);f.assignments.claim('buyer-a',f.one);f.context.save('buyer-a','原备注',f.one);f.context.saveAvatar('buyer-a',f.image.id,f.one);
  for(const status of ['pending','invited','revoked']){
    f.db.prepare('UPDATE access_memberships SET status=? WHERE user_id=?').run(status,f.one.id);
    assert.throws(()=>f.context.save('buyer-a','无权修改',{...f.one,role:'owner'}),e=>e.status===403);
    assert.throws(()=>f.context.saveAvatar('buyer-a',null,{...f.one,role:'owner'}),e=>e.status===403);
  }
  f.db.prepare('DELETE FROM access_memberships WHERE user_id=?').run(f.one.id);assert.throws(()=>f.context.save('buyer-a','无成员记录',f.one),e=>e.status===403);assert.throws(()=>f.context.saveAvatar('buyer-a',null,f.one),e=>e.status===403);
  assert.equal(f.context.decorate([f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a')])[0].buyer,'原备注');assert.equal(f.context.avatar('buyer-a').data,f.png.toString('base64'));
  f.db.prepare("INSERT INTO access_memberships(user_id,status,joined_at) VALUES (?,'active',?)").run(f.one.id,now());assert.equal(f.context.save('buyer-a','恢复后的备注',f.one).buyer,'恢复后的备注');assert.equal(f.context.saveAvatar('buyer-a',null,f.one).buyer_avatar,null);
});

test('avatar validation rejects non-image uploads, spoofed MIME, oversized data and arbitrary URLs',t=>{
  const f=avatarFixture(t),file=f.media.saveAsset({kind:'file',name:'图片内容但文件类型.bin',data:f.png.toString('base64')});
  for(const value of [file.id,'https://example.com/private.png','missing',123,undefined,{}])assert.throws(()=>f.context.saveAvatar('buyer-a',value,f.owner));
  f.db.prepare('UPDATE chat_images SET image=? WHERE id=?').run(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),f.image.id);assert.throws(()=>f.context.saveAvatar('buyer-a',f.image.id,f.owner),/内容与图片格式/);
  f.db.prepare('UPDATE chat_images SET image=? WHERE id=?').run(Buffer.alloc(5*1024*1024+1),f.image.id);assert.throws(()=>f.context.saveAvatar('buyer-a',f.image.id,f.owner),/5MB/);
  assert.equal(f.context.decorate([f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a')])[0].buyer_avatar,null);
});

test('older remark profiles migrate without losing names or changing conversation buyer labels',t=>{
  const f=fixture(t);f.db.exec('DROP TABLE conversation_profiles');
  f.db.exec("CREATE TABLE conversation_profiles(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),remark TEXT NOT NULL DEFAULT '',updated_by TEXT,updated_at TEXT NOT NULL)");
  f.db.prepare('INSERT INTO conversation_profiles VALUES (?,?,?,?)').run('buyer-a','升级前的备注','old-owner',now());
  const context=createBuyerContext(f.db),original=f.db.prepare('SELECT * FROM conversations WHERE id=?').get('buyer-a');
  assert.equal(context.decorate([original])[0].buyer,'升级前的备注');assert.equal(context.decorate([original])[0].buyer_avatar,null);assert.equal(context.save('buyer-a','升级后的备注',{id:'old-owner'}).buyer,'升级后的备注');assert.equal(original.buyer,'微信买家 · 111aaa');
});
