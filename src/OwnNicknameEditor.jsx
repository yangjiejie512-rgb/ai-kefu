import React,{useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Pencil,X} from 'lucide-react';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './own-nickname.css';

// Use the self-only endpoint so this shortcut never chooses another user's ID.
export default function OwnNicknameEditor({api,user,onChanged}){
  const [open,setOpen]=useState(false),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const dialog=useRef(),input=useRef(),trigger=useRef(),epoch=useRef(0),saving=useRef(false),titleId=useId();
  useOutsideDismiss({ref:dialog,enabled:open,disabled:busy,onDismiss:()=>{if(!saving.current)setOpen(false);}});
  useEffect(()=>{epoch.current++;setOpen(false);setBusy(false);saving.current=false;setError('');return()=>{epoch.current++;};},[user?.id]);
  useEffect(()=>{
    if(!open)return;
    const element=dialog.current;
    if(element&&!element.open)element.showModal();
    input.current?.focus();input.current?.select();
    return()=>{if(element?.open)element.close();trigger.current?.focus();};
  },[open]);
  function show(){setDraft(user?.displayName||user?.username||'');setError('');setOpen(true);}
  async function save(event){
    event.preventDefault();if(saving.current)return;
    const value=draft.trim();if(!value){setError('请输入昵称。');return;}
    const stamp=epoch.current;saving.current=true;setBusy(true);setError('');let saved=false;
    try{
      await api('/access/profile','PUT',{displayName:value});saved=true;
      if(stamp!==epoch.current)return;
      await onChanged?.();
      if(stamp===epoch.current)setOpen(false);
    }catch(e){if(stamp===epoch.current)setError(saved?'昵称已保存，列表暂未同步，请稍后刷新。':e.message||'昵称保存失败，请重试。');}
    finally{if(stamp===epoch.current){saving.current=false;setBusy(false);}}
  }
  if(!user?.id||user.legacyLocal)return null;
  return <><button ref={trigger} type="button" className="own-nickname-trigger" onClick={show} aria-haspopup="dialog" title="修改我在店铺里显示的昵称"><Pencil size={12}/><span>修改昵称</span></button>
    {open&&createPortal(<dialog ref={dialog} className="own-nickname-dialog" aria-labelledby={titleId} onCancel={event=>{event.preventDefault();if(!saving.current)setOpen(false);}}>
      <section><header><h2 id={titleId}>修改我的昵称</h2><button type="button" aria-label="关闭昵称设置" disabled={busy} onClick={()=>setOpen(false)}><X size={19}/></button></header>
        <p>昵称会显示给全店同事，用于识别会话负责人。登录用户ID保持不变。</p>
        <form onSubmit={save}><label htmlFor={titleId+'-input'}>我的昵称</label><input ref={input} id={titleId+'-input'} value={draft} onChange={event=>setDraft(event.target.value)} maxLength="80" required disabled={busy}/><small>用户ID：{user.userId||user.username}</small>
          {error&&<p className="own-nickname-error" role="alert">{error}</p>}
          <footer><button type="button" className="button" disabled={busy} onClick={()=>setOpen(false)}>取消</button><button type="submit" className="button primary" disabled={busy||!draft.trim()}>{busy?'保存中…':'保存昵称'}</button></footer>
        </form>
      </section>
    </dialog>,document.body)}
  </>;
}
