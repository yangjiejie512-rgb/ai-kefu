import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { createChatMediaStore, MAX_CHAT_IMAGE_BYTES } from '../server/chat-media.mjs';
import { chatTextParts, safeChatUrl } from '../src/chat-links.mjs';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=';
const gif='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

test('chat images preserve original bytes and reusable stickers expose only metadata',t=>{
  const db=openStore(':memory:');t.after(()=>db.close());const media=createChatMediaStore(db);
  const image=media.save({name:'截图.png',mimeType:'image/png',data:png});
  const sticker=media.save({name:'表情.gif',mimeType:'image/gif',data:gif,isSticker:true});
  assert.equal(media.read(image.id).data,png);assert.equal(media.read(sticker.id).data,gif);
  assert.deepEqual(media.stickers().map(i=>i.id),[sticker.id]);
  assert.equal('data' in media.stickers()[0],false);
  assert.deepEqual(media.select([image.id,sticker.id]).map(i=>i.mimeType),['image/png','image/gif']);
});

test('media validation rejects forged types, excess size and invalid attachment references',t=>{
  const db=openStore(':memory:');t.after(()=>db.close());const media=createChatMediaStore(db);
  assert.throws(()=>media.save({data:Buffer.from('<svg onload="bad()"/>').toString('base64'),mimeType:'image/png'}),/支持JPG/);
  assert.throws(()=>media.save({data:png,mimeType:'image/jpeg'}),/格式一致/);
  assert.throws(()=>media.saveBytes({kind:'image'},Buffer.alloc(MAX_CHAT_IMAGE_BYTES+1)),/30MB/);
  const image=media.save({data:png});
  assert.throws(()=>media.select([image.id,image.id]),/4张/);
  assert.throws(()=>media.select(['missing']),/不存在/);
  assert.throws(()=>media.select([{}]),/4张/);
  assert.throws(()=>media.read('missing'),e=>e.status===404);
});

test('chat links preserve punctuation and never turn executable or credential URLs into links',()=>{
  const text='看这里：https://example.com/a?x=1&y=2，好的😊';
  const parts=chatTextParts(text);assert.equal(parts.map(p=>p.text).join(''),text);
  assert.equal(parts.find(p=>p.href).href,'https://example.com/a?x=1&y=2');
  assert.equal(safeChatUrl('javascript:alert(1)'),null);
  assert.equal(safeChatUrl('https://user:password@example.com'),null);
  assert.equal(chatTextParts('javascript:alert(1) <script>x</script>').some(p=>p.href),false);
});


test('mixed assets preserve bytes, reject invalid MP4 and keep files out of image-only endpoints',t=>{
  const db=openStore(':memory:');t.after(()=>db.close());const media=createChatMediaStore(db);
  const data=Buffer.from('%PDF-1.7 test').toString('base64'),file=media.saveAsset({kind:'file',name:'../说明.pdf',data});
  const video=media.saveAsset({kind:'video',name:'实物.mp4',data:Buffer.from('000000186674797069736f6d00000000','hex').toString('base64')});
  assert.equal(media.read(file.id).data,data);assert.equal(file.kind,'file');assert.equal(video.kind,'video');assert.equal(file.name.includes('/'),false);
  assert.throws(()=>media.select([file.id]),/仅接受图片/);assert.equal(media.select([file.id,video.id],{mixed:true}).length,2);
  assert.throws(()=>media.saveAsset({kind:'video',name:'fake.mp4',data}),/MP4/);
  assert.throws(()=>media.saveAsset({kind:'file',name:'large.pdf',data:''}),/200MB/);
  assert.equal(JSON.stringify(media.library()).includes(data),false);
});
