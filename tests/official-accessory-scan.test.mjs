import test from'node:test';
import assert from'node:assert/strict';
import {createOfficialAccessoryScan}from'../server/official-accessory-scan.mjs';
const at='2026-11-29T10:00:00.000Z';
const input=()=>({question:'这款发货包含围巾吗',accountId:'shop-a',officialProduct:{accountId:'shop-a',nativeProductId:'10001',status:5,title:'合成外套'},evidence:[{id:'official',source:'wechat-official-online-product',accountId:'shop-a',nativeProductId:'10001',status:5,dataType:1,fetchedAt:at,attrs:[],description:'',detailImages:['https://mmecimage.cn/detail-1.png','https://127.0.0.1/private'],chartImageCandidates:[]}]});
function fixture(value={claims:[{item:'围巾',included:true,quote:'包装清单：含围巾',imageIndex:1}],warnings:[]}){
  const calls=[];const service=createOfficialAccessoryScan({clock:()=>Date.parse(at),getKey:()=> 'synthetic-key',fetchImpl:async(url,options)=>{calls.push(JSON.parse(options.body));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:500,completion_tokens:30}});}});return {...service,calls};
}
test('accessory image checks only receive safe current same-shop pictures and cache the transcription by shop',async()=>{
  const f=fixture(),first=await f.enrich(input());assert.equal(first.at(-1).claims.length,1);assert.equal(f.calls[0].messages[1].content.filter(row=>row.type==='image_url').length,1);
  assert.equal(JSON.stringify(f.calls[0]).includes('127.0.0.1'),false);const cached=await f.enrich(input());assert.equal(cached.at(-1).cached,true);assert.equal(cached.at(-1).usage,null);assert.equal(f.calls.length,1);await f.close();
});
test('a conflicting boolean, visual-only quote and out-of-range image cannot become accessory evidence',async()=>{
  for(const claim of [{item:'围巾',included:true,quote:'不含围巾',imageIndex:1},{item:'围巾',included:true,quote:'模特戴着围巾',imageIndex:1},{item:'围巾',included:true,quote:'包含围巾',imageIndex:2}]){
    const f=fixture({claims:[claim],warnings:[]}),result=await f.enrich(input());assert.equal(result.at(-1).claims.length,0);await f.close();
  }
});
test('foreign, stale or non-product evidence cannot cause a product-image model request',async()=>{
  const f=fixture();for(const change of [{accountId:'other-shop'},{fetchedAt:'2026-11-28T10:00:00Z'},{source:'buyer-image'},{status:11}]){const request=input();request.evidence[0]={...request.evidence[0],...change};assert.deepEqual(await f.enrich(request),request.evidence);}assert.equal(f.calls.length,0);await f.close();
});
test('clear official text is sufficient and does not consume an image-model call',async()=>{
  const f=fixture(),request=input();request.evidence[0].attrs=[{name:'配件',value:'含围巾'}];assert.deepEqual(await f.enrich(request),request.evidence);assert.equal(f.calls.length,0);await f.close();
});
