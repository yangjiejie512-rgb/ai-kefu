import {AppError} from './assistant.mjs';

const fail=(message,status=400)=>{
  const error=new AppError(message,status);
  if(status===401||status===403){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}
  throw error;
};
const identifier=value=>{
  if(typeof value==='number'&&!Number.isSafeInteger(value))fail('请使用完整的订单或售后编号。');
  const result=typeof value==='string'||typeof value==='number'?String(value):'';
  if(!/^\d{1,32}$/.test(result))fail('请使用完整的订单或售后编号。');
  return result;
};
const text=(value,max=2000)=>typeof value==='string'?value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').trim().slice(0,max):'';
const nonnegative=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const positive=value=>Number.isSafeInteger(value)&&value>0?value:null;
const optionalId=value=>{
  if(typeof value==='number'&&!Number.isSafeInteger(value))return '';
  const result=typeof value==='string'||typeof value==='number'?String(value):'';
  return /^\d{1,32}$/.test(result)?result:'';
};
const timestamp=value=>{
  if(!Number.isSafeInteger(value)||value<=0||value>253402300799)return null;
  return new Date(value*1000).toISOString();
};
const imageIds=value=>Array.isArray(value)?value.filter(id=>typeof id==='string'&&id.trim()&&id.length<=2000).slice(0,100):[];
const skuText=value=>Array.isArray(value)?value.slice(0,30).map(attr=>{
  const key=text(attr?.attr_key,80),val=text(attr?.attr_value,160);
  return key&&val?key+'：'+val:'';
}).filter(Boolean).join('；').slice(0,600):'';

// This reader deliberately returns a small view, not the platform's raw order.
// In particular, buyer identity, telephone/address data and media IDs stay out.
export function createAftersaleDetails({db,platformCall,getBuyer,isMember=()=>false,clock=()=>Date.now(),listEvidence=()=>[],readPlatformEvidence=null,readReturnLogistics=null}){
  // Only concurrent reads share a verification. No finished case/status is
  // reused: the next refresh always checks the platform's current documents.
  const pendingCases=new Map();
  function context(cid,actor){
    const user=typeof actor?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(actor.id):null;
    if(!user||user.disabled||!['owner','support'].includes(user.role)||!isMember(user.id))fail('请先登录有店铺权限的客服账号。',401);
    if(typeof cid!=='string'||!cid)fail('会话编号无效。');
    const binding=db.prepare('SELECT ca.account_id,a.platform FROM conversation_accounts ca JOIN channel_accounts a ON a.id=ca.account_id JOIN conversations c ON c.id=ca.conversation_id WHERE ca.conversation_id=?').get(cid);
    const buyer=getBuyer(cid);
    if(!binding||binding.platform!=='wechat'||!buyer||binding.account_id!==buyer.account_id||typeof buyer.open_id!=='string'||!buyer.open_id)fail('当前会话没有可核对的微信买家店铺。',409);
    return {accountId:binding.account_id,openId:buyer.open_id};
  }
  function guard(cid,actor,previous){
    const current=context(cid,actor);
    if(current.accountId!==previous.accountId||current.openId!==previous.openId)fail('会话买家或店铺已变化，请重新打开售后详情。',409);
    return current;
  }
  function belongs(value,current){
    if(value?.openid!==current.openId&&value?.present_giver_openid!==current.openId)fail('该售后单或订单不属于当前会话买家。',403);
  }
  async function validateCase(cid,input,actor){
    const current=context(cid,actor);
    if(!input||typeof input!=='object'||Array.isArray(input))fail('售后查询内容无效。');
    const aftersaleId=identifier(input.aftersaleId),expectedOrder=input.orderId==null?null:identifier(input.orderId);
    const key=JSON.stringify([cid,actor.id,current.accountId,current.openId,aftersaleId,expectedOrder]);
    let pending=pendingCases.get(key);
    if(!pending){
      pending=(async()=>{
    const afterResult=await platformCall(current.accountId,'aftersale/getaftersaleorder',{after_sale_order_id:aftersaleId});
    guard(cid,actor,current);
    const afterSale=afterResult?.after_sale_order;
    if(!afterSale||optionalId(afterSale.after_sale_order_id)!==aftersaleId)fail('微信未返回对应的售后单。',502);
    belongs(afterSale,current);
    const orderId=identifier(afterSale.order_id);
    if(expectedOrder!==null&&expectedOrder!==orderId)fail('售后单与当前选择的订单不一致。',403);
    const orderResult=await platformCall(current.accountId,'order/get',{order_id:orderId});
    guard(cid,actor,current);
    const order=orderResult?.order;
    if(!order||optionalId(order.order_id)!==orderId)fail('微信未返回对应的买家订单。',502);
    belongs(order,current);
    return {afterSale,order,...current,orderId,aftersaleId};
      })().finally(()=>{if(pendingCases.get(key)===pending)pendingCases.delete(key);});
      if(pendingCases.size<100)pendingCases.set(key,pending);
    }
    const verified=await pending;
    guard(cid,actor,current);
    // Separate consumers cannot mutate one another's verified projection.
    return structuredClone(verified);
  }
  async function read(cid,input,actor){
    const verified=await validateCase(cid,input,actor),a=verified.afterSale;
    const deferReturnLogistics=input?.includeReturnLogistics===false;
    const details=a.details&&typeof a.details==='object'?a.details:{};
    const merchant=a.merchant_upload_info&&typeof a.merchant_upload_info==='object'?a.merchant_upload_info:{};
    const productId=optionalId(a.product_info?.product_id),skuId=optionalId(a.product_info?.sku_id);
    const products=Array.isArray(verified.order.order_detail?.product_infos)?verified.order.order_detail.product_infos:[];
    const product=products.find(row=>productId&&skuId&&optionalId(row?.product_id)===productId&&optionalId(row?.sku_id)===skuId);
    const imageCount=[details.prove_imgs,details.media_id_list].some(Array.isArray)?new Set([...imageIds(details.prove_imgs),...imageIds(details.media_id_list)]).size:null;
    const merchantImageCount=Array.isArray(merchant.refund_certificates)?new Set(imageIds(merchant.refund_certificates)).size:null;
    const checkedRead=work=>Promise.resolve().then(()=>{guard(cid,actor,verified);return work();}).then(value=>{guard(cid,actor,verified);return value;});
    const [evidence,platformEvidence,returnResult]=await Promise.all([
      checkedRead(()=>listEvidence(cid,verified,actor)),
      checkedRead(()=>typeof readPlatformEvidence==='function'?readPlatformEvidence(cid,verified,actor):{}),
      checkedRead(()=>!deferReturnLogistics&&typeof readReturnLogistics==='function'?readReturnLogistics(cid,verified,actor):null),
    ]);
    guard(cid,actor,verified);
    const logistics=a.return_info&&typeof a.return_info==='object'?a.return_info:{};
    const company=text(logistics.delivery_name,100),waybillId=text(logistics.waybill_id,100);
    return {
      id:verified.aftersaleId,orderId:verified.orderId,type:text(a.type,60),status:text(a.status,100),
      reason:text(a.reason_text,500),buyerDescription:text(details.desc,5000),merchantReason:text(merchant.reject_reason,2000),
      amountCents:nonnegative(a.refund_info?.amount),count:positive(a.product_info?.count),
      product:{title:text(product?.title,300),productId,skuId,sku:skuText(product?.sku_attrs)},
      times:{createdAt:timestamp(a.create_time),updatedAt:timestamp(a.update_time)},deadlineSeconds:nonnegative(a.deadline),
      returnLogistics:returnResult?.items||(company||waybillId?[{company,waybillId}]:[]),
      ...(deferReturnLogistics?{returnLogisticsState:'deferred'}:returnResult?{returnLogisticsState:returnResult.state,returnLogisticsCheckedAt:returnResult.checkedAt,returnLogisticsWarnings:returnResult.warnings}:{}),
      platformEvidence:{imageCount,merchantImageCount,previewAvailable:false,...platformEvidence},
      evidence:Array.isArray(evidence)?evidence:[],checkedAt:new Date(clock()).toISOString(),
      warnings:[...(Array.isArray(platformEvidence.warnings)?platformEvidence.warnings:[]),...((imageCount||merchantImageCount)&&!platformEvidence.items?.length?['本次仍有旧版图片凭证编号，原件暂未读取。']:[])],
    };
  }
  return {validateCase,read,assertCurrent:guard};
}
