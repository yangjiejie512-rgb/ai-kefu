import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync} from 'node:zlib';
import {openStore,now} from '../server/store.mjs';
import {createBuyerVision} from '../server/buyer-vision.mjs';

function png(){
  const chunk=(type,data)=>{const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);return b;};
  const header=Buffer.alloc(13);header.writeUInt32BE(12);header.writeUInt32BE(12,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.alloc(12*37))),chunk('IEND',Buffer.alloc(0))]);
}
function fixture(t){
  const db=openStore(':memory:'),stamp=now();
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('title-shop','wechat','标题店','','',stamp,stamp);
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('demo-conversation','title-shop');
  const mediaUrl='https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic-title';
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('title-picture','demo-conversation','buyer','[图片]',JSON.stringify({remote:true,msgType:'image',mediaUrl}),stamp);
  const state={result:{summary:'商品页面截图',text:'49763 休闲外套',buyerRequest:'',productRefs:[],warnings:[]}},bytes=png();let calls=0;
  const vision=createBuyerVision({db,buyerMedia:{read:async()=>({kind:'image',mimeType:'image/png',data:bytes.toString('base64')})},getKey:()=> 'synthetic-key',fetchImpl:async(endpoint,options)=>{
    calls++;const prompt=JSON.parse(options.body).messages[0].content;assert.match(prompt,/productTitle只能逐字摘录/);assert.match(prompt,/不得凭衣服外观/);assert.match(prompt,/标题有截断/);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(state.result)}}]});
  }});
  t.after(async()=>{await vision.close();db.close();});
  return {vision,state,get calls(){return calls;}};
}

test('old image descriptions remain valid when productTitle is absent',async t=>{
  const f=fixture(t),result=await f.vision.describe('demo-conversation','title-picture');assert.equal(Object.hasOwn(result,'productTitle'),false);assert.equal(result.cached,false);
  assert.equal(Object.hasOwn(f.vision.read('demo-conversation','title-picture'),'productTitle'),false);assert.equal(f.calls,1);
});

test('an optional readable title is cleaned and retained by the source-bound cache',async t=>{
  const f=fixture(t);f.state.result.productTitle='  49763 休闲\u0000外套  ';
  const result=await f.vision.describe('demo-conversation','title-picture');assert.equal(result.productTitle,'49763 休闲外套');assert.equal(f.vision.read('demo-conversation','title-picture').productTitle,result.productTitle);
  assert.equal((await f.vision.describe('demo-conversation','title-picture')).cached,true);assert.equal(f.calls,1);
});

test('invalid or oversized optional titles are rejected without caching an inferred identity',async t=>{
  const f=fixture(t);
  for(const productTitle of [null,17,{},'字'.repeat(301)]){f.state.result.productTitle=productTitle;await assert.rejects(f.vision.describe('demo-conversation','title-picture'),error=>error.status===502);assert.equal(f.vision.read('demo-conversation','title-picture'),undefined);}
  f.state.result.productTitle='';assert.equal((await f.vision.describe('demo-conversation','title-picture')).productTitle,'');
});
