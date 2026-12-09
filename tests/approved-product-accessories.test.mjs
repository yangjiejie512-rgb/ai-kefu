import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,readSettings,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {approvedProductAccessoryReply} from '../server/approved-product-accessories.mjs';
import {extractGeneratedAccessoryClaims} from '../server/product-accessories.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';

const shopA='merchant-accessory-a',shopB='merchant-accessory-b',pid='100010043951',otherPid='100010043952';
const at='2026-11-30T08:00:00.000Z',clock=()=>Date.parse(at),question='这款衣服发货带围巾吗？';
const quote='会随衣附送围巾',entry={id:'owner-scarf-A-P1',accountId:shopA,nativeProductId:pid,item:'围巾',included:true,quote,approvedBy:'owner',approvedAt:'2026-11-29T08:00:00.000Z',enabled:true};
function args({accountId=shopA,nativeProductId=pid}={}){
  return {question,accountId,clock,officialProduct:{accountId,nativeProductId,status:5,title:'04395 同款号合成外套',sku:'04395'},
    productMatch:{status:'unmatched',nativeProductId},approvals:{version:1,entries:[structuredClone(entry)]},
    officialProductEvidence:[{id:'official:'+accountId+':'+nativeProductId,source:'wechat-official-online-product',accountId,nativeProductId,status:5,dataType:1,
      fetchedAt:at,title:'04395 同款号合成外套',body:'04395 当前商品信息，尚无明确配件随货文字。',attrs:[],description:''}]};
}
function fixture(t,scope){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const id of [shopA,shopB])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  const input=args(scope);db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(db),approvedProductAccessories:input.approvals}));
  return {db,input,preview:extra=>makePreview({db,...input,apiKey:'synthetic-approved-accessory-key',fetchImpl:()=>assert.fail('A deterministic owner fact or unknown result needs no model'),...extra})};
}
function confirmed(result){
  assert.equal(result.action,'answer');assert.equal(result.mode,'merchant-product-accessory');assert.match(result.reply,/随衣附送围巾|随货.{0,4}围巾/);
  assert.doesNotMatch(result.reply,/详情页.{0,10}(?:标注|注明|写明)|图片.{0,10}明确|官方接口.{0,10}确认/);
  assert.deepEqual(result.accessoryReference.items,[{item:'围巾',included:true}]);assert.equal(result.sources.length,1);
  assert.equal(result.sources[0].source,'merchant-approved-product-accessory');assert.equal(result.sources[0].accountId,shopA);assert.equal(result.sources[0].nativeProductId,pid);
  assert.equal(result.sources[0].approvedBy,'owner');assert.equal(result.sources[0].body,quote);
}

test('a fresh exact shop/native-product identity uses the owner confirmation without a local archive, OCR proof or model',async t=>{
  confirmed(approvedProductAccessoryReply(args()));const f=fixture(t);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM products').get().n,0);confirmed(await f.preview());
});

test('equal style numbers cannot widen the owner fact to a different native product or another shop',async t=>{
  for(const scope of [{accountId:shopA,nativeProductId:otherPid},{accountId:shopB,nativeProductId:pid},{accountId:shopB,nativeProductId:otherPid}]){
    const input=args(scope);assert.equal(approvedProductAccessoryReply(input),null);
    const f=fixture(t,scope),reply=await f.preview();assert.notEqual(reply.action,'answer');assert.doesNotMatch(reply.reply,/随衣附送围巾/);
    assert.equal(reply.sources?.some(source=>source.source==='merchant-approved-product-accessory')||false,false);
  }
});

test('an out-of-scope approval is excluded from both selected sources and a model context used for unrelated reviewed guidance',async t=>{
  const f=fixture(t,{accountId:shopB,nativeProductId:otherPid});
  f.db.prepare('INSERT INTO knowledge(id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,NULL,?,?,?,?,?,?)').run('related-accessory-guidance','围巾配件咨询流程',
    '咨询本款衣服是否带围巾时，应核查该商品明确配件说明；流程没有确认是否附送。','商品说明','approved',now(),now());
  f.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('related-accessory-guidance',shopB);let calls=0;
  const reply=await f.preview({fetchImpl:async(_url,options)=>{
    calls++;const request=JSON.parse(options.body),context=JSON.parse(request.messages[1].content),raw=JSON.stringify(context);
    assert.equal(raw.includes(entry.id),false);assert.equal(raw.includes(quote),false);assert.equal(raw.includes('merchant-accessory:'+entry.id),false);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'handoff',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'missing',
      reply:'配件内容还需核实。',sourceIds:[]})}}]});
  }});
  assert.equal(calls,1);assert.equal(reply.action,'handoff');assert.equal(JSON.stringify(reply).includes(entry.id),false);
});

test('a confirmed scarf does not establish a belt or a complete packing list',async t=>{
  const f=fixture(t);for(const request of ['这款发货带腰带吗？','这款包含围巾和腰带吗？']){
    assert.equal(approvedProductAccessoryReply({...f.input,question:request}),null);const result=await f.preview({question:request});
    assert.notEqual(result.action,'answer');assert.deepEqual(extractGeneratedAccessoryClaims('腰带',result.reply),[]);
  }
  const result=approvedProductAccessoryReply({...f.input,question:'这款发货包含哪些配件？'});assert.equal(result.action,'answer');assert.equal(result.knowledgeCoverage,'partial');
  assert.match(result.reply,/围巾/);assert.match(result.reply,/其他配件.{0,8}不能确认/);assert.doesNotMatch(result.reply,/只有围巾|仅有围巾|不含其他|全部配件/);
});

test('disabled, non-owner, malformed, future or contradictory saved entries cannot authorize an answer',()=>{
  for(const change of [{enabled:false},{approvedBy:'support'},{approvedAt:'invalid'},{approvedAt:'2026-12-01T00:00:00.000Z'},
    {included:false},{quote:'照片里模特戴着围巾。'},{id:''}]){
    const input=args();Object.assign(input.approvals.entries[0],change);assert.equal(approvedProductAccessoryReply(input),null,JSON.stringify(change));
  }
  const old=args();old.approvals.entries[0].approvedAt='2020-01-01T00:00:00.000Z';confirmed(approvedProductAccessoryReply(old));
});

test('missing, stale, foreign, off-sale or mismatched live product identity cannot activate a saved owner fact',()=>{
  for(const change of [{fetchedAt:'2026-11-30T07:54:59.000Z'},{fetchedAt:'2026-11-30T08:00:06.000Z'},{accountId:shopB},{nativeProductId:otherPid},{status:11},{dataType:2},{id:''}]){
    const input=args();Object.assign(input.officialProductEvidence[0],change);assert.equal(approvedProductAccessoryReply(input),null,JSON.stringify(change));
  }
  assert.equal(approvedProductAccessoryReply({...args(),officialProductEvidence:[]}),null);
  assert.equal(approvedProductAccessoryReply({...args(),productMatch:{nativeProductId:otherPid}}),null);
  for(const status of ['ambiguous','unreadable-link','unverified'])assert.equal(approvedProductAccessoryReply({...args(),productMatch:{status,nativeProductId:pid}}),null,status);
});

test('the current exact owner confirmation takes precedence over an older generic fixed answer without widening its scope',async t=>{
  const oldReply='本店衣服不附送围巾。';
  for(const scope of [undefined,{accountId:shopB,nativeProductId:otherPid}]){
    const f=fixture(t,scope);f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('older-generic-scarf-fixed',JSON.stringify([question]),oldReply,'exact',1,now(),now());
    const result=await f.preview();if(!scope)confirmed(result);
    else {assert.equal(result.mode,'fixed');assert.equal(result.action,'answer');assert.equal(result.reply,oldReply);assert.equal(result.fixedReplyId,'older-generic-scarf-fixed');}
  }
});

test('an old generic training QA cannot override an exact owner fact but explicit approved handoff remains prior',async t=>{
  for(const type of ['qa','handoff']){
    const f=fixture(t);createAccessControl(f.db);
    f.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('approved-accessory-owner','approved-accessory-owner','店主','owner','synthetic-unused-owner-hash',0,now(),now());
    const coach=createTrainingCoach({db:f.db,isMember:()=>true,consult:async()=>({reply:'本测试不调用模型',proposals:[]})});
    const rule=coach.createRule(type==='qa'?{type,title:'旧通用围巾回答',question,answer:'本店衣服不附送围巾。',status:'approved'}
      :{type,title:'店主明确要求围巾核实',content:'围巾咨询必须转人工审核',keywords:['发货带围巾'],status:'approved'},{id:'approved-accessory-owner'});
    const result=await f.preview();if(type==='qa')confirmed(result);
    else {assert.equal(result.action,'handoff');assert.equal(result.mode,'training-rule');assert.equal(result.trainingRuleId,rule.id);assert.equal(result.handoffBlocking,true);}
  }
});

test('contradictory owner confirmations or a current explicit opposite platform quote require review',async t=>{
  for(const kind of ['owner','official']){
    const f=fixture(t);
    if(kind==='owner')f.input.approvals.entries.push({...entry,id:'owner-opposite',included:false,quote:'本款不含围巾。'});
    else f.input.officialProductEvidence[0].description='包装清单：本款不含围巾。';
    const proof=approvedProductAccessoryReply(f.input);assert.equal(proof.conflict,true);assert.equal(proof.action,undefined);
    f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(f.db),approvedProductAccessories:f.input.approvals}));
    const reply=await f.preview();assert.equal(reply.action,'handoff');assert.doesNotMatch(reply.reply,/随衣附送围巾|明确不含围巾/);
  }
});

test('an actual missing item, explicit human, invoice or refund request retains its operational handoff priority',async t=>{
  for(const [request,category] of [['收到的衣服没有围巾，给我补发','after-sales'],['我要人工客服核实围巾','manual'],
    ['这款带围巾吗，帮我开发票','invoice'],['围巾没有收到，帮我退款','after-sales']]){
    const f=fixture(t);assert.equal(approvedProductAccessoryReply({...f.input,question:request}),null);const reply=await f.preview({question:request});
    assert.equal(reply.action,'handoff',request);assert.equal(reply.handoffCategory,category);assert.equal(reply.handoffBlocking,true);assert.doesNotMatch(reply.reply,/已经收到|已补发|退款成功|随衣附送围巾/);
  }
});
