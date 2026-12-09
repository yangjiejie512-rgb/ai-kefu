import {buildReceptionState} from './reception-state.mjs';
import {createReceptionAction} from './reception-action.mjs';
import {fixedReply,hasFixedReplyConflict} from './fixed-replies.mjs';
import {approvedTrainingRules,matchTrainingAnswer,matchTrainingHandoff} from './training-runtime.mjs';
import {immediateHandoffCategory,isEmotionOnlyMessage} from '../shared/reception-policy.mjs';
import {classifyOrdinaryConversation} from '../shared/ordinary-conversation.mjs';
import {isNotPurchasedOrderCorrection,isPurchasedOrderStockQuestion,prospectiveDispatchContext} from '../shared/product-stock-context.mjs';
import {AppError} from './assistant.mjs';

const metaOf=row=>{try{return typeof row?.meta==='string'?JSON.parse(row.meta):row?.meta||{};}catch{return {};}};
const addUsage=(...values)=>{
  const valid=values.filter(value=>value&&Number.isFinite(value.input)&&Number.isFinite(value.output));
  if(!valid.length)return null;
  return valid.reduce((total,value)=>({input:total.input+value.input,output:total.output+value.output,...(Number.isFinite(value.reasoning)||Number.isFinite(total.reasoning)?{reasoning:(total.reasoning||0)+(value.reasoning||0)}:{})}),{input:0,output:0});
};

// This is only a choice to retain the original pipeline. In particular it does
// not select a fixed reply ahead of that pipeline's factual/conflict checks.
export function preservedReceptionRoute(db,input){
  const {question,history=[],requiredCategory,accountId,fallbackProductId}=input;
  if(requiredCategory||immediateHandoffCategory(question,history))return 'required-human';
  if(classifyOrdinaryConversation(question,{history}).canHandle||isEmotionOnlyMessage(question,history))return 'ordinary';
  if(fixedReply(db,question)||hasFixedReplyConflict(db,question))return 'saved-reply';
  const newCard=(input.currentMessages||[]).some(row=>row?.role==='buyer'&&(metaOf(row).productCard||metaOf(row).msgType==='product_share'));
  const rules=approvedTrainingRules(db,{accountId,productId:newCard?null:fallbackProductId||null});
  if(matchTrainingHandoff(rules,question,history)||matchTrainingAnswer(rules,question))return 'approved-training';
  return null;
}

export function createReceptionCoordinator({db,planner,legacy,execute,getScope,getRequiredCategory,getLearningExamples=()=>null,available=()=>true}){
  function scope(input){
    const value=getScope(input.conversationId);
    if(!value||value.account_id!==input.accountId)throw new AppError('当前会话的店铺关联已变更，请重新打开会话。',409);
    return value;
  }
  return {async run(input){
    if(!input.accountId||!input.conversationId||!available())return legacy(input);
    const before=scope(input);
    if(before.mode!=='ai')return legacy(input);
    const required=input.requiredCategory||getRequiredCategory(input.conversationId,{question:input.question,currentMessages:input.currentMessages||[],accountId:input.accountId,mode:before.mode});
    const protectedInput={...input,...(required?{requiredCategory:required}:{})};
    if(preservedReceptionRoute(db,protectedInput))return legacy(protectedInput);
    const built=buildReceptionState(input);
    // Historical flags are context, not authority. Only the existing current
    // mode/pending-task and approved-rule gates decide whether work is locked.
    let humanReceptionExamples=null;
    try{humanReceptionExamples=getLearningExamples(input);}catch{}
    const state={...built,humanReceptionExamples,protected:{...built.protected,manualRequired:false,operationRequired:false,reviewedRuleRequired:false,pendingTasks:[],operationAuthorization:false}};
    let plan;
    try{plan=await planner.plan({question:input.question,state,accountId:input.accountId});}catch{plan=null;}
    const after=scope(input);
    if(after.mode!==before.mode||after.version!==before.version)throw new AppError('接待状态已变化，本轮理解结果已作废。',409);
    const originalRoute=async()=>{
      const result=await legacy(input);
      return plan?.usage?{...result,usage:addUsage(result.usage,plan.usage),model:result.model||plan.model||null,provider:result.provider||plan.provider}:result;
    };
    const action=createReceptionAction(plan,{question:input.question,state,accountId:input.accountId,conversationId:input.conversationId});
    if(!action||action.task==='legacy')return originalRoute();
    // A semantic guess cannot cancel an explicit purchase boundary already
    // recognized by the original order/product flow.
    if(['order-logistics','order-price'].includes(action.task)&&(isNotPurchasedOrderCorrection(input.question)||prospectiveDispatchContext(input.question,input.history||[],{currentMessages:input.currentMessages||[]})))return originalRoute();
    if(['product-stock','product-dispatch','product-options'].includes(action.task)&&isPurchasedOrderStockQuestion(input.question))return originalRoute();
    const result=await execute({...input,semanticAction:action},state);
    if(!result||typeof result.reply!=='string')return originalRoute();
    const latest=scope(input);
    if(latest.mode!==before.mode||latest.version!==before.version)throw new AppError('接待状态已变化，查询结果不再用于本轮回复。',409);
    let completed=null;
    if(result.action!=='handoff'){
      try{completed=await planner.complete({plan,state,result,accountId:input.accountId});}catch{}
    }
    const finalScope=scope(input);
    if(finalScope.mode!==before.mode||finalScope.version!==before.version)throw new AppError('接待状态已变化，本轮回复已作废。',409);
    // The original verified reply/actions and factual metadata stay intact.
    // The model sees the result but cannot rewrite approved business wording.
    return {...result,model:result.model||plan.model||null,provider:result.provider||plan.provider,
      usage:addUsage(result.usage,plan.usage,completed?.usage),
      semanticReception:{version:1,task:action.task,tool:action.action,protocol:'function-calling',resultUsed:completed?.ok===true,verifiedReplyPreserved:true}};
  }};
}
