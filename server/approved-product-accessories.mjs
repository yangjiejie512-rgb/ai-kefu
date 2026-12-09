import {requiredHandoffCategory}from'../shared/reception-policy.mjs';
import {productAccessoryQuestion,accessoryClaimFromQuote,officialProductAccessoryReply,accessoryLabel,accessoryItemsInText}from'./product-accessories.mjs';

// Owner confirmations are distinct from live platform fields. Never match a
// style number here: different shop links can sell different packages.
export function approvedProductAccessoryReply({question,history=[],accountId,officialProduct,officialProductEvidence=[],productMatch=null,approvals,clock=()=>Date.now(),language='zh'}={}){
  const inquiry=productAccessoryQuestion(question),at=clock(),pid=officialProduct?.nativeProductId;
  if(!inquiry||requiredHandoffCategory(question,history)||!accountId||officialProduct?.accountId!==accountId||officialProduct.status!==5
    ||!/^\d{1,32}$/.test(pid||'')||productMatch&&!['matched','unmatched'].includes(productMatch.status)
    ||productMatch?.nativeProductId&&productMatch.nativeProductId!==pid||productMatch?.accountId&&productMatch.accountId!==accountId
    ||approvals?.version!==1||!Array.isArray(approvals.entries))return null;
  const identity=officialProductEvidence.find(source=>source?.source==='wechat-official-online-product'&&source.accountId===accountId&&source.nativeProductId===pid
    &&source.status===5&&source.dataType===1&&typeof source.id==='string'&&source.id&&Number.isFinite(Date.parse(source.fetchedAt))
    &&at-Date.parse(source.fetchedAt)>=-5000&&at-Date.parse(source.fetchedAt)<300000);
  if(!identity)return null;
  const entries=approvals.entries.filter(entry=>entry?.enabled===true&&entry.approvedBy==='owner'&&entry.accountId===accountId&&entry.nativeProductId===pid
    &&typeof entry.id==='string'&&entry.id&&typeof entry.item==='string'&&accessoryItemsInText(entry.item).includes(entry.item)&&typeof entry.included==='boolean'&&typeof entry.quote==='string'
    &&Number.isFinite(Date.parse(entry.approvedAt))&&Date.parse(entry.approvedAt)<=at
    &&accessoryClaimFromQuote(entry.item,entry.quote)===entry.included);
  const requested=inquiry.general?[...new Set(entries.map(entry=>entry.item))]:inquiry.items;
  if(!requested.length||requested.some(item=>!entries.some(entry=>entry.item===item)))return null;
  const used=[];
  for(const item of requested){
    const matches=entries.filter(entry=>entry.item===item),signs=new Set(matches.map(entry=>entry.included));
    if(signs.size!==1)return {conflict:true,inquiry,reason:'同店同商品的店主配件确认存在矛盾，需重新核实。'};
    // A new explicit platform quote contradicting the saved owner fact must
    // be resolved, rather than silently preferring either of the two.
    for(const source of officialProductEvidence){
      const proof=officialProductAccessoryReply({question:`这款随货包含${item}吗`,accountId,officialProduct,officialProductEvidence:[source],clock,language});
      if(proof?.accessoryReference.items.some(entry=>entry.item===item&&!signs.has(entry.included)))return {conflict:true,inquiry,reason:'当前官方配件文字与店主保存的确认不一致，需重新核实。'};
    }
    used.push(matches[0]);
  }
  const included=used.filter(entry=>entry.included).map(entry=>entry.item),excluded=used.filter(entry=>!entry.included).map(entry=>entry.item);
  let reply=language==='en'?used.map(entry=>`This item ${entry.included?'includes':'does not include'} ${accessoryLabel(entry.item,'en')}.`).join(' ')
    :[included.length?`${excluded.length?'这款':'有的，这款'}会随衣附送${included.join('、')}。`:'',excluded.length?`这款不附送${excluded.join('、')}。`:''].filter(Boolean).join('');
  if(inquiry.general)reply+=language==='en'?' Other accessories have not been confirmed.':'其他配件目前还不能确认。';
  const sources=used.map(entry=>({id:`merchant-accessory:${entry.id}`,source:'merchant-approved-product-accessory',accountId,nativeProductId:pid,
    title:'店主已确认的随货配件',body:entry.quote,approvedBy:entry.approvedBy,approvedAt:entry.approvedAt,checkedAt:identity.fetchedAt}));
  return {mode:'merchant-product-accessory',action:'answer',answerScope:'knowledge',knowledgeCoverage:inquiry.general?'partial':'complete',conversationIntent:'shopping',reply,
    reason:'使用店主明确审核的同店同商品配件事实；不声称平台详情或图片写有该说明。',sources,model:null,usage:null,language,
    accessoryReference:{accountId,nativeProductId:pid,approvedBy:'owner',items:used.map(entry=>({item:entry.item,included:entry.included})),checkedAt:identity.fetchedAt}};
}
