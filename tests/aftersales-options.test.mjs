import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl,supportRouteAllowed} from '../server/access.mjs';
import {createAftersales} from '../server/aftersales.mjs';
import {createApp} from '../server/app.mjs';

const ids={order:'3740446668582734337',product:'18446744073709551611',sku:'18446744073709551612',next:'18446744073709551613',unknown:'18446744073709551614',after:'18446744073709551615'};
const clone=value=>structuredClone(value);
function records(){return {
  buyer:{account_id:'shop',open_id:'synthetic-buyer'},
  order:{order_id:ids.order,openid:'synthetic-buyer',status:30,order_detail:{price_info:{order_price:18990},product_infos:[{product_id:ids.product,sku_id:ids.sku,title:'合成换货外套',sku_cnt:1,real_price:18990,sku_attrs:[{attr_key:'颜色',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}]}]}},
  after:{after_sale_order_id:ids.after,order_id:ids.order,openid:'synthetic-buyer',type:'EXCHANGE',status:'MERCHANT_WAIT_RECEIPT',product_info:{product_id:ids.product,sku_id:ids.sku}},
  choices:{sku_id_list:[ids.next,ids.unknown,ids.next]},
  product:{product_id:ids.product,skus:[{sku_id:ids.next,sku_attrs:[{attr_key:'颜色',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}]},{sku_id:'99999',sku_attrs:[{attr_key:'尺码',attr_value:'不可换货规格'}]}]},
  carriers:{company_list:[{delivery_id:'ZTO',delivery_name:'中通快递'},{delivery_id:'SF',delivery_name:'顺丰速运'}]},
};}
function fixture(t){
  const db=openStore(':memory:');createAccessControl(db);t.after(()=>db.close());
  for(const [user,role] of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(user,user,user,role,'synthetic-password-hash',0,now(),now());
  for(const account of ['shop','other-shop'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(account,'wechat',account,'','',now(),now());
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('chat','合成买家',null,'seat-presale','ai',0,now());
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('chat','shop');
  const data=records(),calls=[],members=new Set(['owner','support']);let onRead=()=>{};
  const platformCall=async(account,path,payload)=>{
    calls.push({account,path,payload:clone(payload)});await onRead(path,payload);
    const result=path==='order/get'?{order:data.order}:path==='aftersale/getaftersaleorder'?{after_sale_order:data.after}:path==='aftersale/getexchangeableskulist'?data.choices:path==='product/get'?{product:data.product}:path==='order/deliverycompanylist/new/get'?data.carriers:null;
    assert.ok(result,'options cannot call financial/write path '+path);return clone(result);
  };
  const service=createAftersales({db,platformCall,getBuyer:()=>clone(data.buyer),isMember:id=>members.has(id)});
  const input={kind:'exchange',orderId:ids.order,productId:ids.product,skuId:ids.sku};
  return {db,data,calls,members,service,input,read:(extra={},actor={id:'support'})=>service.options('chat',{...input,...extra},actor),onRead:fn=>{onRead=fn;}};
}

test('exchange options use only allowed native SKU ids and factual same-product attribute labels',async t=>{
  const f=fixture(t),before=f.db.prepare('SELECT * FROM conversations WHERE id=?').get('chat');
  assert.deepEqual(await f.read(),{skus:[{id:ids.next,label:'颜色：黑色；尺码：L'},{id:ids.unknown,label:'规格编号 '+ids.unknown}]});
  assert.deepEqual(f.calls.map(call=>call.path),['order/get','aftersale/getexchangeableskulist','product/get']);
  assert.equal(f.calls.every(call=>call.account==='shop'),true);
  assert.deepEqual(f.calls[1].payload,{order_id:ids.order,product_id:ids.product,sku_id:ids.sku});assert.deepEqual(f.calls[2].payload,{product_id:ids.product,data_type:1});
  assert.deepEqual(f.db.prepare('SELECT * FROM conversations WHERE id=?').get('chat'),before);assert.equal(f.db.prepare('SELECT count(*) n FROM aftersales_plans').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM aftersales_action_log').get().n,0);
  assert.equal(f.service.orderView(f.data.order).products[0].sku,'颜色：黑色；尺码：M');
});

test('unavailable, malformed and conflicting SKU labels fall back to exact identifiers instead of guessing',async t=>{
  const f=fixture(t);
  for(const skus of [undefined,[{sku_id:ids.next,sku_attrs:[]}],[{sku_id:ids.next,sku_attrs:[{attr_key:'尺码'}]}],[{sku_id:ids.next,sku_attrs:[{attr_key:'尺码',attr_value:'L'}]},{sku_id:ids.next,sku_attrs:[{attr_key:'尺码',attr_value:'XL'}]}]]){
    f.data.product.skus=skus;const result=await f.read();assert.equal(result.skus[0].label,'规格编号 '+ids.next);assert.equal(result.skus[0].id,ids.next);
  }
  f.data.choices.sku_id_list=[];f.calls.length=0;assert.deepEqual(await f.read(),{skus:[]});assert.equal(f.calls.some(call=>call.path==='product/get'),false);
});

test('membership, conversation account binding and exact caller identifiers are checked before platform access',async t=>{
  const f=fixture(t);
  for(const actor of [null,{id:'stranger'},{id:'support'}]){
    if(actor?.id==='support')f.members.delete('support');
    await assert.rejects(f.read({},actor),e=>[401,403].includes(e.status));
  }
  f.members.add('support');assert.equal(f.calls.length,0);
  for(const input of [{kind:'write'},{orderId:Number.MAX_SAFE_INTEGER+1},{productId:'not-a-native-id'},{skuId:'30001 OR 1=1'}])await assert.rejects(f.read(input));
  assert.equal(f.calls.length,0);f.data.buyer.account_id='other-shop';await assert.rejects(f.read(),e=>e.status===409);assert.equal(f.calls.length,0);
});

test('foreign orders, order-item mismatches and mismatched product API identities cannot provide choices',async t=>{
  const f=fixture(t);f.data.order.openid='another-buyer';await assert.rejects(f.read(),e=>e.status===403);assert.equal(f.calls.length,1);
  f.data.order.openid='synthetic-buyer';f.calls.length=0;await assert.rejects(f.read({skuId:'30099'}),e=>e.status===403);assert.equal(f.calls.length,1);
  f.data.product.product_id='99999';await assert.rejects(f.read(),e=>e.status===502);assert.equal(f.db.prepare('SELECT count(*) n FROM aftersales_plans').get().n,0);
});

test('platform choice identifiers retain precision or fail closed when malformed',async t=>{
  const f=fixture(t);
  for(const value of [undefined,null,{},[Number.MAX_SAFE_INTEGER+1],['bad-id']]){f.data.choices.sku_id_list=value;await assert.rejects(f.read(),e=>e.status===502);}
});

test('buyer, shop binding and membership are rechecked after each asynchronous option read',async t=>{
  for(const change of [f=>{f.data.buyer.open_id='changed-buyer';},f=>{f.data.buyer.account_id='other-shop';},f=>{f.db.prepare('UPDATE conversation_accounts SET account_id=? WHERE conversation_id=?').run('other-shop','chat');},f=>{f.members.delete('support');},f=>{f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run('support');}]){
    const f=fixture(t);f.onRead(path=>{if(path==='product/get')change(f);});await assert.rejects(f.read(),e=>[401,403,409].includes(e.status));
  }
});

test('carriers can be read from the owned order or its owned exchange case without guessing the item',async t=>{
  const f=fixture(t),expected={carriers:[{id:'ZTO',label:'中通快递'},{id:'SF',label:'顺丰速运'}]};
  assert.deepEqual(await f.service.options('chat',{kind:'carriers',orderId:ids.order,aftersaleId:ids.after},{id:'support'}),expected);
  assert.deepEqual(f.calls.map(call=>call.path),['aftersale/getaftersaleorder','order/get','order/deliverycompanylist/new/get']);
  assert.deepEqual(await f.service.options('chat',{kind:'carriers',orderId:ids.order},{id:'support'}),expected);
  f.data.after.order_id='99999';await assert.rejects(f.service.options('chat',{kind:'carriers',orderId:ids.order,aftersaleId:ids.after},{id:'support'}),e=>e.status===403);
  f.data.after.order_id=ids.order;f.data.after.product_info.sku_id='99999';await assert.rejects(f.service.options('chat',{kind:'carriers',orderId:ids.order,aftersaleId:ids.after},{id:'support'}),e=>e.status===403);
});

test('carrier responses expose only usable official codes and labels and fail on conflicting labels',async t=>{
  const f=fixture(t);f.data.carriers.company_list=[{delivery_id:'ZTO',delivery_name:'中通快递',contact:'PRIVATE-PHONE'},{delivery_id:'bad\ncode',delivery_name:'无效'},{delivery_id:'SF',delivery_name:''}];
  const result=await f.read({kind:'carriers'});assert.deepEqual(result,{carriers:[{id:'ZTO',label:'中通快递'}]});assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
  f.data.carriers.company_list.push({delivery_id:'ZTO',delivery_name:'另一名称'});await assert.rejects(f.read({kind:'carriers'}),e=>e.status===502);
});

async function httpFixture(t){
  const data=records(),calls=[];let secrets={},numeric=false;
  const app=createApp({dbPath:':memory:',apiKey:'',wechatDebounceMs:100000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=clone(value);}},
    fetchImpl:async(url,options={})=>{
      const path=new URL(url).pathname,payload=JSON.parse(options.body||'{}');calls.push({path,payload});
      const value=path==='/cgi-bin/stable_token'?{access_token:'synthetic-options-token',expires_in:7200}:path==='/channels/ec/order/get'?{errcode:0,order:data.order}:path==='/channels/ec/aftersale/getaftersaleorder'?{errcode:0,after_sale_order:data.after}:path==='/channels/ec/aftersale/getexchangeableskulist'?{errcode:0,...data.choices}:path==='/channels/ec/product/get'?{errcode:0,product:data.product}:path==='/channels/ec/order/deliverycompanylist/new/get'?{errcode:0,...data.carriers}:null;
      assert.ok(value,'HTTP fixture forbids all financial, buyer-send and unexpected paths: '+path);
      return numeric?new Response(JSON.stringify(value).replace(/"(\d{16,32})"/g,'$1'),{headers:{'Content-Type':'application/json'}}):Response.json(value);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,body,cookie='')=>{const response=await fetch(origin+'/api'+path,{method:body===undefined?'GET':'POST',headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};};
  const setup=await request('/access/status');const owner=await request('/access/setup',{setupToken:setup.data.setupToken,userId:'options_owner',displayName:'选项测试管理员',password:'synthetic-options-owner-password'});assert.equal(owner.status,201);
  const staff=await request('/access/users',{userId:'options_staff',displayName:'选项测试客服',password:'synthetic-options-staff-password'},owner.cookie);assert.equal(staff.status,201);
  const login=await request('/access/login',{userId:'options_staff',password:'synthetic-options-staff-password'});assert.equal(login.status,200);
  const account=await request('/accounts',{platform:'wechat',name:'售后选项隔离测试店'},owner.cookie);assert.equal(account.status,201);const aid=account.data.id;
  await request('/wechat/'+aid+'/setup',{},owner.cookie);
  const response=await fetch(origin+'/api/wechat/'+aid+'/config',{method:'PUT',headers:{'X-Local-Token':app.token,'Content-Type':'application/json',Cookie:owner.cookie},body:JSON.stringify({appId:'wx0123456789abcdef',appSecret:'syntheticOptionsSecret2026',relayUrl:'https://callback.example.com'})});assert.equal(response.status,200);
  app.wechat.ingest(aid,{ToUserName:'gh_options',FromUserName:data.order.openid,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-options-order',msg_type:'order_share',order_share:{order_id:ids.order}});
  const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  const snapshot=()=>JSON.stringify({conversations:app.db.prepare('SELECT * FROM conversations').all(),messages:app.db.prepare('SELECT * FROM messages').all(),outbox:app.db.prepare('SELECT * FROM wechat_outbox').all(),plans:app.db.prepare('SELECT * FROM aftersales_plans').all()});
  return {...app,request,data,calls,cid,owner:owner.cookie,staff:login.cookie,snapshot,setNumeric:()=>{numeric=true;}};
}

test('authenticated staff can read HTTP options in AI mode without write access or side effects',async t=>{
  const f=await httpFixture(t),base='/conversations/'+f.cid+'/aftersales';const before=f.snapshot();
  const body={kind:'exchange',orderId:ids.order,productId:ids.product,skuId:ids.sku};
  assert.equal((await f.request(base+'/options',body)).status,401);
  const result=await f.request(base+'/options',body,f.staff);assert.equal(result.status,200);assert.equal(result.data.skus[0].id,ids.next);assert.equal(result.data.skus[0].label,'颜色：黑色；尺码：L');
  const carriers=await f.request(base+'/options',{kind:'carriers',orderId:ids.order,aftersaleId:ids.after},f.staff);assert.equal(carriers.status,200);assert.equal(carriers.data.carriers[0].id,'ZTO');
  assert.equal(f.snapshot(),before);assert.equal((await f.request(base+'/execute',{planId:'not-a-plan',confirm:true},f.staff)).status,403);
  assert.equal(supportRouteAllowed('POST','/api'+base+'/options'),true);assert.equal(supportRouteAllowed('POST','/api'+base+'/execute'),false);
});

test('HTTP options preserve bare numeric uint64 product and SKU ids before generating labels',async t=>{
  const f=await httpFixture(t);f.setNumeric();const result=await f.request('/conversations/'+f.cid+'/aftersales/options',{kind:'exchange',orderId:ids.order,productId:ids.product,skuId:ids.sku},f.owner);
  assert.equal(result.status,200);assert.deepEqual(result.data.skus.map(row=>row.id),[ids.next,ids.unknown]);assert.equal(result.data.skus[0].label,'颜色：黑色；尺码：L');
  const detail=f.calls.find(call=>call.path==='/channels/ec/product/get');assert.deepEqual(detail.payload,{product_id:ids.product,data_type:1});
});
