import test from'node:test';
import assert from'node:assert/strict';
import {createStylingRanker,STYLING_VISION_MODEL}from'../server/styling-ranker.mjs';
const card=(id,extra={})=>({id,accountId:'shop-a',status:5,title:'合成商品'+id,thumb:'https://mmecimage.cn/'+id+'.jpg',...extra});
const input=()=>({anchor:card('100'),candidates:[card('200'),card('300')],intent:{category:'裤子',style:'casual'}});
function fixture(value={productId:'300',reason:'从图片看，简洁的裤型能平衡外套的宽松轮廓，整体搭配更利落休闲。',visual:true}){
  const calls=[];const service=createStylingRanker({getKey:()=> 'synthetic-key',fetchImpl:async(url,options)=>{calls.push(JSON.parse(options.body));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:600,completion_tokens:40}});}});
  return {...service,calls};
}
test('aesthetic selection actually sends the anchor and every eligible candidate image to vision',async()=>{
  const f=fixture(),r=await f.rank(input());assert.equal(r.productId,'300');assert.equal(r.visual,true);assert.equal(f.calls[0].model,STYLING_VISION_MODEL);
  assert.equal(f.calls[0].messages[1].content.filter(item=>item.type==='image_url').length,3);await f.close();
});
test('unlisted IDs, the anchor, missing visual confirmation and unsafe commerce claims cannot authorize a card',async()=>{
  for(const value of [{productId:'999',reason:'搭配不错',visual:true},{productId:'100',reason:'搭配不错',visual:true},{productId:'200',reason:'搭配不错',visual:false},{productId:'200',reason:'有现货保证明天发货',visual:true},{productId:'200',reason:'只要100元',visual:true}]){
    const f=fixture(value);assert.equal(await f.rank(input()),null);await f.close();
  }
});
test('foreign-shop, off-sale and untrusted image candidates never enter the visual choice set',async()=>{
  const f=fixture({productId:'200',reason:'这一款的简洁线条更方便搭配。',visual:true}),request=input();request.candidates.push(card('999',{accountId:'other'}),card('888',{status:11}),card('777',{thumb:'https://127.0.0.1/private'}));
  await f.rank(request);const body=JSON.stringify(f.calls[0]);assert.equal(body.includes('999'),false);assert.equal(body.includes('888'),false);assert.equal(body.includes('private'),false);await f.close();
});
test('repeated equivalent styling reuses visual ranking but never bills cached usage twice',async()=>{
  const f=fixture();await f.rank(input());const r=await f.rank(input());assert.equal(f.calls.length,1);assert.equal(r.cached,true);assert.equal(r.usage,null);await f.close();
});
test('no key, no trusted anchor picture or provider failure does not pretend to have compared photos',async()=>{
  const noKey=createStylingRanker({getKey:()=>''});assert.equal(await noKey.rank(input()),null);await noKey.close();
  const f=fixture();assert.equal(await f.rank({...input(),anchor:card('100',{thumb:''})}),null);assert.equal(f.calls.length,0);await f.close();
  const failed=createStylingRanker({getKey:()=> 'synthetic-key',fetchImpl:async()=>Response.json({error:'down'},{status:503})});assert.equal(await failed.rank(input()),null);await failed.close();
});
