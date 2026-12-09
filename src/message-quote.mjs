const metaOf=message=>{
  const value=message?.meta;
  if(value&&typeof value==='object'&&!Array.isArray(value))return value;
  try{const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};}catch{return{};}
};
const identifier=value=>typeof value==='string'&&value.length>0&&value.length<=100?value:null;
const recalled=meta=>meta.recalled===true||meta.recall?.status==='recalled';
const assets=(value)=>Array.isArray(value)?value.filter(item=>item&&typeof item==='object'&&typeof item.id==='string'):[];
const kindLabel=kind=>({2:'[图片]',7:'[视频]',8:'[文件]',image:'[图片]',video:'[视频]',file:'[文件]'})[kind]||'[引用消息]';

export function createMessageQuoteIndex(messages=[],conversationId){
  const local=new Map(),native=new Map();
  const add=(map,id,target)=>{if(!identifier(id))return;const list=map.get(id)||[];list.push(target);map.set(id,list);};
  if(identifier(conversationId)&&Array.isArray(messages))for(const source of messages){
    if(source?.conversation_id!==conversationId||source.role==='system')continue;
    const meta=metaOf(source),target={message:source,meta,part:null};add(local,source.id,target);
    if(source.role==='buyer'&&meta.remote===true)add(native,meta.wechatMsgId,target);
    else if(source.role!=='buyer'&&Array.isArray(meta.wechatSentParts))for(const part of meta.wechatSentParts){
      if(part&&identifier(part.msgId))add(native,part.msgId,{message:source,meta,part});
    }
  }
  return {conversationId,find:(type,id)=>((type==='local'?local:native).get(id)||[])};
}

// Native IDs are matched only against records already belonging to this exact
// conversation. A reference's content is a textual summary, never a media URL.
// Ambiguous IDs and missing historical send receipts must not select a guess.
export function resolveMessageQuote(message,messages=[],conversationId=message?.conversation_id,index){
  const meta=metaOf(message),local=meta.quote&&typeof meta.quote==='object'?meta.quote:null;
  const reference=!local&&meta.reference&&typeof meta.reference==='object'?meta.reference:null;
  const quote=local||reference;if(!quote||!identifier(conversationId)||message?.conversation_id!==conversationId)return null;
  const id=identifier(quote.id),lookup=index?.conversationId===conversationId?index:createMessageQuoteIndex(messages,conversationId);
  const matches=id?lookup.find(local?'local':'native',id).filter(target=>target.message.id!==message.id&&target.message.conversation_id===conversationId):[];
  const target=matches.length===1?matches[0]:null;
  const sender=String(quote.fromName||(quote.role==='buyer'?'买家':local?'客服':'原消息')).slice(0,80);
  const excerpt=typeof quote.text==='string'?quote.text.slice(0,1000):kindLabel(quote.msgType);
  const result={sender,text:excerpt||kindLabel(quote.msgType),source:null,images:[],attachments:[],incomingMedia:false,recalled:false,unavailable:!target};
  if(!target)return result;
  result.source=target.message;
  if(recalled(target.meta)){result.text='[原消息已撤回]';result.recalled=true;return result;}
  const allImages=assets(target.meta.images),allAttachments=assets(target.meta.attachments);
  if(target.part){
    // A multipart send has several platform message IDs. Display only the
    // attachment whose exact receipt was quoted, not every image in that send.
    if(target.part.kind==='image'&&typeof target.part.assetId==='string'){
      if(target.part.assetSource==='chat')result.images=allImages.filter(image=>image.id===target.part.assetId);
      if(target.part.assetSource==='knowledge')result.attachments=allAttachments.filter(image=>image.id===target.part.assetId);
    }
  }else{
    result.images=allImages.slice(0,4);result.attachments=allAttachments.slice(0,4);
    result.incomingMedia=target.message.role==='buyer'&&['image','video','file'].includes(target.meta.msgType);
  }
  if(local&&typeof target.message.body==='string'&&target.message.body.trim())result.text=target.message.body.slice(0,1000);
  return result;
}

export function quotedMessageElement(container,messageId){
  if(!identifier(messageId))return null;
  return Array.from(container?.querySelectorAll?.('[data-message-id]')||[]).find(node=>node.dataset?.messageId===messageId)||null;
}
