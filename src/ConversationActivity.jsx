import React,{useEffect,useRef,useState} from 'react';
import {History,RefreshCw} from 'lucide-react';
import './conversation-activity.css';
import AgentAvatar from './AgentAvatar.jsx';

export default function ConversationActivity({api,conversationId,agents=[]}){
  const [open,setOpen]=useState(false),[items,setItems]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const generation=useRef(0);
  useEffect(()=>{generation.current++;setOpen(false);setItems([]);setError('');setBusy(false);return()=>{generation.current++;};},[conversationId]);
  useEffect(()=>{
    if(!open||!conversationId)return;let active=true,inFlight=false;const stamp=generation.current;
    async function load(){if(inFlight)return;inFlight=true;setBusy(true);try{const result=await api('/conversations/'+encodeURIComponent(conversationId)+'/activity');if(active&&stamp===generation.current){setItems(result.items||[]);setError('');}}catch(e){if(active&&stamp===generation.current)setError(e.message);}finally{inFlight=false;if(active&&stamp===generation.current)setBusy(false);}}
    load();const timer=setInterval(load,3000);return()=>{active=false;clearInterval(timer);};
  },[open,conversationId,api]);
  if(!conversationId)return null;
  return <section className="conversation-activity" aria-label="共享操作记录"><button type="button" aria-expanded={open} onClick={()=>setOpen(value=>!value)}><History size={16}/><strong>共享操作记录</strong><span>{open?'收起':'查看谁接待和处理过'}</span>{busy&&<RefreshCw size={13} className="spin"/>}</button>{open&&<div className="conversation-activity-content"><p>同一店铺后台的所有客服共用此记录，约每3秒同步。</p>{error&&<p role="alert">记录同步失败：{error}</p>}{!error&&!items.length&&!busy&&<p>还没有人工处理记录。</p>}<ol>{[...items].reverse().map(item=><li key={item.id}><span className="activity-person with-avatar">{item.actorId&&<AgentAvatar api={api} userId={item.actorId} name={item.actorName||'客服'} avatar={agents.find(agent=>agent.id===item.actorId)?.avatar} size={22}/>}<span>{item.actorName||'系统'}</span></span><span>{item.detail}</span><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('zh-CN')}</time></li>)}</ol></div>}</section>;
}
