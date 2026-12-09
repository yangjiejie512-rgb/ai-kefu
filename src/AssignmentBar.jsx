import React,{useEffect,useRef,useState} from 'react';
import {Hand,UserCheck,Users} from 'lucide-react';
import './assignment.css';
import AgentAvatar from './AgentAvatar.jsx';
import OwnNicknameEditor from './OwnNicknameEditor.jsx';
import {agentReceptionPreference,agentReceptionStatus,isExplicitlyOffline,receptionStatusLabel,receptionStatusDescription} from './reception-status.mjs';
import './reception-status.css';

export function assignmentConversations(conversations,scope,actorId){
  if(scope==='unread')return conversations.filter(c=>c.unread_count>0);
  if(scope==='mine')return conversations.filter(c=>c.assigned_user_id===actorId&&c.assignment_state!=='resolved');
  if(scope==='queue')return conversations.filter(c=>!c.assigned_user_id&&(c.assignment_state==='waiting'||c.mode==='human'));
  return conversations;
}
export function AssignmentFilters({scope='all',onScope,conversations=[],actor}){
  if(!actor?.id)return null;
  return <div className="assignment-filters" aria-label="按接待人员筛选会话">{[['all','全部会话'],['unread','未读会话'],['mine','我的会话'],['queue','待分配']].map(([id,label])=><button type="button" key={id} className={scope===id?'selected':''} onClick={()=>onScope(id)}>{label}<span>{assignmentConversations(conversations,id,actor.id).length}</span></button>)}</div>;
}

// Mount once in the signed-in workspace, rather than once for every chat. A
// closed/disconnected tab stops sending heartbeats and expires server-side.
export function AgentPresence({api,actor,agents=[],onChanged}){
  const own=agents.find(a=>a.id===actor?.id);
  const ownName=own?.displayName||actor?.displayName||actor?.username;
  const [status,setStatus]=useState(()=>agentReceptionPreference(own)),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const onChangedRef=useRef(onChanged),inFlight=useRef(false),changing=useRef(false),mutation=useRef(0),acknowledgedAt=useRef(0),actorId=useRef(actor?.id);
  actorId.current=actor?.id;
  onChangedRef.current=onChanged;
  useEffect(()=>{mutation.current++;changing.current=false;acknowledgedAt.current=0;setBusy(false);setError('');setStatus(agentReceptionPreference(own));return()=>{mutation.current++;changing.current=false;};},[actor?.id]);
  useEffect(()=>{
    // A request started before a status change must not temporarily restore
    // its older state. Subsequent snapshots from another tab remain shared.
    const seen=Date.parse(own?.lastSeen||'')||0;
    if(!changing.current&&seen>=acknowledgedAt.current)setStatus(agentReceptionPreference(own));
  },[actor?.id,own?.receptionStatus,own?.available,own?.lastSeen]);
  useEffect(()=>{
    if(!actor?.id||actor.legacyLocal)return;
    let active=true;
    async function beat(){
      if(inFlight.current)return;inFlight.current=true;
      try{await api('/agents/presence','POST',{});if(active){if(!changing.current)setError('');await onChangedRef.current?.();}}
      catch(e){if(active)setError(e.message);}finally{inFlight.current=false;}
    }
    beat();const timer=setInterval(beat,25_000);
    const resume=()=>{if(document.visibilityState==='visible')beat();};
    window.addEventListener('online',beat);document.addEventListener('visibilitychange',resume);
    return()=>{active=false;clearInterval(timer);window.removeEventListener('online',beat);document.removeEventListener('visibilitychange',resume);};
  },[actor?.id,api]);
  async function change(value){
    if(changing.current||!['online','away','offline'].includes(value))return;
    const previous=status,uid=actor?.id,stamp=++mutation.current;
    changing.current=true;setStatus(value);setBusy(true);setError('');let saved=false;
    const current=()=>stamp===mutation.current&&uid===actorId.current;
    try{
      const result=await api('/agents/presence','POST',{status:value});saved=true;
      if(!current())return;
      acknowledgedAt.current=Date.parse(result?.agent?.lastSeen||'')||Date.now();
      setStatus(result?.agent?agentReceptionPreference(result.agent):value);
      await onChangedRef.current?.();
    }catch(e){if(current()){if(!saved)setStatus(previous);setError(saved?'状态已保存，列表暂未刷新：'+e.message:e.message);}}
    finally{if(current()){changing.current=false;setBusy(false);}}
  }
  if(!actor?.id||actor.legacyLocal)return null;
  return <section className={'agent-presence reception-'+status} aria-label="我的人工接待状态">
    <AgentAvatar api={api} userId={actor.id} name={ownName} avatar={own?.avatar} size={28}/>
    <span><span className="agent-name-line"><strong>{ownName}</strong><OwnNicknameEditor api={api} user={{...actor,displayName:ownName}} onChanged={onChanged}/></span><small>{receptionStatusLabel(status)} · {receptionStatusDescription(status)}</small></span>
    <label className="agent-status-picker" title={receptionStatusDescription(status)}><i className={'reception-status-dot '+status} aria-hidden="true"/><select className="agent-status-select" aria-label="我的接待状态" value={status} disabled={busy} onChange={event=>change(event.target.value)}><option value="online">在线</option><option value="away">挂机</option><option value="offline">离线</option></select></label>
    {error&&<p role="status">接待状态同步失败：{error}</p>}
  </section>;
}

export default function AssignmentBar({api,conversation,actor,agents=[],onChanged}){
  const [target,setTarget]=useState(conversation?.assigned_user_id||''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const currentId=useRef(conversation?.id);currentId.current=conversation?.id;
  useEffect(()=>{setBusy(false);},[conversation?.id]);
  useEffect(()=>{setTarget(conversation?.assigned_user_id||'');setError('');},[conversation?.id,conversation?.assigned_user_id]);
  if(!conversation||!actor?.id||actor.legacyLocal)return null;
  const owner=actor.role==='owner',mine=conversation.assigned_user_id===actor.id,assigned=!!conversation.assigned_user_id;
  const assignedAgent=agents.find(a=>a.id===conversation.assigned_user_id),name=conversation.assigned_name||assignedAgent?.displayName||'原接待客服';
  const active=agents.filter(agent=>!agent.disabled),ownOffline=isExplicitlyOffline(agents.find(agent=>agent.id===actor.id));
  const assignedStatus=agentReceptionStatus(assignedAgent),targetAgent=active.find(agent=>agent.id===target),targetOffline=isExplicitlyOffline(targetAgent);
  const assignedNote=assigned?(mine?(ownOffline?'你已离线，切换为在线或挂机后可回复':assignedStatus==='away'?'挂机中，已有会话保留，也可接收人工转入':'这段会话由你负责，接管后可回复'):assignedStatus==='away'?'接待客服正在挂机，仍可手动转入':assignedStatus==='online'?'已分配给其他客服，请避免重复接待':'接待客服当前离线，可由店主重新分配'):(ownOffline?'你已离线，切换为在线或挂机后可认领':'可自行认领，或由店主指定接待人');
  async function act(action,userId){
    if(busy)return;
    if(action==='claim'&&ownOffline){setError('请先切换为在线或挂机，再认领会话。');return;}
    if(action==='assign'&&(!targetAgent||targetOffline)){setError('这位客服已离线，请选择在线或挂机中的客服。');return;}
    const cid=conversation.id;setBusy(true);setError('');
    try{await api('/conversations/'+encodeURIComponent(cid)+'/assignment','POST',{action,userId,expectedVersion:conversation.assignment_version||0});await onChanged?.();}
    catch(e){if(currentId.current===cid)setError(e.message);}finally{if(currentId.current===cid)setBusy(false);}
  }
  return <section className="conversation-assignment" aria-label="当前会话接待归属">
    <div className="assignment-owner">
      {assigned?<AgentAvatar api={api} userId={conversation.assigned_user_id} name={name} avatar={conversation.assigned_avatar??assignedAgent?.avatar} size={32}/>:<UserCheck size={17}/>}
      <span><strong>{assigned?'接待客服：'+name:'待分配 · 还没有接待客服'}{assigned&&<span className={'assignment-reception-state '+assignedStatus}><i className={'reception-status-dot '+assignedStatus} aria-hidden="true"/>{receptionStatusLabel(assignedStatus)}</span>}</strong><small>{assignedNote}</small></span>
    </div>
    <div className="assignment-actions">
      {!assigned&&<button type="button" className="button" disabled={busy||ownOffline} title={ownOffline?'先切换为在线或挂机后可认领':undefined} onClick={()=>act('claim')}><Hand size={15}/>认领会话</button>}
      {assigned&&(mine||owner)&&<button type="button" className="button" disabled={busy} onClick={()=>act('release')}>释放到待分配</button>}
      {owner&&<><label><span className="assignment-select-label">指定接待客服</span>
        <select aria-label="指定接待客服" disabled={busy} value={target} onChange={event=>setTarget(event.target.value)}>
          <option value="">选择客服账号</option>
          {active.map(agent=><option key={agent.id} value={agent.id} disabled={isExplicitlyOffline(agent)}>{agent.displayName||agent.username} · {receptionStatusLabel(agentReceptionStatus(agent))}</option>)}
        </select>
        {targetAgent&&<span className="assignment-target-preview"><AgentAvatar api={api} userId={target} name={targetAgent.displayName||targetAgent.username} avatar={targetAgent.avatar} size={22}/><span>{targetAgent.displayName||targetAgent.username}</span><small className={'assignment-target-state '+agentReceptionStatus(targetAgent)}>{receptionStatusLabel(agentReceptionStatus(targetAgent))}{agentReceptionStatus(targetAgent)==='away'?' · 可手动转入':''}</small></span>}
      </label><button type="button" className="button" disabled={busy||!targetAgent||targetOffline||target===conversation.assigned_user_id} onClick={()=>act('assign',target)}><Users size={15}/>分配</button></>}
    </div>
    {error&&<p role="alert">{error}</p>}
  </section>;
}

// Compatibility wrapper for a parent that keeps all assignment controls in its
// conversation view. Prefer mounting AgentPresence once at workspace level.
export function AssignmentControls({api,actor,agents,onChanged,scope,filter,onScope,onFilter,conversations}){
  return <><AgentPresence api={api} actor={actor} agents={agents} onChanged={onChanged}/><AssignmentFilters scope={scope||filter||'all'} onScope={onScope||onFilter} conversations={conversations} actor={actor}/></>;
}
