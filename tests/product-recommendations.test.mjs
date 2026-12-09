import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createProductRecommendations,verifiedProductRecommendation} from '../server/product-recommendations.mjs';

const at=Date.parse('2026-11-29T16:30:00Z'),timestamp=new Date(at).toISOString();
const intent={category:'羽绒服',requestLink:true};
const item=(id='100001',extra={})=>({id,title:'简约白鸭绒羽绒服',status:5,...extra});
function card(id='100001'){
  return {id,title:'简约白鸭绒羽绒服',status:5,accountId:'shop',checkedAt:timestamp,
    officialProduct:{accountId:'shop',nativeProductId:id,status:5,dataType:1,fetchedAt:timestamp},
    officialProductEvidence:{id:'wechat-online:shop:'+id,source:'wechat-official-online-product',accountId:'shop',nativeProductId:id,status:5,dataType:1,fetchedAt:timestamp,
      attrs:[{name:'面料成分',value:'100%聚酯纤维',sourcePath:'product.attrs[0]'},{name:'填充物',value:'90%白鸭绒',sourcePath:'product.attrs[1]'}],description:''}};
}
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const id of ['shop','other-shop'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('not-wechat','douyin','其他平台','','',now(),now());
  const state={catalog:{items:[item()],sync:{complete:true,stale:false,needsRefresh:false}},cards:new Map([['100001',card()]]),error:null,catalogError:null,onVerify:null};
  const calls=[],refreshes=[],waits=[];
  const api=createProductRecommendations({db,clock:()=>at,readCatalog:async aid=>{calls.push({kind:'catalog',aid});if(state.catalogError)throw state.catalogError;return structuredClone(state.catalog);},
    refreshCatalog:aid=>{refreshes.push(aid);},verifyProduct:async(aid,id)=>{calls.push({kind:'verify',aid,id});await state.onVerify?.(aid,id);if(state.error)throw state.error;return state.cards.get(id);},
    handoff:category=>{waits.push(category);return {mode:'rule',action:'handoff',handoffCategory:category,handoffBlocking:true,reply:'请您稍等，人工目前已经下班，将按当前接待安排继续核实。',sources:[]};}});
  return {db,api,state,calls,refreshes,waits,prepare:extra=>api.prepare({intent,accountId:'shop',...extra})};
}

function assertWait(result){
  assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,'manual');
  assert.equal(result.mode,'product-recommendation');assert.equal(result.productMatch.productId,null);
  assert.match(result.reply,/已经下班/);assert.equal(result.productCard,undefined);assert.deepEqual(result.sources,[]);
  assert.doesNotMatch(result.reply,/全店没有|没有羽绒服|买不到|保证|有货|棉服/);
  assert.ok(result.reason);assert.equal(result.recommendation.verified,false);
}
function assertClarify(result){
  assert.equal(result.action,'clarify');assert.equal(result.handoffCategory,undefined);assert.equal(result.handoffBlocking,undefined);
  assert.equal(result.mode,'product-recommendation');assert.equal(result.productMatch.productId,null);
  assert.equal(result.productCard,undefined);assert.deepEqual(result.sources,[]);assert.equal(result.recommendation.verified,false);
  assert.equal(result.clarification.kind,'shopping');assert.equal(result.clarification.category,'羽绒服');
  assert.doesNotMatch(result.reply,/全店没有|没有羽绒服|买不到|保证|有货|已经下班|人工|棉服来的/);
}

test('fresh same-shop status and explicit down filling authorize one real card without prior product facts',async t=>{
  const f=fixture(t),before=f.db.prepare('SELECT total_changes() n').get().n,result=await f.prepare();
  assert.equal(result.action,'answer');assert.equal(result.productCard.id,'100001');assert.equal(result.productCard.accountId,'shop');
  assert.equal(result.officialRecommendation,true);assert.equal(result.officialProductRecommendation,undefined);assert.equal(result.recommendation.category,'羽绒服');
  assert.deepEqual(f.calls,[{kind:'catalog',aid:'shop'},{kind:'verify',aid:'shop',id:'100001'}]);
  assert.equal(result.sources[0].source,'wechat-product-recommendation');assert.match(result.sources[0].body,/90%白鸭绒/);
  assert.doesNotMatch(result.sources[0].body,/面料成分|聚酯|旧款|棉服/);
  assert.equal(result.productMatch.productId,null);assert.equal(result.productMatch.status,'unmatched');
  assert.equal(result.actionSourceId,undefined);assert.deepEqual(result.attachments,[]);assert.equal(result.model,null);
  assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);
});

test('stale catalog entries are candidate IDs only and trigger refresh while fresh verification supplies evidence',async t=>{
  const f=fixture(t);f.state.catalog.sync={complete:false,stale:true,needsRefresh:true};
  f.state.catalog.items[0].verified=false;f.state.catalog.items[0].stale=true;
  const result=await f.prepare();await Promise.resolve();assert.equal(result.action,'answer');assert.deepEqual(f.refreshes,['shop']);
  assert.equal(f.calls.filter(call=>call.kind==='verify').length,1);
});

test('an explicit category purchase or recommendation is queried even without a link request',async t=>{
  const f=fixture(t),result=await f.prepare({intent:{category:'羽绒服',requestLink:false,recommendation:true}});
  assert.equal(result.action,'answer');assert.equal(result.officialRecommendation,true);
  assert.equal(result.productCard.id,'100001');assert.equal(f.calls.filter(call=>call.kind==='verify').length,1);
});

test('title-only, SKU labels and generic body text cannot establish down filling',async t=>{
  for(const mutate of [value=>{value.officialProductEvidence.attrs=[];},value=>{value.officialProductEvidence.attrs=[];value.officialProductEvidence.skuAttributes=[{name:'填充物',value:'白鸭绒'}];},value=>{value.officialProductEvidence.attrs=[];value.officialProductEvidence.body='官方商品名称：白鸭绒羽绒服';},value=>{value.officialProductEvidence.attrs=[{name:'填充物',value:'羽绒服'}];}]){
    const f=fixture(t);mutate(f.state.cards.get('100001'));assertClarify(await f.prepare());
  }
});

test('explicit official description filling can supply the fact while polyester shell fabric remains distinct',async t=>{
  const f=fixture(t),value=f.state.cards.get('100001');value.officialProductEvidence.attrs=[{name:'面料',value:'聚酯纤维'}];
  value.officialProductEvidence.description='面料采用聚酯纤维。填充物：白鹅绒。';
  const result=await f.prepare();assert.equal(result.action,'answer');assert.match(result.sources[0].body,/白鹅绒/);
  assert.deepEqual(result.sources[0].sourcePaths,['product.title','product.status','product.desc_info.desc']);
  value.officialProductEvidence.description='填充物：白鹅绒，面料：聚酯纤维';
  assert.equal((await f.prepare()).action,'answer');
});

for(const [label,mutate] of [
  ['polyester filling',value=>{value.officialProductEvidence.attrs[1].value='100%聚酯纤维';}],
  ['conflicting mixed filling',value=>{value.officialProductEvidence.attrs[1].value='白鸭绒80% 聚酯纤维20%';}],
  ['conflicting cotton filling',value=>{value.officialProductEvidence.attrs[1].value='白鸭绒80% 棉20%';}],
  ['imitation title',value=>{value.title='仿羽绒棉羽绒服';}],
  ['cotton title',value=>{value.title='羽绒棉棉服';}],
  ['negative description',value=>{value.officialProductEvidence.description='本款不含羽绒。';}],
  ['description conflict',value=>{value.officialProductEvidence.description='填充物：聚酯纤维。';}],
  ['a stale cached title changed to a cotton coat',value=>{value.title='保暖棉服';}],
])test('recommendation rejects '+label,async t=>{
  const f=fixture(t);mutate(f.state.cards.get('100001'));assertClarify(await f.prepare());
});

for(const [label,mutate] of [
  ['cross-shop card',value=>{value.accountId='other-shop';}],
  ['wrong native ID',value=>{value.id='200002';}],
  ['cross-shop official product',value=>{value.officialProduct.accountId='other-shop';}],
  ['draft data type',value=>{value.officialProduct.dataType=2;}],
  ['cross-product source',value=>{value.officialProductEvidence.nativeProductId='200002';}],
  ['cross-shop source',value=>{value.officialProductEvidence.accountId='other-shop';}],
  ['non-official source',value=>{value.officialProductEvidence.source='buyer-image';}],
  ['stale API snapshot',value=>{value.checkedAt=new Date(at-120000).toISOString();}],
  ['stale official source',value=>{value.officialProductEvidence.fetchedAt=new Date(at-120000).toISOString();}],
  ['missing checked timestamp',value=>{delete value.checkedAt;}],
  ['superseded API read',value=>{value.isCurrent=()=>false;}],
])test('fresh recommendation provenance rejects '+label,async t=>{
  const f=fixture(t);mutate(f.state.cards.get('100001'));assertWait(await f.prepare());
});

test('cross-shop cached candidates never trigger another shop read, and a failed candidate can yield to a verified one',async t=>{
  const f=fixture(t);f.state.catalog.items=[item('999999',{accountId:'other-shop'}),item(),item('200002')];
  f.state.cards.get('100001').officialProductEvidence.attrs=[];f.state.cards.set('200002',card('200002'));
  const result=await f.prepare();assert.equal(result.productCard.id,'200002');
  assert.deepEqual(f.calls.filter(call=>call.kind==='verify').map(call=>[call.aid,call.id]),[['shop','100001'],['shop','200002']]);
});

test('a partially loaded or empty catalog asks preferences instead of transferring or claiming the shop lacks down jackets',async t=>{
  const f=fixture(t);f.state.catalog={items:[],sync:{complete:false,stale:true}};
  const result=await f.prepare();assertClarify(result);await Promise.resolve();assert.deepEqual(f.refreshes,['shop']);
  assert.match(result.reason,/尚未找到可核实|不能据此判断全店/);assert.equal(result.recommendation.checked,0);
  assert.deepEqual(result.clarification.missing,['style','budget']);assert.deepEqual(f.waits,[]);
});

test('candidate budgets are explicit and cannot be presented as an exhaustive search',async t=>{
  const f=fixture(t);f.state.catalog.items=Array.from({length:12},(_,index)=>item(String(100001+index)));
  f.state.onVerify=()=>{throw new Error('synthetic unavailable');};
  const result=await f.prepare();assertWait(result);assert.equal(f.calls.filter(call=>call.kind==='verify').length,8);
  assert.equal(result.recommendation.candidatesTruncated,true);assert.match(result.reason,/尚未查完全部候选/);
});

test('valid no-match candidates reach the lookup budget without causing a manual handoff',async t=>{
  const f=fixture(t);f.state.catalog.items=Array.from({length:12},(_,index)=>item(String(100001+index)));
  for(const value of f.state.catalog.items){const result=card(value.id);result.officialProductEvidence.attrs=[];f.state.cards.set(value.id,result);}
  const result=await f.prepare();assertClarify(result);
  assert.equal(result.recommendation.checked,8);assert.equal(result.recommendation.candidatesTruncated,true);
  assert.match(result.reason,/尚未查完全部候选/);assert.deepEqual(f.waits,[]);
});

test('a current off-sale candidate or official off-sale error is a no-match, not a technical handoff',async t=>{
  const f=fixture(t);f.state.cards.get('100001').status=11;assertClarify(await f.prepare());
  f.state.error=Object.assign(new Error('synthetic off-sale'),{productStatus:11});assertClarify(await f.prepare());
  assert.deepEqual(f.waits,[]);
});

const buyer=body=>({role:'buyer',body,meta:'{}'});
const shoppingAnswer=(missing=['style','budget'],stage='preferences')=>({role:'assistant',body:'请确认选购需求。',meta:JSON.stringify({action:'clarify',clarification:{kind:'shopping',category:'羽绒服',stage,missing}})});
test('missing preferences are asked once and earlier buyer answers remain part of the same shopping task',async t=>{
  const f=fixture(t);f.state.catalog.items=[];
  const start=buyer('我想买羽绒服帮我推荐一下');
  const styleKnown=await f.prepare({question:'短款',history:[start,shoppingAnswer()]});assertClarify(styleKnown);
  assert.deepEqual(styleKnown.clarification.missing,['budget']);assert.match(styleKnown.reply,/预算/);assert.doesNotMatch(styleKnown.reply,/短款还是/);
  const budgetKnown=await f.prepare({question:'预算300以内',history:[start,shoppingAnswer()]});assertClarify(budgetKnown);
  assert.deepEqual(budgetKnown.clarification.missing,['style']);assert.doesNotMatch(budgetKnown.reply,/预算多少/);
  for(const question of ['短款，预算300以内','要短的，300元以内']){
    const known=await f.prepare({question,history:[start,shoppingAnswer()]});assertClarify(known);
    assert.deepEqual(known.clarification.missing,[]);assert.equal(known.clarification.stage,'unverified-catalog');
    assert.match(known.reply,/其他保暖外套/);assert.doesNotMatch(known.reply,/预算多少|短款还是|300|有货|符合您的预算/);
  }
  const bare=await f.prepare({question:'300',history:[start,shoppingAnswer(),buyer('短的'),shoppingAnswer(['budget'])]});assertClarify(bare);
  assert.deepEqual(bare.clarification.missing,[]);assert.equal(bare.clarification.stage,'unverified-catalog');
  assert.deepEqual(f.waits,[]);
});

test('an unresolved down-only follow-up does not loop over preferences or the same alternative question',async t=>{
  const f=fixture(t);f.state.catalog.items=[];
  const history=[buyer('推荐短款羽绒服，预算300元'),shoppingAnswer([],'unverified-catalog')];
  const result=await f.prepare({question:'不接受其他外套，只要羽绒服',history});
  assert.equal(result.action,'answer');assert.equal(result.handoffCategory,undefined);assert.equal(result.productCard,undefined);
  assert.match(result.reply,/商品卡片或款号/);assert.doesNotMatch(result.reply,/预算多少|短款还是|能接受其他|已经下班|人工|全店没有|我正在|我继续/);
});

test('old assistant facts or earlier business and reception boundaries cannot supply shopping preferences',async t=>{
  const f=fixture(t);f.state.catalog.items=[];
  for(const boundary of [{role:'human',body:'已处理',meta:'{}'},{role:'system',body:'已交回AI',meta:'{}'},
    {role:'assistant',body:'已转人工',meta:JSON.stringify({action:'handoff',handoffBlocking:true})},
    {role:'assistant',body:'建议短款300元',meta:JSON.stringify({action:'answer'})}]){
    const result=await f.prepare({question:'我想买羽绒服帮我推荐一下',history:[buyer('短款预算300元'),shoppingAnswer(),boundary]});assertClarify(result);
    assert.deepEqual(result.clarification.missing,['style','budget']);
  }
});

test('neutral outerwear names are only discovery hints and still require current explicit down filling proof',async t=>{
  const f=fixture(t);f.state.catalog.items=[item('100001',{title:'冬季设计感保暖外套'})];f.state.cards.get('100001').title='冬季设计感保暖外套';
  const found=await f.prepare();assert.equal(found.action,'answer');assert.equal(found.productCard.id,'100001');assert.match(found.sources[0].body,/90%白鸭绒/);
  f.state.cards.get('100001').officialProductEvidence.attrs=[];
  assertClarify(await f.prepare());
});

test('explicit down names come first and neutral discovery ranks winter styles and diverse merchant SKUs',async t=>{
  const f=fixture(t);f.state.catalog.items=[
    item('200001',{title:'春夏轻薄外套',sku:'summer'}),item('200002',{title:'冬季加厚保暖外套',sku:'winter'}),
    item('200003',{title:'冬季加厚保暖外套黑色',sku:'winter'}),item('200004',{title:'秋冬保暖夹克',sku:'other-winter'}),
    item('200005',{title:'棉服保暖外套',sku:'cotton'}),item('200006',{title:'仿羽绒棉外套',sku:'imitation'}),item()];
  for(const value of f.state.catalog.items){const result=card(value.id);result.title=value.title;result.officialProductEvidence.attrs=[];f.state.cards.set(value.id,result);}
  assertClarify(await f.prepare());
  assert.deepEqual(f.calls.filter(call=>call.kind==='verify').map(call=>call.id),['100001','200002','200004','200001','200003']);
});

test('lookup errors preserve injected waiting wording and never expose upstream secrets',async t=>{
  for(const field of ['error','catalogError']){
    const f=fixture(t);f.state[field]=new Error('PRIVATE-TOKEN raw upstream error');const result=await f.prepare();assertWait(result);
    assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.deepEqual(f.waits,['manual']);
  }
});

test('unrelated intents and missing or non-WeChat shops have no recommendation side effects',async t=>{
  const f=fixture(t);
  for(const extra of [{intent:{category:'未知品类',requestLink:true}},{intent:{category:'羽绒服',requestLink:false}},{intent:null},{accountId:null},{accountId:'missing'},{accountId:'not-wechat'}])assert.equal(await f.prepare(extra),null);
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.waits,[]);
});

test('the account must still be the same kind of authorized shop after the asynchronous verification',async t=>{
  const f=fixture(t);f.state.onVerify=()=>{f.db.prepare("UPDATE channel_accounts SET platform='douyin' WHERE id='shop'").run();};
  assertWait(await f.prepare());
});

function garment(f,title,attrs=[],id='100001'){
  const value=card(id);value.title=title;value.officialProductEvidence.attrs=attrs;value.officialProductEvidence.description='';
  f.state.catalog.items=[item(id,{title})];f.state.cards.set(id,value);return value;
}

test('a live long skirt is selected from the shop and sent without asking the buyer to repeat category, style or budget',async t=>{
  const f=fixture(t);garment(f,'简约显瘦长款半身裙',[{name:'裙长',value:'长裙',sourcePath:'product.attrs[0]'}]);
  const intent={key:'long-skirt',category:'长裙',recommendation:true,requestLink:false,preferences:{delegated:true}};
  for(const question of ['我喜欢长裙你看着推荐就行','我都说了我喜欢长裙啊，你听不懂吗','你弹链接啊']){
    const result=await f.prepare({intent,question});assert.equal(result.action,'answer');assert.equal(result.productCard.id,'100001');
    assert.equal(result.recommendation.key,'long-skirt');assert.equal(result.recommendation.category,'长裙');
    assert.equal(result.recommendation.preferences.delegated,true);assert.match(result.reply,/长裙|商品卡片/);
    assert.doesNotMatch(result.reply,/哪一类|什么款式|预算多少|人工|羽绒|有货|保证|符合.*预算/);
    assert.match(result.sources[0].body,/长款半身裙|裙长：长裙/);
  }
  assert.deepEqual(f.waits,[]);
});

test('generic skirts exclude skirt-shaped tops and culottes before making product detail calls',async t=>{
  const f=fixture(t);f.state.catalog.items=[item('200001',{title:'设计感裙摆小衫上衣'}),item('200002',{title:'长裙摆马甲'}),item('200003',{title:'宽松休闲裙裤'}),item('200004',{title:'高腰百褶半身裙'})];
  const actual=card('200004');actual.title='高腰百褶半身裙';actual.officialProductEvidence.attrs=[];f.state.cards.set('200004',actual);
  const result=await f.prepare({intent:{key:'skirt',category:'裙子',recommendation:true},question:'我想买裙子帮我推荐一下'});
  assert.equal(result.action,'answer');assert.equal(result.productCard.id,'200004');
  assert.deepEqual(f.calls.filter(row=>row.kind==='verify').map(row=>row.id),['200004']);
});

test('current long-skirt proof may be structured length but cannot come from cached title or numeric measurements',async t=>{
  const f=fixture(t),intent={key:'long-skirt',category:'长裙',recommendation:true};
  const value=garment(f,'简约百褶半身裙',[{name:'裙长',value:'长裙'}]);
  assert.equal((await f.prepare({intent})).action,'answer');
  value.officialProductEvidence.attrs=[{name:'裙长',value:'72cm'}];
  const numeric=await f.prepare({intent,question:'长裙随便推荐'});assert.equal(numeric.productCard,undefined);assert.notEqual(numeric.action,'handoff');
  f.state.catalog.items[0].title='简约长裙';value.title='简约短裙';value.officialProductEvidence.attrs=[{name:'裙长',value:'短裙'}];
  assert.equal((await f.prepare({intent})).productCard,undefined);
});

for(const [key,category,title] of [['dress','连衣裙','优雅连衣长裙'],['skirt-separate','半身裙','过膝长款半身裙']])test('long preference remains mandatory for '+category+' during recommendation and delivery validation',async t=>{
  const f=fixture(t),intent={key,category,recommendation:true,preferences:{length:'long'}};
  const value=garment(f,title,[{name:'裙长',value:'长裙'}]);
  const result=await f.prepare({intent});assert.equal(result.action,'answer');assert.equal(result.recommendation.preferences.length,'long');
  value.title=key==='dress'?'短款连衣裙':'超短半身裙';value.officialProductEvidence.attrs=[{name:'裙长',value:'短裙'}];
  assert.equal(verifiedProductRecommendation(value,'shop','100001',at,at,result.recommendation).facts,undefined);
  assert.equal((await f.prepare({intent})).productCard,undefined);
});

test('short skirt preferences never use a long skirt or a short sleeve as short-length proof',async t=>{
  const f=fixture(t),intent={key:'dress',category:'连衣裙',recommendation:true,preferences:{length:'short'}};
  garment(f,'短袖连衣裙',[]);
  assert.equal((await f.prepare({intent})).productCard,undefined);
  garment(f,'短款连衣裙',[{name:'裙长',value:'短裙'}]);assert.equal((await f.prepare({intent})).action,'answer');
  garment(f,'长款短袖连衣裙',[{name:'裙长',value:'长裙'}]);assert.equal((await f.prepare({intent})).productCard,undefined);
});

for(const [key,category,title] of [
  ['padded-jacket','棉服','休闲夹棉棉服'],['coat','大衣','简约毛呢大衣'],['jeans','牛仔裤','弯刀牛仔裤'],
  ['sweater','毛衣','宽松毛衣'],['shirt','衬衫','休闲衬衫'],['hoodie','卫衣','连帽卫衣'],
  ['pants','裤子','宽松阔腿裤'],['outerwear','外套','宽松休闲外套'],['top','上衣','设计感裙摆小衫上衣'],
])test('common '+category+' shopping can send a scoped current card without claiming unprovided material, stock or price',async t=>{
  const f=fixture(t);garment(f,title,[]);
  const result=await f.prepare({intent:{key,category,recommendation:true},question:'我想买'+category+'帮我推荐一下'});
  assert.equal(result.action,'answer');assert.equal(result.productCard.id,'100001');assert.equal(result.recommendation.category,category);
  assert.doesNotMatch(result.reply,/有货|库存|填充|纯棉|聚酯|¥|元|符合.*预算/);
  assert.deepEqual(f.waits,[]);
});

test('generic recommendation provenance and key/category identity remain mandatory',async t=>{
  const f=fixture(t),value=garment(f,'优雅长裙',[{name:'裙长',value:'长裙'}]);
  const intent={key:'long-skirt',category:'长裙',recommendation:true};
  for(const mutate of [v=>{v.accountId='other-shop';},v=>{v.officialProductEvidence.nativeProductId='200002';},v=>{v.officialProduct.dataType=2;},v=>{v.checkedAt=new Date(at-120000).toISOString();},v=>{v.isCurrent=()=>false;}]){
    const changed=structuredClone(value);mutate(changed);assert.equal(verifiedProductRecommendation(changed,'shop','100001',at,at,intent).requiresHandoff,true);
  }
  assert.equal(verifiedProductRecommendation(value,'shop','100001',at,at,{...intent,key:'down-jacket'}).requiresHandoff,true);
  assert.equal(await f.prepare({intent:{...intent,key:'down-jacket'}}),null);
});

test('unavailable generic category retains the buyers category and never repeats the general shopping prompt',async t=>{
  const f=fixture(t);f.state.catalog.items=[];
  const intent={key:'long-skirt',category:'长裙',recommendation:true,preferences:{delegated:true}};
  const result=await f.prepare({intent,question:'我喜欢长裙你看着推荐就行'});
  assert.equal(result.action,'answer');assert.equal(result.productCard,undefined);assert.equal(result.recommendation.category,'长裙');
  assert.match(result.reply,/长裙|没找到|还没/);assert.doesNotMatch(result.reply,/哪一类|什么款式|预算|人工|全店没有|羽绒/);
  assert.deepEqual(f.waits,[]);
});

test('explicit excluded skirt lengths remain effective for selection and delivery, and unknown length is insufficient',async t=>{
  const f=fixture(t),intent={key:'skirt-separate',category:'半身裙',recommendation:true,preferences:{excludedLengths:['long']}};
  let value=garment(f,'简约百褶半身裙',[]);
  assert.equal((await f.prepare({intent})).productCard,undefined);
  value=garment(f,'简约短款半身裙',[{name:'裙长',value:'短裙'}]);
  const result=await f.prepare({intent});assert.equal(result.action,'answer');assert.deepEqual(result.recommendation.preferences.excludedLengths,['long']);
  value.title='简约长款半身裙';value.officialProductEvidence.attrs=[{name:'裙长',value:'长裙'}];
  assert.equal(verifiedProductRecommendation(value,'shop','100001',at,at,result.recommendation).facts,undefined);
  assert.equal(verifiedProductRecommendation(value,'shop','100001',at,at,{...intent,preferences:{length:'long',excludedLengths:['long']}}).facts,undefined);
});

test('the half-skirt alias shares category and explicit length proof with separate skirts',async t=>{
  const f=fixture(t),intent={key:'skirt-separate',category:'半身裙',recommendation:true};
  garment(f,'简约高腰半裙',[]);assert.equal((await f.prepare({intent})).action,'answer');
  garment(f,'简约长款半裙',[]);
  const result=await f.prepare({intent:{...intent,preferences:{length:'long'}}});assert.equal(result.action,'answer');
  assert.equal(result.recommendation.preferences.length,'long');
});
