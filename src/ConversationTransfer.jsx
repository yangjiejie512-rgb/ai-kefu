import React,{useEffect,useId,useRef,useState} from 'react';
import {ArrowRightLeft,X} from 'lucide-react';
import {receptionStatusLabel} from './reception-status.mjs';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './conversation-transfer.css';

export default function ConversationTransfer({api,conversation,actor,agents=[],disabled=false,onChanged,onDialogChange}){
  const [open,setOpen]=useState(false),[target,setTarget]=useState(''),[busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(''),[error,setError]=useState(''),[confirmedVersion,setConfirmedVersion]=useState(null);
  const dialog=useRef(null),select=useRef(null),trigger=useRef(null),inFlight=useRef(false),generation=useRef(0),titleId=useId();
  const canTransfer=!!actor?.id&&!actor.legacyLocal&&conversation?.mode==='human'
    &&conversation.assigned_user_id===actor.id&&conversation.assignment_state!=='resolved'
    &&(confirmedVersion===null||conversation.assignment_version>=confirmedVersion);
  const teammates=agents.filter(agent=>agent.id!==actor?.id&&!agent.disabled&&['online','away'].includes(agent.status));
  const selected=teammates.find(agent=>agent.id===target);
  const visible=open&&canTransfer;

  useEffect(()=>()=>{generation.current++;},[]);
  useEffect(()=>{
    if(!visible)return;
    const element=dialog.current;
    element?.showModal();
    select.current?.focus();
    onDialogChange?.(true);
    return()=>{
      if(element?.open)element.close();
      trigger.current?.focus();
      onDialogChange?.(false);
    };
  },[visible,onDialogChange]);
  useEffect(()=>{if(!canTransfer)setOpen(false);},[canTransfer]);

  function close(){if(!inFlight.current){setOpen(false);setError('');}}
  useOutsideDismiss({ref:dialog,enabled:visible,disabled:busy,onDismiss:close});

  function begin(){setTarget('');setNotice('');setError('');setOpen(true);}

  async function transfer(event){
    event.preventDefault();
    if(inFlight.current||!visible||disabled||!selected)return;
    const stamp=generation.current;
    const expectedVersion=conversation.assignment_version??0;
    const recipient=selected.displayName||selected.username;
    const current=()=>generation.current===stamp;
    inFlight.current=true;
    setBusy(true);setError('');
    try{
      const result=await api('/conversations/'+encodeURIComponent(conversation.id)+'/assignment','POST',{
        action:'transfer',userId:selected.id,expectedVersion,
      });
      if(result?.assigned_user_id!==selected.id||result.assignment_kind!=='transfer'
        ||result.assignment_state!=='waiting'||result.assignment_version!==expectedVersion+1){
        throw new Error('暂未取得转交确认，请刷新后核对会话负责人。');
      }
      if(!current())return;
      setConfirmedVersion(result.assignment_version);
      setNotice('已转交给 '+recipient);
      setOpen(false);
      try{await onChanged?.();}
      catch{if(current())setNotice('已转交给 '+recipient+'，会话列表等待同步。');}
    }catch(failure){
      if(current())setError(failure.message||'暂时无法转交，请刷新后重试。');
    }finally{
      if(current()){inFlight.current=false;setBusy(false);}
    }
  }

  return <>
    {canTransfer&&<button ref={trigger} type="button" className="button" aria-haspopup="dialog" disabled={disabled||busy} onClick={begin}><ArrowRightLeft size={16}/>转交会话</button>}
    {notice&&conversation.assignment_version<=confirmedVersion&&<span className="conversation-transfer-notice" role="status">{notice}</span>}
    {!visible&&error&&<span className="conversation-transfer-error" role="alert">{error}</span>}
    {visible&&<dialog ref={dialog} className="conversation-transfer-dialog" aria-labelledby={titleId} onCancel={event=>{event.preventDefault();close();}}>
      <header><h2 id={titleId}>转交会话</h2><button type="button" className="icon-button" aria-label="关闭转交窗口" disabled={busy} onClick={close}><X size={18}/></button></header>
      <form onSubmit={transfer}>
        {teammates.length?<label htmlFor={titleId+'-select'}>转交给<select id={titleId+'-select'} ref={select} value={selected?target:''} disabled={busy||disabled} onChange={event=>{setTarget(event.target.value);setError('');}} required>
          <option value="">选择接待客服</option>
          {teammates.map(agent=><option key={agent.id} value={agent.id}>{agent.displayName||agent.username} · {receptionStatusLabel(agent.status)}</option>)}
        </select></label>:<p role="status">暂无在线或挂机的其他客服。</p>}
        {error&&<p className="conversation-transfer-error" role="alert">{error}</p>}
        <footer><button type="button" className="button" disabled={busy} onClick={close}>取消</button><button className="button primary" type="submit" disabled={busy||disabled||!selected}>{busy?'正在转交…':'确认转交'}</button></footer>
      </form>
    </dialog>}
  </>;
}
