import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {enrichLegacyDeliveryMeta} from '../server/wechat/delivery-metadata.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=','base64');
const fakeSecret='workspace-test-secret-2026'.replaceAll('-',''),appId='wx0123456789abcdef';
const json=value=>new Response(JSON.stringify(value));
const incoming=(buyer,msgid,type,detail)=>({ToUserName:'gh_test_shop',FromUserName:buyer,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:msgid,msg_type:type,[type]:detail});
async function fixture(t){
  const reads=[],financial=[];let secrets={};
  const orders={
    '10001':{order_id:'10001',openid:'workspace_buyer_A',status:20,order_detail:{price_info:{order_price:10000},product_infos:[{product_id:'20001',sku_id:'30001',title:'测试商品',sku_cnt:1,real_price:10000}]}},
    '10002':{order_id:'10002',openid:'workspace_buyer_B',status:20,order_detail:{price_info:{order_price:6000},product_infos:[{product_id:'20002',sku_id:'30002',title:'另一订单商品',sku_cnt:1,real_price:6000}]}},
  };
  const fetchImpl=async(input,init={})=>{
    const url=new URL(input);const path=url.pathname;
    if(url.hostname==='channels.weixin.qq.com'){reads.push('media');assert.equal(init.redirect,'error');return new Response(png,{headers:{'Content-Type':'image/png'}});}
    if(path==='/cgi-bin/stable_token')return json({access_token:'synthetic-workspace-token',expires_in:7200});
    if(path==='/relay/pull')return json({items:[]});
    if(path==='/channels/ec/product/get'){reads.push('product');const id=JSON.parse(init.body).product_id;return json({errcode:0,product:{product_id:id,title:'已核验测试商品',status:5}});}
    if(path==='/channels/ec/product/h5url/get'){reads.push('product-link');return json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/product?product_id=20001'});}
    if(path==='/channels/ec/order/get'){reads.push('order');return json({errcode:0,order:orders[JSON.parse(init.body).order_id]});}
    if(path==='/channels/ec/aftersale/getaftersaleorder'){reads.push('after');const aid=JSON.parse(init.body).after_sale_order_id;return json({errcode:0,after_sale_order:{after_sale_order_id:aid,order_id:'10002',openid:'workspace_buyer_B',type:'REFUND',status:'MERCHANT_PROCESSING',refund_info:{refund_amount:500}}});}
    if(/\/channels\/ec\/aftersale\//.test(path)){financial.push(path);assert.fail('No financial mutation may be called in customer workspace integration tests');}
    assert.fail('Unexpected external request in isolated workspace: '+path);
  };
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl,channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},wechatDebounceMs:100000});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());const base='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body,cookie){
    const r=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
    return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  const setupStatus=await request('/access/status'),owner=(await request('/access/setup','POST',{username:'workspace_owner',displayName:'店主',password:'workspace-owner-password-2026',setupToken:setupStatus.data.setupToken}));assert.equal(owner.status,201);
  const supports=[];for(const index of [1,2]){
    const username='workspace_support_'+index,password='workspace-support-password-'+index+'-2026';const created=await request('/access/users','POST',{username,password,displayName:'客服'+index},owner.cookie);assert.equal(created.status,201);const login=await request('/access/login','POST',{username,password});assert.equal(login.status,200);supports.push({...created.data,cookie:login.cookie});
  }
  const aid=(await request('/accounts','POST',{platform:'wechat',name:'隔离测试微信店铺'},owner.cookie)).data.id;
  await request('/wechat/'+aid+'/setup','POST',{},owner.cookie);assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId,appSecret:fakeSecret,relayUrl:'https://callback.example.com'},owner.cookie)).status,200);
  app.wechat.ingest(aid,incoming('workspace_buyer_A','image-A','image',{cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic&msg_type=2'}));
  app.wechat.ingest(aid,incoming('workspace_buyer_A','product-A','product_share',{product_id:'20001'}));
  app.wechat.ingest(aid,incoming('workspace_buyer_A','order-A','order_share',{order_id:'10001'}));
  app.wechat.ingest(aid,incoming('workspace_buyer_B','text-B','text',{content:'你好'}));
  const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE open_id=?').get('workspace_buyer_A').conversation_id;
  const otherCid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE open_id=?').get('workspace_buyer_B').conversation_id;
  const mid=msgid=>app.db.prepare("SELECT id FROM messages WHERE json_extract(meta,'$.wechatMsgId')=?").get(msgid).id;
  return {...app,request,owner,supports,aid,cid,otherCid,mid,reads,financial};
}

test('buyer media and cards are authenticated and cannot be looked up through another conversation',async t=>{
  const f=await fixture(t),[support]=f.supports,image=f.mid('image-A'),product=f.mid('product-A');
  assert.equal((await f.request('/conversations/'+f.cid+'/messages/'+image+'/media')).status,401);
  const media=await f.request('/conversations/'+f.cid+'/messages/'+image+'/media','GET',undefined,support.cookie);assert.equal(media.status,200);assert.equal(media.data.data,png.toString('base64'));
  const productCard=await f.request('/conversations/'+f.cid+'/messages/'+product+'/card','GET',undefined,support.cookie);assert.equal(productCard.status,200);assert.equal(productCard.data.id,'20001');assert.match(productCard.data.url,/^https:\/\/store\.weixin\.qq\.com\//);
  const readCount=f.reads.length;
  assert.equal((await f.request('/conversations/'+f.otherCid+'/messages/'+image+'/media','GET',undefined,support.cookie)).status,404);
  assert.equal((await f.request('/conversations/'+f.otherCid+'/messages/'+product+'/card','GET',undefined,support.cookie)).status,404);assert.equal(f.reads.length,readCount);
});

test('backend login identity controls claim, heartbeat, takeover and messages instead of client-supplied user IDs',async t=>{
  const f=await fixture(t),[one,two]=f.supports;
  const presence=await f.request('/agents/presence','POST',{available:true,userId:two.id},one.cookie);assert.equal(presence.status,200);assert.equal(presence.data.agent.id,one.id);assert.equal(f.db.prepare('SELECT count(*) n FROM agent_presence WHERE user_id=?').get(two.id).n,0);
  const claim=await f.request('/conversations/demo-conversation/assignment','POST',{action:'claim',userId:two.id},one.cookie);assert.equal(claim.status,200);assert.equal(claim.data.assigned_user_id,one.id);
  assert.equal((await f.request('/conversations/demo-conversation/takeover','POST',{mode:'human',userId:two.id},one.cookie)).status,200);
  assert.equal((await f.request('/conversations/demo-conversation/takeover','POST',{mode:'human',userId:one.id},two.cookie)).status,409);
  assert.equal((await f.request('/conversations/demo-conversation/messages','POST',{role:'human',body:'冒用另一客服',senderUserId:one.id},two.cookie)).status,409);
  const sent=await f.request('/conversations/demo-conversation/messages','POST',{role:'human',body:'本人负责的隔离回复',senderUserId:two.id},one.cookie);assert.equal(sent.status,200);
  const message=f.db.prepare("SELECT meta FROM messages WHERE conversation_id='demo-conversation' AND role='human' ORDER BY rowid DESC LIMIT 1").get();assert.equal(JSON.parse(message.meta).senderUserId,one.id);
});

test('only owner can reassign; support cannot release or rename a colleague conversation',async t=>{
  const f=await fixture(t),[one,two]=f.supports;
  assert.equal((await f.request('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:one.id},f.owner.cookie)).status,200);
  assert.equal((await f.request('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:two.id},one.cookie)).status,403);
  assert.equal((await f.request('/conversations/'+f.cid+'/assignment','POST',{action:'release'},two.cookie)).status,403);
  assert.equal((await f.request('/conversations/'+f.cid+'/buyer','PUT',{remark:'错误冒用的名字'},two.cookie)).status,409);
  const renamed=await f.request('/conversations/'+f.cid+'/buyer','PUT',{remark:'已核实的买家备注'},one.cookie);assert.equal(renamed.status,200);assert.equal(renamed.data.buyer,'已核实的买家备注');assert.equal(renamed.data.platform_nickname,null);
  assert.equal((await f.request('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:two.id},f.owner.cookie)).status,200);
  assert.equal((await f.request('/conversations/'+f.cid+'/takeover','POST',{mode:'human'},one.cookie)).status,409);
});

test('aftersales reads check actual buyer ownership and support can prepare but never execute refunds',async t=>{
  const f=await fixture(t),[one]=f.supports;
  const owned=await f.request('/conversations/'+f.cid+'/aftersales/lookup','POST',{orderId:'10001'},one.cookie);assert.equal(owned.status,200);assert.equal(owned.data.order.paidCents,10000);
  assert.equal((await f.request('/conversations/'+f.cid+'/aftersales/lookup','POST',{orderId:'10002'},one.cookie)).status,403);
  assert.equal((await f.request('/conversations/'+f.cid+'/aftersales/lookup','POST',{aftersaleId:'40002'},one.cookie)).status,403);
  const list=await f.request('/conversations/'+f.cid+'/aftersales','GET',undefined,one.cookie);assert.equal(list.status,200);assert.equal(list.data.canExecute,false);assert.equal(list.data.orders[0].id,'10001');
  await f.request('/conversations/'+f.cid+'/assignment','POST',{action:'claim'},one.cookie);
  const plan=await f.request('/conversations/'+f.cid+'/aftersales/prepare','POST',{operation:'refund-difference',orderId:'10001',productId:'20001',skuId:'30001',count:'1',amount:'5.00',reason:'已核对差价'},one.cookie);assert.equal(plan.status,200);assert.equal(plan.data.amountCents,500);assert.equal(plan.data.canExecute,false);
  assert.equal((await f.request('/conversations/'+f.cid+'/aftersales/execute','POST',{planId:plan.data.id,confirm:true},one.cookie)).status,403);
  assert.equal((await f.request('/conversations/'+f.otherCid+'/aftersales/execute','POST',{planId:plan.data.id,confirm:true},f.owner.cookie)).status,404);
  assert.equal((await f.request('/conversations/'+f.cid+'/aftersales/execute','POST',{planId:plan.data.id,confirm:false},f.owner.cookie)).status,400);
  assert.deepEqual(f.financial,[]);assert.equal(f.db.prepare('SELECT state FROM aftersales_plans WHERE id=?').get(plan.data.id).state,'prepared');
});

test('historical API-state failures are enriched without retrying or changing their delivery state',()=>{
  const original={delivery:'failed',action:'handoff',reason:'发送失败：微信消息接口失败（10190003），请人工核对权限、48小时回复窗口和5条消息额度。'};
  const next=enrichLegacyDeliveryMeta(original);assert.equal(next.delivery,'failed');assert.equal(next.action,'handoff');assert.equal(next.wechatErrorCode,10190003);assert.equal(next.deliveryBlock,'api-reception-mode');assert.match(next.reason,/API/);assert.doesNotMatch(next.reason,/48小时|5条/);assert.equal(original.wechatErrorCode,undefined);
  const sent={delivery:'sent',reason:original.reason};assert.equal(enrichLegacyDeliveryMeta(sent),sent);assert.equal(enrichLegacyDeliveryMeta(next),next);
});

test('buyer workspace avatar routes authenticate reads and restrict writes to the responsible active colleague',async t=>{
  const f=await fixture(t),[one,two]=f.supports,path='/conversations/'+f.cid+'/avatar';
  const asset=await f.request('/chat-assets','POST',{kind:'image',name:'隔离头像.png',mimeType:'image/png',data:png.toString('base64')},one.cookie);assert.equal(asset.status,201);
  assert.equal((await f.request(path)).status,401);assert.equal((await f.request(path,'PUT',{assetId:asset.data.id})).status,401);
  assert.equal((await f.request(path,'GET',undefined,one.cookie)).status,404);
  assert.equal((await f.request('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:one.id},f.owner.cookie)).status,200);
  assert.equal((await f.request(path,'PUT',{assetId:asset.data.id},two.cookie)).status,409);
  assert.equal((await f.request('/conversations/'+f.cid+'/buyer','PUT',{remark:'头像对应的工作台备注'},one.cookie)).status,200);
  const saved=await f.request(path,'PUT',{assetId:asset.data.id},one.cookie);assert.equal(saved.status,200);assert.equal(saved.data.buyer_avatar.source,'remark');assert.equal(saved.data.platform_nickname,null);
  const read=await f.request(path,'GET',undefined,two.cookie);assert.equal(read.status,200);assert.equal(read.data.source,'remark');assert.equal(read.data.data,png.toString('base64'));
  assert.equal((await f.request('/conversations/'+f.otherCid+'/avatar','GET',undefined,two.cookie)).status,404);
  const state=await f.request('/bootstrap','GET',undefined,two.cookie);assert.equal(state.status,200);assert.equal(state.data.conversations.find(c=>c.id===f.cid).buyer_avatar.assetId,asset.data.id);assert.equal(JSON.stringify(state.data).includes(png.toString('base64')),false);
  const file=await f.request('/chat-assets','POST',{kind:'file',name:'伪装图片文件.bin',data:png.toString('base64')},one.cookie);assert.equal(file.status,201);assert.equal((await f.request(path,'PUT',{assetId:file.data.id},one.cookie)).status,400);
  assert.equal((await f.request(path,'PUT',{assetId:null},one.cookie)).status,200);assert.equal((await f.request(path,'GET',undefined,two.cookie)).status,404);
  const after=await f.request('/bootstrap','GET',undefined,two.cookie);assert.equal(after.data.conversations.find(c=>c.id===f.cid).buyer,'头像对应的工作台备注');assert.deepEqual(f.financial,[]);
});
