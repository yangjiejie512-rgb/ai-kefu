import {productPickerEntry} from './product-picker.mjs';

const numericId=value=>typeof value==='string'&&/^\d{1,32}$/u.test(value);

export function inventoryTestStyleQuery(input){
  if(typeof input!=='string'||input.length>4096)return '';
  const value=input.normalize('NFKC').trim();
  return /^(?:款号\s*[:：]?\s*)?(\d{5})$/u.exec(value)?.[1]||'';
}

// Resolve an input to an opaque platform ID only. URLs and copied card text
// never become network destinations; the server still checks the saved shop.
export function inventoryTestProductId(input,{verifiedProductId=''}={}){
  if(typeof input!=='string'||input.length>4096)throw new Error('请粘贴一个完整商品 ID，或本店商品卡的“复制商品信息”内容。');
  const value=input.normalize('NFKC').trim();
  if(!value)throw new Error('请先按名称或款号选择本店商品，或粘贴完整商品 ID。');
  if(inventoryTestStyleQuery(value)&&value!==verifiedProductId)throw new Error('这是五位款号，请先查找并选择本店商品，再查询库存。');
  if(numericId(value))return value;
  if(/^(?:https?:\/\/|www\.)/iu.test(value)){
    const entry=productPickerEntry(value);
    if(entry.kind==='product')return entry.productId;
  }
  const labels=[...value.matchAll(/商品\s*ID\s*[:：]?\s*(\d{1,32})(?![a-z0-9_])/giu)].map(match=>match[1]);
  if(/商品卡片/u.test(value)){
    for(const match of value.matchAll(/(?<![a-z0-9_])ID\s*[:：]?\s*(\d{1,32})(?![a-z0-9_])/giu))labels.push(match[1]);
    for(const match of value.matchAll(/https?:\/\/[^\s·<>]+/giu)){
      try{const entry=productPickerEntry(match[0]);if(entry.kind==='product')labels.push(entry.productId);}catch{/* An opaque card link cannot select a different product. */}
    }
  }
  const unique=[...new Set(labels)];
  if(unique.length===1)return unique[0];
  if(unique.length>1)throw new Error('这段内容包含多个商品 ID，请只选择或粘贴要查询的一个商品。');
  throw new Error('这里需要完整商品 ID。只有名称或五位款号时，请点“按名称或款号选择商品”；也可在聊天商品卡点“复制商品信息”后粘贴。');
}

export function inventoryTestReadiness({setup,accountId,warehouseId,input,verifiedProductId='',busy=false}={}){
  let productId='',inputError='';
  try{productId=inventoryTestProductId(input,{verifiedProductId});}catch(error){inputError=error.message;}
  const styleQuery=productId?'':inventoryTestStyleQuery(input);
  const sameBinding=!!setup?.enabled&&accountId===setup.accountId&&warehouseId===setup.warehouse?.id;
  const reason=busy?'正在处理，请等待本次结果。':!setup?'正在读取已保存的库存设置。':!setup.configured?'请先在上方“快麦 ERP · 员工授权”验证并保存授权。':!setup.enabled?'请先选择店铺和仓库，点击“绑定并启用库存查询”。':!sameBinding?'店铺或仓库选择尚未保存，请先点击“绑定并启用库存查询”。':inputError;
  const canSearch=!!styleQuery&&!busy&&!!setup?.configured&&sameBinding;
  return {productId,inputError,styleQuery,sameBinding,canTest:!reason,canSearch,reason};
}

export function inventorySetupStatus(setup){
  if(!setup)return {label:'正在读取设置',tone:'amber',description:'正在读取已保存的授权和仓库绑定。'};
  if(!setup.configured)return {label:'员工授权未配置',tone:'amber',description:'先在上方保存快麦员工授权，再读取仓库并绑定。'};
  if(!setup.enabled)return {label:'库存查询未启用',tone:'amber',description:'选择本店使用的仓库并保存绑定后，才能查询仓库库存。'};
  if(setup.error)return {label:'上次库存未核实',tone:'amber',description:setup.error+' 请重新查询；未核实不代表没有库存。'};
  if(setup.inventoryConnected)return {label:'最近库存查询已核实',tone:'green',description:'已取得最近一次完整库存结果；每次查询仍会核对当前授权、仓库和商品规格。'};
  return {label:setup.lastSuccessAt?'已启用，需重新核实':'已启用，尚未测试',tone:'amber',description:'绑定已保存，但当前没有最近 5 分钟内的完整核验结果。此状态不等于授权断开；查询商品时会重新核实。'};
}

export function inventoryTestFeedback(result){
  if(result?.status==='verified'&&result.complete===true)return {ok:true,text:'已取得绑定仓库各规格的实际可用数。请对照快麦同仓库、同颜色尺码核对；0 表示本次实际可用数为 0。'};
  const messages={
    'not-configured':'当前店铺尚未启用仓库库存查询，请先保存店铺与仓库绑定。',
    'authorization-unavailable':'当前授权无法用于这个仓库绑定。请在上方重新验证员工授权，再读取授权仓库并保存绑定。',
    'warehouse-unavailable':'绑定仓库不在员工当前可用范围内。请点“读取授权仓库”，核对权限并重新保存绑定。',
    unmapped:'未能将该商品规格与仓库编码对应。请核对本店商品状态及完整商家规格编码；五位款号不能代替商品 ID 或规格编码。',
    incomplete:'只取得部分或不完整的规格库存，尚不能确认所有规格是否有货。请核对完整商家规格编码和仓库权限。',
    unavailable:'本次快麦库存查询未成功。请先在上方重新验证授权，再读取授权仓库后重试；不能据此判断无货。',
    'configuration-changed':'查询期间授权或仓库绑定发生变化，本次旧结果未采用。请核对当前绑定后重新查询。',
  };
  return {ok:false,text:messages[result?.status]||'本次仓库库存尚未完整核实，请核对授权、仓库和商品规格后重试。未核实不代表无货。'};
}
