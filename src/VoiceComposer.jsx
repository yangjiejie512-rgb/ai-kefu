import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, FileAudio, Mic, Square, Volume2, X } from 'lucide-react';
import { MAX_AUDIO_BYTES, MAX_RECORDING_SECONDS, audioUploadFormat, audioMime, canTranscribeAudio, createVoiceOperationScope, normaliseRecording, recordingAvailable, recordingMime } from './voice-utils.mjs';
import './voice-composer.css';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';

const noop=()=>{};
const asAsset=value=>value?.asset||value;
const readBase64=blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('读取音频失败，请重新选择。'));reader.readAsDataURL(blob);});
const stopTracks=stream=>stream?.getTracks?.().forEach(track=>track.stop());
function audioError(error){
  if(['NotAllowedError','SecurityError'].includes(error?.name))return '麦克风权限未开启，请允许麦克风权限，或上传音频文件。';
  if(error?.name==='NotFoundError')return '没有找到麦克风，可改用上传音频文件。';
  if(error?.name==='NotReadableError')return '麦克风正被占用，请关闭其他录音程序后重试。';
  return error?.message||'语音处理失败，请重试。';
}

export default function VoiceComposer({ api, contextKey, disabled=false, onInsert=noop, onSelectAsset=noop, onBusy=noop }) {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[recording,setRecording]=useState(false),[seconds,setSeconds]=useState(0);
  const [asset,setAsset]=useState(null),[preview,setPreview]=useState(''),[text,setText]=useState(''),[transcript,setTranscript]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const input=useRef(),fileSelection=useRef(null),scope=useRef(createVoiceOperationScope()),lock=useRef(false),stream=useRef(),recorder=useRef(),clock=useRef(),limit=useRef(),previewUrl=useRef(''),busyCallback=useRef(onBusy);
  const container=useRef(null);
  useOutsideDismiss({ref:container,enabled:open,disabled:busy,onDismiss:()=>setOpen(false)});
  busyCallback.current=onBusy;
  function clearClock(){clearInterval(clock.current);clearTimeout(limit.current);clock.current=null;limit.current=null;}
  function releasePreview(){if(previewUrl.current.startsWith('blob:'))URL.revokeObjectURL(previewUrl.current);previewUrl.current='';}
  useEffect(()=>{
    scope.current=createVoiceOperationScope();lock.current=false;setBusy(false);setRecording(false);setOpen(false);setAsset(null);setPreview('');setText('');setTranscript('');setError('');setNotice('');setSeconds(0);
    return()=>{
      scope.current.dispose();clearClock();
      if(recorder.current?.state==='recording')try{recorder.current.stop();}catch{}
      stopTracks(stream.current);stream.current=null;recorder.current=null;releasePreview();lock.current=false;busyCallback.current(false);
    };
  },[contextKey]);

  async function work(operation){
    if(lock.current||disabled)return;
    const current=scope.current.begin();lock.current=true;setBusy(true);busyCallback.current(true);setError('');setNotice('');
    try {await operation(current);}catch(error){if(current())setError(audioError(error));}
    finally{if(current()){lock.current=false;setBusy(false);setRecording(false);clearClock();stopTracks(stream.current);stream.current=null;recorder.current=null;busyCallback.current(false);}}
  }
  function stage(value,source,current){
    if(!current())return;
    const row=asAsset(value);if(!row?.id)throw new Error('语音服务没有返回有效的音频素材。');
    releasePreview();setAsset(row);setTranscript('');
    if(source){previewUrl.current=URL.createObjectURL(source);setPreview(previewUrl.current);}else setPreview('');
  }
  async function upload(blob,name,mimeType,current){
    if(blob.size<=0||blob.size>MAX_AUDIO_BYTES)throw new Error('音频须在10MB以内，录音请控制在5分钟内。');
    const data=await readBase64(blob);if(!current())return;
    const row=await api('/chat-assets','POST',{kind:'audio',name,mimeType,data});if(current())stage(row,blob,current);return row;
  }
  function chooseFile(){fileSelection.current=scope.current.begin();input.current.click();}
  async function files(event){
    const file=event.target.files?.[0],currentSelection=fileSelection.current;event.target.value='';fileSelection.current=null;if(!file||!currentSelection?.())return;
    await work(async current=>{const format=audioUploadFormat(file);await upload(file,file.name,format.mimeType,current);if(current())setNotice(format.canTranscribe?'音频已上传，可试听、转成文字或添加为语音文件。':'音频已上传，可作为文件发送；转文字请使用7.5MB以内的WAV或MP3。');});
  }
  async function startRecording(){
    if(!recordingAvailable()){setError('此浏览器暂不支持录音，请上传WAV或MP3音频文件。');return;}
    await work(async current=>{
      setNotice('等待麦克风授权…');
      const audioStream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,sampleRate:16000},video:false});
      if(!current()){stopTracks(audioStream);return;}stream.current=audioStream;
      const mime=recordingMime(),instance=new MediaRecorder(audioStream,mime?{mimeType:mime}:undefined);recorder.current=instance;
      const chunks=[];let bytes=0,oversize=false;
      const completed=new Promise((resolve,reject)=>{
        instance.ondataavailable=event=>{if(!current()||!event.data?.size)return;bytes+=event.data.size;if(bytes>MAX_AUDIO_BYTES){oversize=true;if(instance.state==='recording')instance.stop();return;}chunks.push(event.data);};
        instance.onerror=event=>reject(event.error||new Error('录音失败，请重新尝试。'));
        instance.onstop=()=>resolve(new Blob(chunks,{type:instance.mimeType||mime||'audio/webm'}));
      });
      instance.start(500);setRecording(true);setSeconds(0);setNotice('正在录音，完成后点击停止。');
      const began=Date.now();clock.current=setInterval(()=>{if(current())setSeconds(Math.min(MAX_RECORDING_SECONDS,Math.floor((Date.now()-began)/1000)));},1000);
      limit.current=setTimeout(()=>{if(instance.state==='recording')instance.stop();},MAX_RECORDING_SECONDS*1000);
      const recorded=await completed;clearClock();stopTracks(audioStream);if(!current())return;setRecording(false);
      if(oversize)throw new Error('录音已超过10MB，请缩短后重录。');
      if(!recorded.size)throw new Error('未录到有效声音，请重新录制。');
      setNotice('正在整理录音并上传…');
      let normalized;
      try{normalized=await normaliseRecording(recorded);}catch(error){if(/5分钟/.test(error.message))throw error;normalized={blob:recorded,mimeType:audioMime(recorded.type)||'audio/webm',extension:audioMime(recorded.type)==='audio/ogg'?'ogg':'webm',note:'录音格式暂不能转为WAV，已保留音频文件；转文字请上传WAV或MP3。'};}
      if(!current())return;
      await upload(normalized.blob,'客服录音-'+new Date().toISOString().replace(/[:.]/g,'-')+'.'+normalized.extension,normalized.mimeType,current);
      if(current())setNotice(normalized.note);
    });
  }
  function stopRecording(){if(recorder.current?.state==='recording'){setNotice('正在结束录音…');recorder.current.stop();}}
  async function transcribe(){
    if(!asset)return;
    await work(async current=>{
      const result=await api('/speech/transcribe','POST',{assetId:asset.id});if(!current())return;
      if(typeof result.text!=='string'||!result.text.trim())throw new Error('这段音频没有识别到文字，可重试或人工收听。');
      setTranscript(result.text.trim());onInsert(result.text.trim());setNotice('识别文字已插入回复框，请核对后发送。');
    });
  }
  async function synthesize(){
    await work(async current=>{
      const value=await api('/speech/synthesize','POST',{text:text.trim()});if(!current())return;
      const generated=asAsset(value);stage(generated,null,current);setNotice('语音已生成，可试听后添加为语音文件。');
      try{const saved=await api('/chat-assets/'+encodeURIComponent(generated.id));if(current()&&saved.data&&audioMime(saved.mimeType)){setPreview('data:'+audioMime(saved.mimeType)+';base64,'+saved.data);}}
      catch{if(current())setError('语音已生成，暂时无法载入试听，可重试或添加后核对附件。');}
    });
  }
  async function loadPreview(){
    if(!asset)return;
    await work(async current=>{
      const saved=await api('/chat-assets/'+encodeURIComponent(asset.id));if(!current())return;
      const mime=audioMime(saved.mimeType);if(!mime||typeof saved.data!=='string')throw new Error('暂时无法载入音频试听。');
      releasePreview();setPreview('data:'+mime+';base64,'+saved.data);
    });
  }
  const supported=recordingAvailable();
  return <div ref={container} className="voice-composer">
    <button type="button" className="voice-open" disabled={disabled||busy} onClick={()=>setOpen(previous=>!previous)}><AudioLines size={17}/>语音</button>
    {open&&<section className="voice-panel" aria-label="语音消息工具"><header><strong>语音消息</strong><button type="button" aria-label="关闭语音工具" disabled={busy} onClick={()=>setOpen(false)}><X size={16}/></button></header>
      <p className="voice-help">微信端以音频文件发送；买家语音优先使用微信转写文字。</p>
      <div className="voice-actions"><button type="button" disabled={disabled||busy} onClick={chooseFile}><FileAudio size={16}/>上传音频</button>{recording?<button type="button" onClick={stopRecording}><Square size={16}/>停止录音 · {seconds}秒</button>:<button type="button" disabled={disabled||busy||!supported} onClick={startRecording}><Mic size={16}/>开始录音</button>}</div>
      <input ref={input} type="file" aria-label="选择语音文件" accept="audio/wav,audio/x-wav,audio/mpeg,audio/mp3,audio/ogg,audio/webm,.wav,.mp3,.ogg,.webm" hidden onChange={files}/>
      <small>{supported?'录音最长5分钟；音频≤10MB。':'此浏览器暂不支持录音，可上传音频文件。'} 转文字支持7.5MB以内的WAV、MP3。</small>
      {asset&&<div className="voice-selected"><strong>{asset.name||'语音文件'}</strong>{preview?<audio controls preload="metadata" src={preview}/>:<button type="button" disabled={disabled||busy} onClick={loadPreview}>载入音频试听</button>}<div className="voice-actions"><button type="button" disabled={disabled||busy||!canTranscribeAudio(asset)} onClick={transcribe}>转成文字</button><button type="button" disabled={disabled||busy} onClick={()=>onSelectAsset(asset)}>添加语音文件</button></div>{!canTranscribeAudio(asset)&&<small>此音频可作为文件发送；转文字请使用7.5MB以内的WAV或MP3。</small>}<small>添加后仍需在聊天框确认并发送。</small></div>}
      {!!transcript&&<p className="voice-transcript-result">识别文字：{transcript}</p>}
      <label className="voice-tts"><span>文字生成语音</span><textarea aria-label="生成语音的文字" rows="3" maxLength="600" value={text} disabled={disabled||busy} onChange={event=>setText(event.target.value)} placeholder="输入需要朗读的回复，生成后可先试听…"/></label>
      <div className="voice-actions"><button type="button" disabled={disabled||busy||!text.trim()} onClick={synthesize}><Volume2 size={16}/>文字生成语音</button><small>{text.length}/600</small></div>
      <p className="voice-help">语音识别和生成使用已连接的语音服务，可能产生调用费用；处理后仍需确认发送。</p>
      {notice&&<p className="voice-status" role="status">{notice}</p>}{error&&<p className="voice-error" role="alert">{error}</p>}
    </section>}
  </div>;
}

function originalVoiceUrl(input){
  if(typeof input!=='string')return '';
  try{const url=new URL(input);return url.protocol==='https:'&&url.hostname==='channels.weixin.qq.com'&&url.pathname==='/shop/commkf/downloadmedia'&&!url.username&&!url.password?url.href:'';}catch{return '';}
}

export function VoiceTranscript({voice,text}){
  const transcript=typeof text==='string'?text.trim():'',duration=Number(voice?.durationSeconds),original=originalVoiceUrl(voice?.originalUrl||voice?.mediaUrl);
  const [speaking,setSpeaking]=useState(false),[error,setError]=useState('');
  const utterance=useRef();
  useEffect(()=>{setSpeaking(false);setError('');return()=>{if(utterance.current&&typeof window!=='undefined')window.speechSynthesis?.cancel();utterance.current=null;};},[transcript]);
  function read(){
    const synthesis=window.speechSynthesis;
    if(speaking){synthesis?.cancel();utterance.current=null;setSpeaking(false);return;}
    try{
      const voices=synthesis.getVoices().filter(voice=>voice.localService);
      if(!voices.length)throw new Error('此浏览器暂无本地朗读语音，可直接查看识别文字。');
      const language=voice?.language||(/[\u3400-\u9fff]/.test(transcript)?'zh':'en'),speaker=voices.find(item=>item.lang.toLowerCase().startsWith(language.split('-')[0].toLowerCase()))||voices[0];
      const value=new SpeechSynthesisUtterance(transcript);value.voice=speaker;value.lang=speaker.lang;utterance.current=value;
      value.onend=()=>{if(utterance.current===value){setSpeaking(false);utterance.current=null;}};value.onerror=()=>{if(utterance.current===value){setSpeaking(false);utterance.current=null;setError('朗读未完成，可查看识别文字。');}};
      setError('');setSpeaking(true);synthesis.speak(value);
    }catch(error){setSpeaking(false);setError(error.message||'当前浏览器无法朗读。');}
  }
  const canRead=typeof window!=='undefined'&&!!window.speechSynthesis&&typeof SpeechSynthesisUtterance==='function';
  return <section className="buyer-voice"><strong>{transcript?'微信语音转写':'微信语音'}{Number.isFinite(duration)&&duration>0?' · '+Math.ceil(duration)+'秒':''}</strong>
    {original?<a href={original} target="_blank" rel="noopener noreferrer">打开微信原音</a>:<small>{transcript?'平台仅提供转写文字，当前没有可播放的原始语音。':'平台未提供可播放的原音或转写文字，请人工核实。'}</small>}
    {canRead&&!!transcript&&<button type="button" onClick={read}><Volume2 size={14}/>{speaking?'停止朗读':'朗读识别文字'}</button>}
    {!!transcript&&<small>朗读使用识别文字合成，非买家原音。</small>}{error&&<small role="status">{error}</small>}
  </section>;
}
