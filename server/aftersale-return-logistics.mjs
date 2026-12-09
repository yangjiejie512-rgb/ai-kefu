import {AppError} from './assistant.mjs';

const MAX_CALLBACKS=1000,MAX_EVENTS=100;
const states=Object.freeze({0:'待揽件',1:'已揽收',2:'运输中',3:'派件中',4:'已入柜',5:'已签收',6:'退回',7:'转寄',8:'物流异常',9:'已出柜',99:'其他未知'});
const companies=Object.freeze({ZTO:'中通快递',YTO:'圆通速递',YUNDA:'韵达快递',JTSD:'极兔速递',STO:'申通快递',SF:'顺丰速运',JD:'京东物流',EMS:'中国邮政',CNSD:'菜鸟速递',DBKD:'德邦快递',SXJD:'顺心捷达',ZTOKY:'中通快运',YDKY:'韵达快运',ANEKY:'安能物流',BTWL:'百世快运',KYSY:'跨越速运',YMDD:'壹米滴答',RJTCSD:'锐界同城速递',ZJS:'宅急送',JSD:'吉时达',XFEX:'信丰物流',JGSD:'京广速递'});
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(value,key)=>record(value)&&Object.hasOwn(value,key);
const text=(value,max=2000)=>typeof value==='string'?value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').trim().slice(0,max):'';
const id=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:Number.isSafeInteger(value)&&value>=0?String(value):null;
const waybill=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value)?value:'';
const carrier=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:'';
const iso=value=>Number.isSafeInteger(value)&&value>0&&value<=253402300799?new Date(value*1000).toISOString():null;
const fail=(message,status=409)=>{const error=new AppError(message,status);if([401,403].includes(status))error.isAccessError=true;throw error;};
const belongs=(value,openId)=>value?.openid===openId||value?.present_giver_openid===openId;

function event(value){
  if(!record(value))return null;
  const time=iso(value.update_time),status=Number.isSafeInteger(value.status)&&Object.hasOwn(states,value.status)?value.status:null;
  const description=text(value.desc)||(status===null?'':states[status]);
  // Receipt flags, callback receipt time and order completion are not scans.
  if(!time||!description)return null;
  return {time,description,...(status===null?{}:{status})};
}

// Read-only return logistics. A forward shipment, client-supplied tracking
// number, or same-number callback alone cannot authorize a return trace.
export function createAftersaleReturnLogistics({db,platformCall,validateCase,assertCurrent,clock=()=>Date.now()}){
  if(!db||typeof platformCall!=='function'||typeof validateCase!=='function'||typeof assertCurrent!=='function'||typeof clock!=='function')throw new TypeError('Invalid return logistics reader configuration');
  const checkedAt=()=>new Date(clock()).toISOString();
  function verifiedScope(cid,verified,actor){
    assertCurrent(cid,actor,verified);
    if(!record(verified)||!id(verified.aftersaleId)||!id(verified.orderId)||!verified.accountId||!verified.openId||
      id(verified.afterSale?.after_sale_order_id)!==verified.aftersaleId||id(verified.afterSale?.order_id)!==verified.orderId||
      id(verified.order?.order_id)!==verified.orderId||!belongs(verified.afterSale,verified.openId)||!belongs(verified.order,verified.openId))fail('退货物流与当前已核实的订单或售后单不一致。',403);
  }
  function callbacks(accountId,waybillId){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wechat_callbacks'").get())return [];
    // The connector persists only verified platform callbacks. Restrict before
    // parsing, and detect overflow rather than trusting a partial unique ID.
    return db.prepare(`SELECT payload FROM wechat_callbacks WHERE account_id=? AND status='processed'
      AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.Event') END='ewaybill_push_path'
      AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.waybill_info.waybill_id') END=?
      ORDER BY rowid DESC LIMIT ?`).all(accountId,waybillId,MAX_CALLBACKS+1);
  }
  async function readVerified(cid,verified,actor){
    verifiedScope(cid,verified,actor);
    const warnings=new Set(),stamp=checkedAt();
    const result={aftersaleId:verified.aftersaleId,orderId:verified.orderId,items:[],state:'not-returned',checkedAt:stamp,warnings:[]};
    const finish=()=>{verifiedScope(cid,verified,actor);result.warnings=[...warnings];return result;};
    if(!own(verified.afterSale,'return_info')||verified.afterSale.return_info==null)return finish();
    const info=verified.afterSale.return_info;
    if(!record(info)){result.state='partial';warnings.add('微信返回的买家退货物流信息格式暂时无法核实。');return finish();}
    const waybillId=waybill(info.waybill_id),carrierId=carrier(info.delivery_id);
    if(!waybillId){
      result.state='empty';
      if(info.waybill_id!==undefined&&info.waybill_id!==null&&info.waybill_id!==''){result.state='partial';warnings.add('微信返回的退货单号格式暂时无法核实，请刷新后核对。');}
      return finish();
    }
    const item={company:text(info.delivery_name,100)||companies[carrierId]||'快递公司待核实',carrierId,waybillId,state:'unavailable',statusText:'暂无可核实的退货物流轨迹',latest:null,events:[],checkedAt:stamp};
    result.items.push(item);result.state='partial';
    const unavailable=message=>{item.warning=message;warnings.add(message);return finish();};
    const outbound=verified.order?.order_detail?.delivery_info?.delivery_product_info;
    // A platform return_info can repeat the original outgoing tracking number.
    // Exact order/carrier/e-waybill matching would then still prove only that
    // outgoing shipment. Do not relabel its delivery scans as a buyer return.
    if(Array.isArray(outbound)){
      if(outbound.length>MAX_CALLBACKS)return unavailable('订单原发货包裹信息较多，尚未完成与退货单号的区分核对，暂不展示运输轨迹。');
      if(outbound.some(packageInfo=>record(packageInfo)&&waybill(packageInfo.waybill_id)===waybillId))return unavailable('当前退货单号与订单原发货单号相同，无法确认是否属于买家寄回包裹，已隐藏物流轨迹。');
    }
    if(!carrierId)return unavailable('退货单号已读取，但微信未返回可核对的快递公司编号，暂不能核实运输进度。');
    const rows=callbacks(verified.accountId,waybillId);
    if(rows.length>MAX_CALLBACKS)return unavailable('当前退货单号关联的物流推送过多，尚未完成完整关联核对，请稍后核实。');
    const notifications=[],candidates=new Set();let invalidIds=false;
    for(const row of rows){
      try{
        const value=JSON.parse(row.payload)?.waybill_info;
        if(!record(value)||waybill(value.waybill_id)!==waybillId)continue;
        const candidate=id(value.ewaybill_order_id);
        if(candidate)candidates.add(candidate);else if(value.ewaybill_order_id!==undefined&&value.ewaybill_order_id!==null&&value.ewaybill_order_id!=='')invalidIds=true;
        notifications.push(value);
      }catch{/* Malformed callbacks provide no association proof. */}
    }
    if(invalidIds||candidates.size>1)return unavailable('当前退货单号的电子面单关联存在歧义，已隐藏未核实的物流轨迹。');
    if(candidates.size!==1)return unavailable('退货单号已读取，但本次未取得与该退货包裹对应的可核实物流轨迹。');
    const ewaybillId=[...candidates][0];let response;
    verifiedScope(cid,verified,actor);
    try{response=await platformCall(verified.accountId,'logistics/ewaybill/biz/order/get',{ewaybill_order_id:ewaybillId});}
    catch(error){
      verifiedScope(cid,verified,actor);
      if(error?.isAccessError||[401,403].includes(error?.status))throw error;
      return unavailable('退货单号已读取，微信电子面单轨迹本次暂时无法查询，请稍后刷新。');
    }
    verifiedScope(cid,verified,actor);
    const remote=response?.order_info;
    if(response?.errcode!==0||!record(remote)||id(remote.ewaybill_order_id)!==ewaybillId||waybill(remote.waybill_id)!==waybillId||carrier(remote.delivery_id)!==carrierId||
      !Array.isArray(remote.ec_order_list)||remote.ec_order_list.length>MAX_CALLBACKS||!remote.ec_order_list.some(order=>id(order?.ec_order_id)===verified.orderId)){
      return unavailable('返回的物流关联与当前退货包裹或订单不一致，已隐藏未核实轨迹。');
    }
    if(!Array.isArray(remote.path_info))return unavailable('微信本次未返回该退货包裹的可核实轨迹列表，请稍后刷新。');
    const truncated=remote.path_info.length>MAX_EVENTS;
    if(truncated)warnings.add('退货物流节点较多，本次只展示部分轨迹，不能据此判断最新运输进度。');
    const source=[...remote.path_info.slice(0,MAX_EVENTS),...notifications.filter(value=>id(value.ewaybill_order_id)===ewaybillId)];
    const events=[],seen=new Set();let invalidNodes=false;
    for(const value of source){
      const projected=event(value);if(!projected){invalidNodes=true;continue;}
      const key=JSON.stringify(projected);if(seen.has(key))continue;seen.add(key);events.push(projected);
    }
    events.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
    if(events.length>MAX_EVENTS)warnings.add('退货物流节点较多，本次最多展示100条已核实轨迹。');
    if(invalidNodes)warnings.add('部分退货物流节点缺少可核实的时间或内容，本次未展示。');
    item.events=events.slice(0,MAX_EVENTS);
    if(!item.events.length)return unavailable('微信暂未返回带有效时间的退货物流节点，不能据此判断快递已揽收或签收。');
    item.state='available';
    if(truncated){item.statusText='已取得部分轨迹，最新运输进度待核实';item.warning=[...warnings].join(' ');}
    else{
      const latest=item.events[0];item.latest={time:latest.time,description:latest.description};item.statusText=states[latest.status]||'物流状态待核实';
      if(warnings.size)item.warning=[...warnings].join(' ');
    }
    result.state=warnings.size?'partial':'available';return finish();
  }
  async function read(cid,input,actor){
    const verified=await validateCase(cid,input,actor);
    return readVerified(cid,verified,actor);
  }
  return {read,readVerified};
}
