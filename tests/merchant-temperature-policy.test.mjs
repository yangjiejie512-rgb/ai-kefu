import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {merchantTemperaturePolicyReply,MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE,MERCHANT_TEMPERATURE_KNOWLEDGE_BODY} from '../server/merchant-temperature-policy.mjs';
import {productWarmthQuestion} from '../shared/product-warmth-question.mjs';

const accountId='synthetic-temperature-shop',pid='8100591',knowledgeId='synthetic-temperature-approval',stamp='2026-12-02T04:00:00.000Z',clock=()=>Date.parse(stamp);
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const id of [accountId,'different-shop'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',stamp,stamp);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(knowledgeId,null,MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE,MERCHANT_TEMPERATURE_KNOWLEDGE_BODY,'店铺政策','approved',stamp,stamp);
  db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(knowledgeId,accountId);
  const input=(attrs=[['品类','棉服'],['厚薄','厚款'],['填充物','聚酯纤维']],extra={})=>{
    const raw={product_id:pid,title:'合成连帽棉服',status:5,attrs:attrs.map(([attr_key,attr_value])=>({attr_key,attr_value})),desc_info:{desc:'',imgs:[]},size_chart:{enable:false},skus:[],...extra};
    const evidence=formatOfficialProductEvidence({accountId,verifiedAccountId:accountId,nativeProductId:pid,product:raw,fetchedAt:stamp});
    return {db,question:'这款多少度穿？',accountId,officialProduct:{accountId,nativeProductId:pid,title:raw.title,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:evidence?[evidence]:[],productMatch:{status:'matched',accountId,nativeProductId:pid},clock};
  };
  return {db,input,reply:(options={})=>merchantTemperaturePolicyReply({...input(),...options})};
}
function reference(result,category,min,max){
  assert.ok(result);assert.equal(result.mode,'product-warmth');assert.equal(result.action,'answer');assert.equal(result.answerScope,'knowledge');
  assert.equal(result.merchantTemperaturePolicy.category,category);assert.deepEqual(result.merchantTemperaturePolicy.referenceC,{min,max});
  assert.equal(result.merchantTemperaturePolicy.referenceOnly,true);assert.equal(result.merchantTemperaturePolicy.temperatureGuarantee,false);
  assert.equal(result.productWarmth.temperatureVerified,false);assert.equal(result.productWarmth.temperatureReferenceVerified,true);
  assert.equal(result.sources.filter(row=>row.id===knowledgeId).length,1);assert.match(result.reply,/参考/);assert.match(result.reply,/内搭|怕冷程度/);
  assert.doesNotMatch(result.reply,/具体适合多少度还不能确定|您那边大概多少度|一定够暖|零下.*(?:保证|足够暖)|最低能抗|有现货|已发货/);
}

test('verified padded/down/ordinary outerwear receive only the approved approximate category reference',t=>{
  const f=fixture(t);
  const cases=[
    [[['品类','棉服'],['填充物','聚酯纤维'],['厚薄','厚款']],'合成棉服','padded-jacket',5,10],
    [[['品类','羽绒服'],['填充物','90%白鸭绒'],['厚薄','常规']],'合成羽绒服','down-jacket',0,0],
    [[['品类','外套'],['厚薄','常规']],'合成普通外套','outerwear',15,15],
  ];
  for(const [attrs,title,category,min,max]of cases){const result=merchantTemperaturePolicyReply(f.input(attrs,{title}));reference(result,category,min,max);assert.equal(result.merchantTemperaturePolicy.generic,false);assert.equal(result.merchantTemperaturePolicy.categoryVerified,true);assert.equal(result.merchantTemperaturePolicy.nativeProductId,pid);assert.ok(result.merchantTemperaturePolicy.categoryEvidence.every(row=>row.sourceId&&row.path.startsWith('product.')));}
});

test('a confirmed padded category can give a reference while preserving conflicting thickness without inventing its thickness',t=>{
  const f=fixture(t),input=f.input([['品类','棉服'],['厚薄','常规'],['填充物','聚酯纤维']],{desc_info:{desc:'厚薄：厚款。',imgs:[]}});
  input.question='这款厚吗，多少度穿？';const result=merchantTemperaturePolicyReply(input);reference(result,'padded-jacket',5,10);
  assert.match(result.reply,/厚薄标注不一致/);assert.deepEqual(result.productWarmth.conflicts,['thickness']);assert.equal(result.productWarmth.facts.some(row=>row.dimension==='thickness'),false);
  assert.doesNotMatch(result.reply,/这款(?:标注|是)厚薄：常规|这款(?:标注|是)厚款/);
});

test('marketing names, synthetic down, other product types and unverified ordinary-coat thickness cannot authorize a range',t=>{
  const f=fixture(t);
  for(const [attrs,title]of [
    [[], '合成羽绒服'],
    [[['面料','95%棉']], '合成保暖棉服'],
    [[['品类','羽绒服'],['填充物','羽绒棉（聚酯纤维）']], '合成羽绒外套'],
    [[['品类','羽绒服'],['填充物','不含白鸭绒']], '合成羽绒服'],
    [[['品类','裤子'],['填充物','白鸭绒']], '合成羽绒裤'],
    [[['品类','被子'],['填充物','白鸭绒']], '合成羽绒服同款被子'],
    [[['品类','外套'],['厚薄','加厚']], '合成普通外套'],
    [[['品类','外套']], '合成普通外套'],
  ])assert.equal(merchantTemperaturePolicyReply(f.input(attrs,{title})),null,title);
  const cotton=merchantTemperaturePolicyReply(f.input([['品类','棉服'],['填充物','聚酯纤维']],{title:'合成羽绒棉棉服'}));reference(cotton,'padded-jacket',5,10);assert.doesNotMatch(cotton.reply,/按羽绒服/);
});

test('construction parameters may corroborate a current official garment name but a material label alone cannot',t=>{
  const f=fixture(t),title='合成连帽棉服';
  reference(merchantTemperaturePolicyReply(f.input([['填充物','聚酯纤维']],{title})),'padded-jacket',5,10);
  assert.equal(merchantTemperaturePolicyReply(f.input([['面料','纯棉']],{title})),null);
  const desc=f.input([],{title:'合成冬季外套',desc_info:{desc:'品类：羽绒服。填充物：白鹅绒。',imgs:[]}});reference(merchantTemperaturePolicyReply(desc),'down-jacket',0,0);
  for(const title of ['合成菱格夹棉短外套','合成夹棉派克服','合成绗棉外套','合成棉派克外套','合成羽绒棉外套']){
    const verified=f.input([['品类','外套'],['填充物','聚酯纤维']],{title});reference(merchantTemperaturePolicyReply(verified),'padded-jacket',5,10);
    assert.equal(merchantTemperaturePolicyReply(f.input([['面料','聚酯纤维']],{title})),null,title+' without actual padding');
  }
});

test('the live 49997 filling-type field verifies a quilted padded coat without an explicit category attribute',t=>{
  const f=fixture(t),title='49997设计感秋冬菱格夹棉短外套';
  for(const name of ['填充物种类','填充物種類','填充物材质','填充物材質','填充物成分']){
    const input=f.input([['款式','宽松款'],['厚薄','常规'],[name,'聚酯纤维(涤纶)']],{title});
    const result=merchantTemperaturePolicyReply(input);reference(result,'padded-jacket',5,10);
    assert.ok(result.merchantTemperaturePolicy.categoryEvidence.some(fact=>fact.dimension==='filling'&&fact.text===name+'：聚酯纤维(涤纶)'&&fact.path==='product.attrs[2]'));
    assert.equal(result.merchantTemperaturePolicy.generic,false);
  }
  for(const name of ['面料种类','面料成分','表料材质'])assert.equal(merchantTemperaturePolicyReply(f.input([['款式','宽松款'],[name,'聚酯纤维(涤纶)']],{title})),null,name+' is not filling evidence');
});

test('general category questions remain explicitly general and do not claim a current product lookup',t=>{
  const f=fixture(t);
  for(const [question,category,min,max]of [['棉服保暖吗','padded-jacket',5,10],['羽绒服一般多少度穿','down-jacket',0,0],['普通外套适合多少度穿','outerwear',15,15]]){
    const result=f.reply({question,officialProduct:null,officialProductEvidence:[],productMatch:null});reference(result,category,min,max);assert.equal(result.merchantTemperaturePolicy.generic,true);assert.equal(result.merchantTemperaturePolicy.nativeProductId,null);assert.equal(result.productWarmth.nativeProductId,null);assert.equal(result.merchantTemperaturePolicy.categoryVerified,false);
    assert.deepEqual(result.sources.map(row=>row.id),[knowledgeId]);assert.doesNotMatch(result.reply,/查了|查到|这款|本款/);
  }
  for(const question of ['这款多少度穿','这件棉服多少度穿','羽绒被多少度盖','外套多少度穿'])assert.equal(f.reply({question,officialProduct:null,officialProductEvidence:[],productMatch:null}),null,question);
  for(const productMatch of [{status:'matched',nativeProductId:pid},{status:'matched',productId:'local-product'},{status:'unmatched',accountId:'different-shop'}])assert.equal(f.reply({question:'棉服保暖吗',officialProduct:null,officialProductEvidence:[],productMatch}),null,'A known or foreign product cannot be bypassed as a general question');
  const pants=f.input([['品类','裤子'],['填充物','聚酯纤维']],{title:'合成棉裤'});pants.question='棉服保暖吗';assert.equal(merchantTemperaturePolicyReply(pants),null,'A current known product requires verified classification');
});

test('inactive, edited, scope-conflicting or future-dated approval never survives by historical reply text',t=>{
  const f=fixture(t),original=f.input();assert.ok(merchantTemperaturePolicyReply(original));
  const history=[{role:'assistant',body:'这款5—10℃左右穿。',meta:{mode:'product-warmth',merchantTemperaturePolicy:{accountId,knowledgeId}}}];
  f.db.prepare("UPDATE knowledge SET status='draft' WHERE id=?").run(knowledgeId);assert.equal(f.reply({history}),null);
  f.db.prepare("UPDATE knowledge SET status='approved',body=? WHERE id=?").run('店主已编辑的其它温度说明',knowledgeId);assert.equal(f.reply({history}),null);
  f.db.prepare('UPDATE knowledge SET body=?,updated_at=? WHERE id=?').run(MERCHANT_TEMPERATURE_KNOWLEDGE_BODY,'2026-12-03T00:00:00.000Z',knowledgeId);assert.equal(f.reply(),null);
  f.db.prepare('UPDATE knowledge SET updated_at=? WHERE id=?').run(stamp,knowledgeId);
  f.db.prepare('INSERT INTO knowledge_platforms VALUES (?,?)').run(knowledgeId,'douyin');assert.equal(f.reply(),null);
  f.db.prepare('DELETE FROM knowledge_platforms WHERE knowledge_id=?').run(knowledgeId);
  f.db.prepare('UPDATE knowledge_accounts SET account_id=? WHERE knowledge_id=?').run('different-shop',knowledgeId);assert.equal(f.reply(),null);
});

test('fresh same-account product scope and real category evidence are mandatory for a current-item claim',t=>{
  const f=fixture(t);
  for(const mutate of [
    input=>{input.accountId='different-shop';},
    input=>{input.officialProduct.accountId='different-shop';},
    input=>{input.officialProduct.nativeProductId='999';},
    input=>{input.officialProduct.fetchedAt='2026-12-01T00:00:00.000Z';},
    input=>{input.officialProductEvidence[0].fetchedAt='2026-12-01T00:00:00.000Z';},
    input=>{input.officialProductEvidence[0].accountId='different-shop';},
    input=>{input.productMatch={status:'ambiguous'};},
    input=>{input.productMatch.accountId='different-shop';},
    input=>{input.officialProduct.status=4;},
  ]){const input=f.input();mutate(input);assert.equal(merchantTemperaturePolicyReply(input),null);}
});

test('new shopping and unresolved business subquestions are not replaced with a temperature answer',t=>{
  const f=fixture(t);
  for(const question of ['推荐更保暖的棉服','这款还有别的更保暖的吗','这款多少度穿，有现货吗','这款暖和吗，穿什么码','这款多少度穿，什么时候发货','这款暖和吗，是什么面料','这款保暖吗，是纯棉的吗','这款多少度穿，能便宜点吗','这款暖和吗，能机洗吗','这款多少度穿，帮我退款','这款暖和吗，帮我开票','这款暖和吗，我要人工','这款厚吗'])assert.equal(f.reply({question}),null,question);
});

test('simple warmth and temperature questions get a concise reference while construction evidence stays in metadata',t=>{
  const f=fixture(t),input=f.input([['品类','棉服'],['厚薄','常规'],['填充物','聚酯纤维']],{desc_info:{desc:'厚薄：厚款。',imgs:[]}});
  for(const question of ['这款保暖吗','这款多少度穿']){
    const result=merchantTemperaturePolicyReply({...input,question});reference(result,'padded-jacket',5,10);
    assert.doesNotMatch(result.reply,/厚薄|聚酯|填充|标注不一致/);assert.ok(result.reply.length<90);
    assert.deepEqual(result.productWarmth.conflicts,['thickness']);assert.ok(result.productWarmth.facts.some(row=>row.dimension==='filling'));
  }
});

test('bare degree symbols stay a garment-temperature question without turning a forecast or new search into current-item facts',t=>{
  const f=fixture(t);
  for(const question of ['0°能穿吗','5°穿会冷吗','这款穿着适合0°吗']){
    assert.equal(productWarmthQuestion(question),true,question);reference(f.reply({question}),'padded-jacket',5,10);
  }
  for(const question of ['明天5°会下雨吗','推荐一件0°能穿的棉服','有没有5°穿的别款']){
    assert.equal(productWarmthQuestion(question),false,question);assert.equal(f.reply({question}),null,question);
  }
});
