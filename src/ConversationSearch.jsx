import React,{useEffect,useId,useRef,useState} from 'react';
import {Search,ChevronRight,X,LoaderCircle,ClipboardPaste} from 'lucide-react';
import './conversation-search.css';

const labels={buyer:'买家资料',order:'订单信息',message:'聊天内容'};
const pastedText=value=>String(value||'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu,'').replace(/\s+/gu,' ').trim();
function Highlight({text='',query=''}){
  const index=query?text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()):-1;
  return index<0?text:<>{text.slice(0,index)}<mark>{text.slice(index,index+query.length)}</mark>{text.slice(index+query.length)}</>;
}
function ResultContent({item,query,accounts,channels}){
  const platform=channels.find(channel=>channel.id===item.platform)?.name||item.platform==='local'&&'本地测试'||item.platform;
  return <><span className="conversation-search-result-heading"><strong><Highlight text={item.buyer} query={query}/></strong><small>{labels[item.matchedBy]||'历史记录'}</small><time>{new Date(item.createdAt).toLocaleString('zh-CN')}</time></span>
    <span className="conversation-search-source">{platform} · {accounts.find(account=>account.id===item.accountId)?.name||item.accountName}</span>
    <span className="conversation-search-excerpt"><Highlight text={item.excerpt} query={query}/></span></>;
}

export default function ConversationSearch({api,scope,accounts=[],channels=[],onOpen,blocked=false}){
  const [query,setQuery]=useState(''),[type,setType]=useState('all'),[range,setRange]=useState('current');
  const [result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[pasting,setPasting]=useState(false);
  const [suggestions,setSuggestions]=useState(null),[suggestionsOpen,setSuggestionsOpen]=useState(false),[suggestionsBusy,setSuggestionsBusy]=useState(false),[suggestionsError,setSuggestionsError]=useState(''),[activeIndex,setActiveIndex]=useState(-1),[composing,setComposing]=useState(false),[suggestionRevision,setSuggestionRevision]=useState(0);
  const serial=useRef(0),submitted=useRef(null),inputRef=useRef(null),pasteEpoch=useRef(0),pasteLock=useRef(false);
  const suggestionSerial=useRef(0),suggestionRef=useRef(null),composingRef=useRef(false),listId=useId();
  const queryKey=JSON.stringify([query.trim(),type,range==='all'?'all':scope?.accountId||'all',range==='all'?'all':scope?.platform||'all']);
  const currentSuggestions=suggestions?.key===queryKey?suggestions.value:null;
  const showSuggestions=suggestionsOpen&&!!query.trim()&&!composing;
  function resetSearch(){serial.current++;suggestionSerial.current++;submitted.current=null;setResult(null);setBusy(false);setSuggestions(null);setSuggestionsError('');setActiveIndex(-1);setSuggestionRevision(value=>value+1);}
  function changeQuery(value){resetSearch();setQuery(value);setError('');setSuggestionsOpen(true);}
  function closeSuggestions(){suggestionSerial.current++;setSuggestionsOpen(false);setActiveIndex(-1);}
  function openResult(item,value){if(blocked)return;closeSuggestions();onOpen(item,value);}
  useEffect(()=>{resetSearch();pasteEpoch.current++;pasteLock.current=false;setPasting(false);setError('');setSuggestionsOpen(false);},[scope?.platform,scope?.accountId]);
  useEffect(()=>()=>{serial.current++;suggestionSerial.current++;pasteEpoch.current++;},[]);
  useEffect(()=>{
    const request=++suggestionSerial.current;setActiveIndex(-1);setSuggestions(null);setSuggestionsError('');
    if(!showSuggestions){setSuggestionsBusy(false);return;}
    setSuggestionsBusy(true);
    const timer=setTimeout(async()=>{
      const [q,chosenType,accountId,platform]=JSON.parse(queryKey);
      try{
        const value=await api('/conversations/search?'+new URLSearchParams({q,type:chosenType,accountId,platform,offset:'0',limit:'6'}));
        if(request===suggestionSerial.current)setSuggestions({key:queryKey,value});
      }catch(e){if(request===suggestionSerial.current)setSuggestionsError(e.message);}
      finally{if(request===suggestionSerial.current)setSuggestionsBusy(false);}
    },350);
    return ()=>{clearTimeout(timer);if(request===suggestionSerial.current)suggestionSerial.current++;};
  },[api,queryKey,showSuggestions,suggestionRevision]);
  useEffect(()=>{
    if(!suggestionsOpen)return;
    const dismiss=event=>{if(!suggestionRef.current?.contains(event.target))closeSuggestions();};
    document.addEventListener('pointerdown',dismiss);
    return ()=>document.removeEventListener('pointerdown',dismiss);
  },[suggestionsOpen]);
  useEffect(()=>{if(activeIndex>=0)suggestionRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({block:'nearest'});},[activeIndex]);
  function navigateSuggestions(event){
    if(event.isComposing||event.nativeEvent?.isComposing||event.keyCode===229||composingRef.current)return;
    const items=currentSuggestions?.items||[];
    if(!showSuggestions||blocked||!items.length)return;
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();setActiveIndex(index=>event.key==='ArrowDown'?(index+1)%items.length:(index<0?items.length-1:(index-1+items.length)%items.length));
    }else if(event.key==='Enter'&&activeIndex>=0&&items[activeIndex]){event.preventDefault();openResult(items[activeIndex],currentSuggestions.query);}
  }
  async function search(offset=0){
    if(composingRef.current)return;
    closeSuggestions();
    const q=query.trim();if(!q){setError('请输入订单号、买家名称或聊天关键词。');return;}
    const parameters=offset&&submitted.current?{...submitted.current,offset:String(offset)}:{q,type,accountId:range==='all'?'all':scope?.accountId||'all',platform:range==='all'?'all':scope?.platform||'all',offset:'0',limit:'20'};
    const request=++serial.current;setBusy(true);setError('');
    try{const value=await api('/conversations/search?'+new URLSearchParams(parameters).toString());if(request===serial.current){setResult(value);submitted.current=parameters;}}
    catch(e){if(request===serial.current){setError(e.message);setResult(null);}}
    finally{if(request===serial.current)setBusy(false);}
  }
  function clear(){resetSearch();pasteEpoch.current++;pasteLock.current=false;setQuery('');setSuggestionsOpen(false);setPasting(false);setError('');inputRef.current?.focus();}
  function insertPasted(value,start,end,original){
    const input=inputRef.current;if(!input)return;
    if(input.value!==original){setError('搜索内容已变化，请重新点击粘贴。');return;}
    const text=pastedText(value);if(!text){setError('剪贴板里没有可搜索的文字，请先复制订单号、买家名称或聊天关键词。');input.focus();return;}
    const available=Math.max(0,160-(original.length-(end-start))),inserted=text.slice(0,available),next=original.slice(0,start)+inserted+original.slice(end);
    changeQuery(next);setError(inserted.length<text.length?'搜索内容最多160字，已粘贴可容纳的部分，请核对。':'');
    requestAnimationFrame(()=>{if(inputRef.current===input){input.focus();input.setSelectionRange(start+inserted.length,start+inserted.length);}});
  }
  function paste(event){
    const value=event.clipboardData?.getData('text/plain');
    if(typeof value==='string'&&value.length){event.preventDefault();const input=event.currentTarget;insertPasted(value,input.selectionStart??0,input.selectionEnd??0,input.value);}
    else if(event.clipboardData?.files?.length){event.preventDefault();setError('历史搜索框接受文字，请先复制订单号、买家名称或聊天关键词。');}
  }
  async function pasteFromClipboard(){
    const input=inputRef.current;if(!input||pasteLock.current)return;
    const original=input.value,start=input.selectionStart??original.length,end=input.selectionEnd??start,epoch=pasteEpoch.current;
    pasteLock.current=true;setPasting(true);setError('');
    try{
      if(typeof navigator.clipboard?.readText!=='function')throw Error('clipboard-unavailable');
      const value=await navigator.clipboard.readText();if(epoch===pasteEpoch.current)insertPasted(value,start,end,original);
    }catch{if(epoch===pasteEpoch.current){setError('浏览器未允许读取剪贴板。请点进搜索框后按 Ctrl＋V，或右键选择“粘贴”；若弹出剪贴板权限提示，可按需允许。');inputRef.current?.focus();}}
    finally{if(epoch===pasteEpoch.current){pasteLock.current=false;setPasting(false);}}
  }
  return <section className="conversation-search" aria-label="历史会话搜索">
    <form className="conversation-search-form" onSubmit={event=>{event.preventDefault();search();}}>
      <div className="conversation-search-suggest-anchor" ref={suggestionRef} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))closeSuggestions();}} onKeyDown={event=>{if(event.key==='Escape'&&!composingRef.current&&!event.nativeEvent?.isComposing){event.preventDefault();inputRef.current?.focus();closeSuggestions();}}}>
        <label className="conversation-search-input"><Search size={18}/><input ref={inputRef} role="combobox" aria-label="搜索历史会话" aria-autocomplete="list" aria-expanded={showSuggestions} aria-controls={showSuggestions?listId:undefined} aria-activedescendant={showSuggestions&&currentSuggestions?.items[activeIndex]?listId+'-'+activeIndex:undefined} value={query} maxLength={160} autoComplete="off" spellCheck={false} onPaste={paste} onFocus={()=>setSuggestionsOpen(true)} onKeyDown={navigateSuggestions} onCompositionStart={()=>{composingRef.current=true;suggestionSerial.current++;setComposing(true);}} onCompositionEnd={event=>{composingRef.current=false;setComposing(false);changeQuery(event.currentTarget.value);}} onChange={event=>changeQuery(event.target.value)} placeholder="输入订单号、买家名称或聊天关键词"/></label>
        {showSuggestions&&<div className="conversation-search-suggestions" aria-label="即时匹配会话">
          <div className="conversation-search-suggest-heading"><strong>匹配会话{currentSuggestions?' · '+currentSuggestions.total:''}</strong><span>输入后自动查找 · ↑↓ 选择，回车打开</span></div>
          {blocked&&<p className="conversation-search-suggest-note">请先保存当前未发送内容，再打开其他会话。</p>}
          <div id={listId} role="listbox" aria-label="历史会话联想结果" aria-busy={suggestionsBusy} className="conversation-search-suggest-list">
            {suggestionsBusy||!currentSuggestions&&!suggestionsError?<p className="conversation-search-suggest-state" role="status"><LoaderCircle className="spin" size={16}/>正在查找…</p>:suggestionsError?<p className="conversation-search-suggest-state" role="alert">{suggestionsError}</p>:!currentSuggestions.items.length?<p className="conversation-search-suggest-state" role="status">没有匹配会话，可更换关键词或扩大搜索范围。</p>:currentSuggestions.items.map((item,index)=><button type="button" role="option" id={listId+'-'+index} key={item.conversationId} aria-selected={activeIndex===index} data-active={activeIndex===index} disabled={blocked} className="conversation-search-suggestion" onMouseDown={event=>event.preventDefault()} onMouseEnter={()=>setActiveIndex(index)} onClick={()=>openResult(item,currentSuggestions.query)}><ResultContent item={item} query={currentSuggestions.query} accounts={accounts} channels={channels}/></button>)}
          </div>
          {currentSuggestions?.items.length>0&&<button type="button" className="conversation-search-suggest-all" onClick={()=>search()}>查看全部 {currentSuggestions.total} 个匹配会话<ChevronRight size={15}/></button>}
        </div>}
      </div>
      <button type="button" className="button conversation-search-paste" disabled={pasting} onClick={pasteFromClipboard} title="将剪贴板文字粘贴到搜索框">{pasting?<LoaderCircle className="spin" size={16}/>:<ClipboardPaste size={16}/>}粘贴</button>
      <select aria-label="历史搜索类型" value={type} onChange={event=>{resetSearch();setType(event.target.value);setSuggestionsOpen(true);}}><option value="all">全部内容</option><option value="buyer">买家名称 / 标识</option><option value="order">订单信息</option><option value="message">聊天关键词</option></select>
      <select aria-label="历史搜索范围" value={range} onChange={event=>{resetSearch();setRange(event.target.value);setSuggestionsOpen(true);}}><option value="current">当前查看范围</option><option value="all">全店所有渠道</option></select>
      <button type="submit" className="button" disabled={busy}>{busy?<LoaderCircle className="spin" size={16}/>:<Search size={16}/>}搜索历史</button>
      {(result||query||error)&&<button type="button" className="icon-button" aria-label="清空历史搜索" onClick={clear}><X size={17}/></button>}
    </form>
    {error&&<p className="conversation-search-error" role="alert">{error}</p>}
    {result&&<div className="conversation-search-results" aria-label="历史会话搜索结果">
      <div className="conversation-search-summary"><strong>找到 {result.total} 个会话</strong><span>按最近匹配时间排列 · 仅搜索已保存的聊天和订单信息</span></div>
      {blocked&&<p className="conversation-search-note" role="status">当前有未发送内容或正在处理的操作，请先保存或完成后再打开其他会话。</p>}
      {!result.items.length?<p className="conversation-search-empty">没有找到相关历史会话，可更换关键词或选择“全店所有渠道”。</p>:<div className="conversation-search-list">{result.items.map(item=>{
        return <button type="button" key={item.conversationId} className="conversation-search-result" disabled={blocked} onClick={()=>openResult(item,result.query)}>
          <ResultContent item={item} query={result.query} accounts={accounts} channels={channels}/>
          <span className="conversation-search-open">打开会话{item.messageId?'并定位消息':''}<ChevronRight size={15}/></span>
        </button>;
      })}</div>}
      {result.total>result.limit&&<div className="conversation-search-pagination"><span>第 {result.offset+1}–{Math.min(result.total,result.offset+result.items.length)} 条，共 {result.total} 条</span><button type="button" className="button" disabled={busy||!result.offset} onClick={()=>search(Math.max(0,result.offset-result.limit))}>上一页</button><button type="button" className="button" disabled={busy||!result.hasMore} onClick={()=>search(result.offset+result.limit)}>下一页</button></div>}
    </div>}
  </section>;
}
