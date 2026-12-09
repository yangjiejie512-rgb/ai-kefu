import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const buyerId='synthetic-followup-buyer',orderId='3700000000000000055',orderProductId='790010',greenSku='820001',blackSku='820002';
const firstRecommendation='我这边东北冬天嘎嘎冷，推荐一款特别保暖的棉服';
const photo=id=>'https://mmecimage.cn/synthetic-followup-dispatch/'+id+'.jpg';
function warmProduct(id,style){return {product_id:id,spu_code:style,title:style+' 冬季加厚保暖棉服',status:5,head_imgs:[photo(id)],
  attrs:[{attr_key:'适用季节',attr_value:'冬季'},{attr_key:'厚薄',attr_value:'加厚'},{attr_key:'填充物',attr_value:'100%聚酯纤维'}],
  desc_info:{desc:'冬季加厚款，填充物为聚酯纤维。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},
  skus:[{sku_id:id+'1',status:5,sku_code:style+'-黑-M',sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]};}

// Synthetic callbacks and all outgoing requests are intercepted; this file
// never opens the production database or contacts a real buyer or supplier.
async function fixture(t,{recommendations=2,orders=[orderId]}={}){
  let secrets={},serial=0;const calls=[],sent=[],models=[];
  const products=new Map([warmProduct('780001','49997'),warmProduct('780002','49998')].map(value=>[value.product_id,value]));
  const selectedProduct=warmProduct(orderProductId,'09597');selectedProduct.skus=[
    {sku_id:greenSku,status:5,sku_code:'09597-绿-L',sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'L'}],sku_deliver_info:{stock_type:0}},
    {sku_id:blackSku,status:5,sku_code:'09597-黑-M',sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}},
  ];products.set(orderProductId,selectedProduct);
  const created=Math.floor(Date.now()/1000)-86400,state={orders:[...orders],stock:{[greenSku]:0,[blackSku]:8},
    order:{order_id:orderId,openid:buyerId,status:20,create_time:created,order_detail:{product_infos:[{product_id:orderProductId,sku_id:greenSku,title:'合成待发货棉服',sku_cnt:1,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'L'}]}],pay_info:{pay_time:created+60},
      delivery_info:{deliver_method:0,delivery_product_info:[],address_info:{user_name:'PRIVATE-RECEIVER',tel_number:'PRIVATE-PHONE',detail_info:'PRIVATE-ADDRESS'}}}}};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-followup-dispatch-model',wechatDebounceMs:1000000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path,body});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-followup-dispatch-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get'){const ids=['780001','780002'].slice(0,recommendations);return Response.json({errcode:0,product_ids:ids,next_key:'',total_num:ids.length});}
      if(path==='/channels/ec/product/get'){assert.equal(body.data_type,1);assert.ok(products.has(body.product_id));return Response.json({errcode:0,product:structuredClone(products.get(body.product_id))});}
      if(path==='/channels/ec/product/stock/batchget'){
        assert.equal(body.stock_type,0);assert.deepEqual(body.product_id,[orderProductId]);return Response.json({errcode:0,data:{spu_stock_list:[{product_id:orderProductId,
          sku_stock:selectedProduct.skus.map(sku=>({sku_id:sku.sku_id,normal_stock_num:state.stock[sku.sku_id]}))}]}});
      }
      if(path==='/channels/ec/order/list/get'){assert.equal(body.openid,buyerId);return Response.json({errcode:0,order_id_list:state.orders,has_more:false,next_key:''});}
      if(path==='/channels/ec/order/get'){assert.equal(body.order_id,orderId);return Response.json({errcode:0,order:structuredClone(state.order)});}
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-followup-out-'+sent.length});}
      if(url.hostname==='dashscope.aliyuncs.com'){models.push(body);assert.fail('A shopping continuation or verified dispatch query must not fall through to a paid generic model');}
      assert.fail('Unexpected isolated followup request '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;};
  const {id:aid}=await request('/accounts','POST',{name:'合成推荐与发货续问隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticFollowupDispatchSecret',relayUrl:'https://followup-callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});app.wechat.catalog.start(aid);await app.wechat.catalog.wait(aid);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyerId)?.conversation_id;
  const ingest=(body,extra={})=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_followup',FromUserName:buyerId,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',
    msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'synthetic-followup-in-'+(++serial),text:{content:body},...extra});return cid();};
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(body,extra)=>{ingest(body,extra);await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const addFixed=()=>app.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('wrong-live-stock-template',JSON.stringify(['直播不是讲的现货嘛']),
    '亲这款是现货，有的话您拍下给您第一时间发出！','exact',1,now(),now());
  return {...app,aid,state,products,calls,sent,models,cid,ingest,latest,generate,request,addFixed};
}

test('a genuinely delivered 49997 recommendation followed by 就一款吗 sends another matching style instead of generic human handoff',async t=>{
  const f=await fixture(t),first=await f.generate(firstRecommendation);assert.equal(first.meta.mode,'product-recommendation');assert.equal(first.meta.delivery,'sent');assert.equal(first.meta.productCard.id,'780001');
  const before=f.sent.length,followup=await f.generate('就一款吗');assert.equal(followup.meta.mode,'product-recommendation');assert.equal(followup.meta.action,'answer');assert.equal(followup.meta.delivery,'sent');
  assert.equal(followup.meta.productCard.id,'780002');assert.equal(followup.meta.recommendation.preferences.warmth,'high');assert.equal(followup.meta.handoffCategory,undefined);
  assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text','product_share']);assert.equal(f.models.length,0);
});

test('when the fresh complete catalog has no other match the single-style followup answers without repeating the card or transferring to human',async t=>{
  const f=await fixture(t,{recommendations:1});await f.generate(firstRecommendation);const before=f.sent.length,reads=f.calls.length,followup=await f.generate('就一款吗？还有吗？');
  assert.equal(followup.meta.mode,'product-recommendation');assert.equal(followup.meta.action,'answer');assert.equal(followup.meta.delivery,'sent');assert.equal(followup.meta.productCard,undefined);assert.equal(followup.meta.recommendation.searchComplete,true);
  assert.match(followup.body,/目前|这次/);assert.match(followup.body,/暂时|暂未|暂没/);assert.doesNotMatch(followup.body,/人工|全店只有|店铺只有/);
  assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text']);assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(followup.id).status,'sent');
  assert.ok(f.calls.slice(reads).some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id==='780001'));assert.equal(f.models.length,0);
});

test('live ready-stock wording inside a not-shipped query verifies the owned order and its exact green-L SKU rather than using another positive SKU',async t=>{
  const f=await fixture(t),reply=await f.generate('直播说是现货，咋没发货？');assert.equal(reply.meta.mode,'ai-logistics');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.delivery,'sent');
  assert.equal(reply.meta.logistics.orderId,orderId);assert.match(reply.body,/待发货|尚未发货|还未发货/);assert.match(reply.body,/绿色.*L/);
  const inspected=reply.meta.orderDispatch.products;assert.equal(inspected.length,1);assert.equal(inspected[0].nativeProductId,orderProductId);assert.equal(inspected[0].nativeSkuId,greenSku);
  assert.equal(inspected[0].onlineStock,0);assert.equal(inspected[0].warehouseAvailable,null,'An unconfigured warehouse is unknown, not zero or the black-M quantity');
  assert.match(reply.body,/未核实.{0,16}现货|还没查实是否有现货|发货时间.{0,20}未.{0,5}核实/);
  const source=reply.meta.sources.find(row=>row.source==='wechat-product-stock');assert.deepEqual(source.matchingSkuIds,[greenSku]);assert.match(source.body,/库存.{0,3}0/);
  assert.doesNotMatch(reply.body,/有现货.{0,8}(?:马上|明天|第一时间)|已催|已通知|仓库繁忙|已经发货/);assert.equal(f.state.stock[greenSku],0);assert.ok(f.state.stock[blackSku]>0);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'));assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/stock/batchget'));assert.equal(f.models.length,0);assert.equal(JSON.stringify(reply).includes('PRIVATE-'),false);
});

test('an order-card supplement completes the pending shipment question without repeating the request or falling into a product inventory template',async t=>{
  const f=await fixture(t,{orders:[]}),first=await f.generate('直播说是现货，咋没发货？');assert.equal(first.meta.action,'clarify');assert.equal(first.meta.clarification.kind,'logistics');
  const reply=await f.generate('',{msg_type:'order_share',order_share:{order_id:orderId}});assert.equal(reply.meta.mode,'ai-logistics');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.logistics.orderId,orderId);
  assert.doesNotMatch(reply.body,/请发.{0,10}订单|想咨询订单什么|人工/);assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/stock/batchget'));assert.equal(f.models.length,0);
});

test('after human handling and return-to-AI an owned historical order plus 直播不是讲的现货嘛 is reverified instead of choosing the old fixed reply',async t=>{
  const f=await fixture(t);f.addFixed();f.ingest('我要核对这笔订单');
  await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'human'});f.ingest('',{msg_type:'order_share',order_share:{order_id:orderId}});
  await f.request('/conversations/'+f.cid()+'/messages','POST',{role:'human',body:'已收到订单卡片，继续核实。'});await f.wechat.sync();
  await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'ai'});const before=f.calls.length,reply=await f.generate('直播不是讲的现货嘛');
  assert.equal(reply.meta.mode,'ai-logistics');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.logistics.orderId,orderId);assert.notEqual(reply.meta.fixedReplyId,'wrong-live-stock-template');
  assert.ok(f.calls.slice(before).some(call=>call.path==='/channels/ec/order/get'));assert.ok(f.calls.slice(before).some(call=>call.path==='/channels/ec/product/stock/batchget'));
  assert.doesNotMatch(reply.body,/有的话您拍下|第一时间发出|请发.{0,10}订单/);assert.equal(f.models.length,0);
});

test('an unowned order card is never inspected for stock or disclosed as the current buyer order',async t=>{
  const f=await fixture(t,{orders:[]});f.state.order.openid='synthetic-foreign-buyer';
  const reply=await f.generate('直播说是现货，咋没发货？',{msg_type:'order_share',order_share:{order_id:orderId}});
  assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.logistics?.orderId,undefined);assert.equal(f.calls.some(call=>call.path==='/channels/ec/product/stock/batchget'),false);assert.equal(JSON.stringify(reply).includes('PRIVATE-'),false);
});

test('an actual refund operation or invoice request still takes human priority over read-only dispatch inspection',async t=>{
  for(const [question,category]of [['还没发货，帮我退款','after-sales'],['直播不是讲的现货嘛，帮我开发票','invoice']]){
    const f=await fixture(t),before=f.calls.length,reply=await f.generate(question);assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);assert.equal(reply.meta.handoffBlocking,true);
    assert.equal(f.calls.slice(before).some(call=>call.path==='/channels/ec/order/get'||call.path==='/channels/ec/product/stock/batchget'),false);assert.equal(f.models.length,0);
  }
});
