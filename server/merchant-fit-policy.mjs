import{productFitQuestion}from'../shared/product-fit-question.mjs';
import{requiredHandoffCategory}from'../shared/reception-policy.mjs';
import{applicableKnowledge}from'./knowledge-scope.mjs';

export const MERCHANT_FIT_KNOWLEDGE_TITLE='店主确认：本店遮肉版型';
export const MERCHANT_FIT_KNOWLEDGE_BODY='店主确认：本店衣服都是遮肉版型。\n回答遮肉、藏肉、遮肚子和腰腹修饰类咨询时，可以明确告知本店版型遮肉。\n遮肉版型不等于承诺绝对显瘦、完全遮住肚子或固定显瘦效果；不得据此推断具体尺码、弹性、面料、厚度、库存、发货或售后权益。';

// This is ordinary, editable approved knowledge. Pausing, deleting, changing
// its text or changing its account scope immediately disables this shortcut.
export function merchantFitPolicyReply({db,question,history=[],accountId,officialProduct,productMatch,clock=()=>Date.now(),language='zh',handledTopics=[]}={}){
  const inquiry=productFitQuestion(question);
  const readonlyTopics=new Set(['stock','dispatch','sizing','material','warmth','care']);
  const related=inquiry?.mixedTopics?.length>0&&Array.isArray(handledTopics)&&inquiry.mixedTopics.every(topic=>readonlyTopics.has(topic)&&handledTopics.includes(topic));
  if(!inquiry||!inquiry.exclusive&&!related||!db||typeof accountId!=='string'||!accountId||requiredHandoffCategory(question,history))return null;
  if(productMatch&&['ambiguous','unreadable-link','unverified'].includes(productMatch.status)||productMatch?.accountId&&productMatch.accountId!==accountId
    ||officialProduct&&(officialProduct.accountId!==accountId||productMatch?.nativeProductId&&productMatch.nativeProductId!==officialProduct.nativeProductId))return null;
  const rows=db.prepare("SELECT k.id,k.title,k.body,k.updated_at FROM knowledge k JOIN knowledge_accounts a ON a.knowledge_id=k.id WHERE k.status='approved' AND k.product_id IS NULL AND a.account_id=? AND k.kind='尺码版型' AND k.title=? ORDER BY k.rowid").all(accountId,MERCHANT_FIT_KNOWLEDGE_TITLE);
  if(!rows.length||rows.some(row=>row.body.trim()!==MERCHANT_FIT_KNOWLEDGE_BODY))return null;
  const applicable=new Set(applicableKnowledge(db,{accountId,productId:null}).map(row=>row.id));
  if(rows.some(row=>!applicable.has(row.id)))return null;
  const row=rows[0],zh=String(language).toLowerCase().startsWith('zh'),qualified=inquiry.visualSlimness;
  const absolute=/保证|保證|一定|绝对|絕對|完全|百分百|100\s*%|guarantee|completely/iu.test(question);
  const reply=zh?inquiry.quantifiedEffect?'咱家是遮肉版型，但没有固定能显瘦多少斤的说法，具体上身效果还要看身材和尺码。':absolute?'是遮肉版型，但不能保证穿上就完全看不出肉肉，上身效果和身材、尺码有关哦。':'遮肉的哦，咱家衣服都是遮肉版型的。'+(qualified?'具体上身效果还要看身材和尺码，不是每个人都会有一样的显瘦效果哦。':'')
    :'Our clothes are designed to conceal body contours.'+(absolute?' This does not guarantee completely concealing every body contour.':'')+(qualified||absolute?' The visual effect still depends on your body shape and size.':'');
  const source={id:row.id,source:'merchant-approved-fit-policy',accountId,product_id:null,title:row.title,body:row.body,approvedAt:row.updated_at};
  return{mode:'merchant-fit-policy',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'product',reply,sources:[source],sourceIds:[row.id],model:null,usage:null,
    reason:'按店主已确认并审核保存的本店遮肉版型口径回答当前上身效果咨询，不推断尺码、面料、库存或绝对显瘦效果。',
    productFit:{accountId,nativeProductId:officialProduct?.nativeProductId||null,knowledgeId:row.id,concealment:true,visualSlimnessGuaranteed:false,bodyAreas:inquiry.bodyAreas||[],checkedAt:new Date(clock()).toISOString()}};
}
