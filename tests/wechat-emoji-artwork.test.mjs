import assert from 'node:assert/strict';
import {createHash}from'node:crypto';
import fs from'node:fs';
import test from'node:test';
import {WECHAT_NATIVE_EMOJIS,getWechatEmojiArtwork}from'../src/wechat-emoji-artwork.mjs';
import {splitWechatEmojis}from'../src/wechat-emojis.mjs';

test('native faces use distinct WeChat artwork selected by the original shortcode',()=>{
  for(const [token,label,file]of[['/::)','微笑','000.png'],['/::B','色','002.png'],['[Flushed]','脸红','138.png'],['[脸红]','脸红','138.png'],['[Blush]','囧','113.png'],['[Salute]','抱拳','114.png'],['[Facepalm]','捂脸','107.png']]){
    const item=getWechatEmojiArtwork(token);
    assert.equal(item.label,label,token);
    assert.ok(item.src.endsWith('/'+file),token);
    assert.ok(splitWechatEmojis(token).some(piece=>piece.token===token),token);
  }
  assert.notEqual(getWechatEmojiArtwork('[脸红]').src,getWechatEmojiArtwork('[害羞]').src);
  for(const token of['🙂','😅','[敬礼]','[Joy]','[不存在]','/::b','[[微笑]]'])assert.equal(getWechatEmojiArtwork(token),null,token);
  for(const [oldToken,officialToken]of[["/::'(",'/::"('],["/::'|",'/::"|']]){
    assert.equal(getWechatEmojiArtwork(oldToken).src,getWechatEmojiArtwork(officialToken).src);
    assert.equal(splitWechatEmojis(officialToken)[0].token,officialToken);
  }
  assert.equal(getWechatEmojiArtwork('[可爱]').label,'愉快');
  assert.equal(getWechatEmojiArtwork('[大笑]').label,'憨笑');
});

test('all bundled artwork is a verified local PNG with unique picker labels',()=>{
  const source=JSON.parse(fs.readFileSync(new URL('../src/assets/wechat-emoji/SOURCES.json',import.meta.url),'utf8'));
  assert.equal(source.files.length,150);
  assert.equal(new Set(WECHAT_NATIVE_EMOJIS.map(row=>row.label)).size,WECHAT_NATIVE_EMOJIS.length);
  assert.ok(WECHAT_NATIVE_EMOJIS.length>=140);
  for(const row of source.files){
    const bytes=fs.readFileSync(new URL('../src/assets/wechat-emoji/'+row.file,import.meta.url));
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a',row.file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),row.sha256,row.file);
    assert.ok(bytes.readUInt32BE(16)>=48&&bytes.readUInt32BE(20)>=48,row.file);
  }
  for(const row of WECHAT_NATIVE_EMOJIS){
    assert.ok(row.token.startsWith('['));
    assert.ok(row.src.startsWith('file:'));
    assert.equal(getWechatEmojiArtwork(row.token).src,row.src,row.token);
    assert.ok(splitWechatEmojis(row.token).some(piece=>piece.token===row.token),row.token);
  }
});

test('new native aliases preserve source bytes without touching paths, code or Unicode',()=>{
  const raw='[Flushed][脸红][Wow] /::) 🙂 https://example.test/[Flushed] `[脸红]` [[Flushed]]';
  const pieces=splitWechatEmojis(raw);
  assert.equal(pieces.map(piece=>piece.token||piece.text).join(''),raw);
  assert.deepEqual(pieces.filter(piece=>piece.token).map(piece=>piece.token),['[Flushed]','[脸红]','[Wow]','/::)']);
});
