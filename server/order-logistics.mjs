import {AppError} from './assistant.mjs';

// Official fields verified 2026-11-26. A merchant dispatch is not a courier scan.
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-order/api_getorder.html
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-delivery/ewaybill/api_ewaybill_getorder.html
// https://developers.weixin.qq.com/doc/store/shop/notify/merchant_callback/ewaybill_push_path.html
const orderStatuses=Object.freeze({10:'待付款',12:'礼物待收下',13:'待成团',17:'支付成功待核销',20:'待发货',21:'部分发货',30:'待收货',100:'订单完成',200:'售后后订单取消',250:'订单取消'});
const traceStatuses=Object.freeze({0:'待揽件',1:'已揽收',2:'运输中',3:'派件中',4:'已入柜',5:'已签收',6:'退回',7:'转寄',8:'物流异常',9:'已出柜',99:'其他未知'});
// Official deliverycompanylist/new/get enumeration; the order's own name wins.
const companies=Object.freeze({ZTO:'中通快递',YTO:'圆通速递',YUNDA:'韵达快递',JTSD:'极兔速递',STO:'申通快递',SF:'顺丰速运',JD:'京东物流',EMS:'中国邮政',CNSD:'菜鸟速递',DBKD:'德邦快递',SXJD:'顺心捷达',ZTOKY:'中通快运',YDKY:'韵达快运',ANEKY:'安能物流',BTWL:'百世快运',KYSY:'跨越速运',YMDD:'壹米滴答',RJTCSD:'锐界同城速递',ZJS:'宅急送',JSD:'吉时达',XFEX:'信丰物流',JGSD:'京广速递'});
const fail=(message,status=400)=>{const error=new AppError(message,status);if([401,403].includes(status)){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
const text=(value,max=1000)=>typeof value==='string'?value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').trim().slice(0,max):'';
const id=value=>{if(typeof value==='number'&&!Number.isSafeInteger(value))return null;if(!['string','number'].includes(typeof value))return null;const result=String(value);return /^\d{1,32}$/.test(result)?result:null;};
const orderId=value=>{if(typeof value==='number'&&!Number.isSafeInteger(value))fail('订单编号精度无效，请使用完整编号。');const result=id(value);if(!result)fail('订单编号须为完整数字。');return result;};
const number=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const count=value=>Number.isSafeInteger(value)&&value>0?value:null;
const iso=value=>{if(!Number.isSafeInteger(value)||value<=0||value>8_640_000_000_000)return null;return new Date(value*1000).toISOString();};
const waybill=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value)?value:'';
const carrier=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:'';
const asArray=value=>Array.isArray(value)?value:[];
const sku=product=>asArray(product.sku_attrs).map(attr=>[text(attr?.attr_key,80),text(attr?.attr_value,160)].filter(Boolean).join('：')).filter(Boolean).join('；').slice(0,600);

function shipping(order,delivery,packages){
  if([1,3].includes(delivery.deliver_method))return {shippingState:'virtual',shippingLabel:'虚拟商品，无普通快递物流'};
  if(order.status===10)return {shippingState:'unpaid',shippingLabel:'待付款，尚未发货'};
  if([12,13,17,20].includes(order.status))return {shippingState:'unshipped',shippingLabel:order.status===20?'尚未发货':orderStatuses[order.status]+'，未进入普通物流发货'};
  if(order.status===21)return {shippingState:'partial',shippingLabel:'部分发货，请逐个包裹核对'};
  if(order.status===30)return {shippingState:'shipped',shippingLabel:'商家已发货，揽收及签收以物流轨迹为准'};
  if(order.status===100)return {shippingState:'completed',shippingLabel:'订单已完成，实际签收以物流轨迹为准'};
  if([200,250].includes(order.status))return {shippingState:'cancelled',shippingLabel:'订单已取消；如有包裹请核对其物流轨迹'};
  if(iso(delivery.ship_done_time))return {shippingState:'shipped',shippingLabel:'微信已返回发货完成时间，物流进度以轨迹为准'};
  if(packages.some(p=>p.shippedAt))return {shippingState:'unknown',shippingLabel:'已有包裹发货记录，整单发货状态待核实'};
  return {shippingState:'unknown',shippingLabel:'发货状态待核实，运单号不代表快递已揽收'};
}

function node(value){
  if(!record(value))return null;const status=number(value.status),description=text(value.desc,2000),time=iso(value.update_time);
  if(!description&&!(status!==null&&Object.hasOwn(traceStatuses,status)))return null;
  return {time,status,statusLabel:traceStatuses[status]||'轨迹状态待核实',description};
}
function mergeEvents(...groups){
  const seen=new Set(),events=[];
  for(const group of groups)for(const event of group){const key=JSON.stringify([event.time,event.status,event.description]);if(!seen.has(key)){seen.add(key);events.push(event);}}
  return events.sort((a,b)=>(b.time?Date.parse(b.time):-Infinity)-(a.time?Date.parse(a.time):-Infinity));
}

export function createOrderLogistics({db,platformCall,getBuyer,isMember=()=>true,clock=()=>Date.now()}){
  if(!db||typeof platformCall!=='function'||typeof getBuyer!=='function')throw new Error('Invalid logistics configuration');
  const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const timestamp=()=>new Date(clock()).toISOString();
  function check(cid,value,previous){
    const actor=typeof value?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;
    if(!actor||actor.disabled||!['owner','support'].includes(actor.role)||!isMember(actor.id))fail('请先登录有店铺权限的客服账号。',401);
    if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');
    const c=db.prepare('SELECT c.id,ca.account_id FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id WHERE c.id=?').get(cid);if(!c)fail('会话不存在。',404);
    const buyer=getBuyer(cid);if(!record(buyer)||typeof buyer.account_id!=='string'||!buyer.account_id||typeof buyer.open_id!=='string'||!buyer.open_id)fail('此会话没有可查询的微信买家订单。',409);
    if(c.account_id!==buyer.account_id)fail('会话店铺与微信买家关联不一致，请重新核对。',409);
    if(previous&&(previous.account_id!==buyer.account_id||previous.open_id!==buyer.open_id))fail('会话买家或店铺已变化，请重新查询物流。',409);
    return {account_id:buyer.account_id,open_id:buyer.open_id};
  }
  function checkBuyer(cid,previous){
    if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');
    const conversation=db.prepare('SELECT c.id,c.mode,c.version,ca.account_id,a.platform FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id LEFT JOIN channel_accounts a ON a.id=ca.account_id WHERE c.id=?').get(cid);
    if(!conversation)fail('会话不存在。',404);
    if(conversation.platform!=='wechat'||!table('wechat_buyers'))fail('此会话没有可查询的微信买家订单。',409);
    const stored=db.prepare('SELECT account_id,open_id FROM wechat_buyers WHERE conversation_id=?').get(cid),buyer=getBuyer(cid);
    if(!stored||!record(buyer)||typeof stored.account_id!=='string'||!stored.account_id||typeof stored.open_id!=='string'||!stored.open_id||stored.account_id!==conversation.account_id||buyer.account_id!==stored.account_id||buyer.open_id!==stored.open_id)fail('会话买家或店铺关联无法确认，请重新查询。',409);
    const current={account_id:stored.account_id,open_id:stored.open_id,mode:conversation.mode,version:conversation.version};
    if(previous&&(previous.account_id!==current.account_id||previous.open_id!==current.open_id||previous.mode!==current.mode||previous.version!==current.version))fail('会话买家、店铺或接待上下文已变化，请重新查询物流。',409);
    return current;
  }
  function candidates(cid,c,{remoteOnly=false}={}){
    const ids=new Set();
    if(table('order_note_links'))for(const row of db.prepare('SELECT order_id,verified_at FROM order_note_links WHERE account_id=? AND buyer_open_id=? ORDER BY verified_at DESC').all(c.account_id,c.open_id)){const oid=id(row.order_id);if(oid&&(!remoteOnly||Number.isFinite(Date.parse(row.verified_at))))ids.add(oid);}
    for(const row of db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC").all(cid)){
      try{const meta=JSON.parse(row.meta),oid=id(meta?.orderCard?.id);if(oid&&(!remoteOnly||meta.remote===true&&meta.msgType==='order_share'))ids.add(oid);}catch{/* A card is only a query candidate, never proof of ownership. */}
    }
    return {available:true,orders:[...ids].map(id=>({id}))};
  }
  function list(cid,value){return candidates(cid,check(cid,value));}
  function listForBuyer(cid){const c=checkBuyer(cid),result=candidates(cid,c,{remoteOnly:true});checkBuyer(cid,c);return result;}
  async function findOrdersForBuyer(cid,input={}){
    if(!record(input))fail('订单搜索参数无效。');
    const {lookbackDays=28,maxCandidates=5}=input;
    if(!Number.isSafeInteger(lookbackDays)||lookbackDays<1||lookbackDays>90||!Number.isSafeInteger(maxCandidates)||maxCandidates<1||maxCandidates>20)fail('订单搜索范围或候选数量无效。');
    const c=checkBuyer(cid),local=candidates(cid,c,{remoteOnly:true}).orders,ids=new Set(local.map(item=>item.id)),recentIds=new Set(),warnings=new Set();
    const upper=Math.floor(clock()/1000),lower=Math.max(0,upper-lookbackDays*86400);
    // Historical cards must not exhaust discovery before a single live list
    // request. Longer explicit searches have enough budget for their windows.
    const maxRequests=lookbackDays<=28?8:Math.ceil(lookbackDays/6.999)+4;
    let end=upper,requests=0,limited=false,incomplete=false;
    while(end>=lower&&!limited&&requests<maxRequests){
      // Each interval is strictly shorter than seven days. The one-second
      // overlap avoids relying on undocumented endpoint boundary semantics;
      // returned IDs are deduplicated and never authorize order ownership.
      const start=Math.max(lower,end-604799),seen=new Set();let nextKey='',hasMore=false;
      do{
        if(requests>=maxRequests){limited=true;break;}
        checkBuyer(cid,c);requests++;let response;
        try{
          try{response=await platformCall(c.account_id,'order/list/get',{openid:c.open_id,create_time_range:{start_time:start,end_time:end},page_size:20,next_key:nextKey});}finally{checkBuyer(cid,c);}
          if(response?.errcode!==0||!Array.isArray(response.order_id_list)||response.order_id_list.length>100||typeof response.has_more!=='boolean'
            ||response.has_more&&typeof response.next_key!=='string'||response.next_key!==undefined&&(typeof response.next_key!=='string'||response.next_key.length>3000))fail('微信未返回可核实的订单列表。',502);
        }catch{
          checkBuyer(cid,c);incomplete=true;warnings.add('自动查找近期订单暂未完成，请买家提供具体订单号或订单卡片。');break;
        }
        for(const value of response.order_id_list){const candidate=id(value);if(candidate){ids.add(candidate);recentIds.add(candidate);}else{incomplete=true;warnings.add('部分订单编号无法可靠核实，请买家提供订单卡片。');}}
        if(recentIds.size>=maxCandidates){limited=true;break;}
        hasMore=response.has_more;
        if(hasMore){
          if(!response.next_key||response.next_key===nextKey||seen.has(response.next_key)){incomplete=true;warnings.add('订单分页暂时无法完成，请买家提供具体订单卡片。');break;}
          seen.add(response.next_key);nextKey=response.next_key;
        }
      }while(hasMore&&!incomplete&&!limited);
      if(incomplete||limited)break;
      if(start===lower){end=lower-1;break;}
      end=start+1;
    }
    checkBuyer(cid,c);
    const searchComplete=end<lower&&!incomplete&&!limited,truncated=!searchComplete||ids.size>maxCandidates;
    if(truncated&&!incomplete)warnings.add('近期订单搜索达到本次范围或数量预算，请买家指定具体订单。');
    return {available:true,candidates:[...ids].slice(0,maxCandidates).map(id=>({id})),recentCandidates:[...recentIds].slice(0,maxCandidates).map(id=>({id})),lookbackDays,searchComplete,truncated,warnings:[...warnings],checkedAt:timestamp()};
  }
  function callbackData(accountId,packages){
    const result=new Map(packages.filter(p=>p.waybillId).map(p=>[p.waybillId,[]]));
    if(!result.size||!table('wechat_callbacks'))return result;
    // SQL keeps unassociated orders out of memory; malformed payloads are ignored.
    const placeholders=[...result].map(()=>'?').join(',');
    const rows=db.prepare(`SELECT payload FROM wechat_callbacks WHERE account_id=? AND status='processed'
      AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.Event') END='ewaybill_push_path'
      AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.waybill_info.waybill_id') END IN (${placeholders}) ORDER BY rowid`).all(accountId,...result.keys());
    for(const row of rows){try{const payload=JSON.parse(row.payload),info=payload.waybill_info;if(record(info)&&result.has(waybill(info.waybill_id)))result.get(info.waybill_id).push(info);}catch{/* Unusable notifications cannot authorize a query. */}}
    return result;
  }
  async function lookupPriceForBuyer(cid,input){
    const c=checkBuyer(cid),oid=orderId(input?.orderId);let response;
    checkBuyer(cid,c);
    try{response=await platformCall(c.account_id,'order/get',{order_id:oid});}finally{checkBuyer(cid,c);}
    if(response?.errcode!==0||!record(response.order))fail('微信未返回成功的订单查询结果，请稍后重试。',502);
    const order=response.order;
    if(id(order.order_id)!==oid)fail('微信未返回精度可靠的对应订单。',502);
    if(order.openid!==c.open_id&&order.present_giver_openid!==c.open_id)fail('该订单不属于当前会话买家，已阻止查询价格。',403);
    const detail=record(order.order_detail)?order.order_detail:{},paidAt=iso(detail.pay_info?.pay_time);
    // A stale pay_time must not turn an explicitly unpaid/cancelled status
    // into a claim that payment has been confirmed for this query.
    const paidConfirmed=[12,13,17,20,21,30,100,200].includes(order.status);
    if(detail.product_infos!==undefined&&(!Array.isArray(detail.product_infos)||detail.product_infos.length>200||detail.product_infos.some(product=>!record(product))))fail('微信订单商品价格数据暂时无法核实。',502);
    // Official order/get: real_price is this SKU line's paid TOTAL in cents;
    // sale_price is its sale UNIT price. Never substitute estimate/change values.
    // https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-order/api_getorder.html
    const products=asArray(detail.product_infos).filter(record).map(p=>({
      productId:id(p.product_id),skuId:id(p.sku_id),title:text(p.title,300)||'商品名称待核实',sku:sku(p),count:count(p.sku_cnt),
      paidCents:paidConfirmed?number(p.real_price):null,salePriceCents:number(p.sale_price),
    }));
    const keys=products.filter(p=>p.productId&&p.skuId).map(p=>p.productId+':'+p.skuId);
    if(new Set(keys).size!==keys.length)fail('微信订单中存在重复商品规格，价格暂时无法唯一核实。',502);
    checkBuyer(cid,c);
    return {accountId:c.account_id,order:{id:oid,status:number(order.status),statusLabel:orderStatuses[order.status]||'订单状态待核实',createdAt:iso(order.create_time),paidConfirmed,paidCents:paidConfirmed?number(detail.price_info?.order_price):null,paidAt,products},checkedAt:timestamp()};
  }
  async function discoverCore(cid,input={},actorGuard=()=>{}){
    if(!record(input))fail('订单搜索参数无效。');
    const {lookbackDays=28,maxCandidates=8}=input;
    if(Object.keys(input).some(key=>!['lookbackDays','maxCandidates'].includes(key)))fail('订单搜索仅使用当前会话买家身份。');
    const context=checkBuyer(cid);
    const guard=()=>{actorGuard();checkBuyer(cid,context);};
    guard();
    const found=await findOrdersForBuyer(cid,{lookbackDays,maxCandidates});guard();
    const orders=[],warnings=new Set(found.warnings);let detailComplete=true;
    // A list ID, local card, nickname or caller-supplied identity is never
    // ownership proof. Return only minimal, freshly verified order summaries.
    for(const candidate of found.recentCandidates){
      guard();
      try{
        const result=await lookupPriceForBuyer(cid,{orderId:candidate.id});guard();
        const order=result.order;
        orders.push({id:order.id,createdAt:order.createdAt,status:order.status,statusLabel:order.statusLabel,
          products:order.products.map(({productId,skuId,title,sku,count})=>({productId,skuId,title,sku,count}))});
      }catch{
        guard();detailComplete=false;warnings.add('部分订单明细暂未核实，当前仅显示已核实属于这位买家的订单。');
      }
    }
    guard();
    orders.sort((a,b)=>(Date.parse(b.createdAt)||0)-(Date.parse(a.createdAt)||0)||a.id.localeCompare(b.id));
    return {available:true,accountId:context.account_id,orders,lookbackDays:found.lookbackDays,
      searchComplete:found.searchComplete&&detailComplete,truncated:found.truncated||!detailComplete,warnings:[...warnings],checkedAt:timestamp()};
  }
  const discoverForBuyer=(cid,input)=>discoverCore(cid,input);
  function discover(cid,input,value){
    const context=check(cid,value);
    return discoverCore(cid,input,()=>check(cid,value,context));
  }
  async function lookupCore(cid,input,guard){
    const c=guard(),oid=orderId(input?.orderId);
    let response;guard(c);
    try{response=await platformCall(c.account_id,'order/get',{order_id:oid});}finally{guard(c);}
    if(response?.errcode!==0||!record(response.order))fail('微信未返回成功的订单查询结果，请稍后重试。',502);
    const order=response.order;if(!id(order.order_id)||id(order.order_id)!==oid)fail('微信未返回精度可靠的对应订单。',502);
    if(order.openid!==c.open_id&&order.present_giver_openid!==c.open_id)fail('该订单不属于当前会话买家，已阻止查询物流。',403);
    const warnings=new Set(),detail=record(order.order_detail)?order.order_detail:{},delivery=record(detail.delivery_info)?detail.delivery_info:{};
    if(!record(detail.delivery_info))warnings.add('微信未返回完整配送信息，不能据此判断所有包裹的物流情况。');
    const products=asArray(detail.product_infos).filter(record).map((p,index)=>({productId:id(p.product_id),skuId:id(p.sku_id),title:text(p.title,300)||'商品名称待核实',sku:sku(p),count:count(p.sku_cnt),attrs:asArray(p.sku_attrs).filter(record).map(attr=>({name:text(attr.attr_key,80),value:text(attr.attr_value,160)})).filter(attr=>attr.name&&attr.value),sourcePath:'order.order_detail.product_infos['+index+']'}));
    const packageRows=asArray(delivery.delivery_product_info).filter(record);
    if(delivery.delivery_product_info!==undefined&&!Array.isArray(delivery.delivery_product_info))warnings.add('微信包裹列表格式暂时无法核实，请到微信小店后台核对。');
    const packages=packageRows.map((p,index)=>{
      const waybillId=waybill(p.waybill_id),deliveryId=carrier(p.delivery_id);
      if(!waybillId)warnings.add('部分包裹没有有效运单号，无法核对其快递轨迹。');
      return {key:(deliveryId||'unknown')+':'+(waybillId||'no-waybill')+':'+index,waybillId,deliveryId,deliveryName:text(p.delivery_name,100)||companies[deliveryId]||'快递公司待核实',shippedAt:iso(p.delivery_time),products:asArray(p.product_infos).filter(record).map(item=>{
        const productId=id(item.product_id),skuId=id(item.sku_id),match=products.find(product=>productId&&skuId&&product.productId===productId&&product.skuId===skuId);
        return {productId,skuId,title:match?.title||'包裹商品待核实',sku:match?.sku||'',count:count(item.product_cnt)};
      })};
    });
    const callbacks=callbackData(c.account_id,packages),carrierSets=new Map();
    for(const p of packages){if(!carrierSets.has(p.waybillId))carrierSets.set(p.waybillId,new Set());carrierSets.get(p.waybillId).add(p.deliveryId);}
    // Coalesce split rows of one waybill; never issue duplicate requests for it.
    const requests=new Map();
    async function traceFor(p){
      const notifications=callbacks.get(p.waybillId)||[],candidates=new Set(notifications.map(v=>id(v.ewaybill_order_id)).filter(Boolean));
      const ambiguousCarrier=carrierSets.get(p.waybillId)?.size>1;
      let callbackEvents=ambiguousCarrier?[]:notifications.map(node).filter(Boolean),apiEvents=[],hasApi=false,unavailable='';
      if(p.waybillId&&candidates.size===1){
        const ewaybillId=[...candidates][0],requestKey=JSON.stringify([p.waybillId,p.deliveryId,ewaybillId]);
        try{
          guard(c);
          if(!requests.has(requestKey))requests.set(requestKey,platformCall(c.account_id,'logistics/ewaybill/biz/order/get',{ewaybill_order_id:ewaybillId}));
          let response;try{response=await requests.get(requestKey);}finally{guard(c);}
          const info=response?.order_info;
          if(record(info)){
            const returnedId=id(info.ewaybill_order_id),returnedWaybill=waybill(info.waybill_id),returnedCarrier=carrier(info.delivery_id),linkedOrders=asArray(info.ec_order_list).map(o=>id(o?.ec_order_id)).filter(Boolean);
            // A proven mismatch is different from a temporarily unavailable
            // provider. Do not show notifications now known to be ambiguous.
            if(returnedId&&returnedId!==ewaybillId||returnedWaybill&&returnedWaybill!==p.waybillId||p.deliveryId&&returnedCarrier&&returnedCarrier!==p.deliveryId||linkedOrders.length&&!linkedOrders.includes(oid)){
              callbackEvents=[];unavailable='物流关联信息不一致，已隐藏未核实轨迹，请到微信小店核对。';
              throw new Error('Conflicting waybill association');
            }
          }
          if(response?.errcode!==0||!record(info)||id(info.ewaybill_order_id)!==ewaybillId||waybill(info.waybill_id)!==p.waybillId||p.deliveryId&&carrier(info.delivery_id)!==p.deliveryId||!asArray(info.ec_order_list).some(o=>id(o?.ec_order_id)===oid))throw new Error('Unverified waybill result');
          if(!Array.isArray(info.path_info))throw new Error('Missing official paths');
          apiEvents=info.path_info.map(node).filter(Boolean);hasApi=true;
          // Exact company + electronic-waybill + order matching disambiguates
          // a number reused by different couriers in this order.
          if(ambiguousCarrier)callbackEvents=notifications.map(node).filter(Boolean);
        }catch(error){guard(c);if(error.isAccessError)throw error;unavailable=unavailable||'电子面单完整轨迹暂时无法核实，当前仅展示已收到的微信物流推送。';warnings.add(unavailable);}
      }else if(candidates.size>1){callbackEvents=[];unavailable='同一运单对应多个电子面单编号，已隐藏歧义轨迹，请到微信小店核对。';warnings.add(unavailable);}
      if(ambiguousCarrier&&!hasApi){unavailable='不同快递公司使用了相同运单号，已隐藏无法确认归属的轨迹，请到微信小店核对。';warnings.add(unavailable);}
      const events=mergeEvents(apiEvents,callbackEvents),latest=events.find(event=>event.time)||events[0],source=hasApi?(callbackEvents.length?'mixed':'api'):(callbackEvents.length?'callback':'none');
      const message=hasApi?'已查询微信小店电子面单轨迹；仅显示平台当前返回及已推送的节点。':callbackEvents.length?'以下为本系统已收到的微信物流推送，可能不是完整历史。':'微信暂未提供可核实的物流轨迹，不能据此认定快递已揽收。';
      return {available:events.length>0,source,status:latest?.status??null,statusLabel:latest?.statusLabel||'暂无可核实轨迹',updatedAt:latest?.time||null,events,message:unavailable||message};
    }
    // At most two simultaneous platform requests for a multi-package order.
    let cursor=0;guard(c);
    try{await Promise.all(Array.from({length:Math.min(2,packages.length)},async()=>{while(cursor<packages.length){guard(c);const p=packages[cursor++];try{p.trace=await traceFor(p);}finally{guard(c);}}}));}finally{guard(c);}
    const shippingInfo=shipping(order,delivery,packages);
    if([21,30].includes(order.status)&&!packages.length)warnings.add('微信显示已进入发货流程，但未返回包裹或运单明细，请刷新或到微信小店核对。');
    if(order.status===100)warnings.add('订单完成可能来自用户确认或系统自动确认，不能替代快递公司的签收记录。');
    return {accountId:c.account_id,order:{id:oid,status:number(order.status),statusLabel:orderStatuses[order.status]||'订单状态待核实',...shippingInfo,createdAt:iso(order.create_time),paidAt:iso(detail.pay_info?.pay_time),shipDoneAt:iso(delivery.ship_done_time),finishedAt:iso(detail.ext_info?.confirm_receipt_time),deliveryMethod:number(delivery.deliver_method),products},packages,checkedAt:timestamp(),warnings:[...warnings]};
  }
  const lookup=(cid,input,value)=>lookupCore(cid,input,previous=>check(cid,value,previous));
  const lookupForBuyer=(cid,input)=>lookupCore(cid,input,previous=>checkBuyer(cid,previous));
  return {list,lookup,listForBuyer,lookupForBuyer,lookupPriceForBuyer,findOrdersForBuyer,discoverForBuyer,discover};
}
