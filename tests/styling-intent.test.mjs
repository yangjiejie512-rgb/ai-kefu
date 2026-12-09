import test from'node:test';
import assert from'node:assert/strict';
import {stylingIntent,stylingHistory,isStylingPreference,isStylingClarification}from'../shared/styling-intent.mjs';

const buyer=(body,meta={})=>({role:'buyer',body,meta:JSON.stringify(meta)});
const ask=(question='这款配什么裤子好看',meta={})=>({role:'assistant',body:'这款外套想搭配什么风格，平时偏好休闲风还是通勤风呀？',meta:JSON.stringify({action:'clarify',clarification:{kind:'styling',question},...meta})});
const legacy=()=>ask(undefined,{mode:'model',clarification:undefined});
const card=()=>buyer('[商品卡片] 123456',{remote:true,msgType:'product_share',productCard:{id:'123456'}});
const takeover=()=>({role:'system',body:'人工已接管；尚未完成的 AI 草稿将被丢弃。',meta:'{}'});
const returned=()=>({role:'system',body:'已交回 AI；从下一条买家消息开始自动接待。',meta:'{}'});

test('a buyer who already named pants needs no repeated target-category question',()=>{
  const result=stylingIntent('这款配什么裤子好看');
  assert.equal(result.styling,true);assert.equal(result.category,'裤子');assert.equal(result.key,'pants');assert.equal(result.style,null);
});
test('the named complement wins over the current garment in the same question',()=>{
  for(const [question,key]of [['这件外套搭配什么裤子好看','pants'],['这条裙子搭配什么上衣好看','top'],['这款配什么半身裙好看','skirt-separate'],['这款配什么牛仔裤好看','jeans']])assert.equal(stylingIntent(question)?.key,key,question);
});
test('style and the target category can be supplied together without a clarification round',()=>{
  const result=stylingIntent('休闲风，帮我搭配一条裤子并弹链接');
  assert.equal(result.category,'裤子');assert.equal(result.style,'casual');assert.equal(result.styleLabel,'休闲风');assert.equal(result.requestLink,true);
});
test('an unsupported accessory is not silently changed into pants',()=>{
  const result=stylingIntent('这款配什么鞋子好看');assert.equal(result.category,null);assert.match(result.unsupportedTarget,/鞋/);
});
test('short style preferences continue the buyer original question and category',()=>{
  for(const question of ['休闲风','我喜欢休闲风','通勤风','简约一点']){
    const result=stylingIntent(question,[card(),buyer('这款配什么裤子好看'),ask()]);
    assert.equal(result.category,'裤子',question);assert.equal(result.originalQuestion,'这款配什么裤子好看');assert.match(result.question,/这款配什么裤子好看/);
  }
});
test('legacy untagged model clarifications are recognized from the actual pending styling prompt',()=>{
  const prompt=legacy();assert.equal(isStylingClarification(prompt),true);
  const result=stylingIntent('休闲风',[card(),buyer('这款配什么裤子好看'),prompt]);
  assert.equal(result.category,'裤子');assert.equal(result.style,'casual');
});
test('assistant examples never supply a buyer chosen style',()=>{
  const result=stylingIntent('弹链接啊',[card(),buyer('这款配什么裤子好看'),ask()]);
  assert.equal(result.category,'裤子');assert.equal(result.style,null);assert.equal(result.requestLink,true);
});
test('the latest explicit buyer preference replaces an earlier preference',()=>{
  const history=[card(),buyer('休闲风，帮我搭配裤子'),ask('休闲风，帮我搭配裤子')];
  const result=stylingIntent('通勤风',history);assert.equal(result.category,'裤子');assert.equal(result.style,'office');
  const ambiguous=stylingIntent('休闲风或通勤风',history);assert.equal(ambiguous.style,null);
});
test('category selection continues the pending style request without deriving categories from assistant prose',()=>{
  const result=stylingIntent('半身裙',[card(),buyer('这款怎么搭配好看'),ask('这款怎么搭配好看')]);
  assert.equal(result.key,'skirt-separate');assert.equal(result.style,null);
});

test('natural category requests retain the pending outfit and buyer chosen casual style',()=>{
  const history=[card(),buyer('这款帮我选个搭配'),ask('这款帮我选个搭配'),buyer('休闲的'),ask('这款帮我选个搭配\n休闲的')];
  for(const question of ['裤装，需要裤子','需要裤子','帮我选条裤子','裤装，麻烦给我推荐几条裤子','就要裤装，帮我挑一条裤子']){
    assert.equal(isStylingPreference(question),true,question);
    const intent=stylingIntent(question,history);assert.equal(intent.key,'pants',question);assert.equal(intent.style,'casual',question);
  }
  assert.equal(stylingIntent('需要裤子'),null,'A category alone cannot create a past styling task');
});

test('possessive references to the anchor are distinct from the requested matching garment',()=>{
  for(const [question,key]of [['就需要你发我搭配啊，搭配这个上衣的裤子','pants'],['帮我搭配这件外套的牛仔裤','jeans'],['帮我搭配这条裤子的上衣','top'],['搭配那件衬衫的半身裙','skirt-separate']]){
    const result=stylingIntent(question);assert.equal(result.key,key,question);
  }
  assert.equal(stylingIntent('帮我搭配上衣和裤子').key,null);
  assert.equal(stylingIntent('帮我搭配这个上衣的裤子和裙子').key,null);
});
test('delegated choices are remembered and do not invent a preferred aesthetic',()=>{
  for(const question of ['你看着搭','都可以','随便','你推荐']){
    assert.equal(isStylingPreference(question),true,question);
    const result=stylingIntent(question,[buyer('这款配什么裤子好看'),ask()]);
    assert.equal(result.category,'裤子');assert.equal(result.preferences.delegated,true);assert.equal(result.style,null);
  }
});
test('a known nonblocking technical wait does not discard the pending preference task',()=>{
  const history=[card(),buyer('这款配什么裤子好看'),ask(),buyer('休闲风'),{role:'assistant',body:'请稍等人工核实。',meta:JSON.stringify({action:'handoff',handoffCategory:'manual',handoffBlocking:false})}];
  const result=stylingIntent('你弹链接啊',history);assert.equal(result.category,'裤子');assert.equal(result.style,'casual');
});
test('the exact adjacent UI take/return pair is transparent only to a pending styling clarification',()=>{
  const history=[card(),buyer('这款配什么裤子好看'),legacy(),takeover(),returned()];
  const original=JSON.stringify(history),normalized=stylingHistory(history);
  assert.equal(normalized.length,3);assert.equal(JSON.stringify(history),original);
  const result=stylingIntent('休闲风',history);assert.equal(result.category,'裤子');assert.equal(result.style,'casual');
});
test('unpaired, arbitrary or blocking system messages remain boundaries',()=>{
  const base=[card(),buyer('这款配什么裤子好看'),ask()];
  for(const boundary of [[takeover()],[returned()],[{role:'system',body:'会话已重置',meta:'{}'}],[{...takeover(),meta:JSON.stringify({handoffBlocking:true})},returned()]]){
    const history=[...base,...boundary];assert.equal(stylingHistory(history).length,history.length);
    assert.equal(stylingIntent('休闲风',history),null);
  }
});
test('actual human replies cannot be erased by the paired UI controls',()=>{
  const history=[card(),buyer('这款配什么裤子好看'),ask(),takeover(),{role:'human',body:'人工已处理过这件商品。',meta:'{}'},returned()];
  assert.equal(stylingHistory(history).length,history.length);assert.equal(stylingIntent('休闲风',history),null);
});
test('new product cards, links and media cannot borrow a prior garment styling task',()=>{
  const base=[card(),buyer('这款配什么裤子好看'),ask()];
  for(const boundary of [buyer('[商品卡片] 99999',{msgType:'product_share',productCard:{id:'99999'}}),buyer('https://store.weixin.qq.com/shop/a/another'),buyer('[图片]',{msgType:'image'}),buyer('我要退货')])assert.equal(stylingIntent('休闲风',[...base,boundary]),null,boundary.body);
});
test('blocking handoffs and owner training handoffs remain task boundaries',()=>{
  const base=[card(),buyer('这款配什么裤子好看'),ask()];
  for(const meta of [{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true},{action:'handoff',handoffCategory:'manual',handoffBlocking:false,trainingRuleId:'owner-rule'},{action:'answer',endsPreviousTopic:true}])assert.equal(stylingIntent('休闲风',[...base,{role:'assistant',body:'另行处理',meta:JSON.stringify(meta)}]),null);
});
test('ordinary chatter and product facts do not become preference selections',()=>{
  for(const question of ['你好','这款版型正吗','绿色好看吗','尺码M','M码','面料是什么','发货要几天','这款多少钱']){
    assert.equal(isStylingPreference(question),false,question);assert.equal(stylingIntent(question,[buyer('这款配什么裤子好看'),ask()]),null,question);
  }
});
test('standalone styles or link requests need a buyer styling question, not a random assistant statement',()=>{
  for(const history of [[],[{role:'assistant',body:'休闲风或者通勤风都可以。',meta:JSON.stringify({action:'answer'})}],[legacy()]])assert.equal(stylingIntent('休闲风',history),null);
});
test('current mandatory operations are not styling recommendations',()=>{
  for(const question of ['这款搭配什么好看，帮我开发票','帮我搭配裤子，我要退款','帮我搭配，转人工客服'])assert.equal(stylingIntent(question),null);
});

const delivered=(extra={},message={})=>({role:'assistant',body:'这条裤子可以尝试搭配。',meta:JSON.stringify({mode:'product-recommendation',action:'answer',officialRecommendation:true,remote:true,delivery:'sent',sentAt:'2026-11-29T09:00:00.000Z',
  productCard:{id:'20002',accountId:'shop-a',status:5},
  recommendation:{key:'pants',category:'裤子',styling:{anchorId:'10001'}},
  styling:{key:'pants',category:'裤子',style:'casual',anchorId:'10001',originalQuestion:'这款配什么裤子好看',question:'这款配什么裤子好看\n休闲风'},...extra}),...message});
test('another-link continuation uses fully delivered styling context and exposes the original anchor',()=>{
  const result=stylingIntent('再弹个链接',[delivered()]);
  assert.equal(result.key,'pants');assert.equal(result.style,'casual');assert.equal(result.anchorId,'10001');assert.equal(result.anchorAccountId,'shop-a');assert.equal(result.continuation,true);
  assert.notEqual(result.anchorId,'20002');
});
test('ordinary, failed, partial or malformed recommendations cannot become completed styling context',()=>{
  for(const extra of [{styling:undefined},{officialRecommendation:false},{delivery:'queued'},{delivery:'failed'},{remote:false},{sentAt:undefined},{recommendation:{key:'pants',category:'裤子',styling:{anchorId:'99999'}}},{styling:{key:'pants',category:'裤子',anchorId:'10001',question:'这条裤子腰围多少'}}])assert.equal(stylingIntent('再弹个链接',[delivered(extra)]),null);
  assert.equal(stylingIntent('再弹个链接',[delivered({mode:'styling-recommendation',officialRecommendation:false})]),null);
});
test('a new card or an actual human response stops completed styling continuation',()=>{
  for(const boundary of [card(),{role:'human',body:'人工已处理。',meta:'{}'},{role:'system',body:'切换会话。',meta:'{}'}])assert.equal(stylingIntent('再弹个链接',[delivered(),boundary]),null);
});
test('completed styling context is reusable for link requests only, not new preference or product-reference tasks',()=>{
  for(const question of ['休闲风','绿色','发款号12345的链接','发这个链接 https://store.weixin.qq.com/shop/a/new'])assert.equal(stylingIntent(question,[delivered()]),null,question);
  const direct=stylingIntent('这款搭配什么裤子好看',[delivered()]);assert.equal(direct.key,'pants');assert.equal(direct.anchorId,undefined);assert.equal(direct.anchorAccountId,undefined);
});
