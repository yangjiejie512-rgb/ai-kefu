import {AppError} from './assistant.mjs';

const asId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:Number.isSafeInteger(value)&&value>=0?String(value):null;
const text=value=>typeof value==='string'?value.trim().slice(0,200):'';
const isActiveAddressFlag=value=>value===true||value===1;

export function isReturnAddress(detail){
  // WeChat can mark the default return address with default_recv=1 and recv_addr=0.
  return isActiveAddressFlag(detail.recv_addr)||isActiveAddressFlag(detail.default_recv);
}

export function createAftersaleAddresses({platformCall,getBuyer}){
  return async function list(cid){
    const buyer=getBuyer(cid);
    if(!buyer?.account_id||!buyer.open_id)throw new AppError('当前会话没有可核对的微信店铺。',409);
    const sameBuyer=()=>{const current=getBuyer(cid);if(current?.account_id!==buyer.account_id||current?.open_id!==buyer.open_id)throw new AppError('会话或店铺已变化，请重新加载退货地址。',409);};
    const result=await platformCall(buyer.account_id,'merchant/address/list',{offset:0,limit:100});sameBuyer();
    if(!Array.isArray(result.address_id_list)||result.address_id_list.length>100||result.address_id_list.some(value=>asId(value)===null))throw new AppError('微信未返回可核实的店铺地址列表。',502);
    const addresses=[];
    for(const id of new Set(result.address_id_list.map(asId))){
      const detail=(await platformCall(buyer.account_id,'merchant/address/get',{address_id:id})).address_detail;sameBuyer();
      if(!detail||asId(detail.address_id)!==id)throw new AppError('微信返回的地址编号不一致，请重新加载。',502);
      if(!isReturnAddress(detail))continue;
      const info=detail.address_info||{};
      addresses.push({id,name:text(detail.name)||'店铺退货地址',contact:text(info.user_name),address:[info.province_name,info.city_name,info.county_name,info.detail_info].map(text).filter(Boolean).join(' '),isDefault:isActiveAddressFlag(detail.default_recv)});
    }
    let reasons=[],reasonError='';
    try{
      const result=await platformCall(buyer.account_id,'aftersale/reason/get',{});sameBuyer();
      if(!Array.isArray(result.reason_list)||!result.reason_list.length||result.reason_list.length>5000||result.reason_list.some(row=>!asId(row.reason)||!text(row.reason_text)))throw new AppError('微信未返回可选的售后原因，请核对店铺售后接口配置后重试。',502);
      reasons=[...new Map(result.reason_list.filter(row=>asId(row.reason)!=='10001358').map(row=>[asId(row.reason),{id:asId(row.reason),label:text(row.reason_text)}])).values()];
    }catch(error){reasonError=error instanceof AppError?error.message:'售后原因读取失败，请重新加载。';}
    sameBuyer();addresses.sort((a,b)=>Number(b.isDefault)-Number(a.isDefault));
    return {addresses,reasons,reasonError,checkedAt:new Date().toISOString(),truncated:result.address_id_list.length===100};
  };
}
