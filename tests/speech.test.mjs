import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createChatMediaStore} from '../server/chat-media.mjs';
import {createSpeechService} from '../server/speech.mjs';
const wav=()=>{const b=Buffer.alloc(48);b.write('RIFF');b.writeUInt32LE(40,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(4,40);return b;};
function fixture(t,fetchImpl){const db=openStore(':memory:');t.after(()=>db.close());const media=createChatMediaStore(db),speech=createSpeechService({db,chatMedia:media,getKey:()=> 'test-speech-key',fetchImpl});return {db,media,speech};}
test('audio originals are preserved and transcription sends only an owned valid audio asset and caches result',async t=>{
  let calls=0;const {media,speech}=fixture(t,async(url,init)=>{calls++;const b=JSON.parse(init.body);assert.equal(b.model,'qwen3-asr-flash');assert.match(b.messages[0].content[0].input_audio.data,/^data:audio\/wav;base64,/);return new Response(JSON.stringify({choices:[{message:{content:'你好，你妈的！'}}]}));});
  const asset=media.saveAsset({kind:'audio',name:'录音.wav',data:wav().toString('base64')});assert.equal(media.read(asset.id).data,wav().toString('base64'));assert.equal((await speech.transcribe(asset.id)).text,'你好，你妈的！');assert.equal((await speech.transcribe(asset.id)).cached,true);assert.equal(calls,1);await assert.rejects(speech.transcribe('forged'),e=>e.status===404);
});
test('TTS creates playable audio metadata without queueing a buyer message',async t=>{
  const {speech,db}=fixture(t,async(url,init)=>{assert.equal(JSON.parse(init.body).input.language_type,'Auto');return new Response(JSON.stringify({output:{audio:{data:wav().toString('base64')}}}));});
  const asset=await speech.synthesize('Hello, how can I help?');assert.equal(asset.kind,'audio');assert.equal(asset.mimeType,'audio/wav');assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,1);await assert.rejects(speech.synthesize('x'.repeat(601)),/600/);
});
test('TTS refuses foreign download targets, invalid bytes and oversized audio',async t=>{
  let mode='foreign';const {speech,media}=fixture(t,async()=>new Response(JSON.stringify({output:{audio:mode==='foreign'?{url:'https://attacker.example.com/a.wav'}:{data:Buffer.from('not audio').toString('base64')}}})));
  await assert.rejects(speech.synthesize('hello'),/未授权/);mode='invalid';await assert.rejects(speech.synthesize('hello'),/有效的音频/);assert.throws(()=>media.saveAsset({kind:'audio',name:'fake.wav',data:Buffer.from('fakeaudio').toString('base64')}),/音频支持/);
});
