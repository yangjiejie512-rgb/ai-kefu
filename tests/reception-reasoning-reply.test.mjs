import test from 'node:test';
import assert from 'node:assert/strict';
import {projectReasoningObservation,finalizeReasoningReply,selectReasoningFallback} from '../server/reception-reasoning-reply.mjs';

const accountId='synthetic-reply-shop',conversationId='synthetic-reply-chat',at='2026-12-03T10:00:00Z',clock=()=>Date.parse(at);
const state={accountId,conversationId,product:{nativeProductId:'12345',identityVerified:true,confirmedSpecifications:{color:'黑色',size:'L'}},buyer:{statements:[{text:'我身高169厘米，体重138斤。'}]}};
const project=(result,index=1,task='product-question')=>projectReasoningObservation(result,{index,task,redact:value=>value});
const knowledge=(body='建议手洗，阴干，不可烘干。',extra={})=>({mode:'reasoning-knowledge',action:'facts',reply:'',sources:[{id:'care-original',title:'清洗说明',body,accountId,...extra}]});
const final=(values={})=>({kind:'final',answerType:'evidence',reply:'亲，建议手洗，阴干就好，不要烘干哦。',sourceIds:['o1s1'],missingFields:[],...values});
const finish=(decision,records,extra={})=>finalizeReasoningReply({decision,records,question:'这件怎么清洗？',state,clock,...extra});

test('observation projects bounded aliases and redacted title/body without raw source metadata',()=>{
  const result=knowledge('收货地址：示例省演示市演示路88号\n电话19900000000，订单123456789012345678\n建议手洗。');
  Object.assign(result.sources[0],{openid:'PRIVATE_OPENID',rawOrder:{private:'PRIVATE_RAW_ORDER'},replyActions:undefined});
  const record=project(result);
  assert.equal(record.observation.id,'o1');assert.equal(record.observation.sources[0].id,'o1s1');
  assert.deepEqual(Object.keys(record.observation.sources[0]).sort(),['body','id','title']);
  assert.equal(record.references.get('o1s1'),result.sources[0]);assert.equal(record.result,result);
  assert.doesNotMatch(JSON.stringify(record.observation),/PRIVATE_|19900000000|123456789012345678|演示路88号/);
  assert.equal(project(result,2).observation.sources[0].id,'o2s1');
});

test('ordinary scoped approved knowledge can be naturally organized while original source metadata remains intact',()=>{
  const record=project(knowledge()),result=finish(final(),[record]);
  assert.equal(record.observation.locked,false);assert.equal(result.action,'answer');assert.equal(result.mode,'reception-reasoning');
  assert.equal(result.reply,final().reply);assert.equal(result.sources[0],record.result.sources[0]);assert.equal(result.sources[0].accountId,accountId);
  assert.equal(result.fixedReplyId,undefined);assert.equal(result.actionSourceId,undefined);
});

test('existing fixed, QA, policy, stock, dispatch, orders, sizing and action results retain their exact original objects',()=>{
  for(const mode of ['fixed','fixed-ai','training-qa','training-rule','merchant-fit-policy','product-stock','product-composition','product-warmth','merchant-accessory-policy','official-size-reference','official-product-measurement','ai-logistics','ai-order-price','product-recommendation','styling-recommendation']){
    const result={mode,action:'answer',reply:'  店主原文\n完整保留。  ',sources:[{id:'locked-fact',body:'已核实原资料',title:'原来源',accountId}],attachments:[{id:'original-attachment'}],productCards:[{id:'original-product-card'}],customMetadata:{keep:true}};
    const record=project(result);assert.equal(record.observation.locked,true,mode);
    assert.equal(finish(final({reply:'模型想改写原文。'}),[record]),result,mode);
    assert.equal(selectReasoningFallback([record]),result,mode);
  }
});

test('controlled policies and facts cannot be laundered through the new knowledge-only tool',()=>{
  for(const [body,extra]of [['这款面料棉95%。',{}],['一般7天发货。',{}],['建议L码。',{}],['建议手洗。',{kind:'店铺政策'}],['建议手洗。',{source:'merchant-approved-policy'}]]){
    const record=project(knowledge(body,extra));assert.equal(record.observation.locked,true,body);
    assert.equal(finish(final(),[record]),null,'Facts without an existing final reply must never become a protected answer');
  }
  for(const key of ['fixedReplyId','trainingRuleId','actionSourceId','productStock','logistics','merchantDispatchPolicy','accessoryReference','officialSizeReference']){
    const raw=knowledge();raw[key]={synthetic:true};assert.equal(project(raw).observation.locked,true,key);
  }
});

test('unknown aliases and model-provided original IDs cannot authorize invented facts',()=>{
  const record=project(knowledge());
  for(const sourceIds of [['care-original'],['o2s1'],['o1s1','unknown'],[],['o1s1','o1s1']])assert.equal(finish(final({sourceIds}),[record]),null);
  assert.equal(finish(final({kind:'tool'}),[record]),null);
});

test('links, invented numbers, protected claims, operations, privacy and internal ERP details are rejected',()=>{
  const record=project(knowledge());
  for(const reply of ['建议手洗，30度水温即可。','这款可以防水。','这款纯棉。','黑色L有现货。','下单后明天发货。','已帮您联系仓库。','保证不会缩水。','给您退款了。','地址已改好。','详情看https://example.com/a','电话19900000000。','电话１９９００００００００。','电话199 0000 0000。','订单123456789012345678。','示例省演示市示例区演示路88号。','我查了快麦ERP。']){
    assert.equal(finish(final({reply}),[record]),null,reply);
  }
});

test('supported care paraphrases retain negatives and do not turn forbidden actions into recommendations',()=>{
  const record=project(knowledge());
  assert.ok(finish(final({reply:'建议手洗，阴干即可，不可烘干。'}),[record]));
  for(const reply of ['建议手洗，然后烘干。','建议机洗，阴干。','不要手洗，阴干。'])assert.equal(finish(final({reply}),[record]),null,reply);
  const conflict=project(knowledge('建议手洗，可以烘干。不要烘干。'));assert.equal(finish(final({reply:'可以烘干。'}),[conflict]),null);
  const second=project(knowledge('晾干后可以平铺折叠收纳。'),2);
  assert.ok(finish(final({reply:'可以先手洗后阴干，不要烘干；等晾干后再平铺折叠收纳。',sourceIds:['o1s1','o2s1']}),[record,second]));
  const english=project(knowledge('Hand wash. Do not tumble dry.'));
  assert.ok(finish(final({reply:'Hand wash. Do not tumble dry.'}),[english]));
  assert.equal(finish(final({reply:'Hand wash; tumble dry.'}),[english]),null);
});

test('real Flash cold-water handwash wording preserves the full negative phrase rather than leaving an extra character',()=>{
  const record=project(knowledge('本合成测试商品洗护说明：建议冷水手洗后阴干，不可机洗，不可烘干。'));
  const reply='亲，这款商品建议您冷水手洗后阴干，不可以机洗，也不可以烘干哦。';
  const result=finish(final({reply}),[record]);
  assert.ok(result);assert.equal(result.reply,reply);assert.equal(result.sources[0],record.result.sources[0]);
  assert.equal(finish(final({reply:'亲，这款商品建议您冷水手洗后阴干，可以机洗，也可以烘干哦。'}),[record]),null);
});

test('a completed verified tool result survives malformed model output and keeps cards, attachments and metadata',()=>{
  const completed={mode:'product-recommendation',action:'answer',reply:'当前符合条件的是这一款。',sources:[{id:'recommendation',title:'当前结果',body:'当前真实候选。',accountId}],productCards:[{id:'actual-native-card'}],attachments:[{id:'actual-image'}],recommendation:{complete:true}};
  const records=[project(completed),project(knowledge(),2)];
  for(const decision of [null,{},final({sourceIds:['unknown']}),final({reply:'保证明天发货。'}),final({answerType:'general',reply:'好的。',sourceIds:[]})])assert.equal(finish(decision,records),completed);
  assert.equal(selectReasoningFallback([project(knowledge())]),null);
});

test('blocking handoffs take priority while a soft failed read cannot erase an actual answer',()=>{
  const answer={mode:'product-stock',action:'answer',reply:'已核实的原回复。',sources:[]},wait={mode:'rule',action:'handoff',reply:'请人工核实。',sources:[]};
  assert.equal(selectReasoningFallback([project(answer),project(wait,2)]),answer);
  const blocking={...wait,handoffBlocking:true};assert.equal(selectReasoningFallback([project(answer),project(blocking,2)]),blocking);
  const cited={...answer,sources:[{id:'answer-source',title:'原资料',body:'原内容。'}]};
  assert.equal(finish(final(),[project(cited),project(blocking,2)]),blocking,'A model cannot bypass a blocking result by citing only another observation');
});

test('ordinary general replies need no knowledge but cannot claim product facts or unsupported numbers',()=>{
  for(const reply of ['我在的，您说。','明白了，您接着说，我会结合前面的内容帮您看。','不客气，有需要再找我。'])assert.equal(finish(final({answerType:'general',sourceIds:[],reply}),[],{question:'你好'}).reply,reply);
  for(const reply of ['这款可以防水。','这条裤子很耐穿。','衣服特别亲肤。','这款建议手洗。','我们店晚上9点关门。','免费给您换货。','建议穿L码。','我这就帮您修改订单。'])assert.equal(finish(final({answerType:'general',sourceIds:[],reply}),[],{question:'你好'}),null,reply);
});

test('clarification asks only genuinely missing enum fields and never repeats a known card, color, size, height or weight',()=>{
  const clarify=(reply,missingFields)=>final({answerType:'clarify',sourceIds:[],reply,missingFields});
  for(const [field,reply]of [['product','请发一下商品卡片。'],['color','您想要什么颜色呢？'],['size','您想要什么尺码呢？'],['height','您身高多少呢？'],['weight','您体重多少斤呢？']])assert.equal(finish(clarify(reply,[field]),[]),null,field);
  for(const reply of ['请发一下商品卡片。','您身高多少呢？','您体重多少斤呢？','What is your height?'])assert.equal(finish(final({answerType:'general',sourceIds:[],reply}),[]),null,'A general label cannot bypass known-field validation');
  const unknown={accountId,conversationId,buyer:{statements:[]}};
  assert.equal(finish(clarify('您想要什么颜色呢？',['color']),[],{state:unknown,question:'有现货吗？'}).action,'clarify');
  assert.equal(finish(clarify('请发一下商品卡片。',['product']),[],{state:unknown}).action,'clarify');
  assert.equal(finish(clarify('请告诉我您的身高和体重。',['color']),[],{state:unknown}),null);
  for(const missingFields of [[],['address'],['color','color'],['product','order','height','weight']])assert.equal(finish(clarify('请补充一下。',missingFields),[],{state:unknown}),null);
});

test('an existing order and an explicit current goal cannot be requested again',()=>{
  const withOrder={...state,order:{orderId:'123456789012345678'},activeTask:'product-question'};
  for(const [field,reply]of [['order','请发一下订单。'],['goal','您想了解什么问题呢？']])assert.equal(finish(final({answerType:'clarify',sourceIds:[],reply,missingFields:[field]}),[],{state:withOrder}),null);
});

test('foreign scope, stale official snapshots and protected tasks cannot become new free-form answers',()=>{
  assert.equal(finish(final(),[project(knowledge(undefined,{accountId:'foreign-shop'}))]),null);
  assert.equal(finish(final(),[project(knowledge(undefined,{fetchedAt:'2026-12-03T08:00:00Z'}))]),null);
  assert.ok(finish(final(),[project(knowledge(undefined,{fetchedAt:at}))]));
  assert.equal(finish(final(),[project(knowledge())],{state:{...state,protected:{manualRequired:true}}}),null);
  assert.equal(finish(final(),[project(knowledge())],{question:'请帮我退款，谢谢'}),null);
});
