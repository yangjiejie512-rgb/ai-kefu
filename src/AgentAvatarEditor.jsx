import React,{useEffect,useRef,useState} from 'react';
import {ImagePlus,Trash2} from 'lucide-react';
import AgentAvatar from './AgentAvatar.jsx';

const types=new Set(['image/png','image/jpeg','image/gif','image/webp']);
function readImage(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result.split(',')[1]):reject(Error('头像读取失败，请重新选择。'));reader.onerror=()=>reject(Error('头像读取失败，请重新选择。'));reader.readAsDataURL(file);});}

export default function AgentAvatarEditor({api,user,avatar,onChanged,disabled=false,showPreview=true,compact=false}){
  const input=useRef(),epoch=useRef(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[local,setLocal]=useState(null);
  const userId=user?.id,name=user?.displayName||user?.username||'客服';
  useEffect(()=>{epoch.current++;setBusy(false);setError('');setMessage('');setLocal(null);return()=>{epoch.current++;};},[userId]);
  useEffect(()=>{setLocal(null);},[avatar?.assetId,avatar?.revision]);
  async function save(file){
    if(busy||disabled||!userId)return;const stamp=epoch.current;setBusy(true);setError('');setMessage('');
    try{
      let assetId=null;
      if(file){
        if(!types.has(file.type)||file.size<1||file.size>5*1024*1024)throw Error('头像支持5MB以内的JPG、PNG、GIF、WebP图片。');
        const data=await readImage(file);if(stamp!==epoch.current)return;
        const asset=await api('/chat-assets','POST',{name:file.name,data});if(stamp!==epoch.current)return;
        if(asset?.kind!=='image'||!asset.id)throw Error('所选文件不是可用图片，请重新选择。');assetId=asset.id;
      }
      const result=await api('/agents/'+encodeURIComponent(userId)+'/avatar','PUT',{assetId});if(stamp!==epoch.current)return;
      if(result&&Object.hasOwn(result,'avatar'))setLocal({userId,avatar:result.avatar});
      setMessage(file?'头像已更新':'头像已移除');
      try{await onChanged?.(result);}catch(refreshError){if(stamp===epoch.current)setError('头像已保存，列表暂未同步：'+(refreshError.message||'请稍后刷新页面。'));}
    }catch(e){if(stamp===epoch.current)setError(e.message||'头像保存失败，请重试。');}
    finally{if(stamp===epoch.current)setBusy(false);}
  }
  if(!userId)return null;
  const current=local?.userId===userId?local.avatar:avatar;
  return <div className={'agent-avatar-editor'+(compact?' compact':'')} aria-label={name+'的头像设置'}>
    {showPreview&&<AgentAvatar api={api} userId={userId} name={name} avatar={current} size={compact?36:54}/>}
    <div><button type="button" className="button" disabled={disabled||busy} onClick={()=>input.current?.click()}><ImagePlus size={15}/>{busy?'正在保存…':current?'更换头像':'上传头像'}</button>{current&&<button type="button" className="button" disabled={disabled||busy} onClick={()=>save(null)}><Trash2 size={14}/>移除头像</button>}{!compact&&<small>JPG、PNG、GIF、WebP，最大5MB。头像会同步到人员列表和会话负责人。</small>}{error&&<small role="alert" className="agent-avatar-error">{error}</small>}{!error&&message&&<small role="status" className="agent-avatar-result">{message}</small>}</div>
    <input ref={input} type="file" aria-label={'选择'+name+'的头像'} accept="image/png,image/jpeg,image/gif,image/webp" hidden disabled={disabled||busy} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)save(file);}}/>
  </div>;
}
