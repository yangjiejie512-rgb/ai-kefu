import React,{useEffect,useRef,useState} from 'react';
import { ChatImage, ComposerTools } from './ChatMedia.jsx';
import {chatAssetLimit,CHAT_MEDIA_LIMIT_ERROR,WECHAT_MEDIA_LIMIT_ERROR} from '../shared/media-limits.mjs';

export default function ReplyActionEditor({api,account,actions,onChange,onInsert,busy,onBusy}){
  const [library,setLibrary]=useState([]),[error,setError]=useState('');
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;api('/chat-assets').then(rows=>{if(alive.current)setLibrary(rows);}).catch(e=>{if(alive.current)setError(e.message);});return()=>{alive.current=false;};},[api]);
  function add(action){if(actions.some(a=>JSON.stringify(a)===JSON.stringify(action)))return;if(actions.length>=4){setError('每个示范最多4个动作。');return;}onChange([...actions,action]);}
  async function files(files,isSticker=false,forcedKind){
    if(busy)return;onBusy(true);setError('');
    try{
      if(files.length+actions.length>4)throw Error('每个示范最多4个动作。');
      const added=[],rows=[];
      for(const file of files){
        const kind=forcedKind||(file.type.startsWith('image/')?'image':file.type.startsWith('video/')?'video':'file');
        if(file.size>chatAssetLimit(kind,account?.platform))throw Error(account?.platform==='wechat'?WECHAT_MEDIA_LIMIT_ERROR:CHAT_MEDIA_LIMIT_ERROR);
        const params=new URLSearchParams({kind,name:file.name,isSticker:String(isSticker)});
        if(kind==='image'&&file.type)params.set('mimeType',file.type);
        const row=await api('/chat-assets/upload?'+params,'POST',file,{raw:true,timeoutMs:300000});rows.push(row);added.push({type:'asset',id:row.id});
      }
      if(alive.current){setLibrary(previous=>[...rows,...previous]);onChange([...actions,...added]);}
    }catch(e){if(alive.current)setError(e.message);}finally{onBusy(false);}
  }
  return <section className="training-action-editor"><h3>AI回复动作示范</h3><p className="training-note">问题写清触发场景，回答填写审核后的说明。素材只用于此示范；AI不会仅凭文件名猜测内容。表情可直接插入标准回答。</p>
    <ComposerTools api={api} disabled={busy} allowImages onInsert={onInsert} onFiles={files} onSelectImage={row=>add({type:'asset',id:row.id})} onLink={url=>add({type:'link',url})} platform={account?.platform} accountId={account?.platform==='wechat'?account.id:null} onProduct={card=>add({type:'product',id:card.id})}/>
    <label className="field"><span>或选择已有素材</span><select aria-label="选择训练素材" value="" disabled={busy} onChange={e=>{if(e.target.value)add({type:'asset',id:e.target.value});}}><option value="">请选择图片、表情包、文件或视频…</option>{library.map(row=><option key={row.id} value={row.id}>{({image:'图片',video:'视频',file:'文件'})[row.kind]||'图片'} · {row.name}</option>)}</select></label>
    <label><input type="checkbox" disabled={busy} checked={actions.some(a=>a.type==='quote')} onChange={e=>e.target.checked?add({type:'quote'}):onChange(actions.filter(a=>a.type!=='quote'))}/> 回复时引用当前买家消息（微信端以文字引用）</label>
    <div className="training-action-list">{actions.map((action,index)=>{const row=library.find(r=>r.id===action.id);return <div key={index}><span>{action.type==='asset'?(row?row.name:'已保存素材 '+action.id.slice(0,8)):action.type==='product'?'微信小店商品卡片 '+action.id:action.type==='link'?'链接 '+action.url:'引用当前买家消息'}</span>{row&&<ChatImage image={row} api={api} compact/>}<button type="button" disabled={busy} aria-label={'移除动作 '+(index+1)} onClick={()=>onChange(actions.filter((_,i)=>i!==index))}>移除</button></div>;})}</div>
    {error&&<p className="training-error" role="alert">{error}</p>}
  </section>;
}
