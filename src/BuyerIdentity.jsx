import React,{useEffect,useRef,useState} from 'react';
import {Pencil,ImagePlus,Trash2} from 'lucide-react';
import BuyerAvatar from './BuyerAvatar.jsx';
import './media-viewer.css';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';

export default function BuyerIdentity({api,conversation,onChanged,disabled=false}){
  const [editing,setEditing]=useState(false),[remark,setRemark]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const active=useRef(conversation?.id),epoch=useRef(0),input=useRef(),avatarInput=useRef();active.current=conversation?.id;
  const editor=useRef(null);
  useOutsideDismiss({ref:editor,enabled:editing,disabled:busy,onDismiss:()=>setEditing(false)});
  useEffect(()=>{epoch.current++;setEditing(false);setBusy(false);setError('');setRemark('');return()=>{epoch.current++;};},[conversation?.id]);
  useEffect(()=>{if(editing)input.current?.focus();},[editing]);
  if(!conversation)return null;
  const nickname=typeof conversation.platform_nickname==='string'?conversation.platform_nickname:'',savedRemark=conversation.buyer_remark??conversation.buyerRemark??conversation.remark??'';
  function begin(){setRemark(String(savedRemark).slice(0,80));setError('');setEditing(true);}
  async function save(event){
    event?.preventDefault();if(busy||disabled)return;const cid=conversation.id,stamp=epoch.current;setBusy(true);setError('');
    try{const value=await api('/conversations/'+encodeURIComponent(cid)+'/buyer','PUT',{remark:remark.trim()});if(active.current!==cid||stamp!==epoch.current)return;await onChanged?.(value);if(active.current===cid&&stamp===epoch.current)setEditing(false);}
    catch(e){if(active.current===cid&&stamp===epoch.current)setError(e.message||'买家备注保存失败，请重试。');}
    finally{if(active.current===cid&&stamp===epoch.current)setBusy(false);}
  }
  async function setAvatar(file){
    if(busy||disabled)return;const cid=conversation.id,stamp=epoch.current;setBusy(true);setError('');
    try{
      let assetId=null;
      if(file){
        if(file.size<1||file.size>5*1024*1024)throw new Error('工作台头像支持5MB以内的JPG、PNG、GIF、WebP图片。');
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result.split(',')[1]):reject(new Error('图片读取失败。'));reader.onerror=()=>reject(new Error('图片读取失败。'));reader.readAsDataURL(file);});
        if(active.current!==cid||stamp!==epoch.current)return;
        const asset=await api('/chat-assets','POST',{kind:'image',name:file.name,mimeType:file.type||undefined,data});assetId=asset.id;
      }
      if(active.current!==cid||stamp!==epoch.current)return;
      const value=await api('/conversations/'+encodeURIComponent(cid)+'/avatar','PUT',{assetId});
      if(active.current===cid&&stamp===epoch.current)await onChanged?.(value);
    }catch(e){if(active.current===cid&&stamp===epoch.current)setError(e.message||'工作台头像保存失败，请重试。');}
    finally{if(active.current===cid&&stamp===epoch.current)setBusy(false);}
  }
  return <div className="buyer-identity"><div className="buyer-identity-heading"><BuyerAvatar api={api} conversation={conversation} size={36}/><strong>{conversation.buyer||nickname||'买家'}</strong><button type="button" disabled={disabled||busy} onClick={begin}><Pencil size={12}/>备注买家</button></div>{nickname?<small>平台昵称：{nickname}{conversation.platform_nickname_source==='wechat-reference-sender'?'（已核对买家引用消息）':''}</small>:<small>微信接口未提供真实昵称，列表暂用OpenID尾号识别；可设置全店共享的买家备注。</small>}{conversation.buyer_identifier&&<small className="buyer-identifier">本店识别尾号：{String(conversation.buyer_identifier).slice(-6)}（非微信号）</small>}<small className="buyer-profile-source">{conversation.buyer_avatar?.source==='remark'?'头像来源：本店备注头像，非微信头像。':'平台未提供买家头像。'}</small><div className="buyer-avatar-controls"><button type="button" disabled={disabled||busy} onClick={()=>avatarInput.current?.click()}><ImagePlus size={12}/>{busy?'正在保存…':conversation.buyer_avatar?'更换工作台头像':'设置工作台头像'}</button>{conversation.buyer_avatar?.source==='remark'&&<button type="button" disabled={disabled||busy} onClick={()=>setAvatar(null)}><Trash2 size={12}/>移除头像</button>}<input ref={avatarInput} type="file" aria-label="选择工作台买家头像" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)setAvatar(file);}}/></div><small className="buyer-profile-source">备注名和头像仅供本店工作台识别，不会发送给买家。</small>{error&&!editing&&<p role="alert" className="buyer-profile-error">{error}</p>}{editing&&<form ref={editor} className="buyer-remark-editor" aria-label="设置买家备注" onSubmit={save}><label><span>买家备注名</span><input ref={input} aria-label="买家备注名" value={remark} onChange={event=>setRemark(event.target.value)} maxLength="80" disabled={disabled||busy} placeholder="例如：经常咨询外套的买家"/></label><small>只修改本工作台的备注。留空保存可恢复平台昵称或原始买家标识。</small><div><button type="button" disabled={busy} onClick={()=>setEditing(false)}>取消</button><button type="submit" disabled={disabled||busy}>{busy?'正在保存…':'保存备注'}</button></div>{error&&<p role="alert">{error}</p>}</form>}</div>;
}
