import test from 'node:test';
import assert from 'node:assert/strict';
import {officialSizeReference} from '../server/official-size-reference.mjs';

const now=Date.parse('2026-11-27T12:00:00Z');
const attrs=['M(90-110斤)','L(110-130斤)','XL(130-150斤)','2XL(150-170斤)'].map(value=>({name:'尺码',value}));
const source=(extra={})=>({id:'official',source:'wechat-official-online-product',accountId:'shop',nativeProductId:'100001',status:5,dataType:1,fetchedAt:new Date(now-1000).toISOString(),skuAttributes:structuredClone(attrs),...extra});
const ref=(question,history=[],sources=[source()])=>officialSizeReference({question,history,sources,clock:()=>now});
const buyer=body=>({role:'buyer',body});

test('the real 90-jin case has an explicit M reference even when the structured chart is disabled',()=>{
  const result=ref('我90斤，穿多大？',[],[source({sizeChart:{enabled:false,available:false}})]);
  assert.equal(result.action,'answer');assert.equal(result.answerScope,'knowledge');assert.match(result.reply,/90斤.*M（90–110斤）/);assert.match(result.reply,/参考.*不能保证/);assert.deepEqual(result.sourceIds,['official']);assert.equal(result.actionSourceId,null);assert.equal(result.officialSizeReference,true);assert.doesNotMatch(result.reply,/未上架|缺少资料|人工|L（/);
});

test('kilograms and jin are converted for comparison without inventing displayed weight or size values',()=>{
  assert.match(ref('45公斤穿多大？').reply,/45公斤.*M（90–110斤）/);
  assert.match(ref('我重45kg，what size should I choose?').reply,/45kg.*M（90–110斤）/);
  const kgSource=source({skuAttributes:[{name:'尺码',value:'M(45-55kg)'},{name:'尺码',value:'L(55-65kg)'}]});
  assert.match(ref('90斤穿多大？',[],[kgSource]).reply,/90斤.*M（45–55kg）/);
  const alias=source({skuAttributes:[{name:'尺码',value:'XXL(150-170斤)'}]});assert.match(ref('160斤穿多大？',[],[alias]).reply,/XXL（150–170斤）/);assert.doesNotMatch(ref('160斤穿多大？',[],[alias]).reply,/2XL/);
});

test('overlapping boundaries clarify instead of choosing a size or automatically increasing it',()=>{
  const result=ref('110斤穿多大？');assert.equal(result.action,'clarify');assert.match(result.reply,/M（90–110斤）.*L（110–130斤）/);assert.match(result.reply,/重叠|硬选/);
  const overlap=source({skuAttributes:[{name:'尺码',value:'M(90-120斤)'},{name:'尺码',value:'L(110-130斤)'}]});assert.equal(ref('115斤穿多大？',[],[overlap]).action,'clarify');
  assert.equal(ref('200斤穿多大？'),null);
});

test('ambiguous body units, bare values and conflicting people require confirmation',()=>{
  for(const q of ['体重90穿多大？','90穿多大？','我90，穿多大？']){const result=ref(q);assert.equal(result.action,'clarify',q);assert.match(result.reply,/斤还是公斤/,q);assert.deepEqual(result.sourceIds,[],q);assert.doesNotMatch(result.reply,/参考M/,q);}
  const multiple=ref('我90斤，妈妈130斤，都穿多大？');assert.equal(multiple.action,'clarify');assert.match(multiple.reply,/哪一位|不同的体重/);
  assert.equal(ref('身高170厘米穿多大？'),null);
});

test('latest buyer corrections and pending split messages keep their explicit supplied units',()=>{
  const result=ref('穿多大？',[buyer('我90斤'),{role:'assistant',body:'这款您想怎么选码？',meta:{action:'clarify'}},buyer('说错了，是136斤')]);assert.match(result.reply,/136斤.*XL（130–150斤）/);assert.doesNotMatch(result.reply,/90斤|参考M/);
  assert.match(ref('穿多大？',[buyer('我90斤')]).reply,/90斤.*M/);
  const corrected=ref('不对，是95，穿多大？',[buyer('我90斤')]);assert.equal(corrected.action,'clarify');assert.match(corrected.reply,/95.*斤还是公斤/);
});

test('completed answers and human boundaries do not revive an old sizing topic',()=>{
  for(const boundary of [{role:'assistant',body:'已经回答完毕。',meta:{action:'answer'}},{role:'human',body:'人工已处理。'},{role:'system',body:'人工已接管。'}])assert.equal(ref('穿多大？',[buyer('我90斤'),boundary]),null);
  assert.equal(ref('面料是什么？',[buyer('我90斤穿多大？'),{role:'assistant',meta:{action:'clarify'}}]),null);
  assert.equal(ref('我90斤'),null);assert.equal(ref('对比一下各码区别，我90斤'),null);
});

test('a technical soft action-validation wait can retain the unanswered sizing request',()=>{
  const history=[buyer('我90斤'),buyer('穿多大？'),{role:'assistant',body:'请等人工。',meta:{action:'handoff',handoffCategory:'manual',handoffBlocking:false,reason:'模型选择的回复动作示范无效，请人工核实。'}}];
  const result=ref('你告诉我',history);assert.equal(result.action,'answer');assert.match(result.reply,/90斤.*M（90–110斤）/);
  const hard=structuredClone(history);hard.at(-1).meta.handoffBlocking=true;assert.equal(ref('你告诉我',hard),null);
});

test('belly and waist concerns retain the merchant reference and ask missing buyer facts without unsupported upsizing',()=>{
  const result=ref('90斤有肚子穿多大？');assert.equal(result.action,'clarify');assert.match(result.reply,/90斤.*M（90–110斤）/);assert.match(result.reply,/腰围/);assert.doesNotMatch(result.reply,/参考L|大一码|保证合身/);
  const known=ref('90斤腰围80厘米穿多大？');assert.equal(known.action,'clarify');assert.match(known.reply,/合身还是宽松/);assert.doesNotMatch(known.reply,/说一下腰围/);
});

test('facts require complete fresh official on-sale source identity',()=>{
  for(const field of ['id','accountId','nativeProductId','status','dataType','fetchedAt','skuAttributes']){const value=source();delete value[field];assert.equal(ref('90斤穿多大？',[],[value]),null,field);}
  for(const extra of [{source:'buyer-image'},{status:11},{dataType:2},{nativeProductId:'not-native'},{fetchedAt:new Date(now-300000).toISOString()},{fetchedAt:new Date(now+60000).toISOString()},{fetchedAt:'invalid'}])assert.equal(ref('90斤穿多大？',[],[source(extra)]),null,JSON.stringify(extra));
});

test('cross-shop, cross-product and conflicting ranges never produce a mixed reference',()=>{
  assert.equal(ref('90斤穿多大？',[],[source(),source({id:'other',accountId:'other'})]),null);
  assert.equal(ref('90斤穿多大？',[],[source(),source({id:'other',nativeProductId:'200002'})]),null);
  assert.equal(ref('90斤穿多大？',[],[source(),source({id:'other',skuAttributes:[{name:'尺码',value:'M(80-100斤)'}]})]),null);
  for(const value of ['M(110-90斤)','M(90-110)','M(90斤-110kg)'])assert.equal(ref('90斤穿多大？',[],[source({skuAttributes:[{name:'尺码',value}]})]),null,value);
  assert.equal(ref('90斤穿多大？',[],[source({skuAttributes:[{name:'颜色',value:'M(90-110斤)'}]})]),null);
});

test('real human, invoice and order-change requests cannot be answered by this sizing fallback',()=>{
  for(const q of ['90斤穿多大，我要人工','90斤穿多大，帮我开发票','我买了M码，帮我换L','90斤穿多大，帮我改地址','90斤穿多大，帮我退款'])assert.equal(ref(q),null,q);
});

test('mixed factual questions are not silently replaced by only a size reference',()=>{
  for(const q of ['90斤穿多大、多少钱？','90斤穿多大、什么材质？','我90斤穿什么码，到货多久？','90斤穿多大，这款裤长多少？','90斤穿多大，还有什么颜色？'])assert.equal(ref(q),null,q);
  assert.equal(ref('你好，我90斤穿多大，谢谢').action,'answer');
  assert.equal(ref('我身高170厘米，腰围80厘米，90斤穿多大？').action,'clarify');
});
