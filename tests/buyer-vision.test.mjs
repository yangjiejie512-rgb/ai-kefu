import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync} from 'node:zlib';
import {openStore,now} from '../server/store.mjs';
import {createBuyerVision,BUYER_VISION_MODEL,BUYER_VISION_MAX_BYTES} from '../server/buyer-vision.mjs';
import {createBuyerMediaStore} from '../server/wechat/buyer-media.mjs';

const url='https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic-buyer-image';
function chunk(type,data){const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);return b;}
function image({width=12,height=12,padding=0}={}){
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.alloc(12*(12*3+1)))),...(padding?[chunk('teSt',Buffer.alloc(padding))]:[]),chunk('IEND',Buffer.alloc(0))]);
}
const png=image();
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAMAAwDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDyeiiivZOM/9k=','base64');
const webp=Buffer.from('UklGRjQAAABXRUJQVlA4ICgAAACwAQCdASoMAAwAAUAmJZgCdLoABGaAAP76Rcv7gzPq7HDzZ7jrYAAA','base64');
const analysis=(overrides={})=>({summary:'商品页面截图，显示一件黑色棉服。',text:'款号：49763\n体重140斤',buyerRequest:'',productRefs:['款号：49763'],warnings:[],...overrides});
const completion=(value=analysis(),choice={})=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)},...choice}]});
function fixture(t,options={}){
  const db=openStore(':memory:');
  for(const aid of ['vision-shop','vision-other'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('demo-conversation','vision-shop');
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('other-conversation','另一买家',null,'seat-presale','ai',0,now());
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('other-conversation','vision-other');
  function add(mid='picture',overrides={}){db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(mid,'demo-conversation','buyer','[买家发送了图片]',JSON.stringify({remote:true,msgType:'image',mediaUrl:url,...overrides}),now());return mid;}
  add();let key='synthetic-vision-api-key',reads=0,calls=0;
  const buyerMedia=options.buyerMedia||{read:async()=>{reads++;return {kind:'image',mimeType:'image/png',data:png.toString('base64'),bytes:png.length};}};
  const vision=createBuyerVision({db,buyerMedia,getKey:()=>key,fetchImpl:async(...args)=>{calls++;return options.fetchImpl?options.fetchImpl(...args):completion();}});
  t.after(async()=>{await vision.close();await options.buyerMedia?.close?.();db.close();});
  const patch=(value,mid='picture')=>db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({remote:true,msgType:'image',mediaUrl:url,...value}),mid);
  return {db,vision,add,patch,get reads(){return reads;},get calls(){return calls;},setKey:value=>{key=value;}};
}

test('buyer images use fixed Qwen data URI vision, strict untrusted evidence and source-bound persistent cache',async t=>{
  const f=fixture(t,{fetchImpl:async(endpoint,options)=>{
    assert.equal(endpoint,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    assert.equal(options.headers.Authorization,'Bearer synthetic-vision-api-key');assert.ok(options.signal);
    const body=JSON.parse(options.body);assert.equal(body.model,BUYER_VISION_MODEL);assert.equal(body.enable_thinking,false);assert.deepEqual(body.response_format,{type:'json_object'});
    assert.match(body.messages[0].content,/不可信/);assert.match(body.messages[0].content,/按钮/);assert.match(body.messages[0].content,/不得数值化长ID/);
    const data=body.messages[1].content[0].image_url.url;assert.equal(data,'data:image/png;base64,'+png.toString('base64'));assert.equal(JSON.stringify(body).includes(url),false);
    return completion(analysis({buyerRequest:'我140斤穿多大？',productRefs:['款号：49763','商品ID：3844134842031800432','140斤','订单号：3844134842031800432','款号：49763','130','货号: A-17','货号：https://attacker.example']}));
  }});
  assert.equal(f.vision.read('demo-conversation','picture'),undefined);
  const result=await f.vision.describe('demo-conversation','picture');assert.equal(result.cached,false);assert.equal(result.source,'buyer-image');assert.equal(result.buyerRequest,'我140斤穿多大？');
  assert.deepEqual(result.productRefs,['款号：49763','商品ID：3844134842031800432','货号: A-17']);assert.equal(result.messageId,'picture');
  f.setKey('');assert.equal((await f.vision.describe('demo-conversation','picture')).cached,true);assert.equal(f.vision.read('demo-conversation','picture').summary,result.summary);assert.equal(f.reads,1);assert.equal(f.calls,1);
  const stored=f.db.prepare('SELECT * FROM buyer_image_descriptions').get();assert.equal(stored.account_id,'vision-shop');assert.equal(stored.source_hash.length,64);assert.doesNotMatch(JSON.stringify(stored),/synthetic-vision-api-key|data:image|encrypted_param/);
});

test('cached image descriptions revalidate conversation, buyer role, platform and exact current source',async t=>{
  const f=fixture(t);await f.vision.describe('demo-conversation','picture');
  await assert.rejects(f.vision.describe('other-conversation','picture'),e=>e.status===404);assert.throws(()=>f.vision.read('other-conversation','picture'),e=>e.status===404);
  f.patch({mediaUrl:'https://127.0.0.1/secret'});await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===404);
  f.patch({mediaUrl:url+'&replacement=1'});assert.equal(f.vision.read('demo-conversation','picture'),undefined);await f.vision.describe('demo-conversation','picture');assert.equal(f.calls,2);
  f.db.prepare('UPDATE messages SET role=? WHERE id=?').run('human','picture');await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===404);
  f.db.prepare('UPDATE messages SET role=? WHERE id=?').run('buyer','picture');f.db.prepare('UPDATE conversation_accounts SET account_id=? WHERE conversation_id=?').run('vision-other','demo-conversation');assert.equal(f.vision.read('demo-conversation','picture'),undefined);
  await f.vision.describe('demo-conversation','picture');assert.equal(f.calls,3);
  f.db.prepare('UPDATE channel_accounts SET platform=? WHERE id=?').run('douyin','vision-other');assert.throws(()=>f.vision.read('demo-conversation','picture'),e=>e.status===404);
});

test('real buyer-media integration fetches only official media then forwards bytes without signed URL or credentials',async t=>{
  const f=fixture(t);let downloads=0,models=0;
  const media=createBuyerMediaStore({db:f.db,fetchImpl:async(endpoint,options)=>{downloads++;assert.equal(endpoint,url);assert.equal(options.redirect,'error');assert.equal(options.headers,undefined);return new Response(png,{headers:{'Content-Type':'image/png'}});}});
  const vision=createBuyerVision({db:f.db,buyerMedia:media,getKey:()=> 'synthetic-qwen-key',fetchImpl:async(endpoint,options)=>{models++;assert.equal(JSON.stringify(JSON.parse(options.body)).includes('encrypted_param'),false);return completion();}});
  t.after(async()=>{await vision.close();await media.close();});
  assert.equal((await vision.describe('demo-conversation','picture')).model,BUYER_VISION_MODEL);assert.equal(downloads,1);assert.equal(models,1);
});

test('missing key, non-image messages, unsupported formats, malformed containers and oversized images never call the model',async t=>{
  let value={kind:'image',mimeType:'image/png',data:png.toString('base64')};
  const f=fixture(t,{buyerMedia:{read:async()=>value},fetchImpl:()=>assert.fail('must not send invalid image')});
  f.setKey('');await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===409);f.setKey('synthetic-vision-api-key');
  f.patch({msgType:'video'});await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===404);f.patch({});
  for(const mimeType of ['image/gif','image/svg+xml','text/html']){value={kind:'image',mimeType,data:png.toString('base64')};await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===422);}
  for(const bytes of [Buffer.from('<html>bad</html>'),png.subarray(0,-12),image({width:10}),image({width:100000}),image({width:8000,height:8000})]){value={kind:'image',mimeType:'image/png',data:bytes.toString('base64')};await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===422);}
  value={kind:'image',mimeType:'image/png',data:Buffer.alloc(BUYER_VISION_MAX_BYTES+1).toString('base64')};await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===413);
  assert.equal(f.db.prepare('SELECT count(*) n FROM buyer_image_descriptions').get().n,0);
});

test('the full 10MB image limit is independent of legacy 5MB chart uploads and is passed without lossy rewriting',async t=>{
  const large=image({padding:BUYER_VISION_MAX_BYTES-png.length-12});assert.equal(large.length,BUYER_VISION_MAX_BYTES);
  const f=fixture(t,{buyerMedia:{read:async()=>({kind:'image',mimeType:'image/png',data:large.toString('base64')})},fetchImpl:async(endpoint,options)=>{const uri=JSON.parse(options.body).messages[1].content[0].image_url.url;assert.equal(Buffer.from(uri.split(',')[1],'base64').length,BUYER_VISION_MAX_BYTES);return completion();}});
  assert.equal((await f.vision.describe('demo-conversation','picture')).cached,false);
});

test('JPEG and WebP photos preserve their actual MIME and bytes in the model request',async t=>{
  for(const [bytes,mimeType] of [[jpeg,'image/jpeg'],[webp,'image/webp']]){
    const f=fixture(t,{buyerMedia:{read:async()=>({kind:'image',mimeType,data:bytes.toString('base64')})},fetchImpl:async(endpoint,options)=>{assert.equal(JSON.parse(options.body).messages[1].content[0].image_url.url,'data:'+mimeType+';base64,'+bytes.toString('base64'));return completion();}});
    assert.equal((await f.vision.describe('demo-conversation','picture')).model,BUYER_VISION_MODEL);
  }
});

test('recognition failures are sanitized, never cached, and later calls may retry successfully',async t=>{
  let mode='failure';const f=fixture(t,{fetchImpl:async()=>{
    if(mode==='failure')return Response.json({error:'synthetic-vision-api-key private upstream diagnostic'},{status:403});
    if(mode==='throw')throw Error('synthetic-vision-api-key private socket diagnostic');
    if(mode==='truncated')return completion(analysis(),{finish_reason:'length'});
    if(mode==='invalid')return completion({...analysis(),buyerRequest:123});
    if(mode==='huge')return completion(analysis({text:'字'.repeat(5001)}));
    if(mode==='not-json')return new Response('{broken');
    return completion();
  }});
  for(const next of ['failure','throw','truncated','invalid','huge','not-json']){mode=next;await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===502&&!/synthetic|diagnostic/.test(e.message));assert.equal(f.db.prepare('SELECT count(*) n FROM buyer_image_descriptions').get().n,0);}
  mode='ok';assert.equal((await f.vision.describe('demo-conversation','picture')).cached,false);assert.equal(f.calls,7);
});

test('source changes during media or model awaits discard recognition and never populate a replacement cache',async t=>{
  for(const phase of ['media','model']){
    let release,began;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>began=resolve);
    const f=fixture(t,{buyerMedia:{read:async()=>{if(phase==='media'){began();await gate;}return {kind:'image',mimeType:'image/png',data:png.toString('base64')};}},fetchImpl:async()=>{if(phase==='model'){began();await gate;}return completion();}});
    const work=f.vision.describe('demo-conversation','picture');await started;f.patch({mediaUrl:url+'&changed=1'});release();await assert.rejects(work,e=>e.status===409);assert.equal(f.db.prepare('SELECT count(*) n FROM buyer_image_descriptions').get().n,0);
  }
});

test('deduplication, two concurrent calls and a bounded wait queue prevent repeated charges and unbounded work',async t=>{
  let release,active=0,peak=0;const gate=new Promise(resolve=>release=resolve);
  const f=fixture(t,{fetchImpl:async()=>{active++;peak=Math.max(peak,active);await gate;active--;return completion();}});
  const first=f.vision.describe('demo-conversation','picture');assert.equal(f.vision.describe('demo-conversation','picture'),first);
  const work=[first];for(let index=1;index<34;index++)work.push(f.vision.describe('demo-conversation',f.add('picture-'+index)));
  const results=Promise.all(work);await assert.rejects(f.vision.describe('demo-conversation',f.add('over-limit')),e=>e.status===429);release();assert.equal((await results).length,34);assert.equal(peak,2);assert.equal(f.calls,34);
});

test('close cancels active and queued recognition without writes and rejects new work',async t=>{
  const signals=[];const f=fixture(t,{fetchImpl:async(endpoint,options)=>{signals.push(options.signal);return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));}});
  const work=Array.from({length:4},(_,index)=>f.vision.describe('demo-conversation',index?f.add('closing-'+index):'picture'));
  const settled=Promise.allSettled(work);await new Promise(resolve=>setImmediate(resolve));await f.vision.close();const results=await settled;
  assert.equal(signals.length,2);assert.ok(signals.every(signal=>signal.aborted));assert.ok(results.every(result=>result.status==='rejected'&&result.reason.status===503));assert.equal(f.db.prepare('SELECT count(*) n FROM buyer_image_descriptions').get().n,0);await assert.rejects(f.vision.describe('demo-conversation','picture'),e=>e.status===503);
});

test('close also aborts a stalled response body after upstream headers have arrived',async t=>{
  let began;const started=new Promise(resolve=>began=resolve);
  const f=fixture(t,{fetchImpl:async(endpoint,options)=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{'));options.signal.addEventListener('abort',()=>controller.error(new Error('stream aborted')),{once:true});began();}}))});
  const pending=f.vision.describe('demo-conversation','picture'),settled=Promise.allSettled([pending]);await started;await f.vision.close();const [result]=await settled;
  assert.equal(result.status,'rejected');assert.equal(result.reason.status,503);assert.equal(f.db.prepare('SELECT count(*) n FROM buyer_image_descriptions').get().n,0);
});
