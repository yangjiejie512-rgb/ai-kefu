import test from 'node:test';
import assert from 'node:assert/strict';
import {audioUploadFormat,canTranscribeAudio,encodePcm16Wav,createVoiceOperationScope,recordingAvailable,recordingMime,normaliseRecording} from '../src/voice-utils.mjs';

test('audio uploads allow supported file formats within the limit and distinguish playable from ASR-supported media',()=>{
  assert.deepEqual(audioUploadFormat({name:'record.wav',type:'audio/x-wav',size:44}),{mimeType:'audio/wav',canTranscribe:true});
  assert.equal(audioUploadFormat({name:'客服回复.MP3',type:'',size:1024}).mimeType,'audio/mpeg');
  assert.equal(audioUploadFormat({name:'record.ogg',type:'audio/ogg',size:1024}).canTranscribe,false);
  assert.equal(canTranscribeAudio({mimeType:'audio/webm'}),false);
  assert.equal(canTranscribeAudio({mimeType:'audio/wav'}),true);
  assert.equal(canTranscribeAudio({mimeType:'audio/wav',bytes:8*1024*1024}),false);
  assert.equal(audioUploadFormat({name:'long.wav',type:'audio/wav',size:8*1024*1024}).canTranscribe,false);
  assert.throws(()=>audioUploadFormat({name:'too-big.mp3',size:10*1024*1024+1}),/10MB/);
  assert.throws(()=>audioUploadFormat({name:'empty.wav',size:0}),/10MB/);
  assert.throws(()=>audioUploadFormat({name:'program.js',type:'text/javascript',size:100}),/支持/);
});

test('recorded WAV bytes are PCM16 mono 16k with clipped samples and accurate lengths',()=>{
  const samples=new Float32Array([-2,-1,0,0.5,1,2,NaN]),buffer=encodePcm16Wav(samples),view=new DataView(buffer);
  const text=(start,length)=>String.fromCharCode(...new Uint8Array(buffer,start,length));
  assert.equal(text(0,4),'RIFF');assert.equal(text(8,4),'WAVE');assert.equal(text(12,4),'fmt ');assert.equal(text(36,4),'data');
  assert.equal(view.getUint32(4,true),buffer.byteLength-8);assert.equal(view.getUint16(20,true),1);assert.equal(view.getUint16(22,true),1);
  assert.equal(view.getUint32(24,true),16000);assert.equal(view.getUint16(34,true),16);assert.equal(view.getUint32(40,true),samples.length*2);
  assert.deepEqual(samples.map((_,index)=>view.getInt16(44+index*2,true)),new Float32Array([-32768,-32768,0,16384,32767,32767,0]));
  assert.throws(()=>encodePcm16Wav(new Float32Array()),/无效/);
});

test('older browsers keep the uploaded-file path and WebM recording fallback never claims transcription support',async()=>{
  assert.equal(recordingAvailable({navigator:{mediaDevices:{}}}),false);
  class Recorder {static isTypeSupported(value){return value==='audio/ogg;codecs=opus';}}
  assert.equal(recordingAvailable({MediaRecorder:Recorder,navigator:{mediaDevices:{getUserMedia(){}}}}),true);
  assert.equal(recordingMime(Recorder),'audio/ogg;codecs=opus');
  const source=new Blob(['recording'],{type:'audio/webm'}),result=await normaliseRecording(source,{});
  assert.equal(result.blob,source);assert.equal(result.canTranscribe,false);assert.match(result.note,/WAV或MP3/);
});

test('browser conversion downmixes to a mono 16k WAV and releases its decode context',async()=>{
  let closed=false,offlineArguments,connected=false,started=false;
  class Context {decodeAudioData(){return Promise.resolve({duration:0.1});}async close(){closed=true;}}
  class Offline {
    constructor(...args){offlineArguments=args;this.destination={};}
    createBufferSource(){return {connect:()=>{connected=true;},start:()=>{started=true;}};}
    async startRendering(){return {getChannelData:()=>new Float32Array(1600)};}
  }
  const result=await normaliseRecording(new Blob(['source'],{type:'audio/webm'}),{AudioContext:Context,OfflineAudioContext:Offline});
  assert.deepEqual(offlineArguments,[1,1600,16000]);assert.equal(closed,true);assert.equal(connected&&started,true);
  assert.equal(result.mimeType,'audio/wav');assert.equal(result.canTranscribe,true);assert.equal(result.blob.size,44+1600*2);
  const view=new DataView(await result.blob.arrayBuffer());assert.equal(view.getUint16(22,true),1);assert.equal(view.getUint32(24,true),16000);
});

test('overlong recording conversion rejects without retaining an audio context',async()=>{
  let closed=false;
  class Context {decodeAudioData(){return Promise.resolve({duration:301});}async close(){closed=true;}}
  await assert.rejects(()=>normaliseRecording(new Blob(['source'],{type:'audio/webm'}),{AudioContext:Context,OfflineAudioContext:class {}}),/5分钟/);
  assert.equal(closed,true);
});

test('an ASR result completing after a conversation switch cannot insert text into the next buyer reply',async()=>{
  const operations=createVoiceOperationScope(),inserted=[];let finish;
  const response=new Promise(resolve=>{finish=resolve;}),current=operations.begin();
  const oldRequest=(async()=>{const result=await response;if(current())inserted.push(result.text);})();
  operations.dispose();const nextContext=createVoiceOperationScope(),next=nextContext.begin();
  finish({text:'上一位买家的语音'});await oldRequest;
  assert.deepEqual(inserted,[]);assert.equal(next(),true);
  const first=nextContext.begin();nextContext.begin();assert.equal(first(),false);
});
