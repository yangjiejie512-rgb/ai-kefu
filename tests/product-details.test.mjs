import test from'node:test';
import assert from'node:assert/strict';
import {projectProductDetails}from'../server/wechat/product-details.mjs';
import {formatOfficialProductEvidence}from'../server/wechat/product-evidence.mjs';

const pid='10001004368404',at='2026-11-29T08:00:00.000Z';
const product=(changes={})=>({
  product_id:pid,title:'00314 合成商品详情',spu_code:'00314',status:5,
  head_imgs:['https://mmecimage.cn/main-a.jpg','https://mmecimage.cn/main-b.jpg'],
  desc_info:{desc:'本款详情原文。',imgs:['https://mmecimage.cn/details.jpg']},
  attrs:[{attr_key:'面料材质',attr_value:'聚酯纤维'},{attr_key:'裙长',attr_value:'中长裙'}],
  size_chart:{enable:true,specification_list:[
    {name:'腰围',unit:'cm',is_range:false,value_list:[{key:'M',value:'70'},{key:'L',value:'74'}]},
    {name:'建议体重',unit:'斤',is_range:true,value_list:[{key:'M',left:'90',right:'110'},{key:'L',left:'110',right:'130'}]},
  ]},
  skus:[{status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'M'}]}],
  ...changes,
});
const project=(p=product(),changes={})=>projectProductDetails({accountId:'shop-a',nativeProductId:pid,product:p,fetchedAt:at,...changes});

test('product detail projection carries scoped identity, original facts, images and a usable size chart',()=>{
  const value=project();assert.equal(value.id,pid);assert.equal(value.accountId,'shop-a');
  assert.equal(value.title,'00314 合成商品详情');assert.equal(value.sku,'00314');assert.equal(value.status,5);assert.equal(value.statusText,'在售');assert.equal(value.checkedAt,at);
  assert.equal(value.description,'本款详情原文。');assert.equal(value.mainImageCount,2);assert.equal(value.detailImageCount,1);
  assert.deepEqual(value.attrs,[{name:'面料材质',value:'聚酯纤维'},{name:'裙长',value:'中长裙'}]);
  assert.equal(value.sizeChart.available,true);assert.deepEqual(value.sizeChart.rows.map(row=>row.size),['M','L']);
  assert.equal(value.sizeChart.rows[1].measurements[0].value,'74');
  assert.deepEqual(value.skuAttributes,[{name:'颜色分类',value:'绿色'},{name:'尺码',value:'M'}]);
  assert.equal('body'in value,false);assert.equal('inventory'in value,false);
});
test('off-sale historical cards retain their current status and details without becoming sale evidence',()=>{
  const p=product({status:11,skus:[{status:11,sku_attrs:[{attr_key:'尺码',attr_value:'旧款L'}]}]});
  const value=project(p);assert.equal(value.status,11);assert.equal(value.statusText,'当前非在售');
  assert.equal(value.description,'本款详情原文。');assert.equal(value.sizeChart.available,true);assert.equal(value.skuAttributes[0].value,'旧款L');
  assert.equal(formatOfficialProductEvidence({accountId:'shop-a',verifiedAccountId:'shop-a',nativeProductId:pid,product:p,fetchedAt:at}),null);
  assert.equal(formatOfficialProductEvidence({accountId:'shop-a',verifiedAccountId:'shop-a',nativeProductId:pid,product:p,fetchedAt:at,viewOnly:'true'}),null);
  const view=formatOfficialProductEvidence({accountId:'shop-a',verifiedAccountId:'shop-a',nativeProductId:pid,product:p,fetchedAt:at,viewOnly:true});
  assert.equal(view.source,'wechat-product-view');assert.equal(view.status,11);assert.notEqual(view.source,'wechat-official-online-product');
});
test('a missing or disabled size chart does not show residual measurements',()=>{
  for(const chart of [undefined,{enable:false,specification_list:product().size_chart.specification_list}]){
    const value=project(product({size_chart:chart}));assert.equal(value.sizeChart.available,false);assert.deepEqual(value.sizeChart.rows,[]);assert.deepEqual(value.sizeChart.specifications,[]);
  }
});
test('view projection rejects foreign identity, unsafe numeric IDs, malformed status and missing required scope',()=>{
  for(const p of [product({product_id:'99'}),product({product_id:Number.MAX_SAFE_INTEGER+1}),product({status:'5'}),product({status:-1}),product({title:''}),null])assert.equal(project(p),null);
  for(const change of [{accountId:''},{nativeProductId:'bad'},{fetchedAt:'bad'}])assert.equal(project(product(),change),null);
});
test('images are whitelisted, normalized, deduplicated and bounded for indexed image proxying',()=>{
  const imgs=['https://127.0.0.1/private','https://foreign.example/a','https://user:pw@mmecimage.cn/a','https://mmecimage.cn:444/a','javascript:alert(1)','http://mmecimage.cn/ok.jpg#fragment','https://mmecimage.cn/ok.jpg'];
  const value=project(product({head_imgs:imgs,desc_info:{imgs}}));
  assert.deepEqual(value.mainImages,['https://mmecimage.cn/ok.jpg']);assert.deepEqual(value.detailImages,['https://mmecimage.cn/ok.jpg']);assert.equal(value.mainImageCount,1);assert.equal(value.detailImageCount,1);
  const large=project(product({head_imgs:Array.from({length:20},(_,i)=>`https://mmecimage.cn/main${i}.jpg`),desc_info:{imgs:Array.from({length:70},(_,i)=>`https://mmecimage.cn/detail${i}.jpg`)}}));
  assert.equal(large.mainImages.length,8);assert.equal(large.mainImageCount,8);assert.equal(large.detailImages.length,40);assert.equal(large.detailImageCount,40);assert.ok(large.warnings.length);
});
test('malformed and conflicting attributes are omitted rather than copied as facts',()=>{
  const value=project(product({attrs:[{attr_key:'面料',attr_value:'棉'},{attr_key:'面料',attr_value:'涤纶'},{attr_key:'厚度',attr_value:{bad:true}},{attr_key:'版型',attr_value:'宽松'}]}));
  assert.deepEqual(value.attrs,[{name:'版型',value:'宽松'}]);assert.ok(value.warnings.length);
});
test('large descriptions are plain text, bounded and do not copy arbitrary fields or create HTML',()=>{
  const description='<script>alert(1)</script>'+('x'.repeat(13000));
  const value=project(product({privateField:'must-not-copy',desc_info:{desc:description}}));
  assert.equal(value.description.length,12000);assert.ok(value.description.startsWith('<script>'));
  assert.equal('privateField'in value,false);assert.ok(value.warnings.some(warning=>warning.includes('前12000字')));
});
