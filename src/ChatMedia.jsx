import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Smile, Link, Plus, X, Paperclip, Video, ShoppingBag } from 'lucide-react';
import { chatTextParts, safeChatUrl } from './chat-links.mjs';
import './product-picker.css';
import {ZoomableImage} from './BuyerMedia.jsx';
import {CHAT_MEDIA_LIMIT_LABEL,WECHAT_MEDIA_LIMIT_LABEL} from '../shared/media-limits.mjs';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import {filterCatalogProducts,productPickerEntry,verifyPickerProduct} from './product-picker.mjs';
import {createProductThumbnailLoader} from './product-thumbnail-view.mjs';
import {splitWechatEmojis} from './wechat-emojis.mjs';
import WechatEmoji from './WechatEmoji.mjs';
import './wechat-emojis.css';
import ProductDetails from './ProductDetails.jsx';
import EmojiPalette from './EmojiPalette.jsx';

export function ChatText({text}) {
  return chatTextParts(typeof text==='string'?text:'').map((part,index)=>part.href?<a key={index} href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a>:<React.Fragment key={index}>{splitWechatEmojis(part.text).map((piece,pieceIndex)=>piece.token&&piece.label?<WechatEmoji key={pieceIndex} label={piece.label} token={piece.token}/>:<React.Fragment key={pieceIndex}>{piece.text}</React.Fragment>)}</React.Fragment>);
}
export function ChatImage({image,api,compact=false}) {
  const [src,setSrc]=useState(''),[error,setError]=useState(false),ref=useRef();
  useEffect(()=>{
    if(image.kind&&image.kind!=='image')return;
    let active=true,started=false,objectUrl;setSrc('');setError(false);
    const load=async()=>{if(started)return;started=true;try{const value=await api('/chat-assets/'+encodeURIComponent(image.id)+'/content','GET',undefined,{responseFormat:'blob',timeoutMs:120000});if(active){objectUrl=URL.createObjectURL(value);setSrc(objectUrl);}}catch{if(active)setError(true);}};
    const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){load();observer.disconnect();}},{rootMargin:'120px'});
    if(observer)observer.observe(ref.current);else load();
    return()=>{active=false;observer?.disconnect();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[image.id,api]);
  const fileState=useRef({epoch:0,url:'',loading:false}),[loadingFile,setLoadingFile]=useState(false);
  useEffect(()=>{
    const state=fileState.current;state.epoch++;state.loading=false;setLoadingFile(false);
    if(image.kind&&image.kind!=='image'){setSrc('');setError(false);}
    return()=>{state.epoch++;state.loading=false;if(state.url){URL.revokeObjectURL(state.url);state.url='';}};
  },[image.id,api]);
  async function loadFile(){
    const state=fileState.current,epoch=state.epoch;
    if(state.loading)return;state.loading=true;setLoadingFile(true);
    try{
      const value=await api('/chat-assets/'+encodeURIComponent(image.id)+'/content','GET',undefined,{responseFormat:'blob',timeoutMs:300000});
      if(state.epoch!==epoch)return;
      if(state.url)URL.revokeObjectURL(state.url);
      state.url=URL.createObjectURL(value);setSrc(state.url);setError(false);
    }catch{if(state.epoch===epoch)setError(true);}
    finally{if(state.epoch===epoch){state.loading=false;setLoadingFile(false);}}
  }
  if(image.kind&&image.kind!=='image')return <span className="chat-file"><strong>{image.kind==='audio'?'语音文件':image.kind==='video'?'视频':'文件'} · {image.name}</strong><small>{(image.bytes/1024/1024).toFixed(2)}MB</small>{!compact&&(src?image.kind==='audio'?<audio src={src} controls preload="metadata"/>:image.kind==='video'?<video src={src} controls preload="metadata"/>:<a href={src} download={image.name}>下载文件</a>:<button type="button" disabled={loadingFile} onClick={loadFile}>{loadingFile?'正在加载…':error?'重试加载':['video','audio'].includes(image.kind)?'加载播放':'加载下载'}</button>)}</span>;
  return <span ref={ref} className={'chat-uploaded-image '+(compact?'compact':'')}>{src&&!error?<ZoomableImage src={src} name={image.name||'聊天图片'} compact={compact} onError={()=>setError(true)}/>:<span>{error?'图片加载失败':'图片加载中…'}</span>}</span>;
}
export function ChatImages({images=[],api}) {
  return images.length?<div className="chat-uploaded-images">{images.map(image=><ChatImage key={image.id} image={image} api={api}/>)}</div>:null;
}
export function ComposerTools({api,disabled,allowImages,onInsert,onFiles,onSelectImage,accountId,onProduct,onLink,platform,children}) {
  const [panel,setPanel]=useState(''),[stickers,setStickers]=useState([]),[url,setUrl]=useState(''),[error,setError]=useState('');
  const imageInput=useRef(),stickerInput=useRef(),fileInput=useRef(),videoInput=useRef(),tools=useRef();
  useOutsideDismiss({ref:tools,onDismiss:()=>setPanel(''),enabled:!!panel,ignoreSelector:'.image-viewer-backdrop,.product-details-backdrop'});
  useEffect(()=>{if(disabled||!allowImages&&['product','stickers'].includes(panel))setPanel('');},[disabled,allowImages,panel]);
  useEffect(()=>setPanel(''),[accountId]);
  useEffect(()=>{if(panel==='stickers')api('/chat-images').then(setStickers).catch(e=>setError(e.message));},[panel,api]);
  const toggle=value=>{if(disabled||['product','stickers'].includes(value)&&!allowImages)return;setError('');setPanel(previous=>previous===value?'':value);};
  const insertLink=()=>{if(disabled)return;const value=safeChatUrl(url.trim());if(!value){setError('请输入完整的http或https网址。');return;}if(onLink)onLink(value);else onInsert(value);setUrl('');setPanel('');};
  async function choose(event,sticker,kind){const files=Array.from(event.target.files||[]);event.target.value='';if(disabled||!allowImages||!files.length)return;await onFiles(files,sticker,kind);if(sticker)api('/chat-images').then(setStickers).catch(e=>setError(e.message));}
  return <div className="composer-tools" ref={tools}>
    <div className="composer-tool-buttons"><button type="button" disabled={disabled||!allowImages} onClick={()=>imageInput.current.click()} title="人工接管后可发送图片，也可Ctrl+V粘贴截图"><ImagePlus size={17}/>图片</button><button type="button" disabled={disabled||!allowImages} onClick={()=>fileInput.current.click()}><Paperclip size={17}/>文件</button><button type="button" disabled={disabled||!allowImages} onClick={()=>videoInput.current.click()} title={platform==='wechat'?'微信视频作为文件发送，买家可下载查看':undefined}><Video size={17}/>{platform==='wechat'?'视频文件':'视频'}</button><button type="button" disabled={disabled} onClick={()=>toggle('emoji')}><Smile size={17}/>表情</button><button type="button" disabled={disabled} onClick={()=>toggle('link')}><Link size={17}/>链接</button>{onProduct&&accountId&&<button type="button" disabled={disabled||!allowImages} onClick={()=>toggle('product')} title={disabled||!allowImages?'请先人工接管当前会话，再选择店铺商品发送':'搜索商品后点击图片或名称，核验后加入回复'}><ShoppingBag size={17}/>店铺商品</button>}{children}<small>{platform==='wechat'?WECHAT_MEDIA_LIMIT_LABEL:CHAT_MEDIA_LIMIT_LABEL}</small></div>
    {platform==='wechat'&&<small className="composer-media-channel-note">微信视频将作为文件发送，买家可下载查看。</small>}
    <input ref={fileInput} type="file" aria-label="选择聊天文件" multiple hidden onChange={e=>choose(e,false,'file')}/>
    <input ref={videoInput} type="file" aria-label="选择聊天视频" accept="video/mp4,.mp4" multiple hidden onChange={e=>choose(e,false,'video')}/>
    <input ref={imageInput} type="file" aria-label="选择聊天图片" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={e=>choose(e,false)}/>
    <input ref={stickerInput} type="file" aria-label="添加表情包文件" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={e=>choose(e,true)}/>
    {panel&&<section className={'composer-tool-panel'+(panel==='product'?' product-catalog-panel':'')} aria-label="回复工具"><header><div>{panel==='product'?<strong>选择本店商品</strong>:<><button type="button" disabled={disabled} className={panel==='emoji'?'active':''} onClick={()=>toggle('emoji')}>表情库</button><button type="button" disabled={disabled} className={panel==='stickers'?'active':''} onClick={()=>toggle('stickers')}>我的表情包</button></>}</div><button type="button" aria-label="关闭回复工具" onClick={()=>setPanel('')}><X size={16}/></button></header>
      {panel==='emoji'&&<EmojiPalette key={platform||'unicode'} platform={platform} disabled={disabled} onInsert={onInsert}/>}
      {panel==='stickers'&&<><div className="sticker-grid">{stickers.map(image=><button type="button" key={image.id} disabled={disabled||!allowImages} aria-label={'使用表情包 '+image.name} onClick={()=>onSelectImage(image)}><ChatImage image={image} api={api} compact/></button>)}</div>{!stickers.length&&<p>还没有表情包，可添加自己的图片或GIF。</p>}<button type="button" className="add-sticker" disabled={disabled||!allowImages} onClick={()=>stickerInput.current.click()}><Plus size={16}/>添加表情包</button><small>保留原图上传，动态显示效果以微信端为准。</small></>}
      {panel==='link'&&<div className="link-insert"><input aria-label="插入的网址" placeholder="https://…" value={url} disabled={disabled} onChange={e=>setUrl(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();insertLink();}}}/><button type="button" disabled={disabled} onClick={insertLink}>插入链接</button></div>}
      {panel==='product'&&<ProductPicker api={api} accountId={accountId} disabled={disabled||!allowImages} onSelect={card=>{if(disabled||!allowImages)return;onProduct(card);setPanel('');}}/>}
      {error&&<p role="alert">{error}</p>}
    </section>}
  </div>;
}

function ProductThumbnail({loader,product}){
  const [image,setImage]=useState(null),ref=useRef();
  const {id,hasThumbnail,thumbnailRevision}=product;
  useEffect(()=>{
    if(!hasThumbnail||!loader)return;
    let url='';
    const unwatch=loader.watch(ref.current,{productId:id,revision:thumbnailRevision},result=>{
      if(url)URL.revokeObjectURL(url);
      url=result?.blob?URL.createObjectURL(result.blob):'';
      setImage(result?{loader,id,thumbnailRevision,src:url,failed:!!result.failed}:null);
    });
    return()=>{unwatch();if(url)URL.revokeObjectURL(url);};
  },[loader,id,hasThumbnail,thumbnailRevision]);
  const current=hasThumbnail&&image?.loader===loader&&image?.id===id&&image?.thumbnailRevision===thumbnailRevision?image:null;
  return <span className="product-thumbnail" ref={ref}>{current?.src&&!current.failed?<img src={current.src} alt={product.title} decoding="async" onError={()=>setImage(value=>value===current?{...current,failed:true}:value)}/>:<span>{current?.failed?'图片暂不可用':hasThumbnail?'图片加载中':'暂无商品图'}</span>}</span>;
}

export function ProductCatalogCard({thumbnailLoader,product,locked=false,selecting=false,onSelect,onDetails}){
  return <article className="product-catalog-card"><button className="product-catalog-select" type="button" disabled={locked} onClick={()=>onSelect(product.id)} title={'选择 '+product.title} aria-label={'选择商品 '+product.title}><ProductThumbnail loader={thumbnailLoader} product={product}/><span className="product-catalog-description"><strong>{product.title}</strong>{product.sku&&<span className="product-catalog-sku">款号 {product.sku}</span>}<small>商品ID {product.id}</small>{selecting&&<span className="product-catalog-selecting" role="status">正在核验商品…</span>}</span></button><button className="product-catalog-view" type="button" disabled={locked} aria-label={'查看商品详情 '+product.title} onClick={event=>onDetails({productId:product.id,title:product.title,portalContainer:event.currentTarget.closest('dialog[open]')||undefined})}>查看详情</button></article>;
}

export function ProductPicker({api,accountId,onSelect,disabled=false,purpose='message',initialQuery=''}){
  const [catalog,setCatalog]=useState(null),[id,setId]=useState(''),[query,setQuery]=useState(initialQuery),[loading,setLoading]=useState(false),[selecting,setSelecting]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [details,setDetails]=useState(null);
  const version=useRef(0),reading=useRef(false),selection=useRef(false),searchInput=useRef(),context=useRef();
  const list=useRef();
  const thumbnails=React.useMemo(()=>createProductThumbnailLoader({api,accountId,getRoot:()=>list.current}),[api,accountId]);
  useEffect(()=>()=>thumbnails.clear(),[thumbnails]);
  context.current={accountId,disabled,onSelect};
  const base='/wechat/'+encodeURIComponent(accountId||'');
  const currentCatalog=catalog?.accountId===accountId?catalog:null;
  const items=currentCatalog?.items||[],sync=currentCatalog?.sync||null;
  const apply=result=>setCatalog({accountId,items:result.items,sync:result.sync});
  useEffect(()=>{
    const current=++version.current;setCatalog(null);setId('');setQuery(initialQuery);setError('');setNotice('');setLoading(false);setSelecting('');setDetails(null);reading.current=false;selection.current=false;
    if(accountId){
      setLoading(true);
      (async()=>{try{const result=await api(base+'/catalog-sync','POST',{});if(current===version.current)apply(result);}catch(e){if(current===version.current)setError(e.message);}finally{if(current===version.current)setLoading(false);}})();
    }
    return()=>{version.current++;};
  },[accountId,api,initialQuery]);
  useEffect(()=>{
    if(!sync||!accountId)return;
    const current=version.current;
    const poll=async()=>{if(reading.current||document.visibilityState==='hidden')return;reading.current=true;try{const result=await api(base+'/catalog');if(current===version.current)apply(result);}catch(e){if(current===version.current)setError(e.message);}finally{if(current===version.current)reading.current=false;}};
    const timer=setInterval(poll,sync.status==='running'?1500:10000);return()=>clearInterval(timer);
  },[accountId,api,sync?.status]);
  useEffect(()=>{searchInput.current?.focus({preventScroll:true});},[]);
  async function load(refresh=false){if(loading||disabled)return;const current=version.current;setLoading(true);setError('');try{const result=await api(base+'/catalog-sync','POST',{refresh});if(current===version.current)apply(result);}catch(e){if(current===version.current)setError(e.message);}finally{if(current===version.current)setLoading(false);}}
  async function selectProduct(productId){
    if(selection.current||disabled||!accountId)return;
    const current=version.current,selectedAccount=accountId;selection.current=true;setSelecting(productId);setError('');setNotice('');
    try{const card=await verifyPickerProduct(api,selectedAccount,productId);if(current===version.current&&context.current.accountId===selectedAccount&&!context.current.disabled)context.current.onSelect(card);}
    catch(e){if(current===version.current&&context.current.accountId===selectedAccount&&!context.current.disabled){setError(e.message);try{const result=await api(base+'/catalog');if(current===version.current)apply(result);}catch{/* Retain the verification error and cached list until a retry succeeds. */}}}
    finally{if(current===version.current){selection.current=false;setSelecting('');}}
  }
  function check(){
    if(disabled||selection.current)return;
    setError('');setNotice('');
    try{const entry=productPickerEntry(id,items);if(entry.kind==='search'){setQuery(entry.query);setNotice('已转到上方商品搜索，请点击匹配商品的图片或名称选择。');searchInput.current?.focus({preventScroll:true});searchInput.current?.scrollIntoView({block:'nearest',behavior:'smooth'});return;}selectProduct(entry.productId);}
    catch(e){setError(e.message);}
  }
  const visible=filterCatalogProducts(items,query),running=sync?.status==='running',locked=disabled||!!selecting;
  return <section className="product-picker product-catalog-picker" aria-busy={!!selecting}>
    <label className="product-catalog-search-label"><strong>搜索本店商品</strong><input ref={searchInput} className="product-catalog-search" aria-label="搜索本店全部商品" placeholder="输入名称（如裙子）、款号或商品ID" value={query} disabled={disabled} onChange={e=>{setQuery(e.target.value);setNotice('');}} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/></label>
    <p className="product-catalog-instructions">{purpose==='inventory'?'点击商品图片或名称选择商品；点“查看详情”可查看图片、尺码和仓库状态。':'点击商品图片或名称，核验后加入回复；点“查看详情”仅查看商品资料，不会加入或发送给买家。'}</p>
    <div className="product-catalog-status"><span role="status">{running?`正在核对最新在售商品 · 已缓存${items.length}${sync?.total?' / '+sync.total:''}件`:sync?.complete&&!sync?.stale?`在售列表已核对 · ${items.length}件`:`上次缓存${items.length}件，当前状态尚未核实`}</span><button type="button" disabled={disabled||loading||running||!accountId} onClick={()=>load(sync?.status!=='error')}>{sync?.status==='error'?'继续同步':'立即刷新商品'}</button></div>
    {(running||sync?.stale)&&<small className="product-catalog-note">{running?'正在核对上下架变化':'缓存状态尚未核实'}；{purpose==='inventory'?'选择商品和查询库存时会再次核验':'选择和发送时会再次核验'}，成功同步后自动加入新上架商品。</small>}
    {sync?.error&&<div className="product-catalog-error" role="alert"><p>{sync.error}</p><button type="button" disabled={disabled||loading||running} onClick={()=>load(true)}>重新同步全部</button></div>}
    {sync?.unavailable>0&&<small className="product-catalog-note">{sync.unavailable}件商品已下架或暂不可用。</small>}
    <small className="product-catalog-note">{query?`当前匹配${visible.length}件${running?'（同步完成后将包含全部商品）':''}`:'全部商品可滚动查看，无需逐页点击。'}{sync?.completedAt?' · 更新于 '+new Date(sync.completedAt).toLocaleString('zh-CN'):''}</small>
    <div className="product-picker-list product-catalog-list" ref={list}>{visible.map(product=><ProductCatalogCard key={product.id} thumbnailLoader={thumbnails} product={product} locked={locked} selecting={selecting===product.id} onSelect={selectProduct} onDetails={setDetails}/>)}</div>
    {!visible.length&&<p className="product-catalog-empty">{running?'正在读取商品，请稍候…':query?'没有找到匹配商品，请检查款号或更新全部商品。':sync?.complete?'本店暂无在售商品。':'商品加载后会显示图片和名称。'}</p>}
    <details className="product-catalog-id"><summary>已有商品ID或链接？直接核验</summary><div className="link-insert"><input aria-label="微信小店商品ID或链接" value={id} disabled={locked} onChange={e=>setId(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();check();}}} placeholder="完整商品ID或含product_id的微信小店链接"/><button type="button" disabled={locked||!id.trim()||!accountId} onClick={check}>{selecting?'核验中…':'核验并选择'}</button></div><small className="product-catalog-note">商品名称和款号请用上方搜索；这里输入名称也会转到商品搜索。</small></details>
    {loading&&!running&&<p role="status">正在读取本店商品…</p>}{notice&&<p role="status" className="product-catalog-selection-note">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {details&&<ProductDetails api={api} accountId={accountId} {...details} onClose={()=>setDetails(null)}/>}
  </section>;
}
