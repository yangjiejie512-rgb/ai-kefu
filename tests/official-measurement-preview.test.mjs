import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';

function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const accountId='shop',nativeProductId='10001669089353',fetchedAt=new Date().toISOString();
  const product={accountId,nativeProductId,status:5,dataType:1,fetchedAt,title:'04391短外套'};
  const source={...product,id:'official-chart',source:'official-size-chart-image',body:'本店官方图片尺码表：M衣长60cm；L61cm；XL62cm；2XL63cm。',sizeChart:{available:true,tables:[{columns:[{name:'衣长',unit:'cm'}],rows:['M','L','XL','2XL'].map((label,index)=>({label,values:{衣长:String(60+index)}}))}]}};
  return {db,accountId,question:'衣长多少',officialProduct:product,officialProductEvidence:[source],productMatch:{status:'unmatched',nativeProductId,availability:{accountId,nativeProductId,status:5,onSale:true,verified:true}},buyerLinkEvidence:[{source:'official-product-card',platform:'wechat',productId:nativeProductId}],history:[{role:'buyer',body:'[商品卡片] '+nativeProductId,meta:{msgType:'product_share',productCard:{id:nativeProductId}}}]};
}

test('a current official table answers the real length query without a model or another product-link question',async t=>{
  const f=fixture(t);let calls=0;
  const result=await makePreview({...f,apiKey:'synthetic',fetchImpl:async()=>{calls++;throw Error('Unexpected model call');}});
  assert.equal(result.action,'answer');assert.equal(result.mode,'official-product-measurement');assert.equal(calls,0);
  for(const value of ['M码衣长60cm','L码衣长61cm','XL码衣长62cm','2XL码衣长63cm'])assert.ok(result.reply.includes(value));
  assert.doesNotMatch(result.reply,/哪款|链接|人工/);assert.deepEqual(result.sources.map(s=>s.id),['official-chart']);
  assert.match((await makePreview({...f,question:'L衣长多少',apiKey:''})).reply,/L码衣长61cm/);
});

test('a saved fixed answer keeps priority over the official lookup',async t=>{
  const f=fixture(t),reply='您想看哪个码呢？我按这款已经核对的尺码表帮您看。';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('length-rule',JSON.stringify(['衣长多少']),reply,'exact',1,now(),now());
  const result=await makePreview({...f,apiKey:'synthetic',fetchImpl:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',fixedReplyId:'length-rule',reply:'',sourceIds:[]})}}]})});
  assert.equal(result.reply,reply);assert.equal(result.fixedReplyId,'length-rule');assert.equal(result.mode,'fixed-ai');
});

test('the length lookup cannot bypass an explicit human request or order modification',async t=>{
  const f=fixture(t);
  for(const question of ['衣长多少，转人工','衣长多少，我已经下单了，把M改成L']){
    const result=await makePreview({...f,question,apiKey:'synthetic',fetchImpl:async()=>{throw Error('Must not call model');}});
    assert.equal(result.action,'handoff');assert.notEqual(result.mode,'official-product-measurement');
  }
});
