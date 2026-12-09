import { safeChatUrl } from './chat-links.mjs';

const placeholders=/^\[(?:买家发送了(?:图片|视频|文件|订单卡片|待人工查看的消息)|商品卡片(?:\].*)?)\]?$/u;
const exactId=value=>typeof value==='string'?value.trim().slice(0,100):typeof value==='number'&&Number.isSafeInteger(value)?String(value):'';
export function receivedCard(message = {}) {
  const meta=message.meta||{};
  const type=meta.msgType==='order_share'?'order':meta.msgType==='product_share'?'product':null;
  if(!type)return null;
  const raw=(type==='order'?meta.orderCard:meta.productCard)||meta.card||(type==='order'?meta.orderShare:meta.productShare)||{};
  const historic=type==='product'?String(message.body||'').match(/^\[商品卡片\]\s*([0-9]{1,32})(?:\s|$)/)?.[1]:'';
  const id=exactId(raw.id??raw.productId??raw.product_id??raw.orderId??raw.order_id??meta.productId??meta.orderId??historic??'');
  const title=typeof raw.title==='string'?raw.title.slice(0,300):'';
  const candidate=raw.url||raw.link||meta.cardUrl;
  return {type,id,title,url:typeof candidate==='string'?safeChatUrl(candidate):null};
}

export function messageCopyText(message = {}) {
  const meta=message.meta||{},body=typeof message.body==='string'?message.body:'';
  const card=receivedCard(message)||meta.productCard&&{type:'product',id:String(meta.productCard.id||''),title:meta.productCard.title||'',url:safeChatUrl(meta.productCard.url)};
  if(card?.type==='order')return card.id;
  const pieces=[];
  if(body.trim()&&!placeholders.test(body.trim()))pieces.push(body);
  if(card){const label=card.type==='order'?'订单卡片':'商品卡片';pieces.push([label,card.title,card.id?'ID '+card.id:'',card.url||''].filter(Boolean).join(' · '));}
  if(!pieces.length&&meta.images?.length)pieces.push(meta.images.map(asset=>'['+({image:asset.isSticker?'表情包':'图片',audio:'语音文件',video:'视频',file:'文件'}[asset.kind||'image']||'附件')+'] '+(asset.name||'')).join('\n'));
  if(!pieces.length){const label={image:'图片',video:'视频',file:'文件',voice:'语音',reference:'引用消息'}[meta.msgType];pieces.push(label?'['+label+']':body.trim()||'[消息]');}
  const quote=meta.quote||meta.reference,excerpt=quote?.text||quote?.content;
  const quoted=typeof excerpt==='string'&&excerpt.trim()?`【引用${quote.fromName||quote.from_name||(quote.role==='buyer'?'买家':'客服')}：${excerpt}】`:'';
  return [quoted,...pieces].filter(Boolean).join('\n');
}

export function quoteMessagePreview(message = {}) {
  const body=typeof message.body==='string'?message.body:'';
  const card=receivedCard(message);
  if(card?.type==='order'&&(!body.trim()||placeholders.test(body.trim())))return ['订单卡片',card.title,card.id?'ID '+card.id:'',card.url||''].filter(Boolean).join(' · ').slice(0,240);
  return (body.trim()&&!placeholders.test(body.trim())?body:messageCopyText({...message,meta:{...message.meta,quote:null,reference:null}})).slice(0,240);
}

function selectedTextCopy(text,doc){
  if(!doc?.createElement||typeof doc.execCommand!=='function')return false;
  const focused=doc.activeElement,ranges=[];
  let field,selection,inputSelection;
  try{
    selection=doc.getSelection?.();
    if(selection)for(let i=0;i<selection.rangeCount;i++)ranges.push(selection.getRangeAt(i).cloneRange());
    if(typeof focused?.selectionStart==='number')inputSelection=[focused.selectionStart,focused.selectionEnd,focused.selectionDirection];
    field=doc.createElement('textarea');field.value=text;field.readOnly=true;field.tabIndex=-1;field.setAttribute('aria-hidden','true');
    Object.assign(field.style,{position:'fixed',left:'0',top:'0',width:'1px',height:'1px',padding:'0',border:'0',opacity:'0',pointerEvents:'none',fontSize:'16px'});
    // Native modal dialogs make document.body inert. Keep the copy selection
    // inside the active dialog so its focus trap cannot steal the selection.
    const container=focused?.closest?.('dialog[open], [role="dialog"], [aria-modal="true"]')||doc.body;
    container.appendChild(field);field.focus({preventScroll:true});field.select();field.setSelectionRange?.(0,text.length);
    return doc.execCommand('copy')===true;
  }catch{return false;}
  finally{
    try{field?.remove();}catch{}
    try{focused?.focus?.({preventScroll:true});if(inputSelection)focused.setSelectionRange?.(...inputSelection);}catch{}
    try{if(selection){selection.removeAllRanges();for(const range of ranges)selection.addRange(range);}}catch{}
  }
}

export async function copyMessageText(message, environment = globalThis) {
  const text=typeof message==='string'?message:messageCopyText(message);
  if(!text.trim())throw new Error('这条消息没有可复制的内容。');
  // Run the synchronous selection copy while this click still owns the user
  // gesture. Waiting for a denied clipboard permission first can lose it.
  if(selectedTextCopy(text,environment.document))return text;
  try{if(typeof environment.navigator?.clipboard?.writeText==='function'){await environment.navigator.clipboard.writeText(text);return text;}}catch{}
  throw new Error('复制未完成，请选中文字后按Ctrl+C。');
}

const mediaMimes=new Set(['image/png','image/jpeg','image/gif','image/webp','video/mp4','audio/wav','audio/mpeg','audio/ogg','audio/webm','application/octet-stream','application/pdf']);
export function mediaDataUrl(value){
  const mime=value?.kind==='file'?'application/octet-stream':value?.mimeType;
  if(!value||!mediaMimes.has(mime)||typeof value.data!=='string'||!value.data||value.data.length>42*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(value.data))throw new Error('媒体文件格式无效，请重新加载或由人工核实。');
  return 'data:'+mime+';base64,'+value.data;
}

export function receivedMediaKind(message={}){
  const type=message.meta?.msgType;
  if(['image','video','file'].includes(type))return type;
  return null;
}
