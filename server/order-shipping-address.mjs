import {AppError} from './assistant.mjs';

// Official schema checked 2026-12-03. This is an explicit staff-only reveal,
// never a chat-text decoder, address writer, or AI reception dependency.
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-order/api_decodesensitiveinfo.html
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-order/api_getorder.html
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=(value,max=800)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/gu,' ').trim().slice(0,max):'';
const mask=/[*＊﹡•●×]/u;
const phoneMask=/[*＊﹡•●×xX]/u;
const nativeId=value=>typeof value==='string'&&/^\d{10,32}$/u.test(value)?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&/^\d{10,32}$/u.test(String(value))?String(value):null;
const instant=value=>Number.isSafeInteger(value)&&value>0&&value<=8_640_000_000_000?new Date(value*1000).toISOString():null;
const codeFor=status=>[401,403].includes(status)?'SHIPPING_ADDRESS_PERMISSION':'SHIPPING_ADDRESS_UNAVAILABLE';
function fail(message,status=400,code=codeFor(status)){
  const error=new AppError(message,status);error.code=code;
  if([401,403].includes(status))error.isAccessError=true;
  throw error;
}
function upstreamFailure(value){
  const code=Number(value?.wechatCode??value?.errcode);
  if([10020123,10020198].includes(code))fail('平台收货信息查询额度或频率受限，请稍后重试，或在微信小店后台处理。',429,'SHIPPING_ADDRESS_LIMIT');
  if(code===10020248)fail('平台不支持查看这笔礼物订单的详细收货信息。',403,'SHIPPING_ADDRESS_PERMISSION');
  if([10020124,10020503].includes(code))fail('当前订单状态不支持查看收货信息，请在微信小店后台核实。',409,'SHIPPING_ADDRESS_PERMISSION');
  if([10020501,10020502,10020506].includes(code))fail('平台隐私或风控限制了这笔订单的收货信息，请在微信小店后台核实。',403,'SHIPPING_ADDRESS_PERMISSION');
  fail('暂时未能获取平台收货信息，请稍后重试或在微信小店后台核实。',502,'SHIPPING_ADDRESS_UNAVAILABLE');
}
function virtualPhone(value,clock){
  if(!record(value))return null;
  const number=text(value.virtual_number,60);
  // Display only a number actually returned in the documented number field.
  // An opaque token is not a readable telephone number.
  if(!/^[+\d()\s-]{3,60}$/u.test(number))return null;
  const extension=text(value.extension,16),expiresAt=instant(value.expiration);
  return {number,extension:/^\d{1,16}$/u.test(extension)?extension:'',expiresAt,expired:expiresAt!==null&&Date.parse(expiresAt)<=clock()};
}
function address(value,{source,virtual,clock}){
  const raw=record(value)?value:{};
  const fields={recipientName:text(raw.user_name,160),province:text(raw.province_name,100),city:text(raw.city_name,100),district:text(raw.county_name,100),detail:text(raw.detail_info,1000),houseNumber:text(raw.house_number,200)};
  const receivedPhone=text(raw.tel_number,80);
  const phone=/^[+\d()\s*＊﹡•●×xX-]{1,80}$/u.test(receivedPhone)?receivedPhone:'';
  const phoneUnavailable=!!receivedPhone&&!phone;
  const fieldMasks=Object.fromEntries(Object.entries({...fields,phone}).map(([name,value])=>[name,name==='phone'?phoneUnavailable||phoneMask.test(value):mask.test(value)]));
  // No field is labelled "full" or "real": even a short, unmasked string is
  // only what the platform returned, not proof of complete recipient details.
  return {source,...fields,phone,phoneType:fieldMasks.phone?'masked':'platform-returned',masked:Object.values(fieldMasks).some(Boolean),fieldMasks,completeness:Object.values(fieldMasks).some(Boolean)?'partial':'platform-returned',virtualPhone:virtualPhone(virtual,clock)};
}
const scalar=value=>['string','number','boolean'].includes(typeof value)?value:null;
function addressSnapshot(raw){
  if(!record(raw))return null;
  const keys=['user_name','postal_code','province_name','city_name','county_name','detail_info','national_code','tel_number','house_number','virtual_order_tel_number','hash_code'];
  const snapshot=Object.fromEntries(keys.map(key=>[key,scalar(raw[key])]));
  // Decode can issue a virtual number. Its expiry, quota counters and use flag
  // are not changes to the recipient address and must not invalidate a reveal.
  return snapshot;
}
function signature(order){
  const delivery=record(order.order_detail?.delivery_info)?order.order_detail.delivery_info:{};
  return JSON.stringify({updateTime:scalar(order.update_time),status:scalar(order.status),deliverMethod:scalar(delivery.deliver_method),address:addressSnapshot(delivery.address_info),pending:addressSnapshot(delivery.address_under_review),appliedAt:scalar(delivery.address_apply_time)});
}

export function createOrderShippingAddress({db,platformCall,getBuyer,isMember=()=>false,clock=()=>Date.now()}={}){
  if(!db||typeof platformCall!=='function'||typeof getBuyer!=='function'||typeof isMember!=='function')throw new Error('Invalid shipping-address configuration');
  function check(cid,actor,previous){
    const staff=typeof actor?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(actor.id):null;
    if(!staff||staff.disabled||!['owner','support'].includes(staff.role)||isMember(staff.id)!==true)fail('请先登录有店铺权限的客服账号。',401);
    if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');
    const c=db.prepare('SELECT c.id,c.mode,c.version,ca.account_id,a.platform FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id LEFT JOIN channel_accounts a ON a.id=ca.account_id WHERE c.id=?').get(cid);
    if(!c)fail('会话不存在。',404);
    if(c.platform!=='wechat')fail('此会话没有可核实的微信买家关联。',409);
    const stored=db.prepare('SELECT account_id,open_id FROM wechat_buyers WHERE conversation_id=?').get(cid);
    let buyer;try{buyer=getBuyer(cid);}catch{fail('会话买家关联暂时无法核实，请重新打开会话。',409);}
    if(!stored||!record(buyer)||typeof stored.account_id!=='string'||!stored.account_id||typeof stored.open_id!=='string'||!stored.open_id||stored.account_id!==c.account_id||buyer.account_id!==stored.account_id||buyer.open_id!==stored.open_id)fail('会话买家或店铺关联已变化，请重新打开会话。',409);
    const current={accountId:stored.account_id,buyerId:stored.open_id,mode:c.mode,version:c.version,staffId:staff.id,staffRole:staff.role};
    if(previous&&Object.keys(current).some(key=>current[key]!==previous[key]))fail('会话或客服权限已变化，本次收货信息已丢弃，请重新查询。',409);
    return current;
  }
  function verifyOrder(response,orderId,scope){
    if(response?.errcode!==0||!record(response.order))upstreamFailure(response);
    const order=response.order;
    if(nativeId(order.order_id)!==orderId)fail('平台未返回可确认的对应订单，请重新查询。',502);
    // In gift orders openid is the recipient, present_giver_openid is the
    // giver. Being the giver never authorizes revealing the recipient address.
    if(typeof order.openid!=='string'||order.openid!==scope.buyerId)fail('该订单不属于当前会话收货买家，已阻止查看收货信息。',403);
    return order;
  }
  return {async lookup(cid,input,actor){
    const scope=check(cid,actor),orderId=record(input)&&typeof input.orderId==='string'?nativeId(input.orderId):null;
    if(!orderId)fail('请使用完整的订单编号。');
    const invoke=async path=>{
      check(cid,actor,scope);
      let response,error;
      try{response=await platformCall(scope.accountId,path,{order_id:orderId});}catch(value){error=value;}finally{check(cid,actor,scope);}
      if(error)upstreamFailure(error);
      if(response?.errcode!==0)upstreamFailure(response);
      return response;
    };
    const before=verifyOrder(await invoke('order/get'),orderId,scope),beforeSignature=signature(before);
    const decoded=await invoke('order/sensitiveinfo/decode');
    if(!record(decoded.address_info)&&!record(decoded.virtual_number_info))fail('平台没有返回可展示的收货信息，请在微信小店后台核实。',502);
    const after=verifyOrder(await invoke('order/get'),orderId,scope);
    if(signature(after)!==beforeSignature)fail('查询期间订单地址或状态发生变化，本次收货信息已丢弃，请重新查询。',409);
    check(cid,actor,scope);
    const current=address(decoded.address_info,{source:'wechat-sensitiveinfo-decode',virtual:decoded.virtual_number_info,clock});
    const delivery=record(after.order_detail?.delivery_info)?after.order_detail.delivery_info:{};
    const rawPending=record(delivery.address_under_review)&&Object.keys(delivery.address_under_review).length?delivery.address_under_review:null;
    const pendingExt=record(rawPending?.tel_number_ext_info)?rawPending.tel_number_ext_info:null;
    const pending=rawPending?{source:'wechat-order-get',status:'pending-review',effective:false,appliedAt:instant(delivery.address_apply_time),address:address(rawPending,{source:'wechat-order-get',virtual:pendingExt?{virtual_number:pendingExt.virtual_tel_number,expiration:pendingExt.virtual_tel_expire_time}:null,clock})}:null;
    const warnings=['仅显示平台本次实际返回的信息；星号或未返回的内容不能还原。','此操作只查看订单收货信息，没有修改地址、电话或仓库资料。'];
    if(!current.phone)warnings.push('平台本次未返回可展示的联系电话，请在微信小店后台核实；不能把未知内容当作真实号码。');
    if(current.virtualPhone)warnings.push(current.virtualPhone.expired?'平台返回的虚拟号码已过期，不能据此保证可拨通。':'虚拟号码拨打受运营商实名认证及有效期限制；本功能不申请真实号码。');
    if(pending)warnings.push('待审批地址来自订单详情，尚未生效，请勿当作当前收货地址。');
    return {accountId:scope.accountId,orderId,checkedAt:new Date(clock()).toISOString(),source:'wechat-sensitiveinfo-decode',writeEnabled:false,current,pending,warnings};
  }};
}
