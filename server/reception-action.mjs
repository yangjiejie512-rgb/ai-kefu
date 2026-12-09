// Only this server module can brand a planned action. JSON, object spread and
// caller-supplied lookalikes cannot acquire the capability used by handlers.
const branded=new WeakSet();
const meanings=Object.freeze({
  'product-stock':'check-availability','product-dispatch':'check-dispatch-time',
  'order-logistics':'check-order-logistics','order-price':'check-order-price',
  'product-options':'list-product-options','product-question':'ask-product-information',
  recommendation:'find-products',clarify:'missing-information',conversation:'ordinary-conversation',legacy:'existing-business-route',
});
const capabilities=Object.freeze({
  read_current_product:['product-options','product-question'],query_current_stock:['product-stock','product-dispatch'],
  query_buyer_orders:['order-logistics'],query_order_price:['order-price'],search_shop_products:['recommendation'],
  answer_from_approved_information:['product-question','conversation'],ask_missing_information:['clarify'],retain_existing_route:['legacy'],
});
const categories=new Set(['down-jacket','padded-jacket','coat','jeans','dress','skirt-separate','long-skirt','skirt','sweater','shirt','hoodie','pants','outerwear','top']);
const subjects=new Set(['sizing','measurement','material','warmth','accessories','fit','care','price','other']);
const selectionTasks=new Set(['product-stock','product-dispatch','product-options','product-question']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const identity=value=>typeof value==='string'&&value.length>0&&value.length<=100&&!/[\x00-\x1f\x7f]/u.test(value);
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/u.test(value)?value:null;
const normalized=value=>value.normalize('NFKC').trim();
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
function cleanSlot(value){
  if(typeof value!=='string'||!value.isWellFormed()||!value.trim()||value.length>24)return null;
  const text=normalized(value);
  return text.length<=24&&/[\p{L}\p{N}]/u.test(text)&&!/[^\p{L}\p{N} /-]/u.test(text)&&!/[0-9]{5,}/u.test(text)?text:null;
}
function color(value){
  const text=cleanSlot(value);if(!text||/^[\d /-]+$/u.test(text))return null;
  return text.toLocaleLowerCase('en').replace(/\s+/gu,' ').replace(/色$/u,'').trim()||null;
}
function size(value){
  const text=cleanSlot(value)?.toUpperCase();
  if(!text||!/^(?:\d{1,3}(?:\/\d{1,3}[A-Z]?)?|[2-9]XL|X{1,5}L|X{1,3}S|S|M|L|均[码碼]|[大小中][号號])(?:[码碼号號])?$/u.test(text))return null;
  if(/^均[码碼]$/u.test(text))return '均码';
  if(/^[大小中][号號]$/u.test(text))return text.replace('號','号');
  const bare=text.replace(/[码碼号號]$/u,'');
  return /^[2-9]XL$/u.test(bare)?'X'.repeat(Number(bare[0]))+'L':bare;
}
function colorInQuestion(chosen,question){
  const raw=normalized(question).toLocaleLowerCase('en').replace(/\s+/gu,' ');
  // ASCII colors must occupy a word; "red" in "credit" is no selection.
  if(/^[a-z0-9 /-]+$/u.test(chosen))return new RegExp('(?<![a-z0-9])'+escape(chosen)+'(?:色)?(?![a-z0-9])','u').test(raw);
  return raw.includes(chosen);
}
function sizeInQuestion(chosen,question){
  const raw=normalized(question).toUpperCase();
  if(/^\d/u.test(chosen)){
    const literal=escape(chosen);
    // Numeric body measurements and identifiers are not selected sizes. Only
    // an explicit size unit/field can ground a numeric SKU choice this turn.
    return new RegExp('(?<![A-Z0-9/])'+literal+'\\s*[码碼号號](?![A-Z0-9/])','u').test(raw)
      ||new RegExp('(?:尺[码碼]|[码碼]数|[碼码]數|\\bSIZE)\\s*(?:[:：=是为為]\\s*)*'+literal+'(?![A-Z0-9/])','u').test(raw);
  }
  for(const match of raw.matchAll(/(?<![A-Z0-9_'’])(?:[2-9]XL|X{1,5}L|X{1,3}S|S|M|L)(?:[码碼号號])?(?![A-Z0-9_'’])|均[码碼]|[大小中][号號]/gu)){
    if(size(match[0])===chosen)return true;
  }
  return false;
}

/**
 * Turn a validated planner request into a scoped, nonserializable capability.
 * Slot provenance is checked again independently of the model's validation.
 * This capability never establishes stock, order ownership, SKU existence or
 * authority for an operation. Backend handlers retain those existing checks.
 */
export function createReceptionAction(plan,{question,state,accountId,conversationId}={}){
  if(!object(plan)||plan.ok!==true||plan.source!=='reception-planner'||plan.protocol!=='function-calling'
    ||!identity(accountId)||!identity(conversationId)||!object(state)||state.accountId!==accountId||state.conversationId!==conversationId
    ||typeof question!=='string'||!question.trim()||question.length>6000||!question.isWellFormed()
    ||typeof plan.action!=='string'||!Object.hasOwn(capabilities,plan.action)||!capabilities[plan.action].includes(plan.task)||meanings[plan.task]!==plan.meaning
    ||!object(plan.slots)||Object.keys(plan.slots).some(key=>!['color','size'].includes(key)))return null;
  if(Object.hasOwn(plan,'categoryKey')&&(plan.task!=='recommendation'||!categories.has(plan.categoryKey)))return null;
  if(Object.hasOwn(plan,'subject')&&(plan.task!=='product-question'||!subjects.has(plan.subject)))return null;
  if(!selectionTasks.has(plan.task)&&Object.keys(plan.slots).length)return null;
  const product=object(state.product)?state.product:null;
  if(product&&(product.accountId!=null&&product.accountId!==accountId||product.conversationId!=null&&product.conversationId!==conversationId))return null;
  const confirmed=nativeId(product?.nativeProductId)&&object(product?.confirmedSpecifications)?product.confirmedSpecifications:{},slots={};
  for(const [field,value]of Object.entries(plan.slots)){
    const canonical=field==='color'?color(value):size(value);
    if(!canonical)return null;
    const previous=field==='color'?color(confirmed[field]):size(confirmed[field]);
    if(canonical!==previous&&!(field==='color'?colorInQuestion(canonical,question):sizeInQuestion(canonical,question)))return null;
    slots[field]=canonical;
  }
  const action=Object.freeze({task:plan.task,action:plan.action,meaning:plan.meaning,slots:Object.freeze(slots),
    ...(Object.hasOwn(plan,'categoryKey')?{categoryKey:plan.categoryKey}:{}),...(Object.hasOwn(plan,'subject')?{subject:plan.subject}:{}),
    accountId,conversationId,nativeProductId:nativeId(product?.nativeProductId)});
  branded.add(action);return action;
}

/** Checks identity in this process, optionally narrowed to one handler/scope. */
export function isReceptionAction(value,{accountId,conversationId,tasks}={}){
  return object(value)&&branded.has(value)&&(accountId===undefined||value.accountId===accountId)
    &&(conversationId===undefined||value.conversationId===conversationId)
    &&(tasks===undefined||Array.isArray(tasks)&&tasks.includes(value.task));
}
