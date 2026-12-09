import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const oid='374000000000046001',otherOid='374000000000046002',pid='100019597046',sid='32046',buyer='synthetic_order_price_buyer';
const question='为什么现在便宜了呢/:,@@',bargain='亲，已经是最优惠的价格了，薄利多销，建议先拍一件哦。';
async function fixture(t){
  let saved={},serial=0;const calls=[],sent=[],modelCalls=[],unexpected=[];
  const state={candidateIds:[],order:{order_id:oid,openid:buyer,status:20,create_time:Math.floor(Date.now()/1000)-86400,
    order_detail:{price_info:{order_price:19900},product_infos:[{product_id:pid,sku_id:sid,title:'合成价差测试外套',sku_cnt:1,real_price:19900,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:'M'}]}],delivery_info:{deliver_method:0,delivery_product_info:[],
      address_info:{user_name:'PRIVATE order buyer',tel_number:'PRIVATE phone',detail_info:'PRIVATE address'}},ext_info:{merchant_notes:'PRIVATE merchant memo'}}},
    product:{product_id:pid,status:5,title:'合成价差测试外套',spu_code:'09597',attrs:[],head_imgs:[],desc_info:{desc:'商品信息以当前数据为准。',imgs:[]},
      spu_deliver_info:{is_spu_range:0},skus:[{sku_id:sid,status:5,sku_code:'09597-米灰-M',sale_price:17900,stock_num:8,
        sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]}};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-order-price-model-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({host:url.hostname,path:url.pathname,body});
      if(url.hostname==='dashscope.aliyuncs.com'){
        modelCalls.push(body);
        if(state.allowGenericClarification)return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',reply:'您现在想查哪笔订单？告诉我款式或下单时间，我再核实。',sourceIds:[]})}}]});
        assert.fail('Order ownership and price verification must not use a paid-model guess');
      }
      const path=url.pathname;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-order-price-platform-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(path==='/channels/ec/order/list/get'){
        await state.onList?.(body);return Response.json(state.listResponse??{errcode:0,order_id_list:state.candidateIds,has_more:false,next_key:''});
      }
      if(path==='/channels/ec/order/get'){
        const order=body.order_id===state.order.order_id?state.order:state.orders?.[body.order_id];
        assert.ok(order,'Only explicit synthetic orders may be read');await state.onOrderRead?.(body.order_id);return Response.json({errcode:0,order});
      }
      if(path==='/channels/ec/product/get'){assert.equal(body.product_id,pid);assert.equal(body.data_type,1);return state.productError?Response.json({errcode:48001,errmsg:'PRIVATE product access denied'}):Response.json({errcode:0,product:state.product});}
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/order-price-test'});
      if(path==='/channels/ec/commkf/sendmsg'){assert.equal(body.msg_type,'text');sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-order-price-out-'+sent.length});}
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated order-price request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);if(!state.allowGenericClarification)assert.equal(modelCalls.length,0);});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成价差核实店'});
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticOrderPriceSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  app.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('price-bargain-must-not-send',JSON.stringify([question,'便宜','价格']),bargain,'inquiry',1,now(),now());
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_order_price',FromUserName:buyer,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',
      msg_id:'synthetic-order-price-in-'+(++serial),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();
  };
  const card=(id=oid)=>ingest({msg_type:'order_share',order_share:{order_id:id}});
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-order-price-history-'+(++serial),cid(),role,body,JSON.stringify(meta),now());
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());assert.ok(row);return {...row,meta:JSON.parse(row.meta)};};
  const flush=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const generate=async(text=question)=>{ingest(text);return flush();};
  const addSecondOrder=()=>{
    const order=structuredClone(state.order);order.order_id=otherOid;order.create_time-=86400;
    order.order_detail.price_info.order_price=22900;
    order.order_detail.product_infos=[{...structuredClone(state.order.order_detail.product_infos[0]),title:'04325合成价差测试裤子',sku_id:'32047',real_price:22900,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}]}];
    state.orders={...state.orders,[otherOid]:order};
    state.product.skus.push({...structuredClone(state.product.skus[0]),sku_id:'32047',sale_price:16900,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}]});
    return order;
  };
  return {...app,aid,state,calls,sent,cid,card,add,generate,flush,ingest,request,addSecondOrder};
}
function safe(reply){
  assert.equal(reply.meta.delivery,'sent');assert.notEqual(reply.body,bargain);assert.doesNotMatch(reply.body,/薄利多销|最优惠|先拍一件|建议.{0,4}拍|已退款|补差成功|保证退差价|PRIVATE/);
}

test('a price-change question searches buyer orders before asking for more detail or using a saved bargaining reply',async t=>{
  const f=await fixture(t),reply=await f.generate();safe(reply);assert.equal(reply.meta.action,'clarify');assert.match(reply.body,/订单卡|订单号/);
  const lists=f.calls.filter(call=>call.path==='/channels/ec/order/list/get');assert.ok(lists.length>0);
  assert.ok(lists.every(call=>call.body.openid===buyer));
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').length,0);assert.equal(f.calls.filter(call=>call.path==='/channels/ec/product/get').length,0);
});

test('an order card alone resumes the price question and reads this buyer order plus the current exact product SKU',async t=>{
  const f=await fixture(t);const initial=await f.generate();assert.equal(initial.meta.action,'clarify');f.card();const reply=await f.flush();safe(reply);
  assert.equal(reply.meta.action,'answer',reply.body);assert.doesNotMatch(reply.body,/发一下.*订单|提供.*订单卡片/);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'&&call.body.order_id===oid));
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pid));
  assert.equal(reply.meta.mode,'ai-order-price');assert.equal(reply.meta.orderPrice.accountId,f.aid);assert.equal(reply.meta.orderPrice.orderId,oid);
  const compared=reply.meta.orderPrice.products.find(row=>row.productId===pid&&row.skuId===sid);assert.ok(compared);
  assert.equal(compared.count,1);assert.equal(compared.paidCents,19900);assert.equal(compared.currentSalePriceCents,17900);assert.equal(compared.currentPriceVerified,true);
  assert.doesNotMatch(reply.body,/活动导致|因为优惠券|系统调价|肯定.*补差|自动.*退款/);
});

test('a buyer reminder reuses the already sent order card but freshly verifies its ownership and current price facts',async t=>{
  const f=await fixture(t);f.card();f.add('assistant','请发订单卡片或完整订单号。',{mode:'ai-order-price',action:'clarify',clarification:{kind:'order-price',question}});
  const reply=await f.generate('不是发你订单了吗');safe(reply);assert.equal(reply.meta.action,'answer',reply.body);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'&&call.body.order_id===oid));assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pid));
  assert.equal(reply.meta.mode,'ai-order-price');assert.equal(reply.meta.orderPrice.orderId,oid);
  assert.doesNotMatch(reply.body,/发一下.*订单|提供.*订单卡片/);
});

test('a recently acknowledged unique order card is freshly verified when the buyer then asks about its price change',async t=>{
  const f=await fixture(t);f.card();f.add('assistant','订单卡片收到了，您想了解什么？',{mode:'rule',action:'clarify'});
  const reply=await f.generate();safe(reply);assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.mode,'ai-order-price');
  assert.equal(reply.meta.orderPrice.orderId,oid);assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'&&call.body.order_id===oid));
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pid));assert.doesNotMatch(reply.body,/发一下.*订单|提供.*订单卡片/);
});

test('an old card across human or shopping-topic boundaries and multiple recent order cards cannot select an arbitrary order',async t=>{
  for(const boundary of ['human','shopping','multiple']){
    const f=await fixture(t);f.card();
    if(boundary==='human')f.add('human','这笔订单的问题已处理。');
    if(boundary==='shopping'){f.add('buyer','给我推荐一条裙子');f.add('assistant','您喜欢什么款式？',{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping'}});}
    if(boundary==='multiple')f.card('374000000000046002');
    const reply=await f.generate();safe(reply);assert.equal(reply.meta.action,'clarify',boundary);assert.match(reply.body,/订单卡|订单号|哪(?:一)?笔|哪(?:一)?个订单/);
    assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').length,0,boundary);
  }
});

test('an order card belonging to another buyer never authorizes paid-price disclosure or a current-price comparison',async t=>{
  const f=await fixture(t);await f.generate();f.state.order.openid='PRIVATE foreign buyer';f.card();const reply=await f.flush();safe(reply);
  assert.equal(reply.meta.action,'clarify');assert.doesNotMatch(reply.body,/199|179|便宜了20|PRIVATE/);assert.equal(f.calls.filter(call=>call.path==='/channels/ec/product/get').length,0);
});

test('multiple order lines preserve paid line totals and quantities rather than comparing a whole line against one unit',async t=>{
  const f=await fixture(t);const first=f.state.order.order_detail.product_infos[0];first.sku_cnt=2;first.real_price=39800;
  f.state.order.order_detail.product_infos.push({...structuredClone(first),sku_id:'32047',sku_cnt:1,real_price:10000,sku_attrs:[{attr_key:'尺码',attr_value:'L'}]});
  f.state.order.order_detail.price_info.order_price=49800;f.state.product.skus.push({...structuredClone(f.state.product.skus[0]),sku_id:'32047',sale_price:9000,
    sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:'L'}]});
  await f.generate();f.card();const reply=await f.flush();safe(reply);assert.equal(reply.meta.mode,'ai-order-price');assert.equal(reply.meta.action,'answer',reply.body);
  const products=reply.meta.orderPrice.products;assert.equal(products.length,2);const m=products.find(row=>row.skuId===sid),l=products.find(row=>row.skuId==='32047');assert.ok(m);
  assert.equal(m.count,2);assert.equal(m.paidCents,39800);assert.equal(m.currentSalePriceCents,17900);assert.equal(m.currentPriceVerified,true);
  assert.equal(l.count,1);assert.equal(l.paidCents,10000);assert.equal(l.currentSalePriceCents,9000);assert.equal(l.currentPriceVerified,true);
  assert.doesNotMatch(reply.body,/(?:便宜|差价|降价|降低).{0,8}(?:219|319)(?:\.00)?元/);
});

test('a larger order asks which line to compare, then freshly verifies only the selected exact SKU',async t=>{
  const f=await fixture(t),template=f.state.order.order_detail.product_infos[0],current=f.state.product.skus[0];
  f.state.order.order_detail.product_infos=['M','L','XL','2XL'].map((size,index)=>({...structuredClone(template),sku_id:String(32046+index),
    sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:size}]}));
  f.state.order.order_detail.price_info.order_price=79600;
  f.state.product.skus=['M','L','XL','2XL'].map((size,index)=>({...structuredClone(current),sku_id:String(32046+index),
    sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:size}]}));
  await f.generate();f.card();const choose=await f.flush();safe(choose);assert.equal(choose.meta.action,'clarify',choose.body);
  assert.equal(choose.meta.clarification.kind,'order-price');assert.equal(choose.meta.clarification.stage,'product');assert.equal(choose.meta.orderPrice.verified,true);
  const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length,reply=await f.generate('第二件');safe(reply);assert.equal(reply.meta.action,'answer',reply.body);
  assert.ok(f.calls.filter(call=>call.path==='/channels/ec/order/get').length>before,'A product choice requires a fresh owned-order read');
  const compared=reply.meta.orderPrice.products.find(row=>row.skuId==='32047');assert.ok(compared);assert.equal(compared.count,1);assert.equal(compared.paidCents,19900);
  assert.equal(compared.currentSalePriceCents,17900);assert.equal(compared.currentPriceVerified,true);
  assert.equal(reply.meta.orderPrice.products.some(row=>row.skuId!=='32047'&&row.currentPriceVerified),false);
});

test('missing, duplicate or inaccessible current SKUs do not support a claimed current sale price',async t=>{
  for(const scenario of ['missing','duplicate','unavailable']){
    const f=await fixture(t);if(scenario==='missing')f.state.product.skus[0].sku_id='999';
    if(scenario==='duplicate')f.state.product.skus.push(structuredClone(f.state.product.skus[0]));
    if(scenario==='unavailable')f.state.productError=true;
    await f.generate();f.card();const reply=await f.flush();safe(reply);assert.equal(reply.meta.mode,'ai-order-price',scenario);
    const compared=reply.meta.orderPrice.products.find(row=>row.skuId===sid);assert.ok(compared,scenario);assert.equal(compared.currentPriceVerified,false,scenario);
    assert.equal(compared.currentSalePriceCents,null,scenario);assert.doesNotMatch(reply.body,/179|便宜了20|降价20|差价20/);
  }
});

test('unpaid or cancelled orders do not claim a stale line price was paid even when an old payment timestamp remains',async t=>{
  for(const status of [10,250]){
    const f=await fixture(t);f.state.order.status=status;f.state.order.order_detail.pay_info={pay_time:Math.floor(Date.now()/1000)-60};
    await f.generate();f.card();const reply=await f.flush();safe(reply);assert.equal(reply.meta.mode,'ai-order-price');
    assert.doesNotMatch(reply.body,/199(?:\.00)?(?:元)?/);assert.equal(reply.meta.orderPrice.orderPaidCents,null,status);
    assert.equal(reply.meta.orderPrice.products.every(product=>product.paidCents===null),true,status);
  }
});

test('a malformed order line list cannot silently discard the invalid entry and disclose a supposedly verified comparison',async t=>{
  const f=await fixture(t);f.state.order.order_detail.product_infos.push(null);await f.generate();f.card();const reply=await f.flush();safe(reply);
  assert.equal(reply.meta.action,'clarify');assert.match(reply.body,/订单卡片|完整订单号/);assert.doesNotMatch(reply.body,/199|179/);
  assert.notEqual(reply.meta.orderPrice?.verified,true);assert.equal(f.calls.filter(call=>call.path==='/channels/ec/product/get').length,0);
});

test('an order lookup finishing after human takeover cannot append or send its stale automated comparison',async t=>{
  const f=await fixture(t);await f.generate();const sentBefore=f.sent.length,messagesBefore=f.db.prepare("SELECT COUNT(*) n FROM messages WHERE role='assistant'").get().n;
  let arrived,release,heldOnce=false;const reached=new Promise(resolve=>{arrived=resolve;});f.state.onOrderRead=()=>{
    if(heldOnce)return;heldOnce=true;arrived();return new Promise(resolve=>{release=resolve;});
  };
  f.card();const pending=f.flush();await Promise.race([reached,pending.then(()=>assert.equal(heldOnce,true,'The price workflow must perform the owned order read before takeover'))]);
  try{
    f.db.prepare("UPDATE conversations SET mode='human',version=version+1 WHERE id=?").run(f.cid());release();await pending;
    assert.equal(f.sent.length,sentBefore);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM messages WHERE role='assistant'").get().n,messagesBefore);
  }finally{release?.();await pending;}
});

test('a unique owned order is automatically found and priced without any buyer order card',async t=>{
  const f=await fixture(t);f.state.candidateIds=[oid];const reply=await f.generate();safe(reply);
  assert.equal(reply.meta.mode,'ai-order-price');assert.equal(reply.meta.action,'answer',reply.body);
  assert.equal(reply.meta.orderPrice.orderId,oid);assert.equal(reply.meta.orderPrice.accountId,f.aid);
  assert.equal(reply.meta.orderPrice.products[0].paidCents,19900);assert.equal(reply.meta.orderPrice.products[0].currentSalePriceCents,17900);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/list/get'&&call.body.openid===buyer));
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'&&call.body.order_id===oid));
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE role='buyer' AND json_extract(meta,'$.msgType')='order_share'").get().n,0);
  assert.doesNotMatch(reply.body,/发一下.*订单|提供.*订单卡片|请发.*订单/);
});

test('multiple automatically found orders ask the buyer to choose rather than quoting an arbitrary order price',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[oid,otherOid];const choices=await f.generate();safe(choices);
  assert.equal(choices.meta.mode,'ai-order-price');assert.equal(choices.meta.action,'clarify');assert.equal(choices.meta.clarification.stage,'order');
  assert.deepEqual(choices.meta.buyerOrderSelection.orders.map(order=>order.id),[oid,otherOid]);
  assert.match(choices.body,/04325合成价差测试裤子/);assert.match(choices.body,/黑色/);assert.match(choices.body,/第2单|序号/);
  assert.doesNotMatch(choices.body,/199(?:\.00)?元|229(?:\.00)?元|179(?:\.00)?元|169(?:\.00)?元/);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/product/get'),false);
  const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
  const reply=await f.generate('第2单');safe(reply);assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.orderPrice.orderId,otherOid);
  assert.ok(f.calls.filter(call=>call.path==='/channels/ec/order/get').length>before);
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').at(-1).body.order_id,otherOid);
  assert.equal(reply.meta.orderPrice.products[0].skuId,'32047');assert.equal(reply.meta.orderPrice.products[0].paidCents,22900);
  assert.equal(reply.meta.orderPrice.products[0].currentSalePriceCents,16900);
});

test('a style-number price question uniquely selects the matching owned order and its exact SKU',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[oid,otherOid];
  const reply=await f.generate('04325那款现在怎么便宜了');safe(reply);
  assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.orderPrice.orderId,otherOid);
  assert.equal(reply.meta.orderPrice.products[0].skuId,'32047');assert.equal(reply.meta.orderPrice.products[0].paidCents,22900);
  assert.equal(reply.meta.orderPrice.products[0].currentSalePriceCents,16900);
});

test('a bare number after the price order list selects only that owned order for a fresh comparison',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[oid,otherOid];const choices=await f.generate();assert.equal(choices.meta.clarification.stage,'order');
  const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
  const reply=await f.generate('2');safe(reply);assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.orderPrice.orderId,otherOid);
  const fresh=f.calls.filter(call=>call.path==='/channels/ec/order/get').slice(before);assert.ok(fresh.length>=1);assert.ok(fresh.every(call=>call.body.order_id===otherOid));
  assert.equal(reply.meta.orderPrice.products[0].skuId,'32047');assert.equal(reply.meta.orderPrice.products[0].paidCents,22900);
});

test('unavailable order discovery never claims the buyer did not order or fabricates a price comparison',async t=>{
  const f=await fixture(t);f.state.listResponse={errcode:48001,errmsg:'PRIVATE list unavailable'};
  const reply=await f.generate();safe(reply);assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.clarification.stage,'order');
  assert.equal(reply.meta.buyerOrderSelection.searchComplete,false);assert.equal(reply.meta.buyerOrderSelection.truncated,true);
  assert.doesNotMatch(reply.body,/没有订单|未下单|没下单|未找到.*订单|没有找到.*订单|199|179/);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/product/get'||call.path==='/channels/ec/order/get'),false);
});

test('foreign list candidates cannot disclose their item summaries or authorize a price comparison',async t=>{
  const f=await fixture(t),other=f.addSecondOrder();other.openid='PRIVATE foreign buyer';other.order_detail.product_infos[0].title='PRIVATE foreign product';
  f.state.candidateIds=[oid,otherOid];const reply=await f.generate();safe(reply);assert.equal(reply.meta.action,'clarify');
  assert.deepEqual(reply.meta.buyerOrderSelection.orders.map(order=>order.id),[oid]);assert.equal(reply.meta.buyerOrderSelection.searchComplete,false);
  assert.equal(JSON.stringify(reply).includes(otherOid),false);assert.doesNotMatch(JSON.stringify(reply),/PRIVATE/);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/product/get'),false);
});

test('a price order-choice ordinal is not reused across an intervening human or shopping topic',async t=>{
  for(const boundary of ['human','shopping']){
    const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[oid,otherOid];const choices=await f.generate();
    assert.equal(choices.meta.clarification.stage,'order');
    if(boundary==='human')f.add('human','这笔价格咨询先结束，我们换一个话题。');
    else{f.add('buyer','另外给我推荐一条裙子');f.add('assistant','您喜欢什么风格的裙子？',{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping'}});}
    // A new-topic clarification may use the ordinary assistant; only the
    // trusted price workflow must remain free of model-based price guesses.
    f.state.allowGenericClarification=true;
    const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
    const reply=await f.generate('第2单');safe(reply);assert.notEqual(reply.meta.orderPrice?.orderId,otherOid,boundary);
    assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').length,before,boundary);
    assert.doesNotMatch(reply.body,/199|229|179|169/);
  }
});
