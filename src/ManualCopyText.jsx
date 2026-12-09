import React,{useEffect,useRef} from 'react';
import './manual-copy-text.css';

export default function ManualCopyText({text,label='内容',onClose}){
  const field=useRef(null);
  const select=()=>{field.current?.focus();field.current?.select();};
  useEffect(select,[text]);
  return <div className="manual-copy-text" role="group" aria-label={'手动复制'+label}>
    <label><span>请选中下方{label}，按 Ctrl＋C 复制。</span><textarea ref={field} aria-label={'待手动复制的'+label} rows={text.includes('\n')?3:1} readOnly value={text} onFocus={event=>event.currentTarget.select()} onClick={event=>event.currentTarget.select()}/></label>
    <div><button type="button" onClick={select}>全选{label}</button>{onClose&&<button type="button" onClick={onClose}>收起</button>}</div>
  </div>;
}
