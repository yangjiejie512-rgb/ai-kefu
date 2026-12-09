const numericId=value=>typeof value==='string'&&/^[0-9]{1,32}$/.test(value);
const normalize=value=>String(value||'').normalize('NFKC').trim().toLowerCase();

export function filterCatalogProducts(items,query){
  const needle=normalize(query);
  const nameAlias=({'裙子':'裙','裤子':'裤'})[needle];
  return needle?items.filter(product=>normalize([product.title,product.sku,product.id].join(' ')).includes(needle)||nameAlias&&normalize(product.title).includes(nameAlias)):items;
}

// A product name is a search, never an opaque native product identifier. Keep
// numeric identifiers as strings; platform IDs can exceed Number precision.
export function productPickerEntry(input,items=[]){
  if(typeof input!=='string'||input.length>2048)throw new Error('请填写商品名称、款号、完整商品ID或微信小店商品链接。');
  const value=input.normalize('NFKC').trim();
  if(!value)throw new Error('请先输入商品名称、款号、商品ID或链接。');
  if(numericId(value)){
    const exactId=items.some(product=>product.id===value);
    const exactSku=items.some(product=>normalize(product.sku)===normalize(value));
    return !exactId&&(exactSku||/^\d{5}$/.test(value))?{kind:'search',query:value}:{kind:'product',productId:value};
  }
  if(/^(?:https?:\/\/|www\.)/i.test(value)){
    let url;try{url=new URL(value);}catch{throw new Error('请使用完整的微信小店商品链接，或在上方按商品名称搜索。');}
    if(url.protocol!=='https:'||!['channels.weixin.qq.com','store.weixin.qq.com','shop.weixin.qq.com'].includes(url.hostname)||url.port||url.username||url.password)throw new Error('请使用本店微信小店商品链接，其他网址不能作为商品卡片发送。');
    const ids=[...url.searchParams.getAll('product_id'),...url.searchParams.getAll('productId'),...(url.pathname.includes('product')?url.searchParams.getAll('id'):[])];
    if(!ids.length||ids.some(id=>!numericId(id))||new Set(ids).size!==1)throw new Error('这个链接没有可核验的商品ID，请在上方搜索商品名称后点击商品图片选择。');
    return {kind:'product',productId:ids[0]};
  }
  if(/^[a-z][a-z0-9+.-]*:/i.test(value)||/^[0-9]{33,}$/.test(value))throw new Error('商品ID或链接格式不正确，请在上方按商品名称或款号搜索。');
  return {kind:'search',query:value};
}

export async function verifyPickerProduct(api,accountId,productId){
  if(typeof accountId!=='string'||!accountId||!numericId(productId))throw new Error('请先选择店铺，再从本店商品中选择。');
  const card=await api('/wechat/'+encodeURIComponent(accountId)+'/product-check','POST',{productId});
  if(!card||card.id!==productId||card.status!==5||typeof card.title!=='string'||!card.title.trim())throw new Error('这个商品暂时无法核验为本店在售商品，请更新商品列表或在微信小店后台确认。');
  return card;
}
