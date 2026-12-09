import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {fixedCandidates,fixedReply,matchesFixedReply,fixedReplyIntentConflict} from '../server/fixed-replies.mjs';
import {productShoppingIntent} from '../shared/product-shopping-intent.mjs';

const correction={id:'material-correction',keywords:['直播间说是羽绒服'],reply:'亲这款是棉服来的哦，主播可能讲解的时候把款式对接错误了十分抱歉呢',matchMode:'exact'};
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const insert=db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)');
  for(const rule of [correction,{id:'recommend',keywords:['推荐羽绒服'],reply:'想看长款还是短款呢？',matchMode:'exact'},{id:'greeting',keywords:['你好'],reply:'您好，请问需要了解什么？',matchMode:'exact'}])insert.run(rule.id,JSON.stringify(rule.keywords),rule.reply,rule.matchMode,1,now(),now());
  return db;
}

test('the two reported down-jacket shopping requests cannot retrieve the cotton correction reply',t=>{
  const db=fixture(t);
  for(const question of ['我想买羽绒服帮我推荐一下','我让你推荐一下羽绒服一下链接啊']){
    assert.equal(matchesFixedReply(question,correction),false);assert.ok(fixedReplyIntentConflict(question,correction));
    const candidates=fixedCandidates(db,question);assert.equal(candidates.some(row=>row.id===correction.id),false);assert.equal(candidates.some(row=>row.id==='recommend'),true);assert.equal(fixedReply(db,question),null);
  }
  assert.deepEqual(productShoppingIntent('我想买羽绒服帮我推荐一下'),{category:'羽绒服',key:'down-jacket',requestLink:false,recommendation:true});
  assert.deepEqual(productShoppingIntent('我让你推荐一下羽绒服一下链接啊'),{category:'羽绒服',key:'down-jacket',requestLink:true,recommendation:true});
});

test('genuine material, filling and livestream correction questions retain the fixed answer candidate',t=>{
  const db=fixture(t);
  for(const question of ['这款是羽绒服吗','主播说是羽绒','直播间说是羽绒服','是棉服还是羽绒服','这件填充是棉还是羽绒','你推荐的这款是羽绒服吗','上面推荐那件是棉服吗']){
    assert.equal(productShoppingIntent(question),null,question);assert.equal(fixedReplyIntentConflict(question,correction),null,question);assert.equal(fixedCandidates(db,question).some(row=>row.id===correction.id),true,question);
  }
  assert.equal(fixedReply(db,'直播间说是羽绒服').reply,correction.reply);
});

test('an incorrectly configured exact buying phrase still cannot select a material correction',()=>{
  const question='我想买羽绒服帮我推荐一下';assert.equal(matchesFixedReply(question,{...correction,keywords:[question]}),false);
  assert.equal(matchesFixedReply('有羽绒服吗',{...correction,keywords:['羽绒服'],matchMode:'inquiry'}),false);
});

test('link requests and split buyer messages continue shopping without inheriting the AI cotton correction',t=>{
  const db=fixture(t),history=[{role:'buyer',body:'我想买羽绒服'},{role:'assistant',body:correction.reply,meta:{action:'answer'}}];
  for(const question of ['帮我推荐一下','给个链接','那就发链接啊']){
    assert.equal(productShoppingIntent(question,history).category,'羽绒服');assert.equal(fixedCandidates(db,question,history).some(row=>row.id===correction.id),false);
  }
});

test('explicit category changes, negation, ambiguity and hard boundaries prevent old category reuse',()=>{
  const history=[{role:'buyer',body:'我想买羽绒服'}];
  assert.equal(productShoppingIntent('不要羽绒服，给我推荐棉服',history).key,'padded-jacket');
  assert.equal(productShoppingIntent('不要棉服，给我羽绒服链接',history).key,'down-jacket');
  assert.equal(productShoppingIntent('推荐羽绒服或者棉服',history).category,null);
  assert.equal(productShoppingIntent('不要羽绒服，给个链接',history).category,null);
  for(const boundary of [{role:'human',body:'已接管'},{role:'system',body:'已交回AI'},{role:'assistant',meta:{action:'handoff',handoffCategory:'invoice',handoffBlocking:true}},{role:'buyer',body:'[商品卡片]',meta:{msgType:'product_share'}}])assert.equal(productShoppingIntent('帮我推荐一下',[...history,boundary]).category,null);
  assert.equal(productShoppingIntent('我要退货，顺便推荐羽绒服'),null);
});

test('ordinary links, material statements and withdrawn recommendations do not become shopping actions',()=>{
  for(const question of ['链接里写的是羽绒服','我不是要买羽绒服，只问这款是不是棉服','不需要推荐，先告诉我材质','不要发链接','不需要链接','这款多少钱','你好'])assert.equal(productShoppingIntent(question),null,question);
});

test('clear new-category purchases, catalog links and availability requests all enable product search',()=>{
  for(const question of ['我想买羽绒服','给我羽绒服链接','你家有羽绒服吗']){
    const intent=productShoppingIntent(question);assert.equal(intent.key,'down-jacket',question);assert.equal(intent.recommendation,true,question);
  }
  assert.equal(productShoppingIntent('原来这件是棉服，那推荐羽绒服').key,'down-jacket');
  assert.equal(productShoppingIntent('原来这件是棉服那推荐羽绒服').key,'down-jacket');
  assert.equal(productShoppingIntent('不要棉服我要羽绒服链接').key,'down-jacket');
  for(const question of ['我想买这款，它是羽绒吗','这件羽绒是真的吗','这款有羽绒吗','这款羽绒服给我链接'])assert.equal(productShoppingIntent(question),null,question);
  const material={keywords:['这款是白鸭绒吗'],reply:'这款填充物是白鸭绒，可点本商品卡购买',matchMode:'exact'};
  assert.equal(matchesFixedReply('这款是白鸭绒吗',material),true);assert.equal(fixedReplyIntentConflict('这款是白鸭绒吗',material),null);
});

test('ordinary outfit recommendations stay in styling while explicit new garments remain shopping',()=>{
  for(const question of ['这件搭配什么好看，有推荐吗？','这件羽绒服怎么搭配，有推荐吗','怎么搭配羽绒服好看，有推荐吗','羽绒服推荐什么穿搭','这款怎么搭，帮我推荐一下']){
    assert.equal(productShoppingIntent(question),null,question);
    assert.equal(productShoppingIntent(question,[{role:'buyer',body:'我想买羽绒服'}]),null,question);
  }
  for(const question of ['搭配这件，推荐一件羽绒服','这件怎么搭配？推荐一件羽绒服','我想买羽绒服搭配牛仔裤','搭配用的羽绒服给我个链接']){
    const result=productShoppingIntent(question);assert.equal(result?.recommendation,true,question);assert.equal(result.key,'down-jacket',question);
  }
});
