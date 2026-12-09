import{shoppingTaskRisk,classifyShoppingTask}from'../shared/shopping-task.mjs';
import{afterSalesMoneyOrWrongGoods}from'../shared/after-sales-intent.mjs';
import{productShoppingIntent}from'../shared/product-shopping-intent.mjs';
import{productStockQuestion}from'./product-stock.mjs';
import{classifyLogisticsIntent}from'../shared/logistics-intent.mjs';
import{productAccessoryQuestion}from'./product-accessories.mjs';
import{ordinaryConversationReply}from'../shared/ordinary-conversation.mjs';
import{sentRecommendationCards}from'../shared/product-recommendation-context.mjs';
import{requiredHandoffCategory}from'../shared/reception-policy.mjs';
import{isProductFitQuestion}from'../shared/product-fit-question.mjs';
import{isProductCompositionQuestion}from'../shared/product-composition-question.mjs';
import{productWarmthQuestion}from'../shared/product-warmth-question.mjs';

const categories=Object.freeze({'down-jacket':'羽绒服','padded-jacket':'棉服',coat:'大衣',jeans:'牛仔裤',dress:'连衣裙','skirt-separate':'半身裙','long-skirt':'长裙',skirt:'裙子',sweater:'毛衣',shirt:'衬衫',hoodie:'卫衣',pants:'裤子',outerwear:'外套',top:'上衣'});
const metaOf=row=>{try{return typeof row?.meta==='string'?JSON.parse(row.meta):row?.meta||{};}catch{return {};}};
export function shoppingRoutingHistory(history,accountId){
  const rows=Array.isArray(history)?history:[];
  return rows.map((message,index)=>{
    const meta=metaOf(message);if(message?.role!=='assistant'||meta.action!=='handoff'||meta.handoffCategory!=='after-sales'||meta.trainingRuleId||meta.requiredTrainingRuleId||meta.fixedReplyId||String(meta.mode||'').startsWith('fixed')||/training/u.test(String(meta.mode||'')))return message;
    const prior=rows.slice(0,index),trigger=meta.replyTo?prior.find(row=>row.id===meta.replyTo&&row.role==='buyer'):prior.findLast(row=>row.role==='buyer');
    if(!trigger)return message;const before=prior.slice(0,prior.indexOf(trigger)),task=classifyShoppingTask(trigger.body,before);
    if(task.kind!=='new-shopping'||task.ignoreWearDamage!==true||task.protectedTask||requiredHandoffCategory(trigger.body,before))return message;
    const intent=productShoppingIntent(trigger.body,before,{accountId});
    return {...message,meta:{...meta,mode:'product-shopping',action:'clarify',handoffCategory:null,handoffBlocking:false,clarification:{kind:'shopping',question:trigger.body,category:intent?.category||null,key:intent?.key||null,preferences:intent?.preferences||{}}}};
  });
}
function context(history,accountId){let remembered=null;for(const message of(Array.isArray(history)?history:[]).slice(-48)){
  const meta=metaOf(message),scopes=[meta.accountId,meta.recommendation?.accountId,meta.productCard?.accountId,...(Array.isArray(meta.productCards)?meta.productCards.map(row=>row?.accountId):[])].filter(Boolean);
  if(['human','system'].includes(message.role)||meta.handoffBlocking||meta.trainingRuleId||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||scopes.some(scope=>scope!==accountId)){remembered=null;continue;}
  if(message.role==='buyer'&&(meta.msgType&&meta.msgType!=='text'||meta.productCard||meta.orderCard)){remembered=null;continue;}
  if(message.role==='assistant'&&(['product-shopping','product-recommendation'].includes(meta.mode)||meta.clarification?.kind==='shopping')){
    const value=meta.recommendation||meta.clarification,key=value?.key||Object.keys(categories).find(key=>categories[key]===value?.category),cards=sentRecommendationCards(message,accountId);
    const sameCategory=!!remembered&&!!key&&remembered.key===key;
    remembered={category:categories[key]||null,key:key||null,cards:[...(sameCategory?remembered.cards||[]:[]),...cards],semanticTask:value?.semanticTask||(sameCategory?remembered.semanticTask:null)};
  }
}return remembered;}
export function protectedShoppingTask(question,history=[],currentMessages=[]){return shoppingTaskRisk(question,history,{currentMessages}).protectedTask||afterSalesMoneyOrWrongGoods(question).related;}
export function shouldInterpretShopping({question,history=[],currentMessages=[],accountId,localIntent,styling,requiredCategory,immediateCategory,hasCurrentAttachment}={}){
  const remembered=context(history,accountId),semanticContinuation=remembered?.semanticTask?.source==='shopping-task-interpreter'&&remembered.semanticTask.accountId===accountId;
  if(requiredCategory||immediateCategory||styling||hasCurrentAttachment||localIntent?.recommendation&&!semanticContinuation||typeof accountId!=='string'||!accountId||typeof question!=='string'||question.trim().length<6||question.length>6000||protectedShoppingTask(question,history,currentMessages))return false;
  if(isProductFitQuestion(question)||isProductCompositionQuestion(question)||productWarmthQuestion(question)&&!localIntent?.recommendation||productStockQuestion(question,history)||classifyLogisticsIntent(question,history,{currentMessages}).kind!=='none'||productAccessoryQuestion(question)||ordinaryConversationReply(question,'zh',{history}))return false;
  if(/尺码|尺碼|穿多大|尺寸|身高|体重|斤|胸围|胸圍|腰围|腰圍|衣长|衣長|袖长|袖長|裤长|褲長|面料|材质|材質|成分|里料|填充|怎么洗|如何洗|价格|多少钱|有.{0,5}颜色|什么颜色|哪些颜色|哪几种颜色/u.test(question)
    &&!/推荐|帮.{0,5}(?:挑|选)|整.{0,8}(?:件|条|款)|换新|买新/u.test(question))return false;
  if(/(?:这|那|本)(?:一)?(?:款|件)|它/u.test(question)&&/尺码|尺碼|穿多大|尺寸|胸围|胸圍|腰围|腰圍|衣长|衣長|裤长|褲長|面料|材质|材質|成分|怎么洗|价格|多少钱|保暖吗|暖和吗/u.test(question))return false;
  if(/(?:这|那|本)(?:一)?(?:款|件|条|个)|它/u.test(question)&&!/其他|其它|别的|再(?:看|来|整|挑|选)|换新|重新挑/u.test(question))return false;
  return !!context(history,accountId)||/推荐|挑|帮.{0,5}选|想买|想要|换新|置办|整.{0,8}(?:件|条|款)|搭档|瞅瞅|扛冻/u.test(question);
}
export function interpretedShoppingIntent(value,{question,history=[],currentMessages=[],accountId}={}){
  if(value?.task!=='shopping-recommendation'||value.confidence!=='high'||!Object.hasOwn(categories,value.categoryKey)||value.category!==categories[value.categoryKey]||protectedShoppingTask(question,history,currentMessages))return null;
  const canonical=String(question)+'\n推荐'+value.category,base=productShoppingIntent(canonical,history,{accountId}),current=productShoppingIntent(canonical,[],{accountId});
  if(!base||base.key!==value.categoryKey)return null;
  const preferences={...(base.preferences||{}),...(value.preferences||{})};
  if(['none','normal'].includes(value.preferences?.warmth)&&!value.preferences?.climate)delete preferences.climate;
  if(value.preferences?.season&&value.preferences.season!=='winter'){
    if(!Object.hasOwn(value.preferences,'warmth'))delete preferences.warmth;
    if(!Object.hasOwn(value.preferences,'climate'))delete preferences.climate;
  }
  if(current?.preferences?.warmth==='high')Object.assign(preferences,current.preferences);
  const prior=context(history,accountId),previousCards=prior?.key===value.categoryKey?prior.cards||[]:[],exclude=previousCards.map(card=>card.id);
  return {...base,key:value.categoryKey,category:value.category,preferences,...(exclude.length?{excludeProductIds:[...new Set([...(base.excludeProductIds||[]),...exclude])],alternativeRequest:true,continuationRequest:true}:{}),semanticTask:{source:'shopping-task-interpreter',task:value.task,confidence:'high',reason:value.reason,accountId,categoryKey:value.categoryKey,requestedPreferences:{...preferences}}};
}
export function validInterpretedShoppingIntent(value,{question,history=[],accountId}={}){
  return value?.semanticTask?.source==='shopping-task-interpreter'&&value.semanticTask.accountId===accountId&&value.semanticTask.task==='shopping-recommendation'&&value.semanticTask.confidence==='high'&&Object.hasOwn(categories,value.key)&&categories[value.key]===value.category&&!protectedShoppingTask(question,history);
}
export function shoppingInterpretationClarification({question,history=[],accountId,interpretation}={}){
  if(interpretation?.task==='actual-store-problem')return{mode:'shopping-task-clarification',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',reply:'您说的是在本店买到的商品出了问题吗？把对应订单和具体情况发我一下，我先帮您核实。',reason:'语义判断提示商品问题，先确认归属和具体诉求，不凭分类结果执行售后或直接转人工。',sources:[],model:interpretation.model||null,usage:interpretation.usage||null,clarification:{kind:'store-problem',question,stage:'confirm-order'}};
  const known=context(history,accountId);return{mode:'shopping-task-clarification',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',reply:known?.category?`您是想再看看适合自己的${known.category}，对吗？还有哪些特别在意的要求？`:'您是想选一件新的衣服，还是想处理已经买到的商品问题呢？',reason:'当前购物任务暂未达到可靠判断条件，保留上下文先确认，不编造商品链接或转人工。',sources:[],model:null,usage:null,clarification:{kind:'shopping',...(known?{category:known.category,key:known.key}:{}),question,stage:'task-confirmation'}};
}
