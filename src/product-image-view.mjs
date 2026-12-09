const mimes=new Set(['image/png','image/jpeg','image/gif','image/webp']);
const MAX_IMAGE_BYTES=8*1024*1024;

// Owned by one mounted product dialog, not by a global API-client identity.
// Authentication is still required when opening/rechecking the product. The
// image revision is derived from that verified product's gallery sources.
export function createProductImageReader({api,maxEntries=12,maxCachedBytes=24*1024*1024}={}){
  if(!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>24||!Number.isSafeInteger(maxCachedBytes)||maxCachedBytes<1||maxCachedBytes>48*1024*1024)throw new Error('Invalid product image cache limits');
  const entries=new Map();let cachedBytes=0;
  function remove(key){const value=entries.get(key);if(value){cachedBytes-=value.bytes;entries.delete(key);}}
  function trim(){while(entries.size>maxEntries||cachedBytes>maxCachedBytes)remove(entries.keys().next().value);}
  function clear(){entries.clear();cachedBytes=0;}
  function read({accountId,productId,kind,index,revision='',attempt=0}){
    if(typeof api!=='function'||typeof accountId!=='string'||!accountId||!/^\d{1,32}$/.test(productId||'')||!['main','detail'].includes(kind)||!Number.isInteger(index)||index<0||index>99)return Promise.reject(new Error('商品图片范围无效，请重新打开详情。'));
    const key=JSON.stringify([accountId,productId,kind,index,revision,attempt]),previous=entries.get(key);
    if(previous)return previous.promise;
    const entry={bytes:0,promise:null};
    entry.promise=Promise.resolve().then(()=>api('/wechat/'+encodeURIComponent(accountId)+'/product-image/'+encodeURIComponent(productId)+'/'+kind+'/'+index+'?format=blob','GET',undefined,{responseFormat:'blob',timeoutMs:45000})).then(value=>{
      if(!(value instanceof Blob)||!mimes.has(value.type.toLowerCase().split(';')[0].trim())||value.size<=0||value.size>MAX_IMAGE_BYTES)throw new Error('商品图片格式或大小无效，请重试。');
      if(entries.get(key)===entry){entry.bytes=value.size;cachedBytes+=value.size;trim();}
      return value;
    }).catch(error=>{if(entries.get(key)===entry)remove(key);throw error;});
    entries.set(key,entry);trim();return entry.promise;
  }
  return {read,clear};
}
