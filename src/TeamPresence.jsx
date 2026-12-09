import React from 'react';
import {Users} from 'lucide-react';
import './team-presence.css';
import AgentAvatar from './AgentAvatar.jsx';
import {agentReceptionStatus,isExplicitlyOffline,receptionStatusLabel} from './reception-status.mjs';
import './reception-status.css';
export default function TeamPresence({api,agents=[],actor}){
  if(!actor?.id||actor.legacyLocal)return null;
  const members=agents.filter(a=>!a.disabled),counts={online:0,away:0,offline:0};
  members.forEach(agent=>counts[agentReceptionStatus(agent)]++);
  return <details className="team-presence">
    <summary><Users size={16}/><strong>店铺人员</strong><span className="team-presence-counts"><b>{counts.online} 在线</b><b className="away">· {counts.away} 挂机</b><b>· {counts.offline} 离线</b></span></summary>
    <div className="team-presence-list">{members.map(agent=>{
      const status=agentReceptionStatus(agent),description=status==='online'?'自动接入新会话':status==='away'?'可手动转入':isExplicitlyOffline(agent)?'停止接待':'连接已离线';
      return <article key={agent.id}><i className={status} aria-label={receptionStatusLabel(status)}/><AgentAvatar api={api} userId={agent.id} name={agent.displayName||agent.username} avatar={agent.avatar} size={30}/><span><strong>{agent.displayName||agent.username}{agent.id===actor.id?'（我）':''}</strong><small>用户ID：{agent.userId||agent.username}</small></span><span className={'team-person-state reception-'+status}>{receptionStatusLabel(status)}<small>{description}</small></span></article>;
    })}</div>
    <p>在线自动分配新会话；挂机不自动分配，但可手动转入，已有会话保留。离线停止新接待；关闭页面或断网后约90秒内显示离线。</p>
  </details>;
}
