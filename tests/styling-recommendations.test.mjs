import test from'node:test';
import assert from'node:assert/strict';
import {createStylingRecommendations,stylingProductSignature}from'../server/styling-recommendations.mjs';

const at=Date.parse('2026-11-29T10:00:00Z'),stamp=new Date(at).toISOString();
const intent={styling:true,key:'pants',category:'裤子',style:'casual',requestLink:true};
function card(id,title='休闲直筒牛仔裤',extra={}){
  return {id,title,accountId:'shop',status:5,checkedAt:stamp,thumb:'https://mmecimage.cn/p/'+id,
    officialProduct:{accountId:'shop',nativeProductId:id,status:5,dataType:1,fetchedAt:stamp},
    officialProductEvidence:{id:'wechat-online:shop:'+id,source:'wechat-official-online-product',accountId:'shop',nativeProductId:id,status:5,dataType:1,fetchedAt:stamp,
      attrs:[{name:'版型',value:'直筒',sourcePath:'product.attrs[0]'}],skuAttributes:[{name:'颜色',value:'蓝色'}],description:''},...extra};
}
function fixture(){
  const anchor=card('90001','秋冬休闲短款外套'),cards=new Map([['10001',card('10001')],['10002',card('10002','秋冬宽松休闲阔腿裤')]]);
  const state={anchor,cards,items:[...cards.values()].map(value=>({id:value.id,title:value.title,status:5})),ranked:{productId:'10002',reason:'裤型简洁，与外套的轮廓更协调',visual:true,model:'synthetic-vision',usage:{input_tokens:20,output_tokens:10}},onVerify:null,onRank:null,rankError:false,catalogError:false,time:at};
  const reads=[],ranks=[];
  const service=createStylingRecommendations({clock:()=>state.time,readCatalog:async aid=>{reads.push({kind:'catalog',aid});if(state.catalogError)throw Error('synthetic catalog error');return {items:state.items,sync:{complete:true}};},
    verifyProduct:async(aid,pid)=>{reads.push({kind:'verify',aid,pid});await state.onVerify?.(aid,pid);return state.cards.get(pid);},
    rankCandidates:async input=>{ranks.push(input);await state.onRank?.(input);if(state.rankError)throw Error('synthetic ranking error');return state.ranked;}});
  return {state,reads,ranks,service,prepare:changes=>service.prepare({intent,question:'这款配什么裤子好看？休闲风',history:[],accountId:'shop',anchor:state.anchor,...changes})};
}
function assertClarify(result){
  assert.equal(result.action,'clarify');assert.equal(result.handoffCategory,undefined);assert.equal(result.productCard,undefined);
  assert.equal(result.clarification.kind,'styling');assert.equal(result.styling.verified,false);
  assert.doesNotMatch(result.reply,/人工|预算多少|休闲还是通勤|裤装还是裙装/);
}

test('styling compares multiple fresh garments and sends the selected product rather than the first catalog row',async()=>{
  const f=fixture(),result=await f.prepare();
  assert.equal(result.action,'answer');assert.equal(result.mode,'product-recommendation');assert.equal(result.officialRecommendation,true);
  assert.equal(result.productCard.id,'10002');assert.equal(result.productCard.accountId,'shop');assert.match(result.reply,/休闲风.*搭配参考/);assert.match(result.reply,/轮廓更协调/);
  assert.equal(f.ranks.length,1);assert.equal(f.ranks[0].anchor.id,'90001');assert.equal(f.ranks[0].candidates.length,2);
  assert.equal(f.reads.filter(row=>row.kind==='verify'&&row.pid==='10002').length,2);
  assert.equal(result.recommendation.key,'pants');assert.equal(result.recommendation.styling.anchorId,'90001');assert.equal(result.recommendation.styling.visual,true);
  assert.equal(result.recommendation.styling.candidateImage,'https://mmecimage.cn/p/10002');assert.equal(result.recommendation.styling.anchorImage,'https://mmecimage.cn/p/90001');
  assert.equal(result.recommendation.styling.selectedSignature,stylingProductSignature(f.state.cards.get('10002')));
  assert.equal(result.sources[0].source,'wechat-product-recommendation');assert.equal(result.sources[1].source,'ai-styling-comparison');assert.match(result.sources[1].body,/不是人工审核/);
  assert.deepEqual(result.usage,{input_tokens:20,output_tokens:10});
});

test('cached titles locate IDs only and never authorize stale, foreign, off-sale or wrong-category cards',async()=>{
  for(const mutate of [value=>{value.status=11;},value=>{value.accountId='other';},value=>{value.id='777';},value=>{value.title='夏季连衣裙';},value=>{value.checkedAt=new Date(at-120000).toISOString();},value=>{value.officialProduct.dataType=2;},value=>{value.officialProductEvidence.accountId='other';},value=>{value.isCurrent=()=>false;}]){
    const f=fixture();f.state.items=f.state.items.slice(0,1);mutate(f.state.cards.get('10001'));const result=await f.prepare();
    assertClarify(result);assert.equal(f.ranks.length,0);
  }
});

test('anchor and unrelated catalog entries are excluded before ranking',async()=>{
  const f=fixture();f.state.items.push({id:'90001',title:'休闲裤',status:5},{id:'10003',title:'休闲裤',status:5,accountId:'other'},{id:'10004',title:'夏季裙子',status:5},{id:'10005',title:'裤子',status:11});
  await f.prepare();assert.deepEqual(new Set(f.ranks[0].candidates.map(value=>value.id)),new Set(['10001','10002']));
});

test('unknown ranking IDs and rank failures cannot silently choose the first available garment',async()=>{
  for(const rank of [null,{productId:'90001',visual:true},{productId:'99999',visual:true},{productId:10001,visual:true}]){
    const f=fixture();f.state.ranked=rank;const result=await f.prepare();assertClarify(result);assert.equal(f.ranks.length,1);
  }
  const f=fixture();f.state.rankError=true;assertClarify(await f.prepare());
});

test('a non-visual ranking or missing main image cannot claim that photographs have been compared',async()=>{
  for(const change of [f=>{f.state.ranked.visual=false;},f=>{delete f.state.cards.get('10002').thumb;},f=>{f.state.anchor.thumb='https://foreign.example.com/not-official.png';}]){
    const f=fixture();change(f);const result=await f.prepare();assertClarify(result);assert.doesNotMatch(result.reply,/已看|比较.*图片/);
  }
});

test('the selected item going off sale or changing appearance during ranking suppresses the card',async()=>{
  for(const change of [value=>{value.status=11;},value=>{value.title='休闲短裙';},value=>{value.title='休闲白色直筒裤';},value=>{value.thumb='https://mmecimage.cn/p/changed';},value=>{value.officialProductEvidence.attrs[0].value='紧身';}]){
    const f=fixture();f.state.onRank=()=>change(f.state.cards.get('10002'));assertClarify(await f.prepare());
  }
});

test('anchor changes, cross-shop scope and aged ranking evidence never authorize a styling card',async()=>{
  for(const change of [value=>{value.accountId='other';},value=>{value.status=11;},value=>{value.officialProduct.nativeProductId='888';},value=>{value.checkedAt='invalid';},value=>{value.isCurrent=()=>false;}]){
    const f=fixture();change(f.state.anchor);assertClarify(await f.prepare());assert.equal(f.reads.length,0);
  }
  const f=fixture();f.state.onRank=()=>{f.state.time=at+60001;};assertClarify(await f.prepare());
});

test('untrusted rank prose cannot add stock, material, price or guaranteed-fit promises',async()=>{
  const f=fixture();f.state.ranked.reason='这款纯棉有现货，299元，保证合身今天发货';const result=await f.prepare();
  assert.equal(result.action,'answer');assert.doesNotMatch(result.reply,/纯棉|现货|299|保证|发货/);assert.match(result.reply,/搭配参考/);
});

test('an unavailable catalog or no verified candidates continues styling without an automatic handoff',async()=>{
  const f=fixture();f.state.catalogError=true;assertClarify(await f.prepare());
  const empty=fixture();empty.state.items=[];assertClarify(await empty.prepare());
  assert.equal(empty.ranks.length,0);
});

test('only the missing target is requested and an already supplied style is retained',async()=>{
  const f=fixture(),result=await f.prepare({intent:{styling:true,style:'casual'}});
  assert.equal(result.action,'clarify');assert.equal(result.clarification.style,'casual');assert.match(result.reply,/休闲风.*配裤装、裙装，还是上衣/);assert.doesNotMatch(result.reply,/休闲还是通勤|预算/);assert.equal(f.reads.length,0);
});

test('non-styling calls and absent accounts are outside the service scope',async()=>{
  const f=fixture();for(const changes of [{intent:null},{intent:{styling:false}},{accountId:''}])assert.equal(await f.prepare(changes),null);
});

test('candidate budget favors the requested style and anchor season over alphabetically early summer rows',async()=>{
  const f=fixture();f.state.items=[];f.state.cards.clear();
  for(let index=0;index<12;index++){const id=String(10000+index),value=card(id,index<8?'00'+index+' 夏季清凉薄款裤子':'49'+index+' 秋冬加厚休闲阔腿裤');f.state.cards.set(id,value);f.state.items.push({id,title:value.title,status:5});}
  f.state.ranked.productId='10008';const result=await f.prepare();
  assert.equal(result.action,'answer');assert.equal(f.ranks[0].candidates.length,8);assert.equal(f.ranks[0].candidates[0].id,'10008');
  assert.equal(f.reads.filter(row=>row.kind==='verify').length,9);assert.equal(result.recommendation.styling.compared,8);
});

test('candidate styles remain diverse across duplicated native links for one merchant code',async()=>{
  const f=fixture();f.state.items=[];f.state.cards.clear();
  for(let index=0;index<10;index++){const id=String(20000+index),value=card(id);f.state.cards.set(id,value);f.state.items.push({id,title:value.title,status:5,sku:index<8?'same-style':'style-'+index});}
  f.state.ranked.productId='20008';await f.prepare();
  const ids=f.ranks[0].candidates.map(value=>value.id);assert.deepEqual(ids.slice(0,3),['20000','20008','20009']);
});

for(const [style,label]of [['sport','运动风'],['feminine','温柔风'],['formal','正式风'],['vintage','复古风']])test('canonical '+style+' style name is preserved in the recommendation',async()=>{
  const f=fixture(),result=await f.prepare({intent:{...intent,style}});assert.equal(result.action,'answer');assert.match(result.reply,new RegExp(label));
});
