export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 300;

export function audioMime(value = '') {
  const mime = String(value).toLowerCase().split(';')[0].trim();
  if (['audio/wav','audio/wave','audio/x-wav','audio/x-pn-wav'].includes(mime)) return 'audio/wav';
  if (['audio/mpeg','audio/mp3','audio/x-mp3'].includes(mime)) return 'audio/mpeg';
  if (['audio/ogg','application/ogg'].includes(mime)) return 'audio/ogg';
  if (mime === 'audio/webm' || mime === 'video/webm') return 'audio/webm';
  return '';
}

export function audioUploadFormat(file) {
  if (!file || !Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_AUDIO_BYTES) throw new Error('请上传10MB以内的音频文件。');
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  const mimeType = audioMime(file.type) || ({wav:'audio/wav',mp3:'audio/mpeg',ogg:'audio/ogg',webm:'audio/webm'})[extension];
  if (!mimeType) throw new Error('支持WAV、MP3、OGG和WebM音频文件。');
  return { mimeType, canTranscribe: canTranscribeAudio({mimeType,bytes:file.size}) };
}

export function canTranscribeAudio(asset) {
  return ['audio/wav','audio/mpeg'].includes(audioMime(asset?.mimeType)) && (!Number.isFinite(asset?.bytes) || Math.ceil(asset.bytes/3)*4<=10*1024*1024);
}

export function recordingAvailable(environment = globalThis) {
  return typeof environment.MediaRecorder === 'function' && typeof environment.navigator?.mediaDevices?.getUserMedia === 'function';
}

export function recordingMime(Recorder = globalThis.MediaRecorder) {
  if (typeof Recorder?.isTypeSupported !== 'function') return '';
  return ['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/webm','audio/ogg'].find(mime=>Recorder.isTypeSupported(mime)) || '';
}

// PCM16 mono WAV is supported by the speech recognizer and avoids relying on
// WebM support from an OS, a server-side ffmpeg install or the speech provider.
export function encodePcm16Wav(samples, sampleRate = 16000) {
  if (!(samples instanceof Float32Array) || !samples.length || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error('录音采样数据无效。');
  const buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer);
  const write = (offset,text) => { for (let index=0;index<text.length;index++) view.setUint8(offset+index,text.charCodeAt(index)); };
  write(0,'RIFF');view.setUint32(4,36+samples.length*2,true);write(8,'WAVE');write(12,'fmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);
  view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);write(36,'data');view.setUint32(40,samples.length*2,true);
  for(let index=0;index<samples.length;index++){
    const value=Number.isFinite(samples[index])?Math.max(-1,Math.min(1,samples[index])):0;
    view.setInt16(44+index*2,Math.round(value*(value<0?32768:32767)),true);
  }
  return buffer;
}

export function createVoiceOperationScope() {
  let generation = 0, disposed = false;
  return {
    begin() { const stamp=++generation; return ()=>!disposed&&stamp===generation; },
    invalidate() { generation++; },
    dispose() { disposed=true;generation++; },
  };
}

function blobBuffer(blob) {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('读取录音失败。'));reader.readAsArrayBuffer(blob);
  });
}

export async function normaliseRecording(blob, environment = globalThis) {
  const Context = environment.AudioContext || environment.webkitAudioContext;
  const Offline = environment.OfflineAudioContext || environment.webkitOfflineAudioContext;
  if (typeof Context !== 'function' || typeof Offline !== 'function') return { blob, mimeType: audioMime(blob.type) || 'audio/webm', extension: audioMime(blob.type)==='audio/ogg'?'ogg':'webm', canTranscribe: false, note: '此浏览器暂不能转换录音，已保留音频文件；转文字请上传WAV或MP3。' };
  const context = new Context();
  try {
    const bytes=await blobBuffer(blob);
    const decoded=await new Promise((resolve,reject)=>{const promise=context.decodeAudioData(bytes.slice(0),resolve,reject);if(promise?.then)promise.then(resolve,reject);});
    if(!Number.isFinite(decoded.duration)||decoded.duration<=0||decoded.duration>MAX_RECORDING_SECONDS+0.05)throw new Error('录音时长须在5分钟以内。');
    const offline=new Offline(1,Math.max(1,Math.ceil(decoded.duration*16000)),16000),source=offline.createBufferSource();
    source.buffer=decoded;source.connect(offline.destination);source.start(0);
    const rendered=await offline.startRendering();
    const result=new Blob([encodePcm16Wav(rendered.getChannelData(0))],{type:'audio/wav'}),canTranscribe=canTranscribeAudio({mimeType:'audio/wav',bytes:result.size});
    return { blob:result, mimeType:'audio/wav', extension:'wav', canTranscribe, note:canTranscribe?'录音已转换为WAV，可试听、转文字或添加为语音文件。':'录音已转换为WAV，可试听或添加为语音文件；转文字请使用7.5MB以内的短音频。' };
  } finally { try { await context.close?.(); } catch {} }
}
