import React,{useEffect,useRef,useState} from 'react';
import {Plus,Pencil,Pause,Play,Save,MessageSquare,CheckCircle2,X,LoaderCircle,Trash2,Undo2} from 'lucide-react';
import './fixed-replies.css';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';

const blank={keywords:[],reply:'',matchMode:'exact',enabled:true};
export default function FixedReplies({entries=[],deletedEntries=[],busy,mutate,onEditingChange}){
  const [editing,setEditing]=useState(null),[keywords,setKeywords]=useState(''),[reply,setReply]=useState(''),[matchMode,setMatchMode]=useState('exact'),[enabled,setEnabled]=useState(true),[saveError,setSaveError]=useState(''),[saving,setSaving]=useState(false);
  const dialog=useRef(null),replyInput=useRef(null),opener=useRef(null),savePending=useRef(false);
  const [lastDeleted,setLastDeleted]=useState(null);
  const undoEntry=deletedEntries.find(entry=>entry.id===lastDeleted);
  const locked=busy||saving;
  useOutsideDismiss({ref:dialog,enabled:!!editing,disabled:locked,onDismiss:close});
  useEffect(()=>{
    if(!editing)return;
    dialog.current.showModal();
    replyInput.current.focus({preventScroll:true});
  },[editing]);
  function edit(entry,e){opener.current=e.currentTarget;setSaveError('');setEditing(entry);setKeywords(entry.keywords.join('、'));setReply(entry.reply);setMatchMode(entry.matchMode);setEnabled(entry.enabled);onEditingChange?.(true);}
  function close(){if(savePending.current||busy)return;setEditing(null);setSaveError('');onEditingChange?.(false);opener.current?.focus({preventScroll:true});}
  async function save(e){
    e.preventDefault();
    if(savePending.current||busy)return;
    savePending.current=true;setSaving(true);setSaveError('');
    const body={keywords:keywords.split(/[、,，\n]/).map(s=>s.trim()).filter(Boolean),reply,matchMode,enabled};
    try{await mutate('/fixed-replies'+(editing.id?'/'+editing.id:''),editing.id?'PUT':'POST',body,'固定回答已保存');setEditing(null);onEditingChange?.(false);opener.current?.focus({preventScroll:true});}
    catch(error){if(error.code==='DUPLICATE_CANCELLED'){setSaveError('');return;}setSaveError(error.message||'保存失败，请稍后重试。你的修改仍保留在窗口中。');}
    finally{savePending.current=false;setSaving(false);}
  }
  async function toggle(entry){try{await mutate('/fixed-replies/'+entry.id,'PUT',{...entry,enabled:!entry.enabled},entry.enabled?'固定回答已暂停':'固定回答已启用');}catch{}}
  async function remove(entry){
    if(locked)return;
    try{await mutate('/fixed-replies/'+entry.id,'DELETE',null,'固定回答已删除，可撤销或从“已删除”恢复');setLastDeleted(entry.id);}catch{}
  }
  async function restore(entry){
    if(locked)return;
    try{await mutate('/fixed-replies/'+entry.id+'/restore','POST',{},'已恢复为暂停状态，点击“启用”后参与回复');if(lastDeleted===entry.id)setLastDeleted(null);}catch{}
  }
  return <div className="fixed-replies-page">
    <div className="info-banner soft"><CheckCircle2 size={18}/><div><strong>匹配后回复固定原文</strong><p>开启“同类问题优先使用固定回答”后，AI 会结合上下文、同义问法和话术适用条件选择回答；语义识别会产生模型用量。售后问答有适用固定回答就用原文，没有就先提示等候并转人工。发票、明确要求人工、改单及实际系统操作仍交人工。已人工接管的会话不会自动回复。</p></div></div>
    <div className="fixed-toolbar"><span>{entries.length} 组话术 · {entries.filter(r=>r.enabled).length} 组已启用</span><button className="button primary" disabled={locked} onClick={e=>edit(blank,e)}><Plus size={16}/>新增固定回答</button></div>
    {undoEntry&&<div className="fixed-delete-notice" role="status"><span>已删除“{undoEntry.keywords.join('、')}”，该话术不再参与回复。</span><button className="button" disabled={locked} onClick={()=>restore(undoEntry)}><Undo2 size={15}/>撤销删除</button><small>撤销后恢复为暂停状态，可检查后启用。</small></div>}
    {editing&&<dialog ref={dialog} className="fixed-reply-dialog" aria-labelledby="fixed-reply-title" onCancel={e=>{e.preventDefault();close();}}>
      <header><h2 id="fixed-reply-title">{editing.id?'编辑固定回答':'新增固定回答'}</h2><button type="button" className="icon-button" aria-label="关闭固定回答编辑" disabled={locked} onClick={close}><X size={20}/></button></header>
      <form className="fixed-reply-editor" onSubmit={save} aria-busy={saving}>
        <label className="field"><span>关键词</span><input aria-label="关键词" disabled={locked} required maxLength="1800" value={keywords} onChange={e=>setKeywords(e.target.value)} placeholder="例如：好的、嗯、好"/><small>多个词用逗号或顿号分隔；完整消息匹配，不按单字包含关系触发。</small></label>
        <label className="field"><span>固定回复内容</span><textarea ref={replyInput} disabled={locked} rows="4" required maxLength="3000" value={reply} onChange={e=>setReply(e.target.value)}/></label>
        <label className="field"><span>匹配方式</span><select aria-label="匹配方式" disabled={locked} value={matchMode} onChange={e=>setMatchMode(e.target.value)}><option value="exact">整句匹配 · 忽略空格和标点</option><option value="inquiry">简单问句 · 如“有运费险吗”</option></select><small>“简单问句”仅兼容问候及有没有、是否有等简短问法；不扩展到金额、赔付或混合问题。</small></label>
        <label className="toggle-row"><div><strong>启用此回答</strong><small>{enabled?'保存后用于本地模拟回复。':'当前已暂停，仍可编辑保存；启用后才参与回复。'}</small></div><input aria-label="启用此回答" disabled={locked} type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/></label>
        {saveError&&<p className="fixed-save-error" role="alert">{saveError}</p>}
        <div className="modal-actions"><button className="button" type="button" disabled={locked} onClick={close}>取消编辑</button><button type="submit" className="button primary" disabled={locked}>{saving?<LoaderCircle size={16} className="spin"/>:<Save size={16}/>} {saving?'正在保存…':'保存固定回答'}</button></div>
      </form>
    </dialog>}
    <div className="fixed-reply-list">{entries.map(entry=><article className="panel fixed-reply-card" key={entry.id}>
      <div className="fixed-card-heading"><span className={'badge '+(entry.enabled?'green':'')}>{entry.enabled?'已启用':'已暂停'}</span><span>{entry.matchMode==='inquiry'?'兼容简单问句':'整句匹配'}</span></div>
      <h2><MessageSquare size={17}/>{entry.keywords.join('、')}</h2>
      <p className="fixed-reply-text">{entry.reply}</p>
      <div className="fixed-card-actions"><button className="button" disabled={locked} onClick={e=>edit(entry,e)}><Pencil size={14}/>编辑</button><button className="button" disabled={locked} onClick={()=>toggle(entry)}>{entry.enabled?<Pause size={14}/>:<Play size={14}/>} {entry.enabled?'暂停':'启用'}</button><button type="button" className="button fixed-delete-button" disabled={locked} onClick={()=>remove(entry)}><Trash2 size={14}/>删除</button></div>
    </article>)}</div>
    {!entries.length&&<div className="panel empty"><h3>还没有固定回答</h3><p>添加常用话术，让简单问题直接得到回复。</p></div>}
    {deletedEntries.length>0&&<details className="fixed-trash panel"><summary>已删除（{deletedEntries.length}）</summary><p className="muted small">删除的话术已停止参与回复。可以随时恢复，恢复后为暂停状态。</p>{deletedEntries.map(entry=><article className="fixed-trash-entry" key={entry.id}><div><h3>{entry.keywords.join('、')}</h3><p>{entry.reply}</p></div><button className="button" disabled={locked} onClick={()=>restore(entry)}><Undo2 size={14}/>恢复</button></article>)}</details>}
  </div>;
}
