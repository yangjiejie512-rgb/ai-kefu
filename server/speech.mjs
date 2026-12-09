import {AppError} from './assistant.mjs';
import {MAX_AUDIO_BYTES,audioMime} from './audio.mjs';
const fail=(text,status=400)=>{throw new AppError(text,status);};
async function limitedBytes(response,max){
  if(!response.ok)fail('语音文件暂时无法下载，请稍后重试。',502);
  if(Number(response.headers.get('content-length'))>max)fail('语音文件超过大小限制。',502);
  const parts=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>max){fail('语音文件超过大小限制。',502);}parts.push(chunk);}
  return Buffer.concat(parts);
}
export function createSpeechService({db,chatMedia,getKey,fetchImpl=fetch}){
  db.exec('CREATE TABLE IF NOT EXISTS chat_transcripts(asset_id TEXT PRIMARY KEY REFERENCES chat_images(id),text TEXT NOT NULL,model TEXT NOT NULL,created_at TEXT NOT NULL)');
  const headers=()=>{const key=getKey();if(!key)fail('请先连接千问模型，再使用语音识别或语音生成。',409);return {Authorization:'Bearer '+key,'Content-Type':'application/json'};};
  async function call(url,payload){
    let response;try{response=await fetchImpl(url,{method:'POST',headers:headers(),body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(60000)});}catch(error){if(error instanceof AppError)throw error;fail('语音服务暂时无法连接，请稍后重试。',502);}
    if(!response.ok)fail('语音接口不可用，请核对模型权限、额度与连接。',502);
    try{return await response.json();}catch{fail('语音接口返回内容无效。',502);}
  }
  async function transcribe(assetId){
    if(typeof assetId!=='string')fail('请选择需要识别的音频。');
    const row=db.prepare("SELECT image,mime_type FROM chat_images WHERE id=? AND kind='audio'").get(assetId);
    if(!row)fail('语音素材不存在。',404);
    const cached=db.prepare('SELECT text,model FROM chat_transcripts WHERE asset_id=?').get(assetId);if(cached)return {...cached,cached:true};
    if(Math.ceil(row.image.length/3)*4>10*1024*1024)fail('转文字的音频请控制在7.5MB以内。');
    if(!['audio/wav','audio/mpeg','audio/ogg'].includes(row.mime_type))fail('转文字请使用WAV、MP3或OGG，录音可先转换为WAV。');
    const value=await call('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',{model:'qwen3-asr-flash',messages:[{role:'user',content:[{type:'input_audio',input_audio:{data:'data:'+row.mime_type+';base64,'+Buffer.from(row.image).toString('base64')}}]}],stream:false,asr_options:{enable_itn:false}});
    const text=value.choices?.[0]?.message?.content;if(typeof text!=='string'||!text.trim()||text.length>6000)fail('未识别到清晰的语音，请重新录音或输入文字。',502);
    db.prepare('INSERT OR REPLACE INTO chat_transcripts VALUES (?,?,?,?)').run(assetId,text.trim(),'qwen3-asr-flash',new Date().toISOString());
    return {text:text.trim(),model:'qwen3-asr-flash',cached:false};
  }
  async function synthesize(text){
    if(typeof text!=='string'||!text.trim()||text.length>600)fail('生成语音的文字须为1至600字。');
    const value=await call('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',{model:'qwen3-tts-flash',input:{text:text.trim(),voice:'Cherry',language_type:'Auto'}});
    if(value.code)fail('语音生成失败，请核对模型权限后重试。',502);
    const audio=value.output?.audio;let bytes;
    if(typeof audio?.data==='string'&&audio.data){if(audio.data.length>Math.ceil(MAX_AUDIO_BYTES/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(audio.data))fail('语音生成结果无效。',502);bytes=Buffer.from(audio.data,'base64');}
    else{
      let url;try{url=new URL(audio?.url);}catch{fail('语音生成未返回音频。',502);}
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port||url.hostname!=='dashscope-result-bj.oss-cn-beijing.aliyuncs.com')fail('语音生成返回了未授权的下载地址。',502);
      url.protocol='https:';
      let response;try{response=await fetchImpl(url.href,{redirect:'error',signal:AbortSignal.timeout(30000)});}catch{fail('生成的语音暂时无法下载。',502);}
      bytes=await limitedBytes(response,MAX_AUDIO_BYTES);
    }
    const mime=audioMime(bytes);if(!mime||bytes.length>MAX_AUDIO_BYTES)fail('语音结果不是有效的音频文件。',502);
    const extension={'audio/wav':'wav','audio/mpeg':'mp3','audio/ogg':'ogg','audio/webm':'webm'}[mime];
    return chatMedia.saveAsset({kind:'audio',name:'AI语音回复.'+extension,data:bytes.toString('base64')});
  }
  return {transcribe,synthesize};
}
