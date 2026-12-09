import React,{useEffect,useMemo,useState} from 'react';
import {Clock,RefreshCw} from 'lucide-react';
import {chatTimestamp} from './chat-timestamp.mjs';
import {chatRetentionHealthView,chatRetentionResource,formatRetentionBytes} from './chat-retention-view.mjs';

const when=value=>value?chatTimestamp(value).label:'尚无记录';
const amount=value=>Number.isSafeInteger(value)&&value>=0?value.toLocaleString('zh-CN'):'未取得';
const percentage=value=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:2})+'%':'待核实';
export function ChatRetentionDetails({view}){
  return <>
    <p className={'storage-health-summary '+(view.state==='enabled'?'confirmed':view.state==='blocked'?'warning':'unknown')} role="status"><strong>{view.label}</strong>{view.reason&&<><br/>{view.reason}</>}</p>
    <dl className="storage-health-backup-list">
      <div><dt>最近检查的硬盘使用率</dt><dd>{percentage(view.capacity.usedPercent)}<small>检查时间：{when(view.capacity.checkedAt)}</small></dd></div>
      <div><dt>自动清理触发线</dt><dd>80%<small>{view.capacity.label}</small></dd></div>
      <div><dt>服务器清理计划</dt><dd>{view.scheduleState==='enabled'?'已启用':view.scheduleState==='disabled'?'尚未启用':'状态未确认'}<small>下次检查：{when(view.nextRunAt)}</small></dd></div>
      <div><dt>上次执行结果</dt><dd>{view.lastRun.label}<small>完成时间：{when(view.lastRun.completedAt)}</small></dd></div>
      <div><dt>已清理聊天消息</dt><dd>{amount(view.lastRun.deletedMessages)} 条</dd></div>
      <div><dt>已清理聊天附件</dt><dd>{amount(view.lastRun.deletedAttachments)} 个</dd></div>
      <div><dt>暂不清理的会话</dt><dd>{amount(view.lastRun.protectedConversations)} 个</dd></div>
      {view.lastRun.diskReclaimedBytes!==null&&<div><dt>已确认释放的磁盘空间</dt><dd>{formatRetentionBytes(view.lastRun.diskReclaimedBytes)}</dd></div>}
    </dl>
    {view.cutoffAt&&<p className="storage-health-note">最近一次清理的时间界限：{when(view.cutoffAt)}。只处理早于此时间且符合已结束条件的聊天。</p>}
    <small className="storage-health-note">状态读取时间：{when(view.checkedAt)}</small>
  </>;
}

// This component is mounted only in the owner's StorageHealth panel. The
// dedicated GET still enforces that role on the server and cannot run cleanup.
export default function ChatRetention({api}){
  const resource=useMemo(()=>chatRetentionResource(api),[api]);
  const [observed,setObserved]=useState(()=>({resource,snapshot:resource.getSnapshot()}));
  useEffect(()=>{let active=true;const stop=resource.subscribe(snapshot=>{if(active)setObserved({resource,snapshot});});return()=>{active=false;stop();};},[resource]);
  const snapshot=observed.resource===resource?observed.snapshot:resource.getSnapshot();
  let view=null;if(snapshot.data)try{view=chatRetentionHealthView(snapshot.data);}catch{}
  return <section className="storage-health-backups" aria-label="历史聊天自动清理">
    <header className="storage-health-heading"><h3><Clock size={16}/>历史聊天自动清理</h3><button type="button" className="button" disabled={snapshot.loading} onClick={resource.refresh}><RefreshCw size={14} className={snapshot.loading?'spin':''}/>刷新清理状态</button></header>
    <p className="storage-health-note">保留最近两个月的内容；服务器每日检查硬盘，使用率达到80%才清理，低于80%不删除聊天。达到触发线时，也只永久清理两个月之前且已结束的聊天及聊天附件。订单与买家关联、售后及退款处理记录、商品资料和已审核设置保留；未处理、待人工或有待发消息的会话暂不清理。</p>
    <p className="storage-health-note">关联订单、售后或客服学习的对话会继续保留；系统也会保留必要的末条记录与引用。实际清理数量以执行结果为准。</p>
    <p className="storage-health-note">本次清理不生成归档；清除后本系统无法再直接查看原聊天与附件。</p>
    {snapshot.error&&<p className="storage-health-error" role="alert">{snapshot.error}</p>}
    {!view&&!snapshot.error&&<p className="storage-health-note" role="status">{snapshot.loading?'正在读取服务器清理状态…':'尚未取得服务器清理状态，不能确认清理已启用。'}</p>}
    {view&&<ChatRetentionDetails view={view}/>}
  </section>;
}
