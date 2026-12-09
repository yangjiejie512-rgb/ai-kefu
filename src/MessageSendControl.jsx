import React,{useEffect,useRef,useState} from 'react';
import './message-send-control.css';

export function messageSendControlState(message,actor){
  const meta=message?.meta||{};
  if(!['human','assistant'].includes(message?.role)||meta.remote!==true||!meta.delivery)return null;
  if(meta.delivery==='cancelled')return {kind:'cancelled'};
  const own=actor?.role==='owner'||!!actor?.id&&meta.senderUserId===actor.id;
  if(message.role==='human'&&meta.delivery==='queued'&&meta.sendCancellationVersion===1&&!meta.sendAttemptStartedAt&&own)return {kind:'cancellable'};
  return {kind:'explanation',text:meta.delivery==='queued'?(meta.sendAttemptStartedAt?'这条消息已开始发送，不能保证取消，请核对发送回执。':'当前消息不能确认尚未提交微信；如需停止后续AI回复，请先人工接管。'):'当前系统不能撤回已经提交微信的消息；页面不会隐藏原消息来代替撤回。'};
}

export default function MessageSendControl({message,conversationId,actor,api,onChanged,disabled=false}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[showInfo,setShowInfo]=useState(false),[cancelled,setCancelled]=useState(false),epoch=useRef(0),lock=useRef(false);
  useEffect(()=>{epoch.current++;lock.current=false;setBusy(false);setError('');setShowInfo(false);setCancelled(false);return()=>{epoch.current++;};},[conversationId,message?.id,actor?.id]);
  const state=messageSendControlState(message,actor);
  if(!state)return null;
  async function cancel(){
    if(disabled||lock.current||state.kind!=='cancellable')return;
    const generation=epoch.current;lock.current=true;setBusy(true);setError('');
    try{
      const result=await api('/conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(message.id)+'/cancel-send','POST',{});
      if(epoch.current!==generation)return;
      if(result?.cancelled!==true||result.platformRecalled!==false)throw new Error('没有取得明确的取消回执，请刷新核对发送状态。');
      setCancelled(true);
      Promise.resolve().then(()=>onChanged?.()).catch(()=>{});
    }catch(failure){if(epoch.current===generation)setError(failure.message||'取消未完成，请核对发送状态。');}
    finally{if(epoch.current===generation){lock.current=false;setBusy(false);}}
  }
  if(cancelled||state.kind==='cancelled')return <small className="message-send-control-result" role="status">{cancelled||message.meta?.cancelSource==='manual'?'已取消发送，未提交微信':'已取消发送'}</small>;
  return <div className="message-send-control">
    {state.kind==='cancellable'?<button type="button" disabled={disabled||busy} onClick={cancel} title="仅能取消尚未开始向微信发送的这条人工消息">{busy?'正在取消…':'取消发送'}</button>:<button type="button" className="message-recall-explanation" aria-expanded={showInfo} onClick={()=>setShowInfo(value=>!value)}>撤回说明</button>}
    {showInfo&&<small role="status">{state.text}</small>}{error&&<small role="alert">{error}</small>}
  </div>;
}
