import {immediateHandoffCategory,requestsHuman} from '../shared/reception-policy.mjs';

// This is an ephemeral, read-only view of backend-provided chat rows. It is
// input to semantic interpretation, not a query capability or a policy engine.
const MAX_ROWS=64,MAX_HISTORY_ROWS=24,MAX_HISTORY_BYTES=18000;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=(value,max=1200)=>typeof value==='string'?value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu,'').slice(0,max):'';
const identifier=value=>typeof value==='string'&&value.length<=100&&value.length>0&&!/[\x00-\x1f\x7f]/u.test(value)?value:null;
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/u.test(value)?value:null;
const orderId=value=>typeof value==='string'&&/^\d{10,32}$/u.test(value)?value:null;
const metaOf=row=>{try{const meta=typeof row?.meta==='string'?JSON.parse(row.meta):row?.meta;return object(meta)?meta:{};}catch{return {};}};
const scopedContainers=meta=>[meta,meta.productCard,meta.orderCard,meta.productMatch,meta.officialProduct,meta.productStock?.selectionContext,meta.clarification,meta.recommendation,meta.logistics,meta.orderPrice,meta.orderDispatch,...(Array.isArray(meta.productCards)?meta.productCards.slice(0,12):[])].filter(object);
function foreign(row,meta,accountId,conversationId){
  return [row,...scopedContainers(meta)].some(value=>{
    const accounts=[value?.accountId,value?.account_id],conversations=[value?.conversationId,value?.conversation_id];
    return accounts.some(scope=>scope!=null&&scope!==accountId)||conversations.some(scope=>scope!=null&&scope!==conversationId);
  });
}
const endsTopic=meta=>meta.endsPreviousTopic===true||meta.ordinaryConversation?.endsPreviousTopic===true||meta.ordinaryConversation?.resetsOrderContext===true;
const reviewed=meta=>!!(meta.trainingRuleId||meta.requiredTrainingRuleId||meta.fixedReplyId||String(meta.mode||'').startsWith('fixed')||/training/u.test(String(meta.mode||'')));
function specifications(value){
  const result={};
  if(object(value))for(const dimension of ['color','size']){
    const chosen=text(value[dimension],200).trim();if(chosen)result[dimension]=chosen;
  }
  return result;
}
function officialIdentity(meta,accountId){
  const match=meta.productMatch,official=meta.officialProduct;
  if(match?.officialVerified===true&&nativeId(match.nativeProductId))return match.nativeProductId;
  if(official?.accountId===accountId&&official?.identityVerified===true&&nativeId(official.nativeProductId))return official.nativeProductId;
  return null;
}
function verifiedOrder(meta,accountId){
  for(const value of [meta.orderPrice,meta.orderDispatch]){
    if(value?.verified===true&&value.accountId===accountId&&!value.unavailable&&orderId(value.orderId))return value.orderId;
  }
  const value=meta.logistics;
  // Successful ai-logistics results predate an explicit verified flag. Require
  // their backend source as well; an unavailable result or card proves nothing.
  if(meta.mode==='ai-logistics'&&value?.accountId===accountId&&!value.unavailable&&orderId(value.orderId)
    &&(value.verified===true||Array.isArray(meta.sources)&&meta.sources.slice(0,24).some(source=>source?.source==='wechat-order-logistics'&&source.accountId===accountId&&source.orderId===value.orderId)))return value.orderId;
  return null;
}
function imageDescriptions(meta){
  return (Array.isArray(meta.buyerUnderstanding?.images)?meta.buyerUnderstanding.images:[]).slice(-3).map(image=>({
    ...(identifier(image?.messageId)?{messageId:identifier(image.messageId)}:{}),text:text(image?.summary,700),trusted:false,
  })).filter(image=>image.text);
}
function boundedHistory(rows){
  const result=[];let size=0;
  for(const row of rows.slice(-MAX_HISTORY_ROWS).reverse()){
    const length=JSON.stringify(row).length;if(size+length>MAX_HISTORY_BYTES)break;
    result.unshift(row);size+=length;
  }
  return result;
}

/**
 * Build a bounded JSON state from rows already read for this buyer conversation.
 * Omitted row scopes inherit that caller scope; any explicit conflicting scope
 * is excluded and breaks continuity. Titles, image descriptions, buyer IDs and
 * model output never establish inventory, product facts or order ownership.
 *
 * Product identityVerified records prior official resolution only. Consumers
 * must re-read current official product data and query orders through the
 * current conversation's buyer service, including when order is present.
 * Buyer statements/currentQuestion are untrusted text for the semantic model;
 * corrections are deliberately not translated into facts by keyword rules.
 */
export function buildReceptionState({question,history=[],currentMessages=[],accountId,conversationId}={}){
  const account=identifier(accountId),conversation=identifier(conversationId),currentQuestion=text(question,6000);
  const state={accountId:account,conversationId:conversation,currentQuestion,product:null,order:null,pending:null,history:[],buyer:{statements:[]},
    protected:{humanBoundary:false,manualRequired:false,operationRequired:false,reviewedRuleRequired:false,pendingTasks:[],operationAuthorization:false},
    topic:{boundaryMessageId:null,endedPreviousTopic:false,correctionPresent:false}};
  if(!account||!conversation)return state;
  const current=Array.isArray(currentMessages)?currentMessages.slice(-MAX_ROWS):[];
  const currentIds=new Set(current.map(row=>identifier(row?.id)).filter(Boolean)),currentObjects=new Set(current);
  const prior=(Array.isArray(history)?history:[]).filter(row=>!currentObjects.has(row)&&(!identifier(row?.id)||!currentIds.has(row.id))).slice(-MAX_ROWS);
  const rows=[...prior,...current].slice(-MAX_ROWS);
  let view=[];
  const reset=(messageId=null,{preserveBuyer=false}={})=>{state.product=null;state.order=null;state.pending=null;view=[];if(!preserveBuyer)state.buyer.statements=[];state.topic.boundaryMessageId=messageId;};
  const pendingTask=(category,messageId)=>{
    if(!['manual','invoice','after-sales'].includes(category))return;
    state.protected.pendingTasks.push({category,...(messageId?{messageId}:{})});
    state.protected.pendingTasks=state.protected.pendingTasks.slice(-8);
  };
  for(const row of rows){
    if(!object(row)||!['buyer','assistant','human','system'].includes(row.role))continue;
    const meta=metaOf(row),messageId=identifier(row.id);
    if(foreign(row,meta,account,conversation)){reset();continue;}
    if(['human','system'].includes(row.role)){
      reset(messageId);state.protected.humanBoundary=true;
      view.push({role:row.role,text:text(row.body),...(messageId?{messageId}:{})});continue;
    }
    if(endsTopic(meta)){reset(messageId);state.topic.endedPreviousTopic=true;}
    const entry={role:row.role,text:text(row.body),...(messageId?{messageId}:{})};
    const nativeCard=row.role==='buyer'?nativeId(meta.productCard?.id):null;
    const orderCard=row.role==='buyer'?orderId(meta.orderCard?.id):null;
    if(nativeCard&&!orderCard){
      // A fresh buyer card starts a product topic even if it repeats an ID.
      reset(messageId,{preserveBuyer:true});state.product={nativeProductId:nativeCard,referenceMessageId:messageId,identityVerified:false,confirmedSpecifications:{}};
      entry.productReference={nativeProductId:nativeCard,identityVerified:false};
    }
    if(orderCard){
      reset(messageId);entry.orderReference={orderId:orderCard,identityVerified:false};
    }
    if(row.role==='assistant'){
      const official=officialIdentity(meta,account);
      if(official){
        if(!state.product||state.product.nativeProductId!==official){state.product={nativeProductId:official,referenceMessageId:messageId,identityVerified:true,confirmedSpecifications:{}};state.order=null;state.pending=null;}
        else state.product.identityVerified=true;
        entry.productReference={nativeProductId:official,identityVerified:true};
      }
      const selection=meta.productStock?.selectionContext,selectedId=nativeId(selection?.nativeProductId);
      if(selection?.accountId===account&&selectedId&&(!state.product||state.product.nativeProductId===selectedId)){
        state.product??={nativeProductId:selectedId,referenceMessageId:messageId,identityVerified:true,confirmedSpecifications:{}};
        state.product.identityVerified=true;
        // Each snapshot is the complete canonical choice, not a patch. This
        // preserves deliberate dimension clearing and latest-color corrections.
        state.product.confirmedSpecifications=specifications(selection.confirmedSpecifications);
      }
      const verified=verifiedOrder(meta,account);
      if(verified){state.order={orderId:verified,referenceMessageId:messageId};entry.orderReference={orderId:verified,identityVerified:true};}
      const clarification=meta.clarification;
      if(meta.action==='clarify'&&object(clarification)){
        const original=text(clarification.question,2000),inquiry=text(clarification.inquiry||clarification.kind,80);
        if(original||inquiry)state.pending={question:original,inquiry};
      }else if(meta.action==='answer')state.pending=null;
      if(meta.action==='handoff'){
        pendingTask(meta.handoffCategory,messageId);state.pending=null;
        if(meta.handoffCategory==='manual'&&meta.handoffBlocking!==false)state.protected.manualRequired=true;
        if(reviewed(meta)){state.protected.reviewedRuleRequired=true;state.protected.manualRequired=true;}
      }
      const images=imageDescriptions(meta);if(images.length)entry.imageDescriptions=images;
    }
    if(row.role==='buyer'){
      if(requestsHuman(entry.text)){state.protected.manualRequired=true;pendingTask('manual',messageId);}
      if(entry.text)state.buyer.statements.push({...(messageId?{messageId}:{}),text:entry.text});
      state.buyer.statements=state.buyer.statements.slice(-12);
    }
    view.push(entry);
  }
  // Current raw text is kept separate so a correction never silently replaces
  // an official SKU choice before interpretation and backend revalidation.
  if(currentQuestion&&!state.buyer.statements.some(row=>row.text===text(currentQuestion)))state.buyer.statements.push({text:text(currentQuestion)});
  state.buyer.statements=state.buyer.statements.slice(-12);
  state.history=boundedHistory(view);
  state.protected.manualRequired=state.protected.manualRequired||requestsHuman(currentQuestion);
  const required=immediateHandoffCategory(currentQuestion,[]);
  state.protected.operationRequired=required!==null&&required!=='manual';
  // Corrections are an interpretation task, not a regex-derived state fact.
  // The false default means no correction has yet been semantically confirmed.
  return state;
}
