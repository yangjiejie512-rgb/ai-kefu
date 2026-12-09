import test from 'node:test';
import assert from 'node:assert/strict';
import {productCompositionQuestion,isProductCompositionQuestion} from '../shared/product-composition-question.mjs';
import {officialProductCompositionReply,shouldDeferCompositionToApprovedKnowledge} from '../server/product-composition.mjs';
import {isProductQuestion,conversationHints} from '../server/conversation-routing.mjs';
import {classifyOrdinaryConversation} from '../shared/ordinary-conversation.mjs';

const accountId='composition-shop',nativeProductId='100004325',at=Date.parse('2026-12-02T08:00:00Z'),stamp=new Date(at).toISOString();
function fixture(attrs=[['面料成分','棉40% 聚酯纤维55% 氨纶5%']],description=''){
  const source={id:'composition-official',source:'wechat-official-online-product',accountId,nativeProductId,status:5,dataType:1,fetchedAt:stamp,
    title:'标题全棉棉服',body:'标题、旧客服聊天不能代替成分参数',attrs:attrs.map(([name,value],index)=>({name,value,sourcePath:`product.attrs[${index}]`})),
    description,sourcePaths:description?['product.desc_info.desc']:[]};
  return {question:'这款是不是纯棉的',accountId,officialProduct:{accountId,nativeProductId,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:[source],clock:()=>at};
}

test('cotton purity, cotton-content and composition paraphrases remain factual item inquiries',()=>{
  for(const question of ['纯棉的吗','是不是全棉','我问的是纯棉的吗','这件是100%的棉吗','含棉量多少','面料棉含量呢','这款面料是什么成分',
    '棉质的意思','这个是棉的吗','里料成分是什么','填充物是什么材质','Is this pure cotton?','What is the fabric composition?']){
    assert.ok(productCompositionQuestion(question),question);assert.equal(isProductQuestion(question),true,question);assert.equal(conversationHints(question).canHandleOffTopic,false,question);
    assert.equal(classifyOrdinaryConversation(question).canHandle,false,question);
  }
  for(const question of ['你好','棉服有推荐吗','有没有纯棉的衣服','推荐几款纯棉外套','奶粉的成分是什么','我想吃纯棉花糖',null,{},'', '纯棉吗'+'.'.repeat(12001)])assert.equal(isProductCompositionQuestion(question),false,String(question).slice(0,60));
});

test('a fresh complete blended shell table answers not pure cotton and preserves each actual percentage',()=>{
  const result=officialProductCompositionReply(fixture());assert.equal(result.mode,'product-composition');assert.equal(result.action,'answer');
  assert.equal(result.productComposition.verified,true);assert.equal(result.productComposition.complete,true);assert.equal(result.productComposition.pureCotton,false);
  assert.match(result.reply,/不是纯棉/);for(const value of ['棉40%','聚酯纤维55%','氨纶5%'])assert.ok(result.reply.includes(value),value);
  assert.doesNotMatch(result.reply,/棉100%|已发.*图片|人工|保证/);assert.deepEqual(result.productComposition.facts[0].components,[{material:'棉',percent:40},{material:'聚酯纤维',percent:55},{material:'氨纶',percent:5}]);
  assert.equal(result.sources[0].id,'composition-official');assert.equal(result.productComposition.facts[0].path,'product.attrs[0]');
});

test('explicit 100 percent cotton is never denied because another layer is polyester',()=>{
  const options=fixture([['面料成分','100% cotton'],['里料成分','聚酯纤维100%'],['填充物','聚酯纤维100%']]);
  const shell=officialProductCompositionReply(options);assert.equal(shell.productComposition.pureCotton,true);assert.equal(shell.productComposition.complete,true);
  assert.match(shell.reply,/面料标注棉100%/);assert.doesNotMatch(shell.reply,/^不是纯棉/);assert.match(shell.reply,/里料标注聚酯纤维100%/);assert.match(shell.reply,/填充物标注聚酯纤维100%/);
  const lining=officialProductCompositionReply({...options,question:'里料是纯棉吗'});assert.equal(lining.productComposition.scope,'lining');assert.equal(lining.productComposition.pureCotton,false);assert.match(lining.reply,/里料标注聚酯纤维100%/);
  const filling=officialProductCompositionReply({...options,question:'填充物成分是什么'});assert.equal(filling.productComposition.scope,'filling');assert.match(filling.reply,/填充物标注聚酯纤维100%/);assert.doesNotMatch(filling.reply,/面料标注/);
});

test('the separate official material and percentage fields pair only under the same source and exact label',()=>{
  const result=officialProductCompositionReply(fixture([['面料材质','棉'],['面料材质成分含量','40%'],['填充物','聚酯纤维']]));
  assert.equal(result.productComposition.pureCotton,false);assert.equal(result.productComposition.complete,false);assert.match(result.reply,/棉40%/);assert.doesNotMatch(result.reply,/棉100%|棉0%/);
  assert.ok(result.productComposition.facts.every(fact=>fact.layer==='shell'));assert.match(result.reply,/填充物标注聚酯纤维/);
  const missing=officialProductCompositionReply(fixture([['面料材质成分含量','40%'],['里料材质','棉']]));assert.equal(missing.productComposition.pureCotton,null);assert.doesNotMatch(missing.reply,/棉40%|^不是纯棉/);
});

test('full composition requests show each confirmed layer without using the filling to decide shell purity',()=>{
  const result=officialProductCompositionReply({...fixture([['面料成分','棉95% 氨纶5%'],['里料成分','聚酯纤维100%'],['填充物','白鸭绒']]),question:'详细成分表是什么'});
  assert.deepEqual(result.productComposition.targets,['shell','lining','filling']);assert.deepEqual(result.productComposition.displayedLayers,['shell','lining','filling']);
  assert.match(result.reply,/面料标注棉95%、氨纶5%/);assert.match(result.reply,/里料标注聚酯纤维100%/);assert.match(result.reply,/填充物标注白鸭绒/);
  const filling=officialProductCompositionReply({...fixture([['面料成分','棉100%'],['填充物','白鹅绒']]),question:'填充物是纯棉吗'});
  assert.equal(filling.productComposition.pureCotton,false);assert.match(filling.reply,/填充物标注白鹅绒/);assert.doesNotMatch(filling.reply,/鹅绒100%/);
});

test('the real generic cotton-purity question with an appended table retains shell as its primary judgement',()=>{
  const question='我问的是纯棉的吗，麻烦列一下成分表';
  const result=officialProductCompositionReply({...fixture([['面料材质','棉'],['面料材质成分含量','40%'],['材质成分','棉40% 聚酯纤维55% 氨纶5%'],['填充物','聚酯纤维']]),question});
  assert.deepEqual(productCompositionQuestion(question).targets,['shell']);assert.equal(result.productComposition.scope,'shell');assert.equal(result.productComposition.pureCotton,false);
  assert.match(result.reply,/^不是纯棉/);assert.match(result.reply,/面料标注棉40%、聚酯纤维55%、氨纶5%/);assert.match(result.reply,/填充物标注聚酯纤维/);
  assert.doesNotMatch(result.reply,/不能确认是不是纯棉/);assert.deepEqual(result.productComposition.displayedLayers,['shell','filling']);
});

test('explicit all-layer purity may be denied by one verified non-cotton layer but never affirmed from an unknown layer',()=>{
  const unknown=officialProductCompositionReply({...fixture([['面料成分','棉100%']]),question:'整件衣服各层都是纯棉吗'});assert.equal(unknown.productComposition.pureCotton,null);
  const no=officialProductCompositionReply({...fixture([['面料成分','棉100%'],['里料成分','聚酯纤维100%']]),question:'面料和里料都是纯棉吗'});
  assert.equal(no.productComposition.pureCotton,false);assert.match(no.reply,/不是纯棉/);assert.match(no.reply,/面料标注棉100%/);assert.match(no.reply,/里料标注聚酯纤维100%/);
});

test('accessory and trim material cannot be treated as the shell composition or negate a cotton shell',()=>{
  const result=officialProductCompositionReply(fixture([['面料成分','棉100%'],['辅料材质','涤纶'],['拉链材质','聚酯纤维'],['装饰成分','聚酯纤维100%']]));
  assert.equal(result.productComposition.pureCotton,true);assert.deepEqual(result.productComposition.conflicts,[]);assert.match(result.reply,/面料标注棉100%/);assert.doesNotMatch(result.reply,/聚酯|不是纯棉/);
  const noShell=officialProductCompositionReply(fixture([['辅料材质','涤纶']]));assert.equal(noShell.productComposition.pureCotton,null);assert.deepEqual(noShell.productComposition.facts,[]);
  const description=officialProductCompositionReply(fixture([],'面料：棉100%。辅料材质成分：聚酯纤维100%。'));
  assert.equal(description.productComposition.pureCotton,true);assert.doesNotMatch(description.reply,/聚酯|不是纯棉/);
});

test('cotton alone and a cotton-named coat never become a made-up 100 or zero percent answer',()=>{
  for(const attrs of [[['面料','棉']],[],[['填充物','棉100%']]]){
    const result=officialProductCompositionReply({...fixture(attrs),history:[{role:'human',body:'这款全棉100%'}]});assert.equal(result.productComposition.pureCotton,null);assert.equal(result.productComposition.complete,false);
    assert.match(result.reply,/不能确认是不是纯棉/);assert.doesNotMatch(result.reply,/^不是纯棉|面料标注棉100%|面料标注棉0%/);
  }
  const labelled=officialProductCompositionReply(fixture([['面料','全棉']]));assert.equal(labelled.productComposition.pureCotton,true);assert.equal(labelled.productComposition.complete,false);assert.doesNotMatch(labelled.reply,/100%|不是纯棉/);
});

test('explicitly layer-labelled description tables support exact before-or-after percentages',()=>{
  const options=fixture([],'面料：40%棉，55%聚酯纤维，5%氨纶；里料：聚酯纤维100%；填充物：棉100%。');
  const result=officialProductCompositionReply({...options,question:'面料和里料的成分分别是什么'});
  assert.equal(result.productComposition.scope,'multiple');assert.equal(result.productComposition.complete,true);assert.match(result.reply,/面料标注棉40%、聚酯纤维55%、氨纶5%/);assert.match(result.reply,/里料标注聚酯纤维100%/);assert.doesNotMatch(result.reply,/填充物/);
  assert.ok(result.productComposition.facts.every(fact=>fact.path==='product.desc_info.desc'));
  const ignored=fixture([],'面料：棉100%。');ignored.officialProductEvidence[0].sourcePaths=[];assert.equal(officialProductCompositionReply(ignored).productComposition.pureCotton,null);
  const brackets=officialProductCompositionReply(fixture([['面料成分','棉（95%），氨纶（5%）']]));assert.equal(brackets.productComposition.complete,true);assert.equal(brackets.productComposition.pureCotton,false);
});

test('invalid totals, conflicting exact percentages and contradictory purity remain unknown',()=>{
  for(const attrs of [[['面料成分','棉40% 聚酯纤维70%']],[['面料成分','棉40% 聚酯纤维55%']],
    [['面料成分','棉100%'],['面料材质','棉'],['面料材质成分含量','40%']],
    [['面料成分','棉100%'],['材质成分','聚酯纤维100%']],[['面料成分','棉-5% 聚酯纤维105%']]]){
    const result=officialProductCompositionReply(fixture(attrs));assert.equal(result.productComposition.verified,false,JSON.stringify(attrs));assert.equal(result.productComposition.pureCotton,null,JSON.stringify(attrs));
    assert.ok(result.productComposition.conflicts.includes('shell'));assert.match(result.reply,/标注不一致/);assert.doesNotMatch(result.reply,/^不是纯棉|标注棉100%/);
  }
});

test('a same-field extra fiber cannot hide behind a complete cotton percentage while explicit absence remains negative evidence',()=>{
  const conflict=officialProductCompositionReply(fixture([['面料成分','棉100%，另含聚酯纤维']]));
  assert.equal(conflict.productComposition.pureCotton,null);assert.ok(conflict.productComposition.conflicts.includes('shell'));assert.doesNotMatch(conflict.reply,/标注棉100%/);
  const clear=officialProductCompositionReply(fixture([['面料成分','棉100%，不含聚酯纤维']]));
  assert.equal(clear.productComposition.pureCotton,true);assert.match(clear.reply,/面料标注棉100%/);
});

test('ranges, qualified percentages, imagined cotton texture and untrusted paths cannot authorize exact cotton content',()=>{
  for(const value of ['棉95%以上','棉≥95%','棉95%-100%','棉约95%','可能100%棉','100%棉质感','棉含量不确定']){
    const result=officialProductCompositionReply(fixture([['面料成分',value]]));assert.equal(result.productComposition.pureCotton,null,value);assert.equal(result.productComposition.complete,false,value);assert.doesNotMatch(result.reply,/^不是纯棉|棉95%|棉100%/,value);
  }
  const options=fixture();options.officialProductEvidence[0].attrs[0].sourcePath='old-chat.body';assert.equal(officialProductCompositionReply(options).productComposition.pureCotton,null);
});

test('fresh same-shop current identity is mandatory and stale or another product cannot fill a missing composition',()=>{
  const changes=[options=>{options.officialProduct.accountId='other';},options=>{options.officialProduct.nativeProductId='100004326';},options=>{options.officialProduct.status=11;},
    options=>{options.officialProduct.dataType=0;},options=>{options.officialProduct.fetchedAt=new Date(at-300001).toISOString();},options=>{options.officialProductEvidence[0].fetchedAt=new Date(at-300001).toISOString();},
    options=>{options.officialProductEvidence[0].accountId='other';},options=>{options.officialProductEvidence[0].nativeProductId='100004326';},options=>{options.officialProductEvidence[0].source='buyer-image';},
    options=>{options.productMatch={status:'ambiguous'};},options=>{options.productMatch={status:'matched',nativeProductId:'100004326'};}];
  for(const change of changes){const options=fixture();change(options);assert.equal(officialProductCompositionReply(options),null);}
});

test('mixed operations or other fact questions are not swallowed by a composition-only answer',()=>{
  for(const question of ['纯棉吗，给我退款','面料成分是什么，帮我开发票','全棉吗，转人工','是纯棉的吗，M码有货吗','面料成分和厚度呢','是不是纯棉，多少度穿','纯棉吗，怎么洗','是全棉吗，弹性好不好','是棉的吗，能便宜点吗']){
    const inquiry=productCompositionQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.exclusive,false,question);assert.equal(officialProductCompositionReply({...fixture(),question}),null,question);
  }
});

test('only an exact currently matched product with applicable approved composition facts may use the reviewed route when official facts are absent',()=>{
  const options={result:officialProductCompositionReply(fixture([])),productMatch:{status:'matched',productId:'local-p',nativeProductId},productId:'local-p',accountId,
    knowledge:[{id:'reviewed',status:'approved',product_id:'local-p',account_id:accountId,title:'本店已审核商品事实',body:'此款为棉混纺面料。建议轻柔手洗，以商品洗标为准。'}]};
  assert.equal(shouldDeferCompositionToApprovedKnowledge(options),true);
  for(const body of ['这款是不是纯棉的？','面料暂未注明','建议轻柔手洗','请问客服是什么面料','参考其他款的面料为100%棉']){
    assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,knowledge:[{...options.knowledge[0],body}]}),false,body);
  }
  for(const patch of [{product_id:null},{product_id:'another-product'},{account_id:'other-shop'},{status:'draft'}]){
    assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,knowledge:[{...options.knowledge[0],...patch}]}),false,JSON.stringify(patch));
  }
  assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,productMatch:{...options.productMatch,status:'unmatched'}}),false);
  assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,productMatch:{...options.productMatch,productId:'different-local'}}),false);
  assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,productMatch:{...options.productMatch,nativeProductId:'100004326'}}),false);
  for(const attrs of [[['面料','棉']],[['面料成分','棉100%']],[['面料成分','棉40% 聚酯纤维70%']]]){
    assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,result:officialProductCompositionReply(fixture(attrs))}),false,JSON.stringify(attrs));
  }
});

test('non-target official lining or filling facts do not block reviewed shell evidence and never become shell evidence themselves',()=>{
  const options={result:officialProductCompositionReply(fixture([['填充物','聚酯纤维'],['里料成分','聚酯纤维100%']])),
    productMatch:{status:'matched',productId:'local-p',nativeProductId},productId:'local-p',accountId,
    knowledge:[{id:'reviewed',status:'approved',product_id:'local-p',account_id:accountId,body:'此款为棉混纺面料。\n建议轻柔手洗。'}]};
  assert.deepEqual(options.result.productComposition.facts,[]);assert.ok(options.result.productComposition.tableFacts.length>0);
  assert.equal(shouldDeferCompositionToApprovedKnowledge(options),true);
  for(const body of ['填充物为棉100%','里料为棉100%'])assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,knowledge:[{...options.knowledge[0],body}]}),false,body);
  const actualShell=officialProductCompositionReply(fixture([['面料','棉'],['填充物','聚酯纤维']]));
  assert.equal(shouldDeferCompositionToApprovedKnowledge({...options,result:actualShell}),false);
});
