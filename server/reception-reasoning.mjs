import {AppError} from './assistant.mjs';
import {buildReceptionState} from './reception-state.mjs';
import {createReceptionAction} from './reception-action.mjs';
import {preservedReceptionRoute} from './reception-coordinator.mjs';
import {isNotPurchasedOrderCorrection,isPurchasedOrderStockQuestion,prospectiveDispatchContext} from '../shared/product-stock-context.mjs';
import {requiredHandoffCategory} from '../shared/reception-policy.mjs';
import {redactCoachText} from './training-coach.mjs';
import {projectReasoningObservation,finalizeReasoningReply,selectReasoningFallback} from './reception-reasoning-reply.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const subjects=new Set(['sizing','measurement','material','warmth','accessories','fit','care','price','other']);
function unmark(plan){
  if(!object(plan)||plan.ok!==undefined&&plan.ok!==true||plan.source!==undefined&&plan.source!=='reception-planner'||plan.protocol!==undefined&&plan.protocol!=='function-calling')return null;
  const {ok,source,protocol,...value}=plan;return value;
}
const addUsage=(left,right)=>{
  if(!object(right)||!Number.isFinite(right.input)||!Number.isFinite(right.output)||right.input<0||right.output<0)return left;
  return {input:(left?.input||0)+right.input,output:(left?.output||0)+right.output,...(Number.isFinite(left?.reasoning)||Number.isFinite(right.reasoning)?{reasoning:(left?.reasoning||0)+(right.reasoning||0)}:{})};
};
function knowledgePlan(plan){
  plan=unmark(plan);
  if(!object(plan)||plan.action!=='read_approved_knowledge'||plan.task!=='product-question'||plan.meaning!=='ask-product-information'||!object(plan.slots)||Object.keys(plan.slots).length)return null;
  if(Object.keys(plan).some(key=>!['action','task','meaning','slots','subject','query'].includes(key)))return null;
  if(plan.subject!==undefined&&!subjects.has(plan.subject))return null;
  if(plan.query!==undefined&&(typeof plan.query!=='string'||!plan.query.trim()||plan.query.length>240||!plan.query.isWellFormed()||/https?:|www\.|\d{10,}|[\x00-\x1f]/iu.test(plan.query)))return null;
  return Object.freeze({...plan,slots:Object.freeze({})});
}
function ordinaryPlan(plan){
  plan=unmark(plan);
  if(!object(plan)||Object.keys(plan).some(key=>!['action','task','meaning','slots','categoryKey','subject'].includes(key)))return null;
  return {...plan,ok:true,source:'reception-planner',protocol:'function-calling'};
}

/** Bounded read-only planning. This cannot write orders, read recipient data,
 * change a reviewed rule, or grant tool authority from model supplied IDs. */
export function createReceptionReasoning({db,model,execute,readKnowledge,getScope,getEpoch=()=>0,getRequiredCategory=()=>null,getLearningExamples=()=>null,legacy,available=()=>true,maxSteps=3,clock=()=>Date.now()}={}){
  if(!db||typeof model?.start!=='function'||typeof model?.next!=='function'||typeof execute!=='function'||typeof getScope!=='function'||typeof legacy!=='function')throw new Error('Invalid reasoning reception configuration');
  const limit=Math.max(1,Math.min(3,Number.isSafeInteger(maxSteps)?maxSteps:3));
  return {async run(input){
    if(!input?.accountId||!input.conversationId||!available())return legacy(input);
    const initial=getScope(input.conversationId),before=initial?{...initial}:null,epoch=getEpoch();
    if(!before||before.account_id!==input.accountId)throw new AppError('当前会话店铺关联已变化，请重新打开会话。',409);
    if(before.mode!=='ai'||before.enabled===false||before.enabled===0)return legacy(input);
    const required=input.requiredCategory||getRequiredCategory(input.conversationId,{question:input.question,currentMessages:input.currentMessages||[],accountId:input.accountId,mode:before.mode});
    const protectedInput={...input,...(required?{requiredCategory:required}:{})};
    if(requiredHandoffCategory(input.question,input.history||[])||preservedReceptionRoute(db,protectedInput))return legacy(protectedInput);
    const guard=()=>{
      const current=getScope(input.conversationId);
      if(!current||current.account_id!==before.account_id||current.mode!==before.mode||current.version!==before.version||current.enabled===false||current.enabled===0||getEpoch()!==epoch)throw new AppError('接待状态或资料已变化，本轮理解和查询结果已作废。',409);
    };
    const built=buildReceptionState(input);
    // Current mode and preserved guards above are authoritative. An audit row
    // from before an explicit return to AI cannot become a permanent lock.
    const state={...built,protected:{...built.protected,manualRequired:false,operationRequired:false,reviewedRuleRequired:false,pendingTasks:[],operationAuthorization:false}};
    try{state.humanReceptionExamples=getLearningExamples(input);}catch{}
    const records=[],seen=new Set();let session,observation=null,usage=null,modelName=null,provider=null,rounds=0;
    const decorate=result=>({...result,usage:usage||result.usage||null,model:result.model||modelName,provider:result.provider||provider,
      autonomousReception:{version:1,protocol:'function-calling',rounds,tools:records.map(record=>record.observation?.task).filter(Boolean),readOnly:true,reviewedRulesPreserved:true}});
    const fallback=async()=>{
      const verified=selectReasoningFallback(records);
      if(verified)return decorate(verified);
      guard();const result=await legacy(input);guard();usage=addUsage(usage,result.usage);return decorate(result);
    };
    try{
      guard();session=model.start({question:input.question,state,accountId:input.accountId});guard();
      for(let step=0;step<limit;step++){
        guard();let decision;
        try{decision=await model.next({session,observation,step,maxSteps:limit});}catch{guard();return fallback();}
        guard();rounds++;usage=addUsage(usage,decision?.usage);modelName=decision?.model||modelName;provider=decision?.provider||provider;
        if(decision?.kind==='final'){
          const final=finalizeReasoningReply({decision,records,question:input.question,state,clock});
          return final?decorate(final):fallback();
        }
        if(decision?.kind!=='tool'||step===limit-1)return fallback();
        const plan=decision.plan,knowledge=knowledgePlan(plan),normalized=knowledge?null:ordinaryPlan(plan);
        const action=knowledge||normalized&&createReceptionAction(normalized,{question:input.question,state,accountId:input.accountId,conversationId:input.conversationId});
        if(!action||action.task==='legacy')return fallback();
        // A model cannot reinterpret an explicit purchase boundary as authority
        // to inspect a different old order or substitute product stock for it.
        if(['order-logistics','order-price'].includes(action.task)&&(isNotPurchasedOrderCorrection(input.question)||prospectiveDispatchContext(input.question,input.history||[],{currentMessages:input.currentMessages||[]})))return fallback();
        if(['product-stock','product-dispatch','product-options'].includes(action.task)&&isPurchasedOrderStockQuestion(input.question))return fallback();
        const key=JSON.stringify([action.action,action.task,action.slots,action.subject||null,action.categoryKey||null,knowledge?.query||null]);
        if(seen.has(key))return fallback();seen.add(key);
        guard();let result;
        try{
          result=knowledge?(typeof readKnowledge==='function'?await readKnowledge(input,state,knowledge,{guard}):null):await execute({...input,semanticAction:action},state);
        }catch(error){guard();if(error?.status===409)throw error;return fallback();}
        guard();if(!object(result)||!Array.isArray(result.sources))return fallback();
        const foreign=[result,...result.sources].some(value=>object(value)&&(
          [value.accountId,value.account_id].some(id=>id!=null&&id!==input.accountId)||[value.conversationId,value.conversation_id].some(id=>id!=null&&id!==input.conversationId)));
        if(foreign)return fallback();
        usage=addUsage(usage,result.usage);
        const record=projectReasoningObservation(result,{index:records.length+1,task:action.task,redact:redactCoachText});
        if(!record||!record.observation)return fallback();records.push(record);observation=record.observation;
        // A real handoff or an owner-reviewed exact answer remains final.
        if(result.action==='handoff'||result.fixedReplyId||result.trainingRuleId||result.requiredTrainingRuleId||String(result.mode||'').startsWith('fixed'))return decorate(result);
      }
      return fallback();
    }finally{if(session)try{model.close?.(session);}catch{}}
  }};
}
