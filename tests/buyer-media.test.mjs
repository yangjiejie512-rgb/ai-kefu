import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createBuyerMediaStore,safeBuyerMediaUrl} from '../server/wechat/buyer-media.mjs';
import {wechatMessageError} from '../server/wechat/message-errors.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=','base64');
const url='https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=test&openid=test&msg_type=2';
function fixture(t,fetchImpl,options={}){
  const db=openStore(':memory:');
  for(const aid of ['wechat-a','wechat-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('demo-conversation','wechat-a');
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('other-conversation','另一买家',null,'seat-presale','human',0,now());
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('other-conversation','wechat-b');
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('inbound-picture','demo-conversation','buyer','[买家发送了图片]',JSON.stringify({remote:true,msgType:'image',mediaUrl:url}),now());
  const media=createBuyerMediaStore({db,fetchImpl,...options});
  t.after(async()=>{await media.close();db.close();});return {db,media};
}

test('buyer media only downloads a matching conversation message through the exact WeChat media endpoint',async t=>{
  let calls=0;const {media}=fixture(t,async(value,options)=>{calls++;assert.equal(value,url);assert.equal(options.redirect,'error');assert.equal(options.headers,undefined);return new Response(png,{headers:{'Content-Type':'image/png'}});});
  const result=await media.read('demo-conversation','inbound-picture');assert.equal(result.kind,'image');assert.equal(result.mimeType,'image/png');assert.equal(result.data,png.toString('base64'));assert.equal(result.bytes,png.length);
  assert.equal((await media.read('demo-conversation','inbound-picture')).data,result.data);assert.equal(calls,1);
  await assert.rejects(media.read('other-conversation','inbound-picture'),e=>e.status===404);assert.equal(calls,1);
  await assert.rejects(media.read('demo-conversation','forged'),e=>e.status===404);assert.equal(calls,1);
});

test('media URL validation rejects credentials, alternate hosts, paths and protocols',()=>{
  assert.equal(safeBuyerMediaUrl(url),url);
  for(const value of ['http://channels.weixin.qq.com/shop/commkf/downloadmedia?x=1','https://channels.weixin.qq.com.attacker.example/shop/commkf/downloadmedia','https://user:secret@channels.weixin.qq.com/shop/commkf/downloadmedia','https://channels.weixin.qq.com:444/shop/commkf/downloadmedia','https://channels.weixin.qq.com/arbitrary','file:///a.png','https://127.0.0.1/image.png'])assert.equal(safeBuyerMediaUrl(value),null);
});

test('forged and non-buyer source metadata cannot invoke the media proxy',async t=>{
  const {db,media}=fixture(t,()=>assert.fail('must not fetch unsafe media'));
  db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({remote:true,msgType:'image',mediaUrl:'https://127.0.0.1/a.png'}),'inbound-picture');await assert.rejects(media.read('demo-conversation','inbound-picture'),e=>e.status===404);
  db.prepare('UPDATE messages SET meta=?,role=? WHERE id=?').run(JSON.stringify({remote:true,msgType:'image',mediaUrl:url}),'human','inbound-picture');await assert.rejects(media.read('demo-conversation','inbound-picture'),e=>e.status===404);
});

test('expired HTTP and HTML/JSON failure responses produce readable errors and are never cached as pictures',async t=>{
  let mode='expired';const {db,media}=fixture(t,async()=>mode==='expired'?new Response('',{status:403}):mode==='html'?new Response('<html>expired</html>',{headers:{'Content-Type':'text/html'}}):new Response('{"errcode":1,"errmsg":"expired"}',{headers:{'Content-Type':'application/json'}}));
  for(const value of ['expired','html','json']){mode=value;await assert.rejects(media.read('demo-conversation','inbound-picture'),/失效|无权/);}
  assert.equal(db.prepare('SELECT count(*) n FROM wechat_buyer_media').get().n,0);
});

test('image proxy rejects oversized or executable payloads and scope changes during the request',async t=>{
  let mode='large',release,started;const deferred=new Promise(resolve=>release=resolve),begun=new Promise(resolve=>started=resolve);
  const {db,media}=fixture(t,async()=>{if(mode==='large')return new Response(png,{headers:{'Content-Length':'99999'}});if(mode==='svg')return new Response('<svg onload="bad()"></svg>',{headers:{'Content-Type':'image/svg+xml'}});started();return deferred;},{imageMaxBytes:1024});
  await assert.rejects(media.read('demo-conversation','inbound-picture'),e=>e.status===413);mode='svg';await assert.rejects(media.read('demo-conversation','inbound-picture'),/不是可预览/);
  mode='deferred';const pending=media.read('demo-conversation','inbound-picture');await begun;db.prepare('UPDATE conversation_accounts SET account_id=? WHERE conversation_id=?').run('wechat-b','demo-conversation');release(new Response(png,{headers:{'Content-Type':'image/png'}}));await assert.rejects(pending,e=>e.status===409);assert.equal(db.prepare('SELECT count(*) n FROM wechat_buyer_media').get().n,0);
});

test('video originals are returned as MP4 and files download as opaque binary',async t=>{
  const mp4=Buffer.from('000000186674797069736f6d000000006d646174','hex');let bytes=mp4;const {db,media}=fixture(t,async()=>new Response(bytes));
  db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({remote:true,msgType:'video',mediaUrl:url}),'inbound-picture');const video=await media.read('demo-conversation','inbound-picture');assert.equal(video.kind,'video');assert.equal(video.mimeType,'video/mp4');assert.equal(video.data,mp4.toString('base64'));
  db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({remote:true,msgType:'file',mediaUrl:url+'&new=1',fileName:'../说明.txt'}),'inbound-picture');bytes=Buffer.from('file contents');const file=await media.read('demo-conversation','inbound-picture');assert.equal(file.mimeType,'application/octet-stream');assert.equal(file.name.includes('/'),false);assert.equal(Buffer.from(file.data,'base64').toString(),'file contents');
});

test('official API reception-state failure is distinguished from quota, expiry and retryable errors',()=>{
  const state=wechatMessageError(10190003);assert.equal(state.deliveryBlock,'api-reception-mode');assert.match(state.message,/API/);assert.doesNotMatch(state.message,/48小时|5条/);assert.equal(state.permanent,true);
  assert.equal(wechatMessageError(10190008).deliveryBlock,'reply-quota');assert.equal(wechatMessageError(10190009).deliveryBlock,'reply-window');assert.equal(wechatMessageError(10190013).deliveryBlock,'session-ended');assert.equal(wechatMessageError(10190001).permanent,false);assert.equal(wechatMessageError(42001,{stage:'upload'}).wechatStage,'upload');
});
