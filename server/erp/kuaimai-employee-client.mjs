export const KUAIMAI_EMPLOYEE_GATEWAY='https://open-cli.kuaimai.com/api/forward';
const messages={KUAIMAI_AUTH_EXPIRED:'快麦员工授权无效或已过期，请重新生成 Token。',KUAIMAI_WRONG_ENVIRONMENT:'Token 所属环境与所选快麦 ERP 环境不一致，请核对地址。',KUAIMAI_PERMISSION:'当前快麦员工授权没有身份查询权限。',KUAIMAI_UNAVAILABLE:'快麦身份查询暂时不可用，请稍后重试。',KUAIMAI_PROTOCOL:'快麦未返回可确认的完整员工身份。'};
export class KuaimaiEmployeeError extends Error{
  constructor(code='KUAIMAI_PROTOCOL',status=502){super(messages[code]||messages.KUAIMAI_PROTOCOL);this.name='KuaimaiEmployeeError';this.code=Object.hasOwn(messages,code)?code:'KUAIMAI_PROTOCOL';this.status=status;}
}
const fail=(code='KUAIMAI_PROTOCOL',status=502)=>new KuaimaiEmployeeError(code,status);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const validKuaimaiEmployeeToken=value=>typeof value==='string'&&value.length>0&&value.length<=16384&&/^[\x21-\x7e]+$/u.test(value);

export function normalizeKuaimaiErpUrl(value){
  try{
    if(typeof value!=='string'||!value.trim()||value.length>2048||/[\x00-\x1f\x7f]/u.test(value))throw Error();
    const raw=value.trim(),url=new URL(raw),authority=/^https:\/\/([^/?#]+)/iu.exec(raw)?.[1];
    // The employee gateway has verified erpa, erpb and the exact viperp host.
    if(url.protocol!=='https:'||url.username||url.password||url.port||!authority||authority.includes(':')||!/^(?:erp(?:\d*|[ab])|viperp)\.superboss\.cc$/u.test(url.hostname))throw Error();
    return url.origin+'/';
  }catch{throw fail('KUAIMAI_PROTOCOL',400);}
}
const identifier=value=>typeof value==='string'&&/^[1-9]\d{0,31}$/u.test(value)?value:Number.isSafeInteger(value)&&value>0?String(value):null;
const name=value=>typeof value==='string'&&value.trim()&&value.length<=200&&!/[\x00-\x1f\x7f]/u.test(value)?value.trim():null;
export function normalizeKuaimaiEmployeeIdentity(value,accessToken=''){
  if(!object(value))throw fail();
  const identity={companyId:identifier(value.companyId),companyName:name(value.companyName),staffId:identifier(value.staffId),name:name(value.name)};
  if(Object.values(identity).some(value=>!value||accessToken&&value.includes(accessToken)))throw fail();
  return identity;
}
function suggestedErpOrigin(message,token){
  if(typeof message!=='string')return undefined;
  const origins=new Set();
  // Read complete URL tokens so an origin embedded in another URL is ignored.
  for(const [candidate] of message.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'，。；、：！？（）【】《》]+/giu)){
    if(!/^https:\/\/[a-z0-9.]+\/?$/iu.test(candidate))continue;
    try{
      const origin=normalizeKuaimaiErpUrl(candidate);
      if(!origin.includes(token))origins.add(origin);
    }catch{/* A hint outside the approved origins is unusable. */}
  }
  return origins.size===1?origins.values().next().value:undefined;
}
function parseIdentity(raw,token){
  let body;
  try{body=JSON.parse(raw,(key,value,context)=>{
    if(typeof value==='number'&&!Number.isFinite(value))throw Error();
    if(typeof value==='number'&&Number.isInteger(value)&&!Number.isSafeInteger(value)){if(/^-?\d+$/u.test(context?.source||''))return context.source;throw Error();}
    return value;
  });}catch{throw fail();}
  if(!object(body))throw fail();
  if(body.result===901||body.result==='901')throw fail('KUAIMAI_AUTH_EXPIRED',401);
  if(body.result===903||body.result==='903'){
    const error=fail('KUAIMAI_WRONG_ENVIRONMENT',409);
    const suggestedErpUrl=suggestedErpOrigin(body.message,token);
    if(suggestedErpUrl)error.suggestedErpUrl=suggestedErpUrl;
    throw error;
  }
  if(body.result!==1&&body.result!=='1')throw fail();
  return normalizeKuaimaiEmployeeIdentity(body.data,token);
}
function abortable(value,signal){
  if(signal.aborted)return Promise.reject(fail('KUAIMAI_UNAVAILABLE',503));
  return new Promise((resolve,reject)=>{const abort=()=>reject(fail('KUAIMAI_UNAVAILABLE',503));signal.addEventListener('abort',abort,{once:true});Promise.resolve(value).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}
function discard(body){try{Promise.resolve(body?.cancel?.()).catch(()=>{});}catch{}}

// Official source: internal/client/client.go:138-176 and
// internal/systemidentity/user_info.go in https://gitee.com/kuaimai-cli/kuaimai-cli
// This client authenticates an employee only; it has no business/write method.
export function createKuaimaiEmployeeClient({fetchImpl=fetch,timeoutMs=15000,maxResponseBytes=262144}={}){
  if(typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000||!Number.isInteger(maxResponseBytes)||maxResponseBytes<1||maxResponseBytes>1048576)throw new TypeError('Invalid Kuaimai employee client configuration');
  return {async readIdentity({accessToken,erpUrl,signal}={}){
    const targetHost=normalizeKuaimaiErpUrl(erpUrl);
    if(!validKuaimaiEmployeeToken(accessToken)||signal&&!(signal instanceof AbortSignal))throw fail('KUAIMAI_PROTOCOL',400);
    const controller=new AbortController(),abort=()=>controller.abort();let reader;
    const timer=setTimeout(abort,timeoutMs);signal?.addEventListener('abort',abort,{once:true});
    try{
      if(signal?.aborted)throw fail('KUAIMAI_UNAVAILABLE',503);
      const response=await abortable(fetchImpl(KUAIMAI_EMPLOYEE_GATEWAY,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json',accessToken},body:JSON.stringify({targetHost,method:'GET',path:'/user/info',queryParams:{api_name:'user_info'}}),credentials:'omit',redirect:'error',signal:controller.signal}),controller.signal);
      if(!response?.ok){discard(response?.body);throw response?.status===401?fail('KUAIMAI_AUTH_EXPIRED',401):response?.status===403?fail('KUAIMAI_PERMISSION',403):response?.status===429||response?.status>=500?fail('KUAIMAI_UNAVAILABLE',503):fail();}
      const length=response.headers?.get?.('content-length');
      if(length&&Number(length)>maxResponseBytes||!response.body?.getReader){discard(response.body);throw fail();}
      reader=response.body.getReader();const chunks=[];let size=0;
      while(true){const chunk=await abortable(reader.read(),controller.signal);if(chunk.done)break;size+=chunk.value.byteLength;if(size>maxResponseBytes)throw fail();chunks.push(Buffer.from(chunk.value));}
      return parseIdentity(Buffer.concat(chunks).toString('utf8'),accessToken);
    }catch(error){if(error instanceof KuaimaiEmployeeError)throw error;throw fail('KUAIMAI_UNAVAILABLE',503);}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(reader){discard(reader);try{reader.releaseLock();}catch{}}}
  }};
}
