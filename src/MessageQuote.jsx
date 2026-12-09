import React from 'react';
import {CornerUpLeft} from 'lucide-react';
import BuyerMedia from './BuyerMedia.jsx';
import {ChatText,ChatImages} from './ChatMedia.jsx';
import {resolveMessageQuote} from './message-quote.mjs';
import './quote-reply.css';

export default function MessageQuote({message,messages,quoteIndex,conversationId,api,onLocate,renderKnowledge}){
  const quote=resolveMessageQuote(message,messages,conversationId,quoteIndex);
  if(!quote)return null;
  const media=quote.incomingMedia||quote.images.length>0||quote.attachments.length>0;
  return <blockquote className="chat-quote message-quote">
    <header><span>引用{quote.sender}：</span>{quote.source&&onLocate&&<button type="button" className="quote-location-button" onClick={()=>onLocate(quote.source.id)} aria-label="定位所引用的原消息"><CornerUpLeft size={13}/>定位原消息</button>}</header>
    <div className="message-quote-text"><ChatText text={quote.text}/></div>
    {media&&!quote.recalled&&<div className="message-quote-media">
      {quote.incomingMedia&&<BuyerMedia key={quote.source.id} message={quote.source} conversationId={conversationId} api={api}/>}
      {quote.images.length>0&&<ChatImages images={quote.images} api={api}/>}
      {quote.attachments.map(image=>renderKnowledge?<React.Fragment key={image.id}>{renderKnowledge(image)}</React.Fragment>:null)}
    </div>}
    {quote.unavailable&&<small className="message-quote-unavailable">原消息不在当前记录中，暂不能查看原图或定位。</small>}
  </blockquote>;
}
