import React, {useEffect,useRef,useState} from 'react';
import {BellRing,Volume2,VolumeX,ArrowRight,Hand,X,LoaderCircle,CheckCircle2} from 'lucide-react';
import {createReminderSound} from './reminder-sound.mjs';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './handoff-alerts.css';

export default function HandoffAlerts({handoffs,onOpen,onTakeover,blocked=false,paused=false,titleOverride}){
  const [open,setOpen]=useState(false),[focusedId,setFocusedId]=useState('');
  const [soundOn,setSoundOn]=useState(false),[soundBusy,setSoundBusy]=useState(false),[soundError,setSoundError]=useState('');
  const [accepting,setAccepting]=useState(false),[actionError,setActionError]=useState('');
  const dialog=useRef(null),seen=useRef(new Set()),speaker=useRef(null),soundAction=useRef(false);
  useOutsideDismiss({ref:dialog,enabled:open&&handoffs.length>0&&!blocked&&!paused,disabled:accepting,onDismiss:()=>setOpen(false)});
  const baseTitle=useRef(document.title);
  if(!speaker.current)speaker.current=createReminderSound(()=>{
    const Audio=window.AudioContext||window.webkitAudioContext;
    if(!Audio)throw new Error('此浏览器不支持提示音；弹窗和醒目提示仍可使用。');
    return new Audio();
  });
  const eventKey=JSON.stringify(handoffs.map(h=>[h.id,h.messageId]));
  const focused=handoffs.find(h=>h.id===focusedId)||handoffs[0];
  const isTransfer=focused?.kind==='transfer';
  const focusedLabel=isTransfer?'同事转交 · 待处理':{
    invoice:'发票问题 · 必须人工接手',
    'after-sales':'售后问题 · 必须人工接手',
    manual:'等待人工接管',
  }[focused?.handoffCategory]||(focused?.kind==='request'?'买家主动要求人工':'AI 需要人工协助');

  useEffect(()=>{
    if(!handoffs.length){setOpen(false);return;}
    if(blocked||paused)return;
    const fresh=handoffs.filter(h=>!seen.current.has(h.id+':'+h.messageId));
    if(fresh.length){
      handoffs.forEach(h=>seen.current.add(h.id+':'+h.messageId));
      setFocusedId(fresh[0].id);setOpen(true);
    }
  },[eventKey,blocked,paused]);
  useEffect(()=>{
    const show=open&&handoffs.length>0&&!blocked;
    if(show&&!dialog.current.open)dialog.current.showModal();
    if(!show&&dialog.current.open)dialog.current.close();
  },[open,eventKey,blocked,paused]);
  useEffect(()=>{if(paused)setOpen(false);},[paused]);
  useEffect(()=>{
    document.title=titleOverride??(!paused&&handoffs.length?`【${handoffs.length} 条待人工】${baseTitle.current}`:baseTitle.current);
    return()=>{document.title=baseTitle.current;};
  },[handoffs.length,paused,titleOverride]);
  useEffect(()=>{
    if(!soundOn||!handoffs.length||paused)return;
    const play=()=>{
      if(!speaker.current.play()){
        setSoundOn(false);setSoundError('提示音被浏览器暂停，请点击“开启声音提醒”重新启用。');
      }
    };
    play();
    const timer=setInterval(play,30000);
    return()=>{clearInterval(timer);speaker.current.silence();};
  },[soundOn,eventKey,paused]);
  useEffect(()=>()=>{speaker.current.dispose();},[]);

  async function toggleSound(){
    if(soundAction.current)return;
    setSoundError('');
    if(soundOn){speaker.current.disable();setSoundOn(false);return;}
    soundAction.current=true;setSoundBusy(true);
    try{
      await speaker.current.enable();
      if(!handoffs.length&&!speaker.current.play())throw new Error('提示音暂时无法播放，请检查浏览器声音设置。');
      setSoundOn(true);
    }catch(error){speaker.current.disable();setSoundOn(false);setSoundError(error.message||'提示音暂时无法播放。');}
    finally{soundAction.current=false;setSoundBusy(false);}
  }
  function showReminder(){setFocusedId(handoffs[0]?.id||'');setOpen(true);}
  function enter(id){setOpen(false);onOpen(id);}
  async function accept(){
    if(accepting||!focused)return;
    setAccepting(true);setActionError('');
    try{await onTakeover(focused.id,focused.kind);setOpen(false);}catch(error){setActionError(error.message||(isTransfer?'接收转交失败，请重试。':'接管失败，请重试。'));}finally{setAccepting(false);}
  }
  const soundControls=<div className="sound-controls"><button type="button" className={'button sound-toggle '+(soundOn?'sound-active':'')} disabled={soundBusy} aria-pressed={soundOn} onClick={toggleSound}>{soundBusy?<LoaderCircle size={16} className="spin"/>:soundOn?<Volume2 size={16}/>:<VolumeX size={16}/>} {soundOn?'关闭声音提醒':'开启声音提醒'}</button><span>{paused?'离线中提醒已暂停；切换在线或挂机后恢复':soundOn?'本页已开启 · 待处理时约每 30 秒提示':'声音默认关闭，点击开启后会试听一次'}</span></div>;
  return <>
    {handoffs.length===0?<details className="handoff-idle-settings"><summary><CheckCircle2 size={17}/><strong>{paused?'离线 · 提醒暂停':'人工提醒已就绪'}</strong><span>提醒设置</span></summary>{soundControls}{soundError&&<p role="alert" className="sound-error">{soundError}</p>}</details>:<section className={'handoff-alert prominent '+(!handoffs.length?'no-pending':'')} aria-label="待人工处理提醒">
      <div className="handoff-heading"><div className="alert-symbol">{handoffs.length?<BellRing size={25}/>:<CheckCircle2 size={21}/>}</div><div className="alert-summary"><strong role="status">{handoffs.length?`请及时接待 · ${handoffs.length} 个会话等待人工`:'人工提醒已就绪'}</strong><p>{handoffs.length?'打开会话开始处理。关闭弹窗不会清除待办。':'买家要求人工或 AI 建议人工处理时，将弹窗提醒。'}</p></div>{handoffs.length>0&&<button type="button" className="button alert-open" onClick={showReminder}>查看提醒 <ArrowRight size={16}/></button>}</div>
      {soundControls}
      {soundError&&<p className="sound-error" role="alert">{soundError}</p>}
      {handoffs.length>0&&<div className="handoff-items">{handoffs.map(c=><div key={c.id} className="handoff-item"><div><strong>{c.buyer}</strong><span>{c.reason}</span></div><button type="button" className="button" aria-label={'进入待处理会话：'+c.buyer} onClick={()=>enter(c.id)}>进入会话 <ArrowRight size={14}/></button></div>)}</div>}
    </section>}
    {handoffs.length>0&&!paused&&<button type="button" className="handoff-floating" aria-label="打开待人工提醒" onClick={showReminder}><BellRing size={21}/><span>待人工 <strong>{handoffs.length}</strong></span></button>}
    <dialog ref={dialog} className="handoff-dialog" role="alertdialog" aria-labelledby="handoff-dialog-title" aria-describedby="handoff-dialog-description" onCancel={e=>{e.preventDefault();if(!accepting)setOpen(false);}}>
      <header><span className="urgent-label"><BellRing size={16}/> 人工接待提醒</span><button type="button" className="icon-button" aria-label="关闭人工提醒弹窗" disabled={accepting} onClick={()=>setOpen(false)}><X size={20}/></button></header>
      <div className="dialog-alarm-icon"><BellRing size={34}/></div>
      <h2 id="handoff-dialog-title">有会话需要你接待</h2>
      <p id="handoff-dialog-description">当前有 <strong>{handoffs.length}</strong> 个会话等待人工处理</p>
      {paused&&<p className="handoff-paused-note" role="status">当前已离线，仅查看待办。切换为在线或挂机后可接管。</p>}
      {focused&&<div className="urgent-conversation"><span>{focusedLabel}</span><h3>{focused.buyer}</h3><p>{focused.reason}</p></div>}
      <div className="dialog-sound">{soundControls}{soundError&&<p className="sound-error" role="alert">{soundError}</p>}</div>
      {actionError&&<p className="sound-error" role="alert">{actionError}</p>}
      <div className="urgent-actions"><button type="button" className="button" disabled={accepting} onClick={()=>setOpen(false)}>稍后处理</button><button type="button" className="button accept-handoff" disabled={accepting||!focused||paused} onClick={accept}>{accepting?<LoaderCircle size={17} className="spin"/>:<Hand size={17}/>} {isTransfer?'开始处理':'立即接管'}</button></div>
      <p className="alert-limit">稍后处理只关闭弹窗，待办仍保留。会话显示接待负责人；接管后由人工处理。</p>
    </dialog>
  </>;
}
