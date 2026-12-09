// These are storefront selling quantities and fulfilment settings. They are
// never a physical warehouse count, an order allocation or a shipping receipt.
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const identifier=value=>(typeof value==='string'||Number.isSafeInteger(value))&&/^\d{1,32}$/.test(String(value))?String(value):null;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const text=value=>typeof value==='string'&&value.trim()&&value.length<=200?value.trim():null;

// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-product/shop/api_getproduct.html
// Presale timing fields apply only to stock_type=1. Spot-goods zero defaults
// are not timestamps, a lead time, or a same-day shipping promise.
function dispatchRule(info,path){
  if(!object(info)||info.stock_type!==1||![0,1].includes(info.full_payment_presale_delivery_type)||!Number.isSafeInteger(info.full_payment_presale_delivery_time)||info.full_payment_presale_delivery_time<1||info.full_payment_presale_delivery_time>365)return null;
  const type=info.full_payment_presale_delivery_type,days=info.full_payment_presale_delivery_time;
  let presaleEndAt=null;
  if(type===1){
    if(!Number.isSafeInteger(info.presale_end_time)||info.presale_end_time<=0)return null;
    const at=new Date(info.presale_end_time*1000);if(!Number.isFinite(at.getTime())||!Number.isFinite(new Date(at.getTime()+8*3600000).getTime()))return null;presaleEndAt=at.toISOString();
  }
  return {kind:'presale',basis:type===0?'payment':'presale-end',days,presaleEndAt,sourcePaths:[path+'.stock_type',path+'.full_payment_presale_delivery_type',path+'.full_payment_presale_delivery_time',...(type===1?[path+'.presale_end_time']:[])]};
}

// product/get supplies the fulfilment configuration. The optional batch
// response supplies current *ordinary* storefront quantities. Its stock_type
// request enum (0 = ordinary inventory) is unrelated to the SKU fulfilment
// enum (0 = spot goods, 1 = full-payment presale).
export function formatProductInventory(product,{stockResponse,stockError}={}){
  if(!object(product)||!Array.isArray(product.skus)||!product.skus.length)return null;
  const requested=stockResponse!==undefined||stockError===true;
  const pid=identifier(product.product_id),skus=[],ids=new Set(),duplicateIds=new Set(),productIds=new Set();
  let complete=product.skus.length<=200;
  const spuInfo=product.spu_deliver_info;
  const range=object(spuInfo)&&[0,1].includes(spuInfo.is_spu_range)?spuInfo.is_spu_range:null;
  for(const [index,sku] of product.skus.slice(0,200).entries()){
    const id=object(sku)?identifier(sku.sku_id):null;
    if(id){
      productIds.add(id);
      if(ids.has(id)){duplicateIds.add(id);complete=false;continue;}
      ids.add(id);
    }
    if(!object(sku)||![0,5,11,21].includes(sku.status)){complete=false;continue;}
    // Zero is only the documented default status, not proof of an active SKU.
    if(sku.status!==5){if(sku.status===0)complete=false;continue;}
    if(!id){complete=false;continue;}
    if(!Array.isArray(sku.sku_attrs)||!sku.sku_attrs.length||sku.sku_attrs.length>20){complete=false;continue;}
    const attrs=sku.sku_attrs.map(attr=>({name:text(attr?.attr_key),value:text(attr?.attr_value)}));
    if(attrs.some(attr=>!attr.name||!attr.value)||new Set(attrs.map(attr=>attr.name)).size!==attrs.length){complete=false;continue;}
    const stock=requested?null:count(sku.stock_num);
    // SPU configuration overrides SKU configuration only when explicitly on.
    // A missing applicability flag is unknown; it never implies spot goods.
    const info=range===1?spuInfo.sku_deliver_info:range===0?sku.sku_deliver_info:null;
    // A missing enum is unknown. In particular do not let Number(null) turn
    // missing delivery data into the platform's spot-goods enum (zero).
    const stockType=object(info)&&[0,1].includes(info.stock_type)?info.stock_type:null;
    const deliverySourcePath=range===1?'product.spu_deliver_info.sku_deliver_info':range===0?`product.skus[${index}].sku_deliver_info`:null;
    if((!requested&&stock===null)||stockType===null)complete=false;
    const merchantCode=text(sku.sku_code);
    skus.push({id,attrs,stock,stockType,...(merchantCode?{merchantCode,merchantCodeSourcePath:`product.skus[${index}].sku_code`}:{}),sourcePath:`product.skus[${index}]`,
      deliverySourcePath,dispatchRule:deliverySourcePath?dispatchRule(info,deliverySourcePath):null,
      stockSourcePath:requested?null:`product.skus[${index}].stock_num`});
  }
  // Reject both copies instead of retaining whichever duplicate appeared first.
  const usableSkus=skus.filter(sku=>!duplicateIds.has(sku.id));
  let validEnvelope=false;
  if(requested&&!stockError&&pid&&object(stockResponse)&&stockResponse.errcode===0
    &&object(stockResponse.data)&&Array.isArray(stockResponse.data.spu_stock_list)
    &&stockResponse.data.spu_stock_list.length<=50){
    const matches=stockResponse.data.spu_stock_list
      .map((entry,index)=>({entry,index})).filter(({entry})=>object(entry)&&identifier(entry.product_id)===pid);
    if(matches.length===1&&Array.isArray(matches[0].entry.sku_stock)){
      validEnvelope=true;
      const {entry,index:productIndex}=matches[0],quantities=new Map(),duplicates=new Set();
      if(entry.sku_stock.length>200)complete=false;
      for(const [index,row] of entry.sku_stock.slice(0,200).entries()){
        const id=object(row)?identifier(row.sku_id):null;
        if(!id||!productIds.has(id)){complete=false;continue;}
        if(quantities.has(id)){duplicates.add(id);complete=false;continue;}
        const value=count(row.normal_stock_num);
        if(value===null)complete=false;
        quantities.set(id,{stock:value,path:`data.spu_stock_list[${productIndex}].sku_stock[${index}].normal_stock_num`});
      }
      for(const sku of usableSkus){
        const quantity=duplicates.has(sku.id)?null:quantities.get(sku.id);
        if(!quantity||quantity.stock===null){complete=false;continue;}
        sku.stock=quantity.stock;sku.stockSourcePath=quantity.path;
      }
    }
  }
  if(requested&&!validEnvelope)complete=false;
  if(!usableSkus.length)complete=false;
  return {scope:'wechat-online-stock',complete,skus:usableSkus,stockRead:requested,
    countsSource:requested?(validEnvelope?'batchgetstock':'unavailable'):'product-get',
    quantityScope:requested?(validEnvelope?'normal':'unknown'):'product',
    liveStockAvailable:requested&&validEnvelope&&usableSkus.length>0&&usableSkus.every(sku=>sku.stock!==null)};
}
