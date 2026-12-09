import test from 'node:test';
import assert from 'node:assert/strict';
import {createAftersaleMediaDownloader,safeAftersaleTicketUrl} from '../server/wechat/aftersale-media-download.mjs';

const ticket='https://channels.weixin.qq.com/synthetic/media?ticket=SYNTHETIC_ONLY_DO_NOT_LOG';
const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(16)]);
const jpeg=Buffer.from('ffd8ffd9','hex');
const gif=Buffer.concat([Buffer.from('GIF89a'),Buffer.alloc(7)]);
const webp=Buffer.alloc(16);webp.write('RIFF');webp.writeUInt32LE(8,4);webp.write('WEBP',8);webp.write('VP8 ',12);
const mp4=Buffer.alloc(24);mp4.writeUInt32BE(24);mp4.write('ftyp',4);mp4.write('isom',8);mp4.write('isom',16);mp4.write('mp42',20);
const mov=Buffer.from(mp4);mov.write('qt  ',8);
const webm=Buffer.from('1a45dfa3874282847765626d','hex');
const fixture=(bytes=png,contentType='application/octet-stream',{headers={},...options}={})=>new Response(bytes,{...options,headers:{'Content-Type':contentType,...headers}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('only explicit HTTPS Tencent domain boundaries are accepted',()=>{
  for(const host of ['weixin.qq.com','api.weixin.qq.com','a.qpic.cn','wechat.com','x.wechat.com','173.wxapp.tc.qq.com','video.qq.com','x.video.qq.com','bucket.cos.ap-guangzhou.myqcloud.com']){
    assert.equal(safeAftersaleTicketUrl('https://'+host+'/media?ticket=synthetic#fragment'),'https://'+host+'/media?ticket=synthetic');
  }
  for(const value of [null,{},'', 'http://qpic.cn/image','ftp://qpic.cn/image','file:///image','javascript:alert(1)','https://evil.example/?next=https://qpic.cn','https://qpic.cn.evil.example/','https://evilqpic.cn/','https://weixin.qq.com@evil.example/','https://user:password@qpic.cn/','https://qpic.cn:444/','https://127.0.0.1/','https://127.1/','https://0x7f000001/','https://[::1]/','https://localhost/','https://x.localhost/','https://169.254.169.254/','https://qpic.cn./','https://qpic.cn\\@evil.example/',' https://qpic.cn/','https://qpic.cn/\n','https:///'+ 'qpic.cn/'])assert.equal(safeAftersaleTicketUrl(value),null,String(value));
  assert.equal(safeAftersaleTicketUrl('https://qpic.cn:443/image'),'https://qpic.cn/image');
});

test('downloads issue credential-free GET and derive MIME solely from recognized bytes',async()=>{
  const calls=[],api=createAftersaleMediaDownloader({fetchImpl:async(url,options)=>{calls.push({url,options});return fixture(png);}});
  const result=await api.download(ticket,'image');assert.equal(result.mimeType,'image/png');assert.deepEqual(result.bytes,png);
  assert.deepEqual(Object.keys(result).sort(),['bytes','mimeType']);assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.redirect,'manual');assert.equal(calls[0].options.credentials,'omit');
  assert.equal(calls[0].options.headers,undefined);assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(result.url,undefined);
});

test('all supported image signatures and MP4, QuickTime and WebM containers are recognized',async()=>{
  for(const [bytes,kind,mimeType] of [[jpeg,'image','image/jpeg'],[png,'image','image/png'],[gif,'image','image/gif'],[webp,'image','image/webp'],[mp4,'video','video/mp4'],[mov,'video','video/quicktime'],[webm,'video','video/webm']]){
    const api=createAftersaleMediaDownloader({fetchImpl:async()=>fixture(bytes)}),result=await api.download(ticket,kind);
    assert.deepEqual(result.bytes,bytes);assert.equal(result.mimeType,mimeType);
  }
});

test('the evidenced image/jpg header alias preserves signature-derived image MIME and bytes',async()=>{
  for(const [bytes,mimeType] of [[jpeg,'image/jpeg'],[png,'image/png']]){
    const api=createAftersaleMediaDownloader({fetchImpl:async()=>fixture(bytes,'Image/JpG; charset=binary',{headers:{'Content-Length':String(bytes.length)}})});
    const result=await api.download(ticket,'image');
    assert.equal(result.mimeType,mimeType);assert.deepEqual(result.bytes,bytes);
  }
});

test('image/jpg never permits HTML, JSON, executables, video bytes or video requests',async()=>{
  for(const [bytes,kind] of [[Buffer.from('<html>expired ticket</html>'),'image'],[Buffer.from('{"errcode":1}'),'image'],[Buffer.from('MZ executable'),'image'],[mp4,'image'],[jpeg,'video']]){
    const api=createAftersaleMediaDownloader({fetchImpl:async()=>fixture(bytes,'image/jpg')});
    await assert.rejects(api.download(ticket,kind),error=>error.status===415);
  }
});

test('safe relative and provider redirects are followed while foreign or private redirects are stopped before fetch',async()=>{
  const calls=[],api=createAftersaleMediaDownloader({fetchImpl:async(url)=>{
    calls.push(url);return calls.length===1?new Response(null,{status:302,headers:{Location:'/redirected'}}):calls.length===2?new Response(null,{status:307,headers:{Location:'https://a.qpic.cn/media'}}):fixture(png);
  }});
  assert.equal((await api.download(ticket,'image')).mimeType,'image/png');assert.equal(calls.length,3);
  for(const location of ['https://evil.example/media','http://a.qpic.cn/media','https://127.0.0.1/file','https://[::1]/file','https://a.qpic.cn.evil.example/media','https://user:password@a.qpic.cn/media']){
    let calls=0,canceled=0;const api=createAftersaleMediaDownloader({fetchImpl:async()=>{calls++;return {status:302,headers:new Headers({Location:location}),body:{cancel:()=>{canceled++;return Promise.resolve();}}};}});
    await assert.rejects(api.download(ticket,'image'),error=>error.status===502&&!error.message.includes(location));assert.equal(calls,1);assert.ok(canceled>=1);
  }
});

test('redirect count is capped at three hops and every hop uses the same deadline signal',async()=>{
  const signals=[],api=createAftersaleMediaDownloader({fetchImpl:async(url,options)=>{signals.push(options.signal);return new Response(null,{status:302,headers:{Location:'/again'}});}});
  await assert.rejects(api.download(ticket,'image'),error=>error.status===502);assert.equal(signals.length,4);assert.ok(signals.every(signal=>signal===signals[0]));
});

test('declared overflow cancels the body before allocating a reader',async()=>{
  let readers=0,canceled=0,signal;
  const api=createAftersaleMediaDownloader({maxImageBytes:23,fetchImpl:async(url,options)=>{signal=options.signal;return {status:200,headers:new Headers({'Content-Length':'24','Content-Type':'image/png'}),body:{getReader:()=>{readers++;throw Error('must not read');},cancel:()=>{canceled++;return Promise.resolve();}}};}});
  await assert.rejects(api.download(ticket,'image'),error=>error.status===413);assert.equal(readers,0);assert.equal(canceled,1);assert.equal(signal.aborted,true);
});

test('streamed overflow cancels its reader without reading the remaining bytes',async()=>{
  let reads=0,canceled=0,released=0;
  const reader={read:async()=>{reads++;return {done:false,value:png.subarray(0,16)};},cancel:()=>{canceled++;return Promise.resolve();},releaseLock:()=>{released++;}};
  const api=createAftersaleMediaDownloader({maxImageBytes:24,fetchImpl:async()=>({status:200,headers:new Headers(),body:{getReader:()=>reader,cancel:()=>Promise.resolve()}})});
  await assert.rejects(api.download(ticket,'image'),error=>error.status===413);assert.equal(reads,2);assert.equal(canceled,1);assert.equal(released,1);
});

test('exact byte limits succeed, truncated declarations and malformed lengths fail safely',async()=>{
  const exact=createAftersaleMediaDownloader({maxImageBytes:png.length,fetchImpl:async()=>fixture(png,'image/png',{headers:{'Content-Length':String(png.length)}})});
  assert.deepEqual((await exact.download(ticket,'image')).bytes,png);
  for(const length of ['25','24,24','-1','not-a-number','9'.repeat(17)]){
    const api=createAftersaleMediaDownloader({fetchImpl:async()=>fixture(png,'image/png',{headers:{'Content-Length':length}})});
    await assert.rejects(api.download(ticket,'image'),error=>error.status===502||error.status===413);
  }
});

test('HTTP success with JSON, HTML, executables, the wrong kind or malformed video magic is never returned as media',async()=>{
  const fakeMp4=Buffer.from(mp4);fakeMp4.write('evil',8);fakeMp4.write('evil',16);fakeMp4.write('evil',20);
  const fakeWebm=Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.from('not-an-ebml-doctype-webm')]);
  for(const [bytes,mime,kind] of [[Buffer.from('{"errcode":1}'),'application/json','image'],[Buffer.from('<html>error</html>'),'text/html','video'],[Buffer.from('MZ executable'),'application/octet-stream','video'],[png,'image/png','video'],[mp4,'application/octet-stream','image'],[fakeMp4,'video/mp4','video'],[fakeWebm,'video/webm','video'],[Buffer.alloc(0),'application/octet-stream','image']]){
    const api=createAftersaleMediaDownloader({fetchImpl:async()=>fixture(bytes,mime)});
    await assert.rejects(api.download(ticket,kind),error=>[415,502].includes(error.status));
  }
});

test('expired authorization statuses and upstream errors expose no URL, signed token or upstream error text',async()=>{
  for(const status of [401,403,404,410]){
    let canceled=0;const api=createAftersaleMediaDownloader({fetchImpl:async()=>({status,headers:new Headers(),body:{cancel:()=>{canceled++;return Promise.resolve();}}})});
    await assert.rejects(api.download(ticket,'video'),error=>error.status===409&&error.code==='AFTERSALE_MEDIA_EXPIRED'&&!error.message.includes('SYNTHETIC_ONLY_DO_NOT_LOG'));
    assert.equal(canceled,1);
  }
  const api=createAftersaleMediaDownloader({fetchImpl:async()=>{throw Error('PRIVATE-UPSTREAM-ERROR '+ticket);}});
  await assert.rejects(api.download(ticket,'image'),error=>error.status===502&&!error.message.includes('PRIVATE')&&!error.message.includes('ticket='));
});

test('whole-chain timeout aborts a stalled fetch and cancels a stalled stream reader',async()=>{
  const signals=[];let calls=0;
  const api=createAftersaleMediaDownloader({timeoutMs:20,fetchImpl:async(url,options)=>{
    calls++;signals.push(options.signal);if(calls===1)return new Response(null,{status:302,headers:{Location:'/stalled'}});
    return new Promise(()=>{});
  }});
  await assert.rejects(api.download(ticket,'image'),error=>error.status===504);assert.equal(calls,2);assert.equal(signals[0],signals[1]);assert.equal(signals[1].aborted,true);
  let canceled=0;
  const stream=createAftersaleMediaDownloader({timeoutMs:20,fetchImpl:async()=>({status:200,headers:new Headers(),body:{getReader:()=>({read:()=>new Promise(()=>{}),cancel:()=>{canceled++;return Promise.resolve();},releaseLock:()=>{}}),cancel:()=>Promise.resolve()}})});
  await assert.rejects(stream.download(ticket,'image'),error=>error.status===504);assert.equal(canceled,1);
});

test('zero-length and endlessly immediate tiny stream chunks cannot evade the deadline or monopolize a slot',async()=>{
  for(const empty of [true,false]){
    let reads=0,canceled=0;
    const reader={read:async()=>{reads++;return {done:false,value:new Uint8Array(empty?0:1)};},cancel:()=>{canceled++;return Promise.resolve();},releaseLock:()=>{}};
    const api=createAftersaleMediaDownloader({timeoutMs:20,fetchImpl:async()=>({status:200,headers:new Headers(),body:{getReader:()=>reader,cancel:()=>Promise.resolve()}})});
    await assert.rejects(api.download(ticket,'image'),error=>error.status===(empty?502:504));
    assert.equal(canceled,1);assert.ok(reads>0&&reads<30*1024*1024);
  }
});

test('the global two-download limit and eight-job queue reject overflow and release slots after completion',async()=>{
  const gates=[];let running=0,peak=0;
  const api=createAftersaleMediaDownloader({timeoutMs:2000,fetchImpl:()=>new Promise(resolve=>{running++;peak=Math.max(peak,running);gates.push(()=>{running--;resolve(fixture(png));});})});
  const tasks=Array.from({length:10},()=>api.download(ticket,'image'));
  await assert.rejects(api.download(ticket,'image'),error=>error.status===503&&error.code==='AFTERSALE_MEDIA_BUSY');await flush();assert.equal(gates.length,2);
  for(let index=0;index<10;index++){while(!gates[index])await flush();gates[index]();await flush();}
  const results=await Promise.all(tasks);assert.equal(results.length,10);assert.equal(peak,2);
  assert.equal((await createAftersaleMediaDownloader({fetchImpl:async()=>fixture(png)}).download(ticket,'image')).mimeType,'image/png');
});

test('a queued timeout removes only its job and does not start a third concurrent transfer',async()=>{
  const gates=[],holder=createAftersaleMediaDownloader({timeoutMs:2000,fetchImpl:()=>new Promise(resolve=>gates.push(()=>resolve(fixture(png))))});
  const first=holder.download(ticket,'image'),second=holder.download(ticket,'image');await flush();assert.equal(gates.length,2);
  let queuedFetches=0;
  const queued=createAftersaleMediaDownloader({timeoutMs:20,fetchImpl:async()=>{queuedFetches++;return fixture(png);}});
  await assert.rejects(queued.download(ticket,'image'),error=>error.status===504);assert.equal(queuedFetches,0);
  gates[0]();gates[1]();await Promise.all([first,second]);
});

test('unsafe URLs, unsupported kinds and invalid factory limits never reach fetch',async()=>{
  let calls=0;const api=createAftersaleMediaDownloader({fetchImpl:async()=>{calls++;return fixture(png);}});
  await assert.rejects(api.download('https://evil.example','image'),error=>error.status===415);
  await assert.rejects(api.download(ticket,'file'),error=>error.status===415);assert.equal(calls,0);
  for(const options of [{timeoutMs:0},{timeoutMs:60001},{maxVideoBytes:0},{maxImageBytes:31*1024*1024},{maxVideoBytes:101*1024*1024},{fetchImpl:null}])assert.throws(()=>createAftersaleMediaDownloader(options),/Invalid/u);
});
