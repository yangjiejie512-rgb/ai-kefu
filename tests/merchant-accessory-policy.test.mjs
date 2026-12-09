import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,readSettings,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {isApprovedMerchantAccessoryPolicy,merchantAccessoryPolicyReply} from '../server/merchant-accessory-policy.mjs';

const aid='accessory-policy-shop-a',otherAid='accessory-policy-shop-b',pid='100010432551',otherPid='100010432552';
const at='2026-11-30T08:00:00.000Z',approvedAt='2026-11-29T08:00:00.000Z',clock=()=>Date.parse(at);
const approvedPolicy={version:1,enabled:true,approvedBy:'owner',approvedAt,accountIds:[aid],attachedIncluded:true,separateIncluded:false,excludedItems:['项链']};
const question='这款衣服发货带围巾吗？';
function fixture({item='围巾',relation='attached-to-garment',observations,policy=structuredClone(approvedPolicy)}={}){
  const official={id:'policy-official-'+aid+':'+pid,source:'wechat-official-online-product',accountId:aid,nativeProductId:pid,status:5,dataType:1,fetchedAt:at,
    title:'04325 合成外套',body:'当前本店商品身份已核实。',attrs:[],description:''};
  const image={id:'policy-image-'+aid+':'+pid,source:'official-product-accessory-image',accountId:aid,nativeProductId:pid,status:5,dataType:1,fetchedAt:at,
    title:'本店商品详情图片',claims:[],body:'观察官方商品图片中的配件关系，不是包装清单原文。',
    observations:observations??[{item,relation,imageIndex:1,description:relation==='separate-from-garment'?'围巾单独摆放在外套旁边。':'围巾用扣环固定在衣服领口上。',confidence:'high'}],
    observationPolicy:{version:1,accountId:aid,approvedBy:'owner',approvedAt},scan:{scannedCount:8,total:17,truncated:true}};
  return {question,accountId:aid,officialProduct:{accountId:aid,nativeProductId:pid,status:5,title:'04325 合成外套',sku:'04325'},
    officialProductEvidence:[official,image],policy,clock};
}
function stored(t,input=fixture()){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const id of [aid,otherAid])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(db),merchantAccessoryPolicy:input.policy}));
  return {db,preview:extra=>makePreview({db,...input,apiKey:'synthetic-accessory-policy-key',fetchImpl:()=>assert.fail('The approved policy should be resolved without a model'),...extra})};
}
function proved(result,included,item='围巾'){
  assert.equal(result.mode,'merchant-accessory-policy');assert.equal(result.action,'answer');
  assert.equal(result.accessoryPolicy.verified,true);assert.equal(result.accessoryPolicy.conditional,false);
  assert.equal(result.accessoryPolicy.accountId,aid);assert.equal(result.accessoryPolicy.nativeProductId,pid);
  assert.ok(result.accessoryPolicy.items.some(row=>row.item===item&&row.included===included));
  assert.ok(result.accessoryReference.items.some(row=>row.item===item&&row.included===included));
  assert.doesNotMatch(result.reply,/包装清单.{0,8}写明|官方文字.{0,8}注明|已经看完全部|全部图片.*检查完/);
}
function unknown(result,item='围巾'){
  assert.equal(result.action,'clarify');assert.equal(result.accessoryPolicy.verified,false);assert.equal(result.accessoryPolicy.conditional,true);
  assert.equal(result.accessoryPolicy.items.some(row=>row.item===item),false,'An unverified relationship must not become included:false');
}

test('only an explicitly approved enabled owner policy applies to a listed shop',()=>{
  assert.equal(isApprovedMerchantAccessoryPolicy({policy:approvedPolicy,accountId:aid,clock}),true);
  for(const change of [{version:2},{enabled:false},{approvedBy:'support'},{approvedAt:'bad-date'},{approvedAt:'2026-12-01T00:00:00.000Z'},
    {accountIds:[otherAid]},{attachedIncluded:false},{separateIncluded:true}]){
    const policy={...approvedPolicy,...change};assert.equal(isApprovedMerchantAccessoryPolicy({policy,accountId:aid,clock}),false,JSON.stringify(change));
    assert.equal(merchantAccessoryPolicyReply({...fixture(),policy}),null);
  }
  assert.equal(isApprovedMerchantAccessoryPolicy({policy:approvedPolicy,accountId:otherAid,clock}),false);
});

test('a clearly attached accessory is included under the scoped owner policy even when the scan is partial',async t=>{
  const input=fixture();proved(merchantAccessoryPolicyReply(input),true);proved(await stored(t,input).preview(),true);
});

test('a clearly separate accessory is excluded by the owner rule rather than by missing package wording',async t=>{
  const input=fixture({relation:'separate-from-garment'}),reply=merchantAccessoryPolicyReply(input);proved(reply,false);
  assert.equal(reply.accessoryPolicy.items[0].relation,'separate-from-garment');proved(await stored(t,input).preview(),false);
});

test('the explicitly excluded necklace needs a fresh product identity but no visual necklace observation',async t=>{
  const input=fixture({observations:[]});input.question='这款发货带项链吗？';input.officialProductEvidence.splice(1);
  proved(merchantAccessoryPolicyReply(input),false,'项链');proved(await stored(t,input).preview(),false,'项链');
});

test('an unseen accessory, unknown or low-confidence relationship remains a conditional clarification',async t=>{
  for(const observations of [[],[{item:'腰带',relation:'attached-to-garment',imageIndex:1,description:'腰带清晰',confidence:'high'}],
    [{item:'围巾',relation:'unknown',imageIndex:1,description:'连接点看不清',confidence:'high'}],
    [{item:'围巾',relation:'attached-to-garment',imageIndex:1,description:'关系不确定',confidence:'low'}],
    [{item:'围巾',relation:'attached-to-garment',imageIndex:1,description:'缺少置信度'}],
    [{item:'围巾',relation:'attached-to-garment',imageIndex:1,description:'模特戴着围巾。',confidence:'high'}],
    [{item:'围巾',relation:'separate-from-garment',imageIndex:1,description:'没有看到围巾挂在衣服上。',confidence:'high'}],
    [{item:'围巾',relation:'attached-to-garment',imageIndex:9,description:'围巾固定在领口上。',confidence:'high'}]]){
    const input=fixture({observations});unknown(merchantAccessoryPolicyReply(input));unknown(await stored(t,input).preview());
  }
});

test('contradictory attached and separate observations cannot be resolved by choosing the first image',()=>{
  const input=fixture();input.officialProductEvidence[1].observations.push({item:'围巾',relation:'separate-from-garment',imageIndex:2,description:'围巾单独摆放在外套一旁。',confidence:'high'});
  assert.equal(merchantAccessoryPolicyReply(input).conflict,true);
  input.officialProductEvidence[1].observations.reverse();assert.equal(merchantAccessoryPolicyReply(input).conflict,true);
});

test('visual observations require the current owner approval stamp and exact fresh shop-product identity',()=>{
  for(const change of [{accountId:otherAid},{nativeProductId:otherPid},{source:'buyer-image'},{status:11},{dataType:2},{fetchedAt:'2026-11-30T07:54:59.000Z'},
    {observationPolicy:undefined},{observationPolicy:{version:1,accountId:otherAid,approvedBy:'owner',approvedAt}},
    {observationPolicy:{version:1,accountId:aid,approvedBy:'support',approvedAt}},
    {observationPolicy:{version:1,accountId:aid,approvedBy:'owner',approvedAt:'2026-11-28T08:00:00.000Z'}}]){
    const input=fixture();Object.assign(input.officialProductEvidence[1],change);unknown(merchantAccessoryPolicyReply(input));
  }
});

test('a cached policy never replaces fresh current product identity or crosses shop and link IDs',()=>{
  for(const change of [{accountId:otherAid},{nativeProductId:otherPid},{status:11},{dataType:2},{fetchedAt:'2026-11-30T07:54:59.000Z'},{id:''}]){
    const input=fixture();Object.assign(input.officialProductEvidence[0],change);assert.equal(merchantAccessoryPolicyReply(input),null,JSON.stringify(change));
  }
  assert.equal(merchantAccessoryPolicyReply({...fixture(),officialProductEvidence:[]}),null);
  assert.equal(merchantAccessoryPolicyReply({...fixture(),accountId:otherAid}),null);
  assert.equal(merchantAccessoryPolicyReply({...fixture(),officialProduct:{...fixture().officialProduct,nativeProductId:otherPid}}),null);
});

test('a partial view supports known visible relations but does not become a complete packing list',()=>{
  const input=fixture();input.question='这款发货包含哪些配件？';const result=merchantAccessoryPolicyReply(input);proved(result,true);
  assert.match(result.reply,/未确认|不能确认|完整|全部|其他|其余/);assert.doesNotMatch(result.reply,/只有围巾|仅有围巾|不含其他配件|所有配件都/);
  assert.equal(result.accessoryPolicy.items.some(row=>row.item==='腰带'),false);
});

test('a definite current platform quote contradicting the policy decision requires review instead of either conclusion',async t=>{
  for(const [relation,description] of [['attached-to-garment','包装清单：本款不含围巾。'],['separate-from-garment','包装清单：含围巾。']]){
    const input=fixture({relation});input.officialProductEvidence[0].description=description;
    const result=merchantAccessoryPolicyReply(input);assert.equal(result.conflict,true);assert.equal(result.reply,undefined);
    const preview=await stored(t,input).preview();assert.equal(preview.action,'handoff');assert.equal(preview.accessoryPolicy?.verified===true,false);
  }
});

test('current explicit missing-item, manual, invoice and monetary operation requests keep their handoff priority',async t=>{
  for(const [request,category] of [['收到的衣服没有围巾，给我补发','after-sales'],['我要人工核实围巾','manual'],
    ['衣服带围巾吗，帮我开发票','invoice'],['围巾没收到，给我退款','after-sales']]){
    const input=fixture();input.question=request;assert.equal(merchantAccessoryPolicyReply(input),null,request);
    const result=await stored(t,input).preview();assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,category);assert.equal(result.handoffBlocking,true);
  }
});
