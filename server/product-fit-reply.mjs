import {productFitQuestion} from '../shared/product-fit-question.mjs';
import {merchantFitPolicyReply} from './merchant-fit-policy.mjs';

const handledByMode=Object.freeze({
  'product-stock':['stock','dispatch'],
  'official-size-reference':['sizing'],
  'official-product-measurement':['sizing'],
  'product-warmth':['warmth'],
  'product-composition':['material'],
});
const fitAlreadyAnswered=reply=>/(?:遮|藏)(?:得住|得了|住|起|着|著)?(?:肉|赘肉|贅肉|小肚子|肚子|肚腩|腰腹)|(?:显|顯)(?:得)?(?:瘦|胖)|\b(?:conceal(?:s|ing)?|hid(?:e|es|ing))\s+(?:body\s+contours|(?:my\s+|the\s+)?(?:belly|tummy|fat|stomach))\b|\bvisual\s+effect\b/iu.test(reply);
function differentScope(result,accountId,nativeProductId){
  const scopes=[result,result.productStock?.selectionContext,result.productWarmth,result.productFit,...(Array.isArray(result.sources)?result.sources:[])];
  return scopes.some(scope=>scope&&(scope.accountId&&scope.accountId!==accountId||nativeProductId&&scope.nativeProductId&&scope.nativeProductId!==nativeProductId));
}
function mergeSources(existing,added){
  const merged=[],seen=new Set();
  for(const source of [...existing,...added]){
    if(!source||typeof source!=='object')continue;
    if(typeof source.id==='string'&&source.id){if(seen.has(source.id))continue;seen.add(source.id);}
    merged.push(source);
  }
  return merged;
}

// Add the independently approved fit facet only after the ordinary read-only
// task has been answered. No stock, measurement or fulfilment state is changed.
export function composeMerchantFitReply({result,db,question,history=[],accountId,officialProduct,productMatch,clock=()=>Date.now(),language='zh'}={}){
  const handledTopics=handledByMode[result?.mode];
  if(!handledTopics||!['answer','clarify'].includes(result?.action)||result.handoffBlocking||typeof result.reply!=='string'||!result.reply.trim())return result;
  const inquiry=productFitQuestion(question);
  if(!inquiry?.mixedTopics.length||!inquiry.mixedTopics.every(topic=>handledTopics.includes(topic))||differentScope(result,accountId,officialProduct?.nativeProductId))return result;
  const fit=merchantFitPolicyReply({db,question,history,accountId,officialProduct,productMatch,clock,language,handledTopics});
  if(!fit)return result;
  const sources=mergeSources(Array.isArray(result.sources)?result.sources:[],fit.sources);
  const sourceIds=[...new Set([...(Array.isArray(result.sourceIds)?result.sourceIds:[]),...sources.map(source=>source.id).filter(id=>typeof id==='string'&&id)])];
  return {...result,reply:fitAlreadyAnswered(result.reply)?result.reply:fit.reply+'\n'+result.reply,sources,sourceIds,productFit:fit.productFit};
}
