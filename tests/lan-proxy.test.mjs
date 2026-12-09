import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
import {createLanProxy,loadLanCredentials} from '../server/lan-proxy.mjs';

const host='192.168.2.199',origin='https://'+host+':4319';
class Socket extends EventEmitter{
  constructor({remoteAddress='192.168.2.25',localAddress=host,localPort=4319,encrypted=true}={}){super();Object.assign(this,{remoteAddress,localAddress,localPort,encrypted,destroyed:false});}
  destroy(){if(!this.destroyed){this.destroyed=true;this.emit('close');}}
  end(value){this.output=value;}
  destroySoon(){this.destroy();}
}
function fixture(t,options={}){
  let handler,tlsOptions;const calls=[];
  const server=new EventEmitter();Object.assign(server,{listening:false,listenCalls:0,closeCalls:0,listen(){this.listenCalls++;},close(callback){this.closeCalls++;this.listening=false;queueMicrotask(()=>callback());}});
  const requestImpl=(options,callback)=>{const chunks=[],upstream=new Writable({autoDestroy:false,write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});upstream.setTimeout=(delay,fn)=>{upstream.timeoutMs=delay;upstream.onTimeout=fn;return upstream;};calls.push({options,callback,upstream,chunks});return upstream;};
  const app=createLanProxy({host,pfx:Buffer.from('synthetic-pfx-not-real'),passphrase:'synthetic-pfx-passphrase',createServerImpl:(options,listener)=>{tlsOptions=options;handler=listener;return server;},requestImpl,...options});t.after(()=>app.close());
  function incoming({method='GET',url='/api/bootstrap',headers={},socket={},rawHeaders}={}){
    const request=new PassThrough();Object.assign(request,{method,url,headers:{host:host+':4319',...headers},socket:new Socket(socket)});request.rawHeaders=rawHeaders??Object.entries(request.headers).flatMap(([key,value])=>Array.isArray(value)?value.flatMap(v=>[key,v]):[key,value]);
    const chunks=[],response=new Writable({write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});response.writeHead=(status,headers)=>{response.statusCode=status;response.headers=headers;response.headersSent=true;};const done=once(response,'finish');handler(request,response);return {request,response,done,body:()=>Buffer.concat(chunks).toString()};
  }
  function respond(call=0,{status=200,headers={'content-type':'application/json'},body='{"ok":true}'}={}){const response=new PassThrough();response.statusCode=status;response.headers=headers;calls[call].callback(response);response.end(body);return response;}
  return {app,server,calls,incoming,respond,get tlsOptions(){return tlsOptions;}};
}

test('factory never listens or starts an app/database and exposes only the fixed LAN configuration',async t=>{
  const f=fixture(t);assert.equal(f.server.listenCalls,0);assert.equal(f.app.host,host);assert.equal(f.app.port,4319);assert.equal(f.app.origin,origin);assert.equal(f.app.subnet,'192.168.2.0/24');assert.equal(f.tlsOptions.minVersion,'TLSv1.2');assert.deepEqual(f.tlsOptions.ALPNProtocols,['http/1.1']);assert.equal(f.tlsOptions.insecureHTTPParser,false);assert.equal('rejectUnauthorized' in f.tlsOptions,false);assert.equal(f.tlsOptions.headersTimeout,15000);assert.equal(f.server.maxHeadersCount,100);assert.equal(f.calls.length,0);await f.app.close();await f.app.close();assert.equal(f.server.closeCalls,0);
});

test('invalid bindings, public addresses, subnet ranges and reserved ports are rejected before server creation',()=>{
  for(const options of [{host:'0.0.0.0'},{host:'127.0.0.1'},{host:'::'},{host:'localhost'},{host:'203.0.113.1'},{host:'192.168.02.199'},{host:'192.168.2.0'},{host:'192.168.2.255'},{host,prefixLength:8},{host,prefixLength:32},{host,port:4317},{host,port:4318},{host,port:0},{host,port:65536}])assert.throws(()=>createLanProxy({...options,pfx:Buffer.from('fixture'),passphrase:'synthetic',createServerImpl:()=>{throw Error('must-not-create');}}),error=>error.message!=='must-not-create');
});

test('same-subnet HTTPS requests are streamed only to fixed loopback while preserving the LAN Host and secure cookies',async t=>{
  const f=fixture(t),cookie='__Host-zhiyu_session=synthetic-session';const r=f.incoming({method:'POST',url:'/api/access/login',headers:{origin,cookie,'content-type':'application/json',connection:'keep-alive, x-remove','x-remove':'PRIVATE','x-forwarded-for':'203.0.113.10','x-forwarded-host':'attacker.example','x-forwarded-proto':'http',forwarded:'for=203.0.113.10','proxy-authorization':'PRIVATE'}});r.request.end('{"synthetic":"body"}');const replyCookies=['__Host-zhiyu_session=synthetic-next; Secure; HttpOnly; Path=/','other=synthetic; Secure'];f.respond(0,{status:201,headers:{'set-cookie':replyCookies,'content-type':'application/json',connection:'keep-alive, x-remove','x-remove':'PRIVATE','transfer-encoding':'chunked'},body:'{"registered":true}'});await r.done;
  assert.equal(f.calls.length,1);const upstream=f.calls[0];assert.equal(upstream.options.hostname,'127.0.0.1');assert.equal(upstream.options.port,4317);assert.equal(upstream.options.protocol,'http:');assert.equal(upstream.options.path,'/api/access/login');assert.equal(upstream.options.headers.host,host+':4319');assert.equal(upstream.options.headers.origin,origin);assert.equal(upstream.options.headers.cookie,cookie);assert.equal(upstream.options.headers['x-forwarded-for'],'192.168.2.25');assert.equal(upstream.options.headers['x-forwarded-proto'],'https');assert.equal('forwarded' in upstream.options.headers,false);assert.equal('x-remove' in upstream.options.headers,false);assert.equal('proxy-authorization' in upstream.options.headers,false);assert.equal(Buffer.concat(upstream.chunks).toString(),'{"synthetic":"body"}');assert.equal(r.response.statusCode,201);assert.deepEqual(r.response.headers['set-cookie'],replyCookies);assert.equal('transfer-encoding' in r.response.headers,false);assert.equal('x-remove' in r.response.headers,false);assert.equal(r.body(),'{"registered":true}');
});

test('network ACL ignores forged forwarding headers and rechecks both local and remote socket endpoints',async t=>{
  const f=fixture(t);for(const socket of [{remoteAddress:'192.168.3.25'},{remoteAddress:'10.0.0.25'},{remoteAddress:'203.0.113.5'},{remoteAddress:'127.0.0.1'},{remoteAddress:'192.168.2.0'},{remoteAddress:'192.168.2.255'},{remoteAddress:'fe80::1'},{encrypted:false},{localAddress:'127.0.0.1'},{localPort:9999}]){const r=f.incoming({socket,headers:{'x-forwarded-for':'192.168.2.25'}});r.request.end();await r.done;assert.equal(r.response.statusCode,403);}assert.equal(f.calls.length,0);
  const allowed=f.incoming({socket:{remoteAddress:'::ffff:192.168.2.25'}});allowed.request.end();f.respond();await allowed.done;assert.equal(allowed.response.statusCode,200);
});

test('Host and Origin must be exact, duplicate headers are rejected and unsafe requests require Origin',async t=>{
  const f=fixture(t);for(const headers of [{host:'attacker.example'},{host:host},{host:host+':4319.'},{origin:'null'},{origin:'http://'+host+':4319'},{origin:origin+'/'},{origin:'https://attacker.example'},{host:[host+':4319',host+':4319']},{origin:[origin,origin]}]){const r=f.incoming({headers});r.request.end();await r.done;assert.equal(r.response.statusCode,403);}const noOrigin=f.incoming({method:'POST'});noOrigin.request.end('{}');await noOrigin.done;assert.equal(noOrigin.response.statusCode,403);assert.equal(f.calls.length,0);
});

test('absolute proxy targets, malformed paths, upgrades, unsupported methods and oversized lengths never forward',async t=>{
  const f=fixture(t);for(const options of [{url:'https://attacker.example/secret'},{url:'//attacker.example/secret'},{url:'/\\attacker.example'},{url:'/api/secret#fragment'},{url:'/api/secret\r\nHost: attacker'},{headers:{upgrade:'websocket',connection:'Upgrade'}},{method:'TRACE',headers:{origin}},{headers:{'content-length':'99999999999'}},{headers:{'content-length':'-1'}},{headers:{'content-length':['1','1']}}]){const r=f.incoming(options);r.request.end();await r.done;assert.ok([400,405,413].includes(r.response.statusCode));}assert.equal(f.calls.length,0);
});

test('chunked uploads stop at the body limit without buffering or retrying the whole operation',async t=>{
  const f=fixture(t,{maxRequestBytes:10}),r=f.incoming({method:'POST',headers:{origin}});r.request.write('12345678');r.request.end('abcdefgh');await r.done;assert.equal(r.response.statusCode,413);assert.equal(f.calls.length,1);assert.equal(f.calls[0].upstream.destroyed,true);assert.ok(Buffer.concat(f.calls[0].chunks).length<=10);
});

test('upstream authentication errors pass through, whereas transport errors and timeout produce safe non-retrying failures',async t=>{
  const f=fixture(t);const denied=f.incoming();denied.request.end();f.respond(0,{status:403,body:'{"code":"STORE_ACCESS_REQUIRED"}'});await denied.done;assert.equal(denied.response.statusCode,403);assert.ok(denied.body().includes('STORE_ACCESS_REQUIRED'));
  const broken=f.incoming();broken.request.end();f.calls[1].upstream.emit('error',new Error('PRIVATE cookie=secret passphrase=secret'));await broken.done;assert.equal(broken.response.statusCode,502);assert.equal(broken.body().includes('PRIVATE'),false);
  const timed=f.incoming();timed.request.end();f.calls[2].upstream.onTimeout();await timed.done;assert.equal(timed.response.statusCode,504);assert.equal(f.calls[2].upstream.destroyed,true);assert.equal(f.calls.length,3);
});

test('connection checks and CONNECT/upgrade handlers destroy rejected sockets without opening tunnels',t=>{
  const f=fixture(t),outsider=new Socket({remoteAddress:'192.168.3.20'}),wrongBinding=new Socket({localAddress:'0.0.0.0'}),valid=new Socket();f.server.emit('connection',outsider);f.server.emit('secureConnection',wrongBinding);f.server.emit('secureConnection',valid);assert.equal(outsider.destroyed,true);assert.equal(wrongBinding.destroyed,true);assert.equal(valid.destroyed,false);
  for(const event of ['connect','upgrade']){const socket=new Socket();f.server.emit(event,{},socket,Buffer.from('PRIVATE'));assert.match(socket.output,/403 Forbidden/);assert.equal(socket.destroyed,true);}assert.equal(f.calls.length,0);
});

test('close cancels pending upstream work and accepted sockets and is idempotent even during shutdown',async t=>{
  const f=fixture(t),socket=new Socket();f.server.emit('connection',socket);const r=f.incoming();r.request.end();f.server.listening=true;await Promise.all([f.app.close(),f.app.close()]);assert.equal(f.server.closeCalls,1);assert.equal(socket.destroyed,true);assert.equal(f.calls[0].upstream.destroyed,true);const later=f.incoming();later.request.end();await later.done;assert.equal(later.response.statusCode,503);
});

test('credential loading decrypts the DPAPI envelope through an injected function and never echoes failures or secret content',()=>{
  const encrypted=Buffer.from('synthetic-ciphertext'),pfx=Buffer.from('synthetic-pfx');let decryptCalled=0;const readFileImpl=file=>file==='certificate.pfx'?pfx:Buffer.from(JSON.stringify({version:1,encrypted:encrypted.toString('base64')}));
  const credentials=loadLanCredentials({pfxFile:'certificate.pfx',secretFile:'secret.dpapi.json',readFileImpl,unprotect:(value,decrypt)=>{decryptCalled++;assert.deepEqual(value,encrypted);assert.equal(decrypt,true);return Buffer.from(JSON.stringify({passphrase:'synthetic-secret-passphrase'}));}});assert.equal(decryptCalled,1);assert.equal(credentials.passphrase,'synthetic-secret-passphrase');assert.deepEqual(credentials.pfx,pfx);
  const raw=loadLanCredentials({pfxFile:'certificate.pfx',secretFile:'secret.dpapi.json',readFileImpl,unprotect:()=>Buffer.from('synthetic-raw-passphrase')});assert.equal(raw.passphrase,'synthetic-raw-passphrase');assert.throws(()=>loadLanCredentials({pfxFile:'PRIVATE-PATH',secretFile:'secret',readFileImpl:()=>{throw Error('PRIVATE passphrase=secret');}}),error=>!error.message.includes('PRIVATE')&&!error.message.includes('passphrase'));
  assert.throws(()=>loadLanCredentials({pfxFile:'certificate.pfx',secretFile:'secret',readFileImpl:file=>file==='certificate.pfx'?pfx:Buffer.from('{"version":1,"encrypted":"bad!"}'),unprotect:()=>{throw Error('must not decrypt');}}),error=>!error.message.includes('must not decrypt'));
});
