const statuses=new Set(['online','away','offline']);

// The preference survives a dropped connection. `status` is the server's
// effective state and also accounts for expired sessions and heartbeats.
export function agentReceptionPreference(agent){
  if(statuses.has(agent?.receptionStatus))return agent.receptionStatus;
  if(agent?.lastSeen&&typeof agent.available==='boolean')return agent.available?'online':'away';
  return 'online';
}

export function agentReceptionStatus(agent){
  if(!agent||agent.disabled)return 'offline';
  if(statuses.has(agent.status))return agent.status;
  if(!agent.online)return 'offline';
  return agentReceptionPreference(agent);
}

export function isExplicitlyOffline(agent){return agent?.receptionStatus==='offline';}
export function receptionStatusLabel(status){return {online:'在线',away:'挂机',offline:'离线'}[status]||'离线';}
export function receptionStatusDescription(status){
  return {
    online:'自动接入新会话',
    away:'不自动接入，可手动转入',
    offline:'停止新接待；切换状态后可回复',
  }[status]||'连接已离线';
}
