import {safeProductThumb}from'./catalog.mjs';
import {formatOfficialProductEvidence}from'./product-evidence.mjs';

const text=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
const safeImages=(values,max)=>Array.isArray(values)?[...new Set(values.map(safeProductThumb).filter(Boolean))].slice(0,max):[];
const viewWarning=value=>value
  .replace(/product\.size_chart(?:\.[\w]+|\[\d+\])*/g,'商品尺码表')
  .replace(/product\.skus(?:\.[\w]+|\[\d+\])*/g,'商品规格')
  .replace(/product\.attrs(?:\.[\w]+|\[\d+\])*/g,'商品参数')
  .replace(/未作为依据/g,'未显示');

// Called only after the connector authenticated product/get for this exact
// shop. This projection supports looking at historical cards; it does not
// approve knowledge, grant sale permission or infer missing product facts.
export function projectProductDetails({accountId,nativeProductId,product,fetchedAt=new Date().toISOString()}={}){
  const evidence=formatOfficialProductEvidence({accountId,verifiedAccountId:accountId,nativeProductId,product,fetchedAt,viewOnly:true});
  if(!evidence)return null;
  const mainImages=safeImages(product.head_imgs,8),detailImages=safeImages(product.desc_info?.imgs,40);
  const warnings=evidence.warnings.filter(value=>!value.startsWith('product.desc_info.desc超过文字预算')).map(viewWarning);
  if(Array.isArray(product.head_imgs)&&product.head_imgs.length>8)warnings.push('商品主图最多显示8张，超出部分未显示。');
  if(Array.isArray(product.desc_info?.imgs)&&product.desc_info.imgs.length>40)warnings.push('商品详情图最多显示40张，超出部分未显示。');
  if(typeof product.desc_info?.desc==='string'&&product.desc_info.desc.length>12000)warnings.push('商品说明较长，目前显示前12000字。');
  const {enabled,available,specifications,rows}=evidence.sizeChart;
  return {
    id:evidence.nativeProductId,title:text(product.title,300),sku:text(product.spu_code,100),
    status:product.status,statusText:product.status===5?'在售':'当前非在售',
    checkedAt:evidence.fetchedAt,accountId,
    mainImages,detailImages,mainImageCount:mainImages.length,detailImageCount:detailImages.length,
    description:text(product.desc_info?.desc,12000),
    attrs:evidence.attrs.map(({name,value})=>({name,value})),
    sizeChart:{enabled,available,specifications,rows},
    skuAttributes:evidence.skuAttributes.map(({name,value})=>({name,value})),
    warnings:[...new Set(warnings)].slice(0,40),
  };
}
