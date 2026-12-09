import test from 'node:test';
import assert from 'node:assert/strict';
import {postPurchaseSizingQuestion} from '../shared/post-purchase-sizing.mjs';
import {postPurchaseSizingReply} from '../server/post-purchase-sizing.mjs';

const buyer=body=>({role:'buyer',body});
const assistant=(meta={action:'clarify'})=>({role:'assistant',body:'请说一下具体情况。',meta});
const screenshot='我昨天按体重拍的XL，已经到货了，挺喜欢的，但是感觉有点大了';

test('the arrived XL fit report acknowledges the supplied size and asks for the fit detail',()=>{
  const inquiry=postPurchaseSizingQuestion(screenshot);
  assert.equal(inquiry.purchasedSize,'XL');assert.equal(inquiry.direction,'large');
  const result=postPurchaseSizingReply({question:screenshot});
  assert.equal(result.action,'clarify');assert.equal(result.answerScope,'general');
  assert.equal(result.knowledgeCoverage,'needs-buyer-info');assert.equal(result.clarification.purchasedSize,'XL');
  assert.match(result.reply,/XL/);assert.match(result.reply,/哪个位置|整体/);
  assert.doesNotMatch(result.reply,/人工|稍等|商品卡片|款号|体重多少|换成|建议.*L|一定|保证|退款|库存|有货/);
  assert.deepEqual(result.sources,[]);assert.equal(result.model,null);assert.equal(result.usage,null);
});

test('buyer receipt and size fragments survive a clarification but completed topics do not supply receipt',()=>{
  const history=[buyer('我拍的XL已经收到了'),assistant()];
  assert.equal(postPurchaseSizingQuestion('试穿感觉有点大',history).purchasedSize,'XL');
  assert.equal(postPurchaseSizingQuestion('有点大了',[buyer('我买的L已经收到'),assistant({action:'answer'})]),null);
  assert.equal(postPurchaseSizingQuestion('谢谢',history),null);
  assert.equal(postPurchaseSizingQuestion('有点大了',[...history,buyer('退款怎么退')]),null);
});

test('a stated body area is used instead of asking the buyer to repeat it',()=>{
  const result=postPurchaseSizingReply({question:'收到的L码试穿腰围太松了'});
  assert.deepEqual(result.clarification.bodyAreas,['waist']);assert.match(result.reply,/多出多少空间/);
  assert.doesNotMatch(result.reply,/哪个位置|商品卡片|人工|换货/);
  const small=postPurchaseSizingReply({question:'这件M已经到货了，试穿有点紧'});
  assert.equal(small.clarification.direction,'small');assert.match(small.reply,/M.*偏小/);
  const unclear=postPurchaseSizingReply({question:'我买XL，但这件L试穿有点大'});
  assert.equal(unclear.clarification.purchasedSize,null);assert.doesNotMatch(unclear.reply,/[SML]/);
});

test('presale, hypothetical, negated delivery and unrelated facts are not an arrived fit report',()=>{
  for(const question of ['这款XL会不会有点大','等收到试穿如果有点大怎么办','还没收到，担心XL太大了','未到货，但是感觉尺码有点大',
    '收到后会不会太小','收到的衣服有点大，面料是纯棉吗','收到的L偏小，XL有货吗','已经到货了，挺喜欢的','我刚到货的包裹有点大','包裹收到感觉有点大',
    '衣服收到了太大了，能便宜点吗','衣服收到了太大了，肩宽多少','衣服收到了太大了，腰围是多少厘米']){
    assert.equal(postPurchaseSizingQuestion(question),null,question);
  }
});

test('refund, exchange, quality, invoice and person requests keep their own route',()=>{
  for(const suffix of ['帮我退款','我想换货','可以换码吗','帮我把XL改成L','能退吗','钱什么时候退回来','腰部开线了','还有个洞','口袋没缝好','你们发错货了','开发票','转人工']){
    assert.equal(postPurchaseSizingReply({question:screenshot+'，'+suffix}),null,suffix);
  }
});

test('an unresolved explicit person request or required handoff cannot return itself to AI sizing',()=>{
  const histories=[
    [buyer('转人工')],
    [buyer('找人工'),assistant({action:'answer'})],
    [buyer('转人工'),assistant({action:'handoff',handoffCategory:'manual',handoffBlocking:true})],
    [buyer('帮我退款')],
    [assistant({action:'handoff',handoffCategory:'after-sales'})],
    [assistant({action:'handoff',handoffCategory:'manual',trainingRuleId:'reviewed-rule'})],
    [buyer('转人工'),{role:'system',body:'商品缓存已更新'}],
  ];
  for(const history of histories)assert.equal(postPurchaseSizingReply({question:screenshot,history}),null,JSON.stringify(history));
  assert.ok(postPurchaseSizingReply({question:screenshot,history:[buyer('转人工'),{role:'human',body:'已经处理好了。'}]}));
  assert.ok(postPurchaseSizingReply({question:screenshot,history:[buyer('转人工'),{role:'system',body:'人工已接管；尚未完成的 AI 草稿将被丢弃。'},{role:'system',body:'已交回 AI 测试模式。'}]}));
  assert.ok(postPurchaseSizingReply({question:screenshot,history:[assistant({action:'handoff',handoffCategory:'manual',handoffBlocking:false})]}));
});

test('malformed input and unsupported locales do not create a sizing reply',()=>{
  for(const question of [null,undefined,{},'',screenshot+'x'.repeat(6000)])assert.equal(postPurchaseSizingQuestion(question),null);
  assert.equal(postPurchaseSizingReply({question:screenshot,language:'ja'}),null);
  const english=postPurchaseSizingReply({question:'I received my XL and it is too big',language:'en'});
  assert.match(english.reply,/XL.*too big/);assert.match(english.reply,/Which part/);
});
