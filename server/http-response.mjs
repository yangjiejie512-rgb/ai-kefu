import {gzip} from 'node:zlib';
import {promisify} from 'node:util';

const gzipAsync=promisify(gzip);

// An explicit gzip exclusion takes precedence over wildcard support. Invalid
// or contradictory duplicate quality values are handled conservatively.
export function acceptsGzip(header){
  if(typeof header!=='string')return false;
  let exact=null,wildcard=null;
  for(const entry of header.split(',')){
    const [coding,...parameters]=entry.trim().toLowerCase().split(';').map(value=>value.trim());
    if(coding!=='gzip'&&coding!=='*')continue;
    let quality=1,seen=false;
    for(const parameter of parameters){
      const [name,...parts]=parameter.split('=');
      if(name.trim()!=='q')continue;
      const value=parts.join('=').trim();
      if(seen||!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value)){quality=0;break;}
      seen=true;quality=Number(value);
    }
    if(coding==='gzip')exact=exact===null?quality:Math.min(exact,quality);
    else wildcard=wildcard===null?quality:Math.min(wildcard,quality);
  }
  return (exact??wildcard??0)>0;
}

export const immutableBuildAsset=path=>typeof path==='string'&&/^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(path);

// Compression is request-local and asynchronous. Callers of private responses
// re-check their current session in beforeSend after the compression await.
export function createHttpResponse({gzipImpl=gzipAsync}={}){
  async function send(res,body,{acceptEncoding,contentType,cacheControl='no-store',beforeSend}={}){
    if(res.destroyed||res.writableEnded)return false;
    const plain=Buffer.isBuffer(body)?body:Buffer.from(body);
    let payload=plain,encoded=false;
    if(plain.length>=1024&&acceptsGzip(acceptEncoding)){
      try{
        const compressed=await gzipImpl(plain,{level:1});
        if(Buffer.isBuffer(compressed)&&compressed.length<plain.length){payload=compressed;encoded=true;}
      }catch{/* A compression failure must not prevent an ordinary response. */}
    }
    if(res.destroyed||res.writableEnded)return false;
    beforeSend?.();
    if(res.destroyed||res.writableEnded)return false;
    res.writeHead(200,{'Content-Type':contentType,'Cache-Control':cacheControl,Vary:'Accept-Encoding','Content-Length':payload.length,...(encoded?{'Content-Encoding':'gzip'}:{})});
    res.end(payload);return true;
  }
  return {
    json:(res,data,options={})=>send(res,JSON.stringify(data),{...options,contentType:'application/json; charset=utf-8'}),
    asset:(res,bytes,options={})=>send(res,bytes,options),
  };
}
