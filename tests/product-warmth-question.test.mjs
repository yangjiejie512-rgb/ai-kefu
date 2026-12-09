import test from 'node:test';
import assert from 'node:assert/strict';
import {productWarmthQuestion,officialProductWarmthReply}from'../server/product-warmth.mjs';
import {isProductQuestion,conversationHints}from'../server/conversation-routing.mjs';
import {classifyOrdinaryConversation}from'../shared/ordinary-conversation.mjs';

const accountId='synthetic-warmth-shop',nativeProductId='810001',at=Date.parse('2026-12-02T03:00:00Z');
const stamp=new Date(at).toISOString();
function scope(attrs=[['厚薄','加厚'],['是否加绒','不加绒']],description=''){
  const source={id:'official-warmth-source',source:'wechat-official-online-product',accountId,nativeProductId,status:5,dataType:1,fetchedAt:stamp,
    title:'标题营销零下30度绝对够暖',body:'标题和旧聊天说5–10度',attrs:attrs.map(([name,value],i)=>({name,value,sourcePath:`product.attrs[${i}]`})),description,sourcePaths:description?['product.desc_info.desc']:[]};
  return {question:'厚吗\n多少度穿',accountId,officialProduct:{accountId,nativeProductId,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:[source],clock:()=>at};
}

test('short thickness and wearable-temperature questions stay on the product fact path',()=>{
  for(const question of ['厚吗','薄吗？','厚不厚','这条裤子多厚','多少度穿','适合几度穿？','零下十度能穿吗','5℃能穿吗','这款保暖吗','厚吗\n多少度穿']){
    assert.equal(productWarmthQuestion(question),true,question);assert.equal(isProductQuestion(question),true,question);
    assert.equal(conversationHints(question).canHandleOffTopic,false,question);assert.equal(classifyOrdinaryConversation(question).canHandle,false,question);
  }
  for(const question of ['你好','今天天气多少度','有没有特别保暖的款啊','东北冬天很冷，推荐一条加厚裤子','我想买暖和的外套','厚吗，给我退款','厚吗，开发票','厚吗，转人工'])assert.equal(productWarmthQuestion(question),false,question);
});

test('fresh thickness and lining facts answer both exact fragments without inventing degrees or fleece',()=>{
  const result=officialProductWarmthReply({...scope(),history:[{role:'human',body:'5–10度穿，里面很保暖'}]});
  assert.equal(result.action,'answer');assert.equal(result.mode,'product-warmth');assert.equal(result.productWarmth.verified,true);
  assert.match(result.reply,/加厚/);assert.match(result.reply,/不加绒/);assert.match(result.reply,/具体适合多少度还不能确定/);assert.match(result.reply,/您那边大概多少度/);
  assert.doesNotMatch(result.reply,/5.?10|30|绝对|一定|保证|购物问题|哪一款/);assert.equal(result.productWarmth.temperatureVerified,false);assert.equal(result.productWarmth.temperatureGuarantee,false);
  assert.deepEqual(result.productWarmth.facts.map(fact=>fact.path),['product.attrs[0]','product.attrs[1]']);
});

test('an ordinary thickness question does not add a temperature lecture or infer a filling from shell cotton',()=>{
  const result=officialProductWarmthReply({...scope([['厚薄','薄款'],['面料','95%棉']]),question:'厚吗'});
  assert.match(result.reply,/薄款/);assert.doesNotMatch(result.reply,/温度|多少度|填充|95%棉|保暖保证/);
});

test('explicitly labeled current description supports facts, while title and unreviewed chat cannot',()=>{
  const result=officialProductWarmthReply(scope([],'厚薄：加厚。填充物：白鸭绒。里料：聚酯纤维。'));
  assert.equal(result.productWarmth.verified,true);assert.match(result.reply,/白鸭绒/);assert.match(result.reply,/聚酯纤维/);
  assert.ok(result.productWarmth.facts.every(fact=>fact.path==='product.desc_info.desc'));
  const unknown=officialProductWarmthReply({...scope([['面料','95%棉']]),history:[{role:'assistant',body:'这款零下30度肯定够暖'},{role:'human',body:'5–10度'}]});
  assert.equal(unknown.productWarmth.verified,false);assert.deepEqual(unknown.productWarmth.facts,[]);assert.match(unknown.reply,/不能确认/);
  assert.doesNotMatch(unknown.reply,/95%|5.?10|30|绝对|保证|加厚|不加绒/);
});

test('conflicting or uncertain official facts are acknowledged instead of choosing the warmer value',()=>{
  const conflict=officialProductWarmthReply(scope([['厚薄','加厚']],'厚薄：薄款。'));
  assert.equal(conflict.productWarmth.verified,false);assert.deepEqual(conflict.productWarmth.conflicts,['thickness']);assert.match(conflict.reply,/标注不一致/);
  assert.doesNotMatch(conflict.reply,/标注.*加厚|标注.*薄款/);
  for(const value of ['可能加厚','未知','加厚，保证零下30度不冷']){
    const result=officialProductWarmthReply(scope([['厚薄',value]]));assert.equal(result.productWarmth.verified,false,value);assert.doesNotMatch(result.reply,/零下30|保证/);
  }
});

test('conflicting regular-versus-thick labels retain the independently verified filling and ask about the buyer climate without borrowing a human temperature guess',()=>{
  const options=scope([['厚薄','常规'],['厚度','厚款'],['填充物','聚酯纤维']]);
  const result=officialProductWarmthReply({...options,history:[{role:'human',body:'5–10度穿'}]});
  assert.match(result.reply,/填充物：聚酯纤维/);assert.match(result.reply,/厚薄标注不一致，还不能确定具体多厚/);
  assert.match(result.reply,/具体适合多少度还不能确定，您那边大概多少度呢/);assert.doesNotMatch(result.reply,/5.?10|这款.*(?:常规|厚款)|购物问题|人工客服/);
  assert.deepEqual(result.productWarmth.conflicts,['thickness']);assert.equal(result.productWarmth.verified,false);assert.equal(result.productWarmth.temperatureVerified,false);
  assert.deepEqual(result.productWarmth.facts.map(fact=>({dimension:fact.dimension,value:fact.value,path:fact.path})),[{dimension:'filling',value:'聚酯纤维',path:'product.attrs[2]'}]);
  assert.deepEqual(result.sources.map(source=>source.id),['official-warmth-source']);
});

test('equivalent structured and description thickness phrases are not a false conflict or a duplicated answer',()=>{
  const result=officialProductWarmthReply(scope([['厚薄','加厚']],'冬季加厚款。'));
  assert.equal(result.productWarmth.verified,true);assert.deepEqual(result.productWarmth.conflicts,[]);
  assert.equal(result.productWarmth.facts.filter(fact=>fact.dimension==='thickness').length,1);assert.match(result.reply,/厚薄：加厚/);
});

test('filling alone does not answer thickness and an explicit no-fleece flag remains negative',()=>{
  const fillingOnly=officialProductWarmthReply({...scope([['填充物','白鸭绒']]),question:'厚吗'});
  assert.match(fillingOnly.reply,/白鸭绒/);assert.match(fillingOnly.reply,/厚薄还没有查实/);assert.doesNotMatch(fillingOnly.reply,/加厚|肯定厚/);
  const noFleece=officialProductWarmthReply({...scope([['是否加绒','否']]),question:'加绒吗'});assert.match(noFleece.reply,/是否加绒：否/);
});

test('stale, foreign, off-sale and ambiguous identity cannot supply a thermal answer',()=>{
  const cases=[options=>{options.officialProduct.accountId='other';},options=>{options.officialProduct.nativeProductId='810002';},options=>{options.officialProduct.status=11;},
    options=>{options.officialProduct.dataType=0;},options=>{options.officialProduct.fetchedAt=new Date(at-300001).toISOString();},options=>{options.officialProductEvidence[0].fetchedAt=new Date(at-300001).toISOString();},
    options=>{options.officialProductEvidence[0].accountId='other';},options=>{options.officialProductEvidence[0].source='buyer-image';},options=>{options.productMatch={status:'ambiguous'};},options=>{options.productMatch={status:'matched',nativeProductId:'810002'};}];
  for(const mutate of cases){const options=scope();mutate(options);assert.equal(officialProductWarmthReply(options),null);}
});

test('real refund, invoice and human requests cannot be answered by the item warmth shortcut',()=>{
  for(const question of ['厚吗，给我退款','厚吗，我要开发票','厚吗，找人工客服','收到的裤子太薄，帮我换货'])assert.equal(officialProductWarmthReply({...scope(),question}),null,question);
});
