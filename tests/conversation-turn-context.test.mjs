import test from 'node:test';
import assert from 'node:assert/strict';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {officialProductStockReply} from '../server/product-stock.mjs';
import {attachKuaimaiStockResult} from '../server/erp/kuaimai-stock-reply.mjs';
import {approvedDispatchPolicy,applyMerchantDispatchPolicy} from '../server/product-dispatch-policy.mjs';

const accountId='turn-policy-shop',nativeProductId='100019921047',skuId='32047',stamp='2026-11-30T08:00:00.000Z',clock=()=>Date.parse(stamp);
function fixture(){
  const product={product_id:nativeProductId,status:5,title:'49921 合成休闲裤',spu_code:'49921',attrs:[],desc_info:{desc:'现货48小时内发货。'},
    spu_deliver_info:{is_spu_range:0},skus:[{sku_id:skuId,status:5,sku_code:'49921-黑色-M',stock_num:999,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]};
  const stockResponse={errcode:0,data:{spu_stock_list:[{product_id:nativeProductId,sku_stock:[{sku_id:skuId,normal_stock_num:8}]}]}};
  const evidence=formatOfficialProductEvidence({product,accountId,verifiedAccountId:accountId,nativeProductId,fetchedAt:stamp,stockResponse});
  const officialProduct={accountId,nativeProductId,status:5};
  const result=officialProductStockReply({question:'现在拍下什么时候发货？',accountId,officialProduct,officialProductEvidence:[evidence],clock});
  return {accountId,officialProduct,officialProductEvidence:[evidence],policy:approvedDispatchPolicy([accountId],stamp),clock,result};
}

test('an enabled warehouse must have fresh positive exact-SKU availability before the 48-hour tomorrow estimate is allowed',()=>{
  const f=fixture();assert.match(applyMerchantDispatchPolicy(f).reply,/预计明天发出/);
  for(const [status,availableStock] of [['verified',0],['verified',-2],['unavailable',null]]){
    const result=attachKuaimaiStockResult({result:f.result,accountId,nativeProductId,clock,warehouse:{id:'10',companyId:'123',name:'合成主仓'},
      inventory:{status,accountId,nativeProductId,checkedAt:stamp,companyId:'123',warehouseId:'10',complete:status==='verified',
        items:status==='verified'?[{nativeSkuId:skuId,merchantCode:'49921-黑色-M',sysItemId:'11',sysSkuId:'12',availableStock}]:[]}});
    const mapped=applyMerchantDispatchPolicy({...f,result});assert.equal(mapped,result);assert.doesNotMatch(mapped.reply,/预计明天发出|现在拍.{0,6}明天发/);
    assert.equal(mapped.merchantDispatchPolicy,undefined);if(status==='verified')assert.equal(mapped.kuaimaiInventory.items[0].availableStock,availableStock);
  }
});

test('unapproved, foreign-shop, stale or conditional product statements cannot gain a tomorrow promise',()=>{
  const f=fixture();assert.equal(applyMerchantDispatchPolicy({...f,policy:undefined}),f.result);
  assert.equal(applyMerchantDispatchPolicy({...f,policy:approvedDispatchPolicy(['other-shop'],stamp)}),f.result);
  for(const change of [{fetchedAt:'2026-11-30T07:54:59.000Z'},...[
    '如果是现货48小时内发货。','现货，但不能保证48小时内发货。','普通现货。',
    '48小时内发货仅适用于普通款，本款不适用。','需有现货且仓库确认后才能48小时内发货。',
    '本款尚未承诺固定时效；详情模板写48小时内发货，仅供参考。','48小时内发货，节假日除外。',
  ].map(description=>({description}))]){
    const evidence=structuredClone(f.officialProductEvidence);Object.assign(evidence[0],change);
    const result=applyMerchantDispatchPolicy({...f,officialProductEvidence:evidence});assert.equal(result,f.result);assert.doesNotMatch(result.reply,/预计明天发出/);
  }
});
