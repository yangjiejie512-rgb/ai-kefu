import React from 'react';
import { ChevronRight, MessagesSquare, Store, Users } from 'lucide-react';
import { inboxConversations,isSharedInboxScope,SHARED_INBOX_SCOPE } from './inbox-scope.mjs';
import './inbox.css';

export default function InboxNavigation({data,scope,onScope,handoffs,onRegister}){
  const channel=data.channels.find(channel=>channel.id===scope.platform);
  const account=data.accounts.find(account=>account.id===scope.accountId);
  const pendingIds=new Set(handoffs.map(conversation=>conversation.id));
  const countFor=accounts=>{
    const ids=new Set(accounts.map(account=>account.id));
    const conversations=data.conversations.filter(conversation=>ids.has(conversation.account_id));
    return {total:conversations.length,pending:conversations.filter(conversation=>pendingIds.has(conversation.id)).length,unread:conversations.reduce((sum,c)=>sum+(c.unread_count||0),0)};
  };
  const local=data.conversations.filter(conversation=>!conversation.account_id);
  const shared=isSharedInboxScope(scope),sharedCount=countFor(data.accounts);
  const sharedChannels=new Set(data.accounts.map(account=>account.platform)).size;
  const openShared=()=>onScope({...SHARED_INBOX_SCOPE});
  const sharedEntry=<button type="button" className="inbox-shared-entry" onClick={openShared}><Users size={22}/><span><strong>全店共享会话</strong><small>全部渠道 · {data.accounts.length} 个账号 · {sharedCount.total} 个会话</small><small>所有客服共用相同的聊天和处理记录，按渠道、账号查看也会同步。</small></span>{sharedCount.pending>0&&<em>{sharedCount.pending} 待人工</em>}<span className="inbox-shared-action">进入共享接待 <ChevronRight size={15}/></span></button>;
  const breadcrumbs=<nav className="inbox-breadcrumbs" aria-label="客服消息位置">
    <button type="button" onClick={openShared}>全店共享会话</button><ChevronRight size={14}/><button type="button" onClick={()=>onScope({platform:'',accountId:''})}>按渠道查看</button>
    {scope.platform&&!shared&&<><ChevronRight size={14}/>{scope.platform==='local'?<strong>本地测试</strong>:<button type="button" onClick={()=>onScope({platform:scope.platform,accountId:''})}>{channel?.name||'已登记渠道'}</button>}</>}
    {account&&<><ChevronRight size={14}/><strong>{account.name}</strong></>}
  </nav>;
  if(shared)return <section className="panel inbox-location inbox-shared-location">
    <div className="inbox-shared-heading"><div><Users size={24}/><span><strong>全店共享会话</strong><small>所有客服共用相同的聊天和处理记录</small></span></div><button type="button" className="button" onClick={()=>onScope({platform:'',accountId:''})}>按渠道 / 账号查看 <ChevronRight size={15}/></button></div>
    <div className="inbox-shared-summary"><span>{sharedChannels} 个渠道</span><span>{data.accounts.length} 个账号</span><span>{inboxConversations(data.conversations,SHARED_INBOX_SCOPE,data.accounts).length} 个会话</span><span>{sharedCount.unread} 条未读</span>{sharedCount.pending>0&&<em>{sharedCount.pending} 待人工</em>}</div>
    <p className="inbox-sharing-note">渠道和账号只是查看范围，切换后仍是同一份消息、负责人和处理记录。不同平台的买家会话分别保留。</p>
  </section>;
  if(scope.accountId)return <section className="panel inbox-location">
    {breadcrumbs}
    <div className="inbox-location-detail"><span><strong>{account?.name||'未分配账号的本地会话'}</strong><small>{account?'店铺账号 · '+(account.external_id||'平台编号待补充'):'已有测试会话保留在这里'}</small></span><span className="badge">{account?'全店共用记录':'本地测试'}</span></div>
    {account&&<p className="inbox-sharing-note">当前只查看这个账号；所有客服处理和修改的记录会同步到全店共享会话。</p>}
  </section>;
  if(scope.platform){
    const accounts=data.accounts.filter(account=>account.platform===scope.platform);
    return <section className="panel inbox-directory">
      {breadcrumbs}
      <div className="panel-title"><h2>{channel?.name} · 账号</h2><button className="button" onClick={()=>onRegister(scope.platform)}>添加账号</button></div>
      <p className="training-note">选择账号筛选客服消息。所有客服共用相同的聊天和处理记录。</p>
      <div className="inbox-grid">{accounts.map(account=>{
        const count=countFor([account]);
        return <button key={account.id} className="inbox-card" onClick={()=>onScope({platform:scope.platform,accountId:account.id})}>
          <Store size={21}/><strong>{account.name}</strong><small>{account.external_id||'平台店铺编号待补充'}</small>
          <span>{count.total} 个会话{count.unread>0&&<em>{count.unread} 条未读</em>}{count.pending>0&&<em>{count.pending} 待人工</em>}</span>
          <span className="inbox-card-status">待授权与接入验证</span><span className="inbox-card-link">进入客服消息 <ChevronRight size={15}/></span>
        </button>;
      })}</div>
      {!accounts.length&&<div className="inbox-empty"><Store size={24}/><p>这个渠道还没有登记账号</p><button className="button primary" onClick={()=>onRegister(scope.platform)}>登记第一个账号</button></div>}
    </section>;
  }
  return <section className="panel inbox-directory">
    {sharedEntry}
    <div className="panel-title"><h2>选择客服渠道</h2><span className="badge">渠道 → 账号 → 客服消息</span></div>
    <div className="inbox-grid">{data.channels.map(channel=>{
      const accounts=data.accounts.filter(account=>account.platform===channel.id),count=countFor(accounts);
      return <button className="inbox-card" key={channel.id} onClick={()=>onScope({platform:channel.id,accountId:''})}>
        <MessagesSquare size={22}/><strong>{channel.name}</strong><small>{accounts.length} 个账号 · {count.total} 个会话</small>
        {count.unread>0&&<em>{count.unread} 条未读</em>}{count.pending>0&&<em>{count.pending} 个会话待人工</em>}
        <span className="inbox-card-link">查看账号 <ChevronRight size={15}/></span>
      </button>;
    })}</div>
    {local.length>0&&<button className="inbox-local" onClick={()=>onScope({platform:'local',accountId:'unassigned'})}><MessagesSquare size={16}/><span>本地测试 / 未分配账号 <small>{local.length} 个会话</small></span>{local.some(conversation=>pendingIds.has(conversation.id))&&<em>有会话待人工</em>}<ChevronRight size={16}/></button>}
    <p className="training-note">渠道与账号可先建档。真实买家消息将在对应平台完成授权及收发验证后显示。</p>
  </section>;
}
