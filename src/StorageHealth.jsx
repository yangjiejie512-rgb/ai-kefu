import React,{useEffect,useMemo,useState} from 'react';
import {AlertCircle,Clock,Database,HardDrive,RefreshCw,ShieldCheck} from 'lucide-react';
import {chatTimestamp} from './chat-timestamp.mjs';
import {formatStorageBytes,formatStoragePercent,storageLevelLabel,storageHealthResource,storageHealthView,storageAlert} from './storage-health-view.mjs';
import './storage-health.css';
import ChatRetention from './ChatRetention.jsx';

const when=value=>value?chatTimestamp(value).label:'尚无记录';
function useStorageHealth(api,owner){
  const resource=useMemo(()=>storageHealthResource(api,owner?'owner':'staff'),[api,owner]);
  const [observed,setObserved]=useState(()=>({resource,snapshot:resource.getSnapshot()}));
  useEffect(()=>{let active=true;const stop=resource.subscribe(snapshot=>{if(active)setObserved({resource,snapshot});});return()=>{active=false;stop();};},[resource]);
  const snapshot=observed.resource===resource?observed.snapshot:resource.getSnapshot();
  let view=null;if(snapshot.data)try{view=storageHealthView(snapshot.data,{owner});}catch{}
  return {...snapshot,view,refresh:resource.refresh};
}

export function StorageHealthAlert({api,owner=false}){
  const {view,loading,error,refresh}=useStorageHealth(api,owner),alert=storageAlert(view,{owner});
  if(!alert)return null;
  return <section className={'storage-health-alert '+alert.tone} aria-label="服务器容量与备份提醒" role="status">
    <AlertCircle size={17}/><div><strong>{alert.title}</strong><p>{error||(!view&&loading?'正在读取容量与备份状态，请稍候。':alert.message)}</p>{view&&<small>状态读取时间：{when(view.checkedAt)}{loading?' · 正在刷新…':''}</small>}</div>
    <button type="button" className="button" disabled={loading} onClick={refresh}><RefreshCw size={14} className={loading?'spin':''}/>刷新状态</button>
  </section>;
}

export default function StorageHealth({api}){
  const {view,loading,error,refresh}=useStorageHealth(api,true),disk=view?.disk,backup=view?.backup,alert=storageAlert(view,{owner:true});
  return <section className="panel storage-health" aria-label="存储与备份">
    <header className="storage-health-heading"><h2><HardDrive size={19}/>存储与备份</h2><button type="button" className="button" disabled={loading} onClick={refresh}><RefreshCw size={14} className={loading?'spin':''}/>{loading?'正在读取…':'刷新状态'}</button></header>
    <p className="storage-health-note">容量达到80%提前提醒，达到90%提示尽快处理。每45秒读取一次；这里只查看状态，不会删除数据、扩容或扣费。</p>
    {error&&<p role="alert" className="storage-health-error">{error}</p>}
    {!view&&loading&&<p role="status" className="storage-health-note">正在读取容量与备份状态…</p>}
    {view&&<>
      <div className={'storage-health-disk-state '+view.state}><strong>磁盘状态：{storageLevelLabel(view.state)}</strong><span>读取时间：{when(view.checkedAt)}</span></div>
      {view.stale&&<p className="storage-health-error">本次容量数据已过期或时间无法核实，请刷新；不能据此确认磁盘健康。</p>}
      <dl className="storage-health-metrics"><div><dt>磁盘总容量</dt><dd>{formatStorageBytes(disk?.totalBytes)}</dd></div><div><dt>已使用</dt><dd>{formatStorageBytes(disk?.usedBytes)}</dd></div><div><dt>服务可用空间</dt><dd>{formatStorageBytes(disk?.availableBytes)}</dd></div><div><dt>容量使用率</dt><dd>{formatStoragePercent(disk?.usedPercent)}</dd></div><div><dt>文件数量空间使用率（inode）</dt><dd>{formatStoragePercent(disk?.inodes?.usedPercent)}</dd></div></dl>
      <small className="storage-health-note">本页GB按1024³字节折算。文件数量空间耗尽也会导致写入失败，即使还剩磁盘容量。</small>
      <div className="storage-health-backups"><h3><Database size={16}/>备份与恢复验证</h3>
        <dl className="storage-health-backup-list"><div><dt>每日备份计划</dt><dd>{backup?.scheduleState==='enabled'?backup.daily&&backup.daily!=='每日'?'已启用 · 每日'+backup.daily+'（中国时间）':'已启用':backup?.scheduleState==='disabled'?'尚未启用':'状态未确认'}{backup?.scheduleState==='enabled'&&backup?.nextRunAt&&<small>下次计划：{when(backup.nextRunAt)}</small>}</dd></div>
          <div className={backup?.backupFresh?'confirmed':'attention'}><dt>最近备份</dt><dd>{backup?.backupLabel||'状态未确认'}<small>成功完成时间：{when(backup?.completedAt)}</small></dd></div>
          <div className={backup?.remoteCurrent?'confirmed':'attention'}><dt>独立离机存储</dt><dd>{backup?.remoteLabel||'状态未确认'}<small>上传确认时间：{when(backup?.uploadedAt)}</small></dd></div>
          <div className={backup?.restoreFresh?'confirmed':'attention'}><dt>恢复验证</dt><dd>{backup?.restoreLabel||'状态未确认'}<small>验证时间：{when(backup?.restoreAt)}</small></dd></div></dl>
        <p className="storage-health-note"><ShieldCheck size={14}/>备份完成、离机确认和恢复验证分别显示；一次历史验证通过，不等于此后每一份备份都已验证。</p>
        {backup?.chainConfirmed&&<p className="storage-health-chain-confirmed">后台已确认最近同一份备份完成离机存储与恢复验证。</p>}
        <p className="storage-health-maintenance"><Clock size={14}/>每日03:30（中国时间）的协调备份维护可能让接待暂停片刻，并非零停机。是否已启用及下次运行时间，以以上计划状态为准。</p>
      </div>
      {alert&&<p className={'storage-health-summary '+alert.tone}>{alert.message}</p>}
      {view.warnings.length>0&&<ul className="storage-health-warnings">{view.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}
    </>}
    <ChatRetention api={api}/>
    <details className="storage-health-help"><summary>空间紧张或满盘时怎么办</summary><ol>
      <li>80%时核对备份并安排容量；90%时先暂停非必需的大附件上传和批量导出，尽快安排扩容。</li>
      <li>已满时暂停增加占用的备份和大文件任务，由维护人员检查容量及inode；必要时短暂停止业务写入。不要删除聊天、售后凭证、数据库或其WAL文件。</li>
      <li>轻量服务器系统盘通过升级更大套餐扩容，可能需要关机；数据盘可单独扩容，但要完成分区和文件系统扩展。费用和维护时间由店主确认。</li>
      <li>只迁移已经确认能从独立存储恢复的旧备份或经过核对的缓存；恢复服务后检查历史数据、消息和只读订单查询，再补做备份验证。</li>
    </ol><p>独立存储未配置时不会显示为已启用；存储和恢复工具由维护人员配置，本页没有购买或自动清理入口。</p></details>
  </section>;
}
