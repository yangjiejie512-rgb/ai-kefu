import React,{useState}from'react';
import {EMOJI_CATALOG,EMOJI_CATEGORIES,filterEmojiCatalog}from'./emoji-catalog.mjs';
import {WECHAT_NATIVE_EMOJIS}from'./wechat-emoji-artwork.mjs';
import WechatEmoji from'./WechatEmoji.mjs';

const normalized=value=>typeof value==='string'?value.normalize('NFKC').trim().toLowerCase():'';
const nativeMatches=(item,needle)=>[item.label,item.token,...(item.aliases||[])].some(value=>normalized(value).includes(needle));

export default function EmojiPalette({platform,disabled=false,onInsert}){
  const [source,setSource]=useState(platform==='wechat'?'wechat':'unicode');
  const [category,setCategory]=useState('all'),[query,setQuery]=useState('');
  const native=source==='wechat',needle=normalized(query);
  const visible=native?WECHAT_NATIVE_EMOJIS.filter(item=>!needle||nativeMatches(item,needle)):filterEmojiCatalog({category,query});
  const catalogSize=native?WECHAT_NATIVE_EMOJIS.length:EMOJI_CATALOG.length;
  return <section className="emoji-palette" aria-label="表情库">
    <div className="emoji-palette-sources" aria-label="表情来源"><button type="button" disabled={disabled} aria-pressed={native} onClick={()=>{setSource('wechat');setQuery('');}}>微信表情</button><button type="button" disabled={disabled} aria-pressed={!native} onClick={()=>{setSource('unicode');setQuery('');}}>通用 Emoji</button></div>
    <label className="emoji-palette-search"><span>搜索表情</span><input aria-label="搜索表情名称" type="search" value={query} disabled={disabled} maxLength={100} placeholder="搜索微笑、捂脸、感谢…" onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}}/></label>
    {!native&&<div className="emoji-palette-categories" aria-label="表情分类">{EMOJI_CATEGORIES.map(item=><button type="button" key={item.id} disabled={disabled} aria-pressed={category===item.id&&!query} onClick={()=>{setCategory(item.id);setQuery('');}}>{item.label}</button>)}</div>}
    <small className="emoji-palette-count" role="status">{query?'找到 '+visible.length+' 个表情':'当前 '+visible.length+' 个 · '+(native?'微信表情共 ':'表情库共 ')+catalogSize+' 个'}</small>
    <div className={'emoji-grid emoji-palette-grid'+(native?' emoji-palette-wechat':'')}>{visible.map(item=><button type="button" key={item.id} disabled={disabled} className="emoji-palette-cell" title={item.label} aria-label={'插入表情 '+item.label} onClick={()=>{if(!disabled)onInsert(native?item.token:item.emoji);}}>{native?<WechatEmoji label={item.label} token={item.token} ariaHidden/>:<span aria-hidden="true">{item.emoji}</span>}<small>{item.label}</small></button>)}</div>
    {!visible.length&&<p className="emoji-palette-empty">没有找到这个表情，换个名称试试。</p>}
    <small className="emoji-palette-note">{native?'微信原版表情；点击插入回复框，确认发送后才会发给买家。':'点击插入回复框，通用 Emoji 的显示样式由接收方设备决定。'}</small>
  </section>;
}
