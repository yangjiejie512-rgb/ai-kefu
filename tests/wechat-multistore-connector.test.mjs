import test from'node:test';
import assert from'node:assert/strict';
import{once}from'node:events';
import{mkdtempSync,rmSync}from'node:fs';
import{tmpdir}from'node:os';
import{join,resolve,sep}from'node:path';
import{createApp}from'../server/app.mjs';
import{createMultiStoreGateway}from'../server/wechat/multi-gateway.mjs';
import{signature}from'../server/wechat/protocol.mjs';
import{encrypt}from'./helpers/wechat-fixture.mjs';

test('real connector imports two shops through one managed endpoint without mixing buyer IDs or message IDs and preserves an external shop',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'wechat-multi-connector-'));
 let secrets={},gateway,gatewayOrigin;const externalRequests=[];
 const secretStore={available:true,load:()=>structuredClone(secrets),save:value=>{secrets=structuredClone(value);}};
 const fetchImpl=async(url,init)=>{
  const parsed=new URL(url);
  if(parsed.origin==='http://127.0.0.1:4318'){
   assert.ok(gatewayOrigin,'Managed endpoint must be opened before polling');
   return fetch(gatewayOrigin+parsed.pathname,init);
  }
  if(parsed.origin==='https://unchanged-external.example.test:8443'){
   externalRequests.push({path:parsed.pathname,authorization:init.headers.Authorization||init.headers.authorization});
   assert.equal(parsed.pathname,'/relay/pull');
   return new Response(JSON.stringify({items:[],verifiedAt:null}));
  }
  assert.fail('No real external API or buyer sends are allowed in this regression');
 };
 const app=createApp({dbPath:':memory:',seed:false,channelSecretStore:secretStore,fetchImpl,wechatDebounceMs:100000});
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 t.after(async()=>{await app.close();if(gateway)await gateway.close();const absolute=resolve(folder);assert.ok(absolute.startsWith(resolve(tmpdir())+sep)&&absolute.split(sep).at(-1).startsWith('wechat-multi-connector-'));rmSync(absolute,{recursive:true,force:true});});
 const root='http://127.0.0.1:'+app.server.address().port;
 async function register(name){
  const response=await fetch(root+'/api/accounts',{method:'POST',headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},body:JSON.stringify({name,platform:'wechat'})});
  assert.equal(response.status,201);return(await response.json()).id;
 }
 const first=await register('Synthetic shop A'),second=await register('Synthetic shop B'),external=await register('Synthetic existing external shop');
 const stores=[];
 for(const[aid,appId,body]of[[first,'wxaaaaaaaaaaaaaaaa','Message only for A'],[second,'wxbbbbbbbbbbbbbbbb','Message only for B']]){
  const setup=app.wechat.setup(aid);
  app.wechat.save(aid,{appId,appSecret:'syntheticShopCredential0123456789',relayUrl:'http://127.0.0.1:4318',callbackUrl:'https://support.example.test/wechat/callback'});
  stores.push({id:aid,appId,body,dbPath:join(folder,'local-wechat-'+appId+'.sqlite'),callbackToken:setup.callbackToken,relayToken:setup.relayToken,aesKey:setup.aesKey});
 }
 const oldSetup=app.wechat.setup(external);
 app.wechat.save(external,{appId:'wxcccccccccccccccc',appSecret:'syntheticOldCredential0123456789',relayUrl:'https://unchanged-external.example.test:8443',callbackUrl:'http://unchanged-external.example.test/wechat/callback'});
 const externalBefore={...app.wechat.describe(external)};
 gateway=createMultiStoreGateway({stores});gateway.server.listen(0,'127.0.0.1');await once(gateway.server,'listening');gatewayOrigin='http://127.0.0.1:'+gateway.server.address().port;
 for(const store of stores){
  const value={ToUserName:'gh_shop',FromUserName:'sameBuyerIdInBothShops',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'9223372036854775807',text:{content:store.body}};
  const encrypted=encrypt(value,store.appId,store.aesKey),timestamp=String(Math.floor(Date.now()/1000)),nonce='end-to-end';
  const query=new URLSearchParams({timestamp,nonce,msg_signature:signature(store.callbackToken,timestamp,nonce,encrypted)});
  assert.equal((await fetch(gatewayOrigin+'/wechat/callback?'+query,{method:'POST',body:JSON.stringify({Encrypt:encrypted})})).status,200);
 }
 await app.wechat.sync();
 const rows=app.db.prepare("SELECT ca.account_id,m.body,m.meta FROM messages m JOIN conversation_accounts ca ON ca.conversation_id=m.conversation_id WHERE m.role='buyer' ORDER BY ca.account_id").all();
 assert.equal(rows.length,2);
 assert.equal(rows.find(row=>row.account_id===first).body,'Message only for A');
 assert.equal(rows.find(row=>row.account_id===second).body,'Message only for B');
 assert.ok(rows.every(row=>JSON.parse(row.meta).wechatMsgId==='9223372036854775807'));
 assert.equal(app.db.prepare('SELECT COUNT(*) n FROM wechat_buyers').get().n,2);
 assert.equal(app.db.prepare('SELECT COUNT(*) n FROM wechat_outbox').get().n,0);
 for(const store of stores){const state=await(await fetch(gatewayOrigin+'/relay/pull',{method:'POST',headers:{Authorization:'Bearer '+store.relayToken},body:'{}'})).json();assert.equal(state.items.length,0);}
 assert.deepEqual(externalRequests,[{path:'/relay/pull',authorization:'Bearer '+oldSetup.relayToken}]);
 const externalAfter=app.wechat.describe(external);
 for(const field of['appId','relayUrl','callbackUrl','enabled','hasSecret'])assert.equal(externalAfter[field],externalBefore[field],field);
 assert.equal(secrets[external].callbackToken,oldSetup.callbackToken);assert.equal(secrets[external].relayToken,oldSetup.relayToken);assert.equal(secrets[external].aesKey,oldSetup.aesKey);
});
