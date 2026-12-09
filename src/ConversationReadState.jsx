import React,{useEffect,useRef,useState} from 'react';
import {CheckCheck,Mail,MailOpen} from 'lucide-react';
import './conversation-read-state.css';

function currentlyVisible(element){
  if(!element)return false;
  const bounds=element.getBoundingClientRect();if(!bounds.width||!bounds.height)return false;
  let top=Math.max(0,bounds.top),bottom=Math.min(window.innerHeight,bounds.bottom),left=Math.max(0,bounds.left),right=Math.min(window.innerWidth,bounds.right);
  for(let parent=element.parentElement;parent;parent=parent.parentElement){
    const style=getComputedStyle(parent);if(style.display==='none'||style.visibility==='hidden')return false;
    if(/auto|scroll|hidden|clip/.test(style.overflowY)){const rect=parent.getBoundingClientRect();top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom);}
    if(/auto|scroll|hidden|clip/.test(style.overflowX)){const rect=parent.getBoundingClientRect();left=Math.max(left,rect.left);right=Math.min(right,rect.right);}
  }
  if(!(right>left&&bottom-top>=bounds.height*.5))return false;
  const above=document.elementFromPoint((left+right)/2,(top+bottom)/2);
  return !above||element.contains(above)||above.contains(element);
}

// Place this control at the end of the current chat log. If it lives elsewhere,
// provide `visible` from the chat's last-message visibility/scroll observation.
export function ReadStateControl({api,conversation,messages=[],actor,onChanged,active=true,visible}){
  const cid=conversation?.id,ref=useRef(),epoch=useRef(0),inFlight=useRef(false),lastAttempted=useRef(''),notify=useRef(onChanged);
  const [inView,setInView]=useState(false),[focusVersion,setFocusVersion]=useState(0),[busy,setBusy]=useState(''),[error,setError]=useState(''),[local,setLocal]=useState(null),[manualUnread,setManualUnread]=useState(false);
  notify.current=onChanged;
  const latestBuyer=messages.filter(message=>message.conversation_id===cid&&message.role==='buyer').at(-1);
  const latestId=latestBuyer?.id;
  const read=local?.conversationId===cid&&local.read_version>=(conversation?.read_version||0)?local:conversation;
  const enabled=!!cid&&!!(actor?.id||actor?.legacyLocal),showing=active&&(visible===undefined?inView:visible);
  const unreadCount=read?.unread_count||0;
  useEffect(()=>{epoch.current++;inFlight.current=false;lastAttempted.current='';setBusy('');setError('');setLocal(null);setManualUnread(false);return()=>{epoch.current++;};},[cid]);
  useEffect(()=>{
    const update=()=>setFocusVersion(value=>value+1);
    window.addEventListener('focus',update);window.addEventListener('blur',update);document.addEventListener('visibilitychange',update);
    return()=>{window.removeEventListener('focus',update);window.removeEventListener('blur',update);document.removeEventListener('visibilitychange',update);};
  },[]);
  useEffect(()=>{
    if(visible!==undefined)return;
    // Without visibility observation, use the explicit manual buttons rather
    // than marking an off-screen conversation as read.
    if(typeof IntersectionObserver!=='function')return;
    const observer=new IntersectionObserver(entries=>setInView(entries.some(entry=>entry.isIntersecting&&entry.intersectionRatio>=.5)),{threshold:[0,.5,1]});
    if(ref.current)observer.observe(ref.current);return()=>observer.disconnect();
  },[cid,visible]);
  async function mark(unread,{automatic=false}={}){
    if(!enabled||!latestId||inFlight.current)return;
    const stamp=epoch.current,messageId=latestId;inFlight.current=true;lastAttempted.current=cid+':'+messageId;setBusy(unread?'unread':'read');setError('');
    if(unread)setManualUnread(true);else if(!automatic)setManualUnread(false);
    try{
      const result=await api('/conversations/'+encodeURIComponent(cid)+'/read','POST',{messageId,unread});
      if(stamp!==epoch.current)return;setLocal({...result,conversationId:cid});
      try{await notify.current?.(result);}catch(refreshError){if(stamp===epoch.current)setError('标记已保存，列表暂未刷新：'+refreshError.message);}
    }catch(markError){if(stamp===epoch.current)setError(markError.message||'阅读状态暂时无法同步，请手动重试。');}
    finally{if(stamp===epoch.current){inFlight.current=false;setBusy('');}}
  }
  useEffect(()=>{
    if(!enabled||!showing||manualUnread||!latestId||busy||document.visibilityState!=='visible'||!document.hasFocus())return;
    if(read?.unread_count===0||lastAttempted.current===cid+':'+latestId)return;
    // Recheck after rendering/scrolling; an observer's previous result can be
    // stale when a newly arrived message pushes the bottom out of view.
    const frame=requestAnimationFrame(()=>{if(document.visibilityState==='visible'&&document.hasFocus()&&(visible!==undefined||currentlyVisible(ref.current)))mark(false,{automatic:true});});
    return()=>cancelAnimationFrame(frame);
  },[cid,latestId,enabled,showing,visible,manualUnread,busy,read?.unread_count,focusVersion]);
  if(!conversation)return null;
  return <section ref={ref} className={'conversation-read-state'+(unreadCount?' has-unread':'')} aria-label="店铺共享已读状态" title="工作台阅读记录由全体客服同步；微信平台回执以微信后台为准。">
    <div><CheckCheck size={15}/><span><strong>店铺共享已读</strong><small role="status">{unreadCount?unreadCount+' 条买家消息未读':'当前买家消息已读'}{read?.read_mark_kind==='unread'&&read.read_marked_name?' · '+read.read_marked_name+'标为未读':read?.last_read_name?' · 最近阅读：'+read.last_read_name:''}</small></span></div>
    <div className="read-state-actions"><button type="button" disabled={!enabled||!latestId||!!busy} onClick={()=>mark(false)}><MailOpen size={14}/>{busy==='read'?'同步中…':'标为已读'}</button><button type="button" disabled={!enabled||!latestId||!!busy} onClick={()=>mark(true)}><Mail size={14}/>{busy==='unread'?'同步中…':'标为未读'}</button></div>
    <small className="read-state-note">工作台阅读记录由全体客服同步；微信平台回执以微信后台为准。</small>
    {error&&<p role="alert">{error}</p>}
  </section>;
}

export default ReadStateControl;
