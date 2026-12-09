import test from'node:test';
import assert from'node:assert/strict';
import {createScreenshotProductCompare}from'../server/screenshot-product-compare.mjs';
const args={accountId:'shop-a',conversationId:'buyer-a',descriptions:[{messageId:'image-a',summary:'灰色有口袋的长裤'}],candidates:[{id:'1000123456789',accountId:'shop-a',title:'休闲长裤',thumb:'https://mmbiz.qpic.cn/safe/pants.jpg',status:5}]};
const photo={kind:'image',mimeType:'image/png',data:Buffer.from('synthetic-test-pixels').toString('base64')};
function fixture(t,{selection={productId:'1000123456789',visual:true},configured=true,readImage=async()=>photo}={}){
  const calls=[];const service=createScreenshotProductCompare({getKey:()=>configured?'synthetic-test-key':'',readImage,fetchImpl:async(url,options)=>{
    calls.push({url,body:JSON.parse(options.body)});return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(selection)}}],usage:{prompt_tokens:100,completion_tokens:10}});
  }});t.after(()=>service.close());return{service,calls};
}
test('screenshot comparison observes actual buyer pixels and same-shop official photos, with cached bounded output',async t=>{
  const f=fixture(t),a=await f.service.compare(args),b=await f.service.compare(args);
  assert.equal(a.productId,args.candidates[0].id);assert.equal(b.cached,true);assert.equal(b.usage,null);assert.equal(f.calls.length,1);
  const request=f.calls[0].body;assert.equal(request.model,'qwen3-vl-plus');
  assert.match(request.messages[0].content,/不能仅凭|仅仅同为/);assert.match(request.messages[0].content,/确认/);
  const photos=request.messages[1].content.filter(item=>item.type==='image_url');assert.equal(photos.length,2);assert.match(photos[0].image_url.url,/^data:image\/png;base64,/);
});
test('missing key or scoped media never pretends to compare a screenshot',async t=>{
  const noKey=fixture(t,{configured:false});assert.equal(await noKey.service.compare(args),null);assert.equal(noKey.calls.length,0);
  const unavailable=fixture(t,{readImage:async()=>{throw Error('scope changed');}});assert.equal(await unavailable.service.compare(args),null);assert.equal(unavailable.calls.length,0);
});
for(const [name,selection]of[['outside ID',{productId:'9999',visual:true}],['no visual comparison',{productId:'1000123456789',visual:false}],['ambiguous',{productId:null,visual:true}]])test('screenshot comparison rejects '+name,async t=>{
  const f=fixture(t,{selection});assert.equal(await f.service.compare(args),null);
});
test('foreign, unsafe and off-sale candidate images are excluded before the model call',async t=>{
  const f=fixture(t);assert.equal(await f.service.compare({...args,candidates:[{...args.candidates[0],accountId:'other'},{...args.candidates[0],thumb:'http://127.0.0.1/private'},{...args.candidates[0],status:6}]}),null);assert.equal(f.calls.length,0);
});

test('comparison work is bounded and shutdown cancels active image requests',async()=>{
  let started=0,aborted=0;
  const service=createScreenshotProductCompare({getKey:()=> 'synthetic-test-key',readImage:async()=>photo,
    fetchImpl:async(_url,{signal})=>new Promise((resolve,reject)=>{started++;signal.addEventListener('abort',()=>{aborted++;reject(Error('aborted'));},{once:true});})});
  const first=service.compare(args),second=service.compare({...args,descriptions:[{messageId:'image-b'}]});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(started,2);
  assert.equal(await service.compare({...args,descriptions:[{messageId:'image-c'}]}),null);assert.equal(started,2);
  await service.close();assert.deepEqual(await Promise.all([first,second]),[null,null]);assert.equal(aborted,2);
  assert.equal(await service.compare(args),null);assert.equal(started,2);
});
