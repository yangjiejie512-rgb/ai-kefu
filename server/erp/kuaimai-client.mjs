import {createHash,createHmac,randomBytes} from 'node:crypto';

export const KUAIMAI_GATEWAY='https://gw.superboss.cc/router';
// Official protocol/signature: https://open.kuaimai.com/docs/api/API对接说明/API调用方法详解/
// Error meanings: https://open.kuaimai.com/docs/api/API对接说明/API错误码解释/
const methods=Object.freeze({
  'erp.shop.list.query':{encoding:'multipart',shape:'list'},
  'erp.warehouse.list.query':{encoding:'multipart',shape:'list'},
  'stock.api.status.query':{encoding:'form',shape:'stockStatusVoList'},
  'erp.item.warehouse.list.get':{encoding:'form',shape:'inventory'},
  'erp.trade.list.query':{encoding:'form',shape:'list'},
  'erp.trade.trace.list':{encoding:'multipart',shape:'list'},
  'erp.trade.seller.memo.upload':{encoding:'multipart',write:true},
});
const reserved=new Set(['appKey','appSecret','accessToken','refreshToken','session','sign','timestamp','method','version','sign_method','format','__proto__','prototype','constructor']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const safeCode=value=>typeof value==='string'&&/^(?:\d{1,6}|invalid_session|refresh_frequently)$/u.test(value)?value:Number.isSafeInteger(value)&&value>=0&&value<=999999?String(value):null;
const safeTrace=value=>(typeof value==='string'||Number.isSafeInteger(value))&&/^\d{1,32}$/u.test(String(value))?String(value):null;
const messages={
  'auth-expired':'快麦授权已过期，请管理员重新确认授权。','auth-revoked':'快麦授权未启用或已停用，请管理员核实。','auth-invalid':'快麦授权会话不可用，请管理员核实。',
  permission:'当前快麦授权没有此操作权限。',credentials:'快麦官方API凭据尚未配置或无效。',signature:'快麦API签名验证未通过，请核对应用凭据。',
  'invalid-request':'快麦API请求参数无效。','unsupported-method':'该快麦API方法不在允许范围内。','write-not-authorized':'此快麦写入操作需要明确启用。',
  transient:'快麦服务暂时不可用，请稍后重试。',protocol:'快麦未返回可确认的有效结果。','queue-full':'快麦查询任务较多，请稍后再试。',closed:'快麦API客户端已关闭。',cancelled:'快麦API请求已取消。',business:'快麦未受理当前请求，请核对参数或权限。',
};
export class KuaimaiApiError extends Error{
  constructor(kind,{code=null,traceId=null,retryable=kind==='transient',uncertain=false}={}){
    super(messages[kind]||messages.protocol);this.name='KuaimaiApiError';this.kind=Object.hasOwn(messages,kind)?kind:'protocol';this.code=safeCode(code);this.traceId=safeTrace(traceId);this.retryable=retryable===true;this.uncertain=uncertain===true;
    this.status=kind==='permission'||kind==='write-not-authorized'?403:kind==='invalid-request'||kind==='unsupported-method'?400:kind==='queue-full'?429:kind==='closed'?503:['credentials','signature','auth-expired','auth-revoked','auth-invalid'].includes(kind)?409:502;
  }
}
const error=(kind,details)=>new KuaimaiApiError(kind,details);
const secret=value=>typeof value==='string'&&value.length>0&&value.length<=4096&&!/[\x00-\x1f\x7f]/u.test(value);
function entries(params,{signing=false}={}){
  if(!object(params)||![Object.prototype,null].includes(Object.getPrototypeOf(params)))throw error('invalid-request');
  const rows=Object.entries(params);if(rows.length>80)throw error('invalid-request');
  return rows.filter(([key,value])=>!(signing&&key==='sign')&&value!==null&&value!==undefined&&!(signing&&(Buffer.isBuffer(value)||value instanceof Uint8Array))).map(([key,value])=>{
    if(!/^[A-Za-z][A-Za-z0-9_]{0,79}$/u.test(key)||(!['string','number','boolean','bigint'].includes(typeof value))||typeof value==='number'&&(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value)))throw error('invalid-request');
    const result=String(value);if(Buffer.byteLength(result,'utf8')>65536)throw error('invalid-request');return [key,result];
  });
}
export function signKuaimaiParams(params,appSecret,signMethod=params?.sign_method||'hmac'){
  if(!secret(appSecret)||!['md5','hmac','hmac-sha256'].includes(signMethod))throw error('signature');
  const value=entries(params,{signing:true}).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>key+item).join('');
  return (signMethod==='md5'?createHash('md5').update(appSecret+value+appSecret,'utf8'):createHmac(signMethod==='hmac'?'md5':'sha256',appSecret).update(value,'utf8')).digest('hex').toUpperCase();
}
export function kuaimaiTimestamp(epochMs){
  if(!Number.isFinite(epochMs))throw error('invalid-request');
  try{return new Date(epochMs+8*3600000).toISOString().slice(0,19).replace('T',' ');}catch{throw error('invalid-request');}
}
function credentials(value){
  if(!object(value)||!secret(value.appKey)||!secret(value.appSecret)||value.session!=null&&value.accessToken!=null&&value.session!==value.accessToken)throw error('credentials');
  const session=value.session??value.accessToken;if(!secret(session))throw error('credentials');
  return {appKey:value.appKey,appSecret:value.appSecret,session};
}
function bodyFor(params,encoding){
  const rows=entries(params),size=rows.reduce((total,[key,value])=>total+Buffer.byteLength(key+value,'utf8'),0);
  if(size>262144)throw error('invalid-request');
  if(encoding==='form')return {body:new URLSearchParams(rows).toString(),headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'}};
  const boundary='----KuaimaiAPI'+randomBytes(18).toString('hex');
  const value=rows.map(([key,item])=>'--'+boundary+'\r\nContent-Disposition: form-data; name="'+key+'"\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n'+item+'\r\n').join('')+'--'+boundary+'--\r\n';
  return {body:Buffer.from(value,'utf8'),headers:{'Content-Type':'multipart/form-data; boundary='+boundary}};
}
function vendorError(payload){
  const code=safeCode(payload?.code??payload?.subCode),traceId=safeTrace(payload?.traceId??payload?.trace_id),message=typeof payload?.msg==='string'?payload.msg.slice(0,2000):'';
  let kind='business';
  if(code==='invalid_session')kind=/过期|過期|失效|expired/iu.test(message)?'auth-expired':/未启用|未啟用|停用|禁用|吊销|撤销|revoked|disabled/iu.test(message)?'auth-revoked':'auth-invalid';
  else if(code==='23'||code==='22')kind='credentials';
  else if(code==='25'||code==='24'||code==='401'&&/签名|簽名|signature/iu.test(message))kind='signature';
  else if(/权限不足|權限不足|无权限|無權限|没有权限|未授权|未授權|permission denied|not authorized|access denied/iu.test(message))kind='permission';
  else if(code==='1'||code==='refresh_frequently')kind='transient';
  else if(['20','26','28','29','50'].includes(code))kind='invalid-request';
  return error(kind,{code,traceId});
}
const validShape=(payload,shape)=>shape==='inventory'?Array.isArray(payload.skus)||Array.isArray(payload.stockStatusVoList):Array.isArray(payload[shape]);
function parsePayload(raw,definition){
  let payload;
  try{payload=JSON.parse(raw,function(key,value,context){
    if(typeof value==='number'){
      if(!Number.isFinite(value))throw error('protocol');
      if(Number.isInteger(value)&&!Number.isSafeInteger(value)){if(/^-?\d+$/u.test(context?.source||''))return context.source;throw error('protocol');}
    }
    return value;
  });}catch{throw error('protocol');}
  if(!object(payload))throw error('protocol');
  const code=payload.code;
  if(payload.success===false||code!=null&&code!==''&&code!==0&&code!=='0')throw vendorError(payload);
  if(payload.success!==undefined&&typeof payload.success!=='boolean')throw error('protocol');
  if(definition.write?payload.success!==true:!validShape(payload,definition.shape))throw error('protocol');
  return payload;
}
function abortable(work,signal){
  if(signal.aborted)return Promise.reject(error('cancelled'));
  return new Promise((resolve,reject)=>{const abort=()=>reject(error('cancelled'));signal.addEventListener('abort',abort,{once:true});Promise.resolve(work).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}
const sensitiveFields=/^(?:app_?key|app_?secret|access_?token|refresh_?token|session|authorization|cookie|set-cookie)$/iu;
const secretValues=auth=>[auth.appKey,auth.appSecret,auth.session];
const containsSecret=(value,auth)=>value!=null&&secretValues(auth).some(token=>String(value).includes(token));
function containsAuthPayload(payload,auth){
  const pending=[payload];let visited=0;
  while(pending.length){
    if(++visited>100000)return true;
    const value=pending.pop();
    if(typeof value==='string'||typeof value==='number'){if(containsSecret(value,auth))return true;}
    else if(Array.isArray(value)){for(const item of value)pending.push(item);}
    else if(object(value)){for(const [key,item]of Object.entries(value)){if(sensitiveFields.test(key)||containsSecret(key,auth))return true;pending.push(item);}}
  }
  return false;
}
function discardBody(body){try{Promise.resolve(body?.cancel?.()).catch(()=>{});}catch{}}

/** Official API transport only; no cookies, credentials persistence or refresh. */
export function createKuaimaiClient({getCredentials,fetchImpl=fetch,clock=()=>Date.now(),timeoutMs=15000,maxConcurrent=3,maxQueue=32,maxResponseBytes=2*1024*1024,retryDelayMs=200,signMethod='hmac-sha256'}={}){
  if(typeof getCredentials!=='function'||typeof fetchImpl!=='function'||typeof clock!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000||!Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>8||!Number.isInteger(maxQueue)||maxQueue<0||maxQueue>128||!Number.isInteger(maxResponseBytes)||maxResponseBytes<1||maxResponseBytes>16*1024*1024||!Number.isInteger(retryDelayMs)||retryDelayMs<0||retryDelayMs>1000||!['md5','hmac','hmac-sha256'].includes(signMethod))throw new TypeError('Invalid Kuaimai client configuration');
  const waiting=[],controllers=new Set(),running=new Set();let closed=false,active=0;
  async function attempt(request,definition,auth){
    const controller=new AbortController();controllers.add(controller);let timedOut=false,reader;
    const abort=()=>controller.abort(),timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
    request.signal?.addEventListener('abort',abort,{once:true});
    try{
      if(closed||request.signal?.aborted)throw error(closed?'closed':'cancelled');
      const params={...request.params,method:request.method,appKey:auth.appKey,session:auth.session,timestamp:kuaimaiTimestamp(clock()),format:'json',version:'1.0',sign_method:signMethod};
      params.sign=signKuaimaiParams(params,auth.appSecret,signMethod);
      const encoded=bodyFor(params,definition.encoding);
      const response=await abortable(fetchImpl(KUAIMAI_GATEWAY,{method:'POST',...encoded,credentials:'omit',redirect:'error',signal:controller.signal}),controller.signal);
      if(!response?.ok){discardBody(response?.body);const status=response?.status;throw error(status===401?'auth-invalid':status===403?'permission':status===408||status===429||status>=500&&status<=599?'transient':'protocol');}
      const declared=response.headers?.get?.('content-length');if(declared&&Number(declared)>maxResponseBytes){discardBody(response.body);throw error('protocol');}
      if(!response.body?.getReader){discardBody(response.body);throw error('protocol');}
      reader=response.body.getReader();let bytes=0;const chunks=[];
      while(true){const value=await abortable(reader.read(),controller.signal);if(value.done)break;bytes+=value.value.byteLength;if(bytes>maxResponseBytes)throw error('protocol');chunks.push(Buffer.from(value.value));}
      const payload=parsePayload(Buffer.concat(chunks).toString('utf8'),definition);
      if(containsAuthPayload(payload,auth))throw error('protocol');
      return {data:payload,accountId:request.accountId,method:request.method,traceId:safeTrace(payload.traceId??payload.trace_id),attempts:request.attempts};
    }catch(cause){
      let result=cause instanceof KuaimaiApiError?cause:error('transient');
      if(controller.signal.aborted)result=error(closed?'closed':request.signal?.aborted?'cancelled':timedOut?'transient':'cancelled');
      result=error(result.kind,{code:containsSecret(result.code,auth)?null:result.code,traceId:containsSecret(result.traceId,auth)?null:result.traceId,retryable:result.retryable,uncertain:result.uncertain});
      if(definition.write&&['transient','protocol','closed','cancelled'].includes(result.kind))result=error(result.kind,{code:result.code,traceId:result.traceId,retryable:false,uncertain:true});
      throw result;
    }finally{clearTimeout(timer);request.signal?.removeEventListener('abort',abort);controllers.delete(controller);if(reader){discardBody(reader);try{reader.releaseLock();}catch{}}}
  }
  async function execute(request,definition){
    const controller=new AbortController(),abort=()=>controller.abort();controllers.add(controller);
    const timer=setTimeout(abort,timeoutMs);request.signal?.addEventListener('abort',abort,{once:true});
    let auth;
    try{
      if(closed||request.signal?.aborted)throw error(closed?'closed':'cancelled');
      auth=credentials(await abortable(Promise.resolve().then(()=>getCredentials(request.accountId)),controller.signal));
    }catch{throw error(closed?'closed':request.signal?.aborted?'cancelled':'credentials');}
    finally{clearTimeout(timer);request.signal?.removeEventListener('abort',abort);controllers.delete(controller);}
    for(let index=0;index<2;index++){
      try{request.attempts=index+1;return await attempt(request,definition,auth);}catch(cause){
        if(definition.write||index||cause.kind!=='transient'||closed||request.signal?.aborted)throw cause;
        if(retryDelayMs)await new Promise(resolve=>setTimeout(resolve,retryDelayMs));
      }
    }
  }
  function pump(){
    while(!closed&&active<maxConcurrent&&waiting.length){
      const job=waiting.shift();job.signal?.removeEventListener('abort',job.abort);active++;
      const task=Promise.resolve().then(job.work).then(job.resolve,job.reject).finally(()=>{active--;running.delete(task);pump();});running.add(task);
    }
  }
  return {async call({accountId,method,params={},allowWrite=false,signal}={}){
    if(closed)throw error('closed');
    if(typeof accountId!=='string'||!accountId.trim()||accountId.length>100||typeof method!=='string'||!Object.hasOwn(methods,method))throw error(typeof method==='string'&&!Object.hasOwn(methods,method)?'unsupported-method':'invalid-request');
    if(signal&&(!(signal instanceof AbortSignal)))throw error('invalid-request');if(signal?.aborted)throw error('cancelled');
    const definition=methods[method];if(definition.write&&allowWrite!==true)throw error('write-not-authorized');
    const values=entries(params);if(Object.keys(params).some(key=>reserved.has(key)))throw error('invalid-request');
    const snapshot=Object.fromEntries(values),request={accountId,method,params:snapshot,signal,attempts:0};
    if(active>=maxConcurrent&&waiting.length>=maxQueue)throw error('queue-full');
    return new Promise((resolve,reject)=>{const job={resolve,reject,signal,work:()=>execute(request,definition)};job.abort=()=>{const index=waiting.indexOf(job);if(index>=0){waiting.splice(index,1);reject(error('cancelled'));}};signal?.addEventListener('abort',job.abort,{once:true});waiting.push(job);pump();});
  },async close(){closed=true;for(const job of waiting.splice(0)){job.signal?.removeEventListener('abort',job.abort);job.reject(error('closed'));}for(const controller of controllers)controller.abort();await Promise.allSettled([...running]);}};
}
