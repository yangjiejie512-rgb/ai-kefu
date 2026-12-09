import sharp from 'sharp';
import {safeProductThumb} from './wechat/catalog.mjs';

const MAX_BYTES=8*1024*1024,MAX_AGE=5*60*1000;
const sizing=/尺码|尺寸|选码|码数|穿.{0,10}(?:多大|什么码|哪.*码|几个加)|买.{0,6}(?:多大|什么码)|身高|体重|胸围|腰围|臀围|肩宽|衣长|裤长|袖长|领围|领口|下摆|斤|公斤|\b(?:size|sizing|fit|waist|bust|chest|hip|height|weight|length|shoulder|sleeve)\b/i;
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value);
const secureUrl=value=>typeof value==='string'&&value.startsWith('https://')?safeProductThumb(value):'';
const unavailable=result=>({...result,imageUnavailable:'官方尺码表图片暂不可用，已保留文字回答。'});
const sameIdentity=(item,aid,pid)=>item?.accountId===aid&&item.nativeProductId===pid;
const official=(item,aid,pid)=>item?.source==='wechat-official-online-product'&&sameIdentity(item,aid,pid)&&item.status===5&&item.dataType===1;
const imageUrls=item=>new Set([...(Array.isArray(item?.detailImages)?item.detailImages:[]),...(Array.isArray(item?.chartImageCandidates)?item.chartImageCandidates:[])].map(secureUrl).filter(Boolean));

async function downloadImage(url,fetchImpl){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetchImpl(url,{redirect:'error',signal:controller.signal});
    if(!response.ok||response.redirected||response.url&&secureUrl(response.url)!==url||!response.body)throw Error('unavailable image');
    const declared=response.headers.get('content-length');
    if(declared&&(!/^\d+$/.test(declared)||Number(declared)>MAX_BYTES))throw Error('oversized image');
    const contentType=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    if(contentType&&!['image/png','image/jpeg','image/gif','image/webp','application/octet-stream'].includes(contentType))throw Error('invalid image type');
    const chunks=[];let length=0;
    for await(const chunk of response.body){
      length+=chunk.byteLength;if(length>MAX_BYTES){controller.abort();throw Error('oversized image');}chunks.push(Buffer.from(chunk));
    }
    const bytes=Buffer.concat(chunks);if(!bytes.length)throw Error('empty image');
    const decoder=sharp(bytes,{limitInputPixels:24000000,animated:false,failOn:'warning'}),metadata=await decoder.metadata();
    const mimeType=({png:'image/png',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'})[metadata.format];
    if(!mimeType||!metadata.width||!metadata.height||contentType.startsWith('image/')&&contentType!==mimeType)throw Error('invalid image');
    // Decode pixels as well as the header; an HTML payload or fabricated PNG
    // signature must never become a sendable chat asset.
    await decoder.resize(1,1,{fit:'inside'}).png().toBuffer();
    return {bytes,mimeType};
  }finally{clearTimeout(timer);}
}

/** Send-only assets derived from fresh, authenticated official chart evidence. */
export function createOfficialChartImages({db,chatMedia,fetchImpl=fetch,readProduct,clock=()=>Date.now()}){
  db.exec(`CREATE TABLE IF NOT EXISTS official_chart_images(
    asset_id TEXT PRIMARY KEY REFERENCES chat_images(id),account_id TEXT NOT NULL,
    native_product_id TEXT NOT NULL,source_url TEXT NOT NULL,source_id TEXT NOT NULL,created_at TEXT NOT NULL,
    UNIQUE(account_id,native_product_id,source_url,source_id)
  )`);
  const find=db.prepare('SELECT * FROM official_chart_images WHERE asset_id=?');
  const jobs=new Map();
  const fresh=item=>{const fetched=Date.parse(item?.fetchedAt);return Number.isFinite(fetched)&&fetched<=clock()&&clock()-fetched<=MAX_AGE;};
  const canDeliverImage=(id,aid)=>{
    const row=find.get(id);if(!row)return true;
    return row.account_id===aid&&!!db.prepare('SELECT 1 FROM wechat_products WHERE account_id=? AND product_id=? AND status=5').get(aid,row.native_product_id);
  };
  async function assetFor({url,source,accountId}){
    const key=JSON.stringify([accountId,source.nativeProductId,url,source.id]);
    const cached=db.prepare('SELECT asset_id FROM official_chart_images WHERE account_id=? AND native_product_id=? AND source_url=? AND source_id=?').get(accountId,source.nativeProductId,url,source.id);
    if(cached){try{return chatMedia.select([cached.asset_id])[0];}catch{db.prepare('DELETE FROM official_chart_images WHERE asset_id=?').run(cached.asset_id);}}
    if(!jobs.has(key))jobs.set(key,(async()=>{
      const image=await downloadImage(url,fetchImpl);
      const asset=chatMedia.saveBytes({name:'官方商品尺码表',kind:'image',mimeType:image.mimeType},image.bytes);
      db.prepare('INSERT INTO official_chart_images VALUES (?,?,?,?,?,?)').run(asset.id,accountId,source.nativeProductId,url,source.id,new Date(clock()).toISOString());
      return asset;
    })().finally(()=>jobs.delete(key)));
    return jobs.get(key);
  }
  return {
    async attach({result,question='',accountId,evidence=[]}={}){
      if(!result||!['answer','clarify'].includes(result.action)||!sizing.test(question)||!Array.isArray(result.sources)||!Array.isArray(evidence)||typeof accountId!=='string'||!accountId)return result;
      const citations=result.sources.filter(source=>source?.source==='official-size-chart-image'&&source.accountId===accountId&&nativeId(source.nativeProductId));
      if(!citations.length)return result;
      const images=Array.isArray(result.images)?result.images:[];
      if(images.length+(result.attachments?.length||0)+(result.productCard?1:0)>=4)return unavailable(result);
      const candidates=[];
      for(const citation of citations){
        const source=evidence.find(item=>item?.id===citation.id&&item.source==='official-size-chart-image'&&sameIdentity(item,accountId,citation.nativeProductId));
        if(!source||!source.sizeChart?.available||source.status!==5||source.dataType!==1)continue;
        const authenticated=evidence.filter(item=>official(item,accountId,source.nativeProductId)&&fresh(item));
        // An inconsistent duplicate official source cannot expand the gallery.
        const gallery=authenticated.length?imageUrls(authenticated[0]):new Set();
        for(const item of authenticated.slice(1))for(const url of gallery)if(!imageUrls(item).has(url))gallery.delete(url);
        const url=(Array.isArray(source.sizeChart.imageUrls)?source.sizeChart.imageUrls:[]).map(secureUrl).find(value=>value&&gallery.has(value));
        if(url)candidates.push({source,url,accountId});
      }
      if(!candidates.length||new Set(citations.map(item=>item.nativeProductId)).size!==1)return unavailable(result);
      try{
        const asset=await assetFor(candidates[0]);
        if(!evidence.some(item=>official(item,accountId,candidates[0].source.nativeProductId)&&fresh(item)))return unavailable(result);
        return {...result,images:images.some(image=>image.id===asset.id)?images:[...images,asset]};
      }catch{return unavailable(result);}
    },
    async validateForDelivery(ids,accountId){
      if(!Array.isArray(ids))return false;
      const rows=[];
      for(const id of new Set(ids)){if(typeof id!=='string')return false;const row=find.get(id);if(row)rows.push(row);}
      if(!rows.length)return true;
      if(rows.some(row=>row.account_id!==accountId||!nativeId(row.native_product_id)||!secureUrl(row.source_url))||typeof readProduct!=='function')return false;
      const products=new Map();
      try{
        for(const row of rows){
          if(!products.has(row.native_product_id))products.set(row.native_product_id,await readProduct(accountId,row.native_product_id));
          const product=products.get(row.native_product_id);
          if(product?.accountId!==accountId||product.id!==row.native_product_id||product.status!==5||product.type&&product.type!=='product'||typeof product.isCurrent==='function'&&!product.isCurrent())return false;
          const supplied=Array.isArray(product.officialProductEvidence)?product.officialProductEvidence:[product.officialProductEvidence];
          const current=supplied.filter(item=>official(item,accountId,row.native_product_id)&&fresh(item));
          if(!current.length||current.some(item=>!imageUrls(item).has(row.source_url)))return false;
        }
        // The awaited reads may have delivered a later unlisting event.
        return rows.every(row=>canDeliverImage(row.asset_id,accountId))&&[...products.values()].every(product=>typeof product.isCurrent!=='function'||product.isCurrent());
      }catch{return false;}
    },
    canDeliverImage,
  };
}
