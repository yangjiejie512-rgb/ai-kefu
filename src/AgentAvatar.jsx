import React,{useEffect,useState} from 'react';
import {mediaDataUrl} from './message-actions.mjs';
import './agent-avatar.css';

// Scope cached images to this authenticated API client and deduplicate the same
// person's avatar across lists, headers and activity. Never accept remote URLs.
const caches=new WeakMap();
const avatarKey=(userId,avatar)=>avatar?.source==='workspace'&&typeof avatar.assetId==='string'&&avatar.assetId&&typeof userId==='string'&&userId?userId+':'+avatar.assetId+':'+String(avatar.revision??''):'';
function loadAvatar(api,userId,avatar){
  let cache=caches.get(api);if(!cache){cache=new Map();caches.set(api,cache);}
  const key=avatarKey(userId,avatar);
  if(!cache.has(key)){
    if(cache.size>=24)cache.delete(cache.keys().next().value);
    const request=Promise.resolve().then(()=>api('/agents/'+encodeURIComponent(userId)+'/avatar')).then(value=>{
      if(value?.source!=='workspace'||value.kind!=='image'||!['image/png','image/jpeg','image/gif','image/webp'].includes(value.mimeType)||!Number.isSafeInteger(value.bytes)||value.bytes<1||value.bytes>5*1024*1024||typeof value.data!=='string'||value.data.length>7*1024*1024)throw Error('人员头像格式无效');
      return mediaDataUrl(value);
    }).catch(error=>{if(cache.get(key)===request)cache.delete(key);throw error;});
    cache.set(key,request);
  }
  return cache.get(key);
}

export default function AgentAvatar({api,userId,name='客服',avatar,size=28,className=''}){
  const key=avatarKey(userId,avatar),[loaded,setLoaded]=useState({key:'',src:''}),[failed,setFailed]=useState('');
  useEffect(()=>{
    let active=true;setFailed('');
    if(!key||typeof api!=='function')return()=>{active=false;};
    loadAvatar(api,userId,avatar).then(src=>{if(active)setLoaded({key,src});}).catch(()=>{if(active)setFailed(key);});
    return()=>{active=false;};
  },[api,key,userId]);
  const src=loaded.key===key&&failed!==key?loaded.src:'',dimension=Number.isFinite(size)?Math.max(18,Math.min(96,size)):28;
  const label=String(name||'客服'),initial=[...label.trim()][0]||'客';
  return <span className={'agent-avatar '+className} style={{width:dimension,height:dimension,'--agent-avatar-size':dimension+'px'}} role="img" aria-label={label+(src?'的头像':failed===key&&key?'的头像暂时无法加载':'（未设置头像）')} title={label+(src?'':' · '+(failed===key&&key?'头像暂时无法加载':'未设置头像'))}>{src?<img src={src} alt="" onError={()=>setFailed(key)}/>:<span aria-hidden="true">{initial}</span>}</span>;
}

export function AssignedAgent({api,conversation,agents=[],prefix='负责人：',size=22,className=''}){
  const userId=conversation?.assigned_user_id;
  if(!userId)return null;
  const agent=agents.find(value=>value.id===userId),name=conversation.assigned_name||agent?.displayName||agent?.username||'原接待客服';
  return <span className={'assigned-agent '+className}><AgentAvatar api={api} userId={userId} name={name} avatar={conversation.assigned_avatar??agent?.avatar} size={size}/><span className="assigned-agent-name">{prefix}{name}</span></span>;
}
