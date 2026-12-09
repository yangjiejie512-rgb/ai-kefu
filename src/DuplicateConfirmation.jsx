import React,{useEffect,useRef,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {AlertCircle,Copy,X} from 'lucide-react';
import {duplicateConfirmationQueue as queue} from './duplicate-confirmation.mjs';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './duplicate-confirmation.css';

const statusLabel={approved:'已审核',draft:'待审核',enabled:'已启用',paused:'已暂停',editing:'正在编辑'};
export default function DuplicateConfirmationHost(){
  const entry=useSyncExternalStore(queue.subscribe,queue.snapshot,queue.snapshot),dialog=useRef(),cancelButton=useRef();
  const cancel=()=>{if(entry)queue.settle(entry.id,false);};
  useOutsideDismiss({ref:dialog,enabled:!!entry,onDismiss:cancel});
  useEffect(()=>{
    if(!entry)return;
    if(!dialog.current.open)dialog.current.showModal();
    cancelButton.current?.focus({preventScroll:true});
  },[entry]);
  useEffect(()=>()=>queue.cancelAll(),[]);
  if(!entry)return null;
  const {details}=entry;
  return createPortal(<dialog ref={dialog} className="duplicate-confirmation-dialog" aria-labelledby="duplicate-confirmation-title" aria-describedby="duplicate-confirmation-description" onCancel={event=>{event.preventDefault();cancel();}}>
    <header><div><span className="duplicate-confirmation-eyebrow"><Copy size={15}/>重复内容提醒</span><h2 id="duplicate-confirmation-title">发现重复，是否继续保存？</h2></div><button type="button" className="icon-button" aria-label="关闭重复提醒" onClick={cancel}><X size={20}/></button></header>
    <p id="duplicate-confirmation-description">发现 {details.duplicateCount||details.duplicates.length} 处重复。请核对适用商品、范围和内容，继续保存会保留原记录。</p>
    {details.activeKeywordConflict&&<div className="duplicate-confirmation-conflict" role="status"><AlertCircle size={18}/><p>这些关键词对应不同回复。继续保存会保留两条记录，AI 不会自动选择相互冲突的固定回答，请及时整理。</p></div>}
    <div className="duplicate-confirmation-list">{details.duplicates.map((item,index)=><article key={item.id||index}>
      <div className="duplicate-confirmation-item-heading"><strong>{item.title||'重复条目'}</strong><span>{statusLabel[item.status]||item.status}</span></div>
      <p className="duplicate-confirmation-scope">{[item.productTitle,item.scopeLabel].filter(Boolean).join(' · ')}</p>
      <ul>{item.reasons?.map((reason,reasonIndex)=><li key={reasonIndex}>{reason}</li>)}</ul>
      {(item.replyPreview||item.bodyPreview)&&<p className="duplicate-confirmation-preview">{item.replyPreview||item.bodyPreview}</p>}
    </article>)}</div>
    {details.duplicateCount>details.duplicates.length&&<small className="duplicate-confirmation-more">另有 {details.duplicateCount-details.duplicates.length} 处重复，以上显示前 {details.duplicates.length} 条。</small>}
    <footer><small>返回修改或点击外部空白可取消本次保存。</small><div><button ref={cancelButton} type="button" className="button" onClick={cancel}>返回修改</button><button type="button" className="button primary" onClick={()=>queue.settle(entry.id,true)}>继续保存</button></div></footer>
  </dialog>,document.body);
}
