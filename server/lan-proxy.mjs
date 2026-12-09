import {createServer as httpsServer} from 'node:https';
import {request as httpRequest} from 'node:http';
import {isIP} from 'node:net';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Transform} from 'node:stream';
import {protectWithWindows} from './key-store.mjs';

const HOP_HEADERS=new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization','proxy-connection','te','trailer','transfer-encoding','upgrade']);
const METHODS=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
const READ_METHODS=new Set(['GET','HEAD']);
const MAX_BODY=280*1024*1024;
const ipv4=value=>{if(typeof value!=='string')return null;const text=value.startsWith('::ffff:')?value.slice(7):value;if(isIP(text)!==4)return null;return {text,bits:text.split('.').reduce((n,p)=>(n*256+Number(p))>>>0,0)};};
const privatePrefix=value=>{const p=value.split('.').map(Number);return p[0]===10?8:p[0]===172&&p[1]>=16&&p[1]<=31?12:p[0]===192&&p[1]===168?16:0;};
const portNumber=value=>{const port=typeof value==='string'&&/^[1-9]\d{3,4}$/.test(value)?Number(value):value;if(!Number.isInteger(port)||port<1024||port>65535||[4317,4318].includes(port))throw new Error('LAN端口须为1024至65535且不能使用业务或回调端口。');return port;};
function policy({host,port=4319,prefixLength=24}={}){
  const address=ipv4(host);if(!address||address.text!==host||!privatePrefix(host))throw new Error('LAN_HOST须为明确的RFC1918局域网IPv4地址。');
  const prefix=typeof prefixLength==='string'&&/^\d{1,2}$/.test(prefixLength)?Number(prefixLength):prefixLength;
  if(!Number.isInteger(prefix)||prefix<privatePrefix(host)||prefix>30)throw new Error('局域网前缀须与实际网卡一致并位于该私有地址范围。');
  const mask=(0xffffffff<<(32-prefix))>>>0,network=(address.bits&mask)>>>0,broadcast=(network|(~mask>>>0))>>>0;
  if(address.bits===network||address.bits===broadcast)throw new Error('LAN_HOST不能是子网或广播地址。');
  const listenPort=portNumber(port),authority=host+':'+listenPort;
  const allowed=remote=>{const peer=ipv4(remote);return !!peer&&!!privatePrefix(peer.text)&&((peer.bits&mask)>>>0)===network&&peer.bits!==network&&peer.bits!==broadcast;};
  const subnet=[24,16,8,0].map(shift=>(network>>>shift)&255).join('.')+'/'+prefix;
  return {host,port:listenPort,prefixLength:prefix,authority,origin:'https://'+authority,subnet,allowed};
}
function stripHop(headers,{request=false}={}){
  const dynamic=new Set(String(headers?.connection||'').toLowerCase().split(',').map(s=>s.trim()));
  const clean={};for(const [key,value] of Object.entries(headers||{})){const name=key.toLowerCase();if(HOP_HEADERS.has(name)||dynamic.has(name)||request&&(name==='forwarded'||name==='x-real-ip'||name.startsWith('x-forwarded-')))continue;clean[name]=value;}return clean;
}
function headerCount(req,name){if(Array.isArray(req.rawHeaders)){let count=0;for(let i=0;i<req.rawHeaders.length;i+=2)if(String(req.rawHeaders[i]).toLowerCase()===name)count++;return count;}const value=req.headers?.[name];return value===undefined?0:Array.isArray(value)?value.length:1;}
function refusal(req,config){
  if(req.socket?.encrypted!==true||!config.socketAllowed(req.socket))return [403,'只允许本办公室局域网访问。'];
  if(headerCount(req,'host')!==1||req.headers.host!==config.authority)return [403,'访问地址与局域网入口不一致。'];
  if(headerCount(req,'origin')>1||req.headers.origin!==undefined&&req.headers.origin!==config.origin||!READ_METHODS.has(req.method)&&req.headers.origin!==config.origin)return [403,'拒绝跨站或缺少来源的请求。'];
  if(!METHODS.has(req.method))return [405,'不支持此请求方法。'];
  if(req.headers.upgrade||String(req.headers.connection||'').toLowerCase().split(',').some(v=>v.trim()==='upgrade'))return [400,'不支持连接升级。'];
  if(typeof req.url!=='string'||!req.url.startsWith('/')||req.url.startsWith('//')||/[\u0000-\u0020\u007f\\#]/.test(req.url)||req.url.length>16000)return [400,'请求地址无效。'];
  if(headerCount(req,'content-length')>1||req.headers['content-length']!==undefined&&!/^\d+$/.test(String(req.headers['content-length'])))return [400,'请求长度无效。'];
  if(Number(req.headers['content-length']||0)>config.maxRequestBytes)return [413,'上传内容过大。'];
  return null;
}
const reject=(res,status,message)=>{if(res.destroyed||res.writableEnded)return;if(res.headersSent){res.destroy();return;}res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Connection':'close'});res.end(JSON.stringify({error:message}));};

export function loadLanCredentials({pfxFile,secretFile,readFileImpl=readFileSync,unprotect=protectWithWindows}={}){
  if(typeof pfxFile!=='string'||!pfxFile||typeof secretFile!=='string'||!secretFile)throw new Error('请提供LAN证书和加密密码文件。');
  try{
    const pfx=readFileImpl(pfxFile),raw=readFileImpl(secretFile);
    if(!Buffer.isBuffer(pfx)||!pfx.length||pfx.length>1024*1024||raw.length>16384)throw Error();
    const entry=JSON.parse(raw.toString('utf8'));
    if(entry.version!==1||typeof entry.encrypted!=='string'||entry.encrypted.length>12000||!/^[A-Za-z0-9+/]+={0,2}$/.test(entry.encrypted)||entry.encrypted.length%4!==0)throw Error();
    const decrypted=unprotect(Buffer.from(entry.encrypted,'base64'),true);if(!Buffer.isBuffer(decrypted)||decrypted.length>4096)throw Error();
    let passphrase=decrypted.toString('utf8');if(passphrase.trimStart().startsWith('{'))passphrase=JSON.parse(passphrase).passphrase;
    if(typeof passphrase!=='string'||!passphrase.length||passphrase.length>1024||passphrase.includes('\0'))throw Error();
    return {pfx,passphrase};
  }catch{throw new Error('无法读取LAN证书或解密密码，请使用原Windows用户核对配置。');}
}

// Importing or creating the proxy never opens a port or starts another app/DB.
export function createLanProxy({host,port=4319,prefixLength=24,pfx,passphrase,getPassphrase,requestImpl=httpRequest,createServerImpl=httpsServer,upstreamTimeoutMs=120000,maxRequestBytes=MAX_BODY}={}){
  const config=policy({host,port,prefixLength});
  config.socketAllowed=socket=>config.allowed(socket?.remoteAddress)&&ipv4(socket?.localAddress)?.text===config.host&&socket.localPort===config.port;
  if(!Number.isInteger(maxRequestBytes)||maxRequestBytes<1||maxRequestBytes>MAX_BODY)throw new Error('LAN请求大小限制无效。');config.maxRequestBytes=maxRequestBytes;
  if(!Buffer.isBuffer(pfx)||!pfx.length||pfx.length>1024*1024)throw new Error('LAN证书内容无效。');
  let password;try{password=passphrase??getPassphrase?.();}catch{throw new Error('LAN证书密码无法读取。');}if(typeof password!=='string'||!password.length||password.length>1024||password.includes('\0'))throw new Error('LAN证书密码无效。');
  if(!Number.isInteger(upstreamTimeoutMs)||upstreamTimeoutMs<1000||upstreamTimeoutMs>300000)throw new Error('LAN上游超时设置无效。');
  const upstreams=new Set(),sockets=new Set();let closed=false,closing;
  const handler=(req,res)=>{
    if(closed){reject(res,503,'局域网入口已关闭。');return;}
    const denied=refusal(req,config);if(denied){reject(res,...denied);return;}
    // The Host remains the LAN authority. Replacing it with localhost would
    // incorrectly make the backend consider an office request local-trusted.
    const headers={...stripHop(req.headers,{request:true}),host:config.authority,'x-forwarded-proto':'https','x-forwarded-host':config.authority,'x-forwarded-for':ipv4(req.socket.remoteAddress).text};
    let upstream,limiter,remoteResponse,settled=false;
    const abort=()=>{upstream?.destroy();remoteResponse?.destroy();};
    const fail=(status,message)=>{if(settled)return;settled=true;abort();req.unpipe?.(limiter);limiter?.unpipe();reject(res,status,message);};
    try{
      upstream=requestImpl({protocol:'http:',hostname:'127.0.0.1',port:4317,path:req.url,method:req.method,headers,agent:false,insecureHTTPParser:false},response=>{
        remoteResponse=response;if(settled||res.destroyed){response.destroy();return;}
        response.on('error',()=>fail(502,'客服连接中断，请核对操作结果。'));
        response.on('aborted',()=>fail(502,'客服连接中断，请核对操作结果。'));
        response.on('end',()=>{settled=true;});
        try{res.writeHead(response.statusCode||502,stripHop(response.headers));response.pipe(res);}catch{fail(502,'客服响应暂不可用。');}
      });
      upstreams.add(upstream);upstream.on('close',()=>upstreams.delete(upstream));
      upstream.on('error',()=>fail(502,'客服连接暂不可用，请核对操作结果。'));
      upstream.on('upgrade',(_response,socket)=>{socket.destroy();fail(502,'不支持上游连接升级。');});
      upstream.setTimeout(upstreamTimeoutMs,()=>fail(504,'客服响应超时，请核对操作结果后再操作。'));
      let bytes=0;limiter=new Transform({transform(chunk,_encoding,callback){bytes+=chunk.length;if(bytes>config.maxRequestBytes){fail(413,'上传内容过大。');callback(new Error('Request body exceeded limit'));}else callback(null,chunk);}});
      limiter.on('error',()=>fail(400,'请求内容未完整接收。'));
      req.on('error',()=>fail(400,'请求内容未完整接收。'));
      req.on('aborted',()=>{settled=true;abort();});
      res.on('close',()=>{if(!res.writableEnded){settled=true;abort();}});
      req.pipe(limiter).pipe(upstream);
    }catch{fail(502,'客服连接暂不可用。');}
  };
  let server;try{server=createServerImpl({pfx,passphrase:password,minVersion:'TLSv1.2',ALPNProtocols:['http/1.1'],maxHeaderSize:16384,requestTimeout:180000,headersTimeout:15000,keepAliveTimeout:5000,insecureHTTPParser:false},handler);}catch{throw new Error('LAN HTTPS无法初始化，请核对证书及加密密码配置。');}
  server.maxHeadersCount=100;
  // Check both TCP and TLS endpoints, then repeat on every HTTP request. Never
  // use a caller-supplied forwarding header to decide whether a peer is local.
  const endpoint=socket=>{if(!config.socketAllowed(socket)){socket.destroy();return;}sockets.add(socket);socket.on('close',()=>sockets.delete(socket));};
  server.on('connection',endpoint);server.on('secureConnection',endpoint);
  const denyTunnel=(_req,socket)=>{socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');socket.destroySoon?.();};
  server.on('connect',denyTunnel);server.on('upgrade',denyTunnel);
  server.on('clientError',(_error,socket)=>{socket.destroy();});
  server.on('tlsClientError',(_error,socket)=>{socket?.destroy();});
  function close(){return closing??=(async()=>{
    closed=true;for(const request of upstreams)request.destroy();upstreams.clear();for(const socket of sockets)socket.destroy();sockets.clear();
    if(!server.listening)return;
    await new Promise((resolveClose,rejectClose)=>server.close(error=>{if(error&&error.code!=='ERR_SERVER_NOT_RUNNING')rejectClose(error);else resolveClose();}));
  })();}
  return {server,host:config.host,port:config.port,prefixLength:config.prefixLength,origin:config.origin,subnet:config.subnet,close};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const credentials=loadLanCredentials({pfxFile:process.env.LAN_PFX_FILE,secretFile:process.env.LAN_SECRET_FILE});
    const app=createLanProxy({host:process.env.LAN_HOST,port:process.env.LAN_PORT??4319,prefixLength:process.env.LAN_PREFIX_LENGTH??24,...credentials});
    app.server.on('error',()=>{console.error('局域网入口启动失败，请检查地址、端口和证书配置。');process.exitCode=1;});
    app.server.listen(app.port,app.host,()=>console.log('局域网HTTPS入口已启动：'+app.origin));
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{app.close().then(()=>process.exit(0),()=>process.exit(1));});
  }catch{console.error('局域网入口未启动，请核对配置、证书及Windows登录用户。');process.exitCode=1;}
}
