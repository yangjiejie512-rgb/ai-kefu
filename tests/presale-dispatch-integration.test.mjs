import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const pid='100019597001',otherPid='100019598001',question='我现在下单什么时候能发货？';
const deferred='亲您稍等这边帮您看看库存有没有现货，有的话您拍下给您第一时间发出！';
const variant=(id,size,color='米灰')=>({sku_id:id,status:5,stock_num:999,
  sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码',attr_value:size}],
  sku_deliver_info:{stock_type:0,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:0,presale_end_time:0}});
const product=(id,code,skus)=>({product_id:id,status:5,title:code+' 合成冬季休闲外套',spu_code:code,attrs:[],head_imgs:[],
  size_chart:{enable:false},desc_info:{desc:'商品参数以当前页面为准。',imgs:[]},spu_deliver_info:{is_spu_range:0},skus});

// Genuine callback ingestion, app preview and outbox delivery are exercised in
// memory. Every platform/model request is intercepted; all credentials are fake.
async function fixture(t,{fixed=true}={}){
  let saved={},serial=0;const calls=[],sent=[],models=[],unexpected=[];
  const products=new Map([[pid,product(pid,'09597',['M','L','XL','2XL'].map((size,index)=>variant(String(32001+index),size)))],
    [otherPid,product(otherPid,'09598',[variant('33001','XL','黑色')])]]);
  const state={products,stockError:false,stock:new Map([...products.values()].map(value=>[value.product_id,new Map(value.skus.map(row=>[row.sku_id,8]))]))};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-dispatch-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path,body});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-dispatch-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/product/get'){
        assert.equal(body.data_type,1);assert.ok(products.has(body.product_id));return Response.json({errcode:0,product:structuredClone(products.get(body.product_id))});
      }
      if(path==='/channels/ec/product/stock/batchget'){
        assert.equal(body.stock_type,0);assert.equal(body.product_id.length,1);const id=body.product_id[0];assert.ok(products.has(id));
        if(state.stockError)return Response.json({errcode:48001,errmsg:'synthetic inventory permission unavailable'});
        return Response.json({errcode:0,data:{spu_stock_list:[{product_id:id,sku_stock:products.get(id).skus.map(row=>({sku_id:row.sku_id,
          normal_stock_num:state.stock.get(id).get(row.sku_id),total_stock_num:999}))}]}});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/dispatch-'+body.product_id});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/order/get')return Response.json({errcode:0,order:{order_id:body.order_id,openid:'synthetic_dispatch_buyer',status:20,
        order_detail:{product_infos:[{product_id:pid,sku_id:'32001',title:'09597 合成冬季休闲外套',sku_cnt:1}],delivery_info:{deliver_method:0,delivery_product_info:[]}}}});
      if(path==='/channels/ec/commkf/sendmsg'){
        assert.equal(body.msg_type,'text');sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-dispatch-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){models.push(body);assert.fail('Prospective dispatch must query current stock without a paid-model placeholder');}
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated dispatch request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);assert.equal(models.length,0);});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成发货咨询隔离店'});
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticDispatchSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const stamp=now();if(fixed)app.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('deferred-dispatch-fixed',JSON.stringify([question]),deferred,'exact',1,stamp,stamp);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_dispatch',FromUserName:'synthetic_dispatch_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-dispatch-in-'+(++serial),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();
  };
  const card=(id=pid)=>ingest({msg_type:'product_share',product_share:{product_id:id}});
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-dispatch-history-'+(++serial),cid(),role,body,JSON.stringify(meta),now());
  const known=(id=pid)=>{card(id);add('assistant','您想了解这款哪方面的信息？',{action:'clarify',mode:'rule'});};
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(text=question)=>{ingest(text);await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const inventoryReads=()=>calls.filter(value=>value.path==='/channels/ec/product/stock/batchget');
  return {...app,aid,state,calls,sent,models,request,cid,ingest,card,known,add,latest,generate,inventoryReads};
}
function assertDispatch(f,reply,id=pid){
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.ok(['answer','clarify'].includes(reply.meta.action),reply.body);assert.equal(reply.meta.delivery,'sent');
  assert.equal(reply.meta.productStock.inquiry,'dispatch');assert.equal(reply.meta.productStock.dispatchDateVerified,false);
  assert.ok(f.inventoryReads().some(value=>value.body.product_id[0]===id),'A fresh dedicated inventory request must actually occur');
  assert.ok(reply.meta.sources.some(source=>source.accountId===f.aid&&source.nativeProductId===id));
  assert.notEqual(reply.body,deferred);assert.notEqual(reply.meta.fixedReplyId,'deferred-dispatch-fixed');
  assert.doesNotMatch(reply.body,/第一时间发出|我帮您看看库存|我去查一下|今天(?:一定|保证|肯定|可以).{0,8}发|明天(?:一定|保证|肯定|可以).{0,8}发/);
}
function assertSpecificationPrompt(reply){
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.action,'clarify',reply.body);assert.equal(reply.meta.delivery,'sent');
  assert.equal(reply.meta.productStock.inquiry,'dispatch');assert.equal(reply.meta.productStock.dispatchDateVerified,false);
  assert.deepEqual(reply.meta.productStock.missingDimensions,['size']);assert.match(reply.body,/尺码|多大码/);
  assert.doesNotMatch(reply.body,/什么颜色|哪个颜色|颜色和尺码|颜色或尺码|第一时间发出|有可售库存|当前有现货|保证.*发/);
  assert.notEqual(reply.body,deferred);assert.notEqual(reply.meta.fixedReplyId,'deferred-dispatch-fixed');
}

test('the exact 09597 dispatch inquiry selects its specification before querying facts instead of sending the saved deferred promise',async t=>{
  const f=await fixture(t);f.known();assertSpecificationPrompt(await f.generate());
  const before=f.inventoryReads().length,reply=await f.generate('米灰M码');assertDispatch(f,reply);
  assert.ok(f.inventoryReads().length>before,'The selected specification must cause a fresh dedicated inventory read');
  assert.deepEqual(reply.meta.productStock.matchingSkuIds,['32001']);assert.equal(reply.meta.action,'answer');
});

test('a size answer after dispatch clarification rechecks the selected current size and retains the original inquiry',async t=>{
  const f=await fixture(t);f.known();assertSpecificationPrompt(await f.generate());
  f.state.stock.get(pid).set('32002',0);const before=f.inventoryReads().length,reply=await f.generate('L码');assertDispatch(f,reply);
  assert.ok(f.inventoryReads().length>before);assert.deepEqual(reply.meta.productStock.matchingSkuIds,['32002']);
  assert.match(reply.body,/L/);assert.match(reply.body,/库存为\s*0|库存.{0,5}0|售罄|没有可售库存|暂无现货|没有现货|无货/);assert.doesNotMatch(reply.body,/有可售库存|标为现货.*有/);
});

test('recent buyer size context is used without repeating an already provided specification',async t=>{
  const f=await fixture(t);f.known();f.ingest('我想要米灰M码');f.add('assistant','已记下这个规格。',{mode:'product-stock',action:'answer',clarification:{kind:'product-stock',nativeProductId:pid}});
  const reply=await f.generate();assertDispatch(f,reply);assert.deepEqual(reply.meta.productStock.matchingSkuIds,['32001']);
  assert.match(reply.body,/米灰.*M/);assert.doesNotMatch(reply.body,/要什么尺码|哪个尺码|选择尺码/);
});

test('a newer product card replaces the previous product and its old color-size context',async t=>{
  const f=await fixture(t);f.known();f.ingest('米灰M码');f.add('assistant','已记下。',{action:'answer'});f.known(otherPid);
  const reply=await f.generate();assertDispatch(f,reply,otherPid);assert.deepEqual(reply.meta.productStock.matchingSkuIds,['33001']);
  assert.match(reply.body,/黑色.*XL/);assert.ok(reply.meta.sources.every(source=>source.nativeProductId!==pid));
});

test('a live inventory permission failure does not reuse old positive product snapshot quantities',async t=>{
  const f=await fixture(t);f.known();assertSpecificationPrompt(await f.generate());
  f.state.stockError=true;const before=f.inventoryReads().length,reply=await f.generate('米灰M码');assertDispatch(f,reply);
  assert.ok(f.inventoryReads().length>before,'Permission failure must come from a new lookup after the buyer selected the SKU');
  assert.equal(reply.meta.productStock.stockVerified,false);assert.doesNotMatch(reply.body,/有可售库存|标为现货|999/);
});

test('an actual presale policy is read for the chosen SKU without promising an actual dispatch date',async t=>{
  const f=await fixture(t);f.known();const sku=f.state.products.get(pid).skus[0];sku.sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7,presale_end_time:0};
  const reply=await f.generate('米灰M码现在下单什么时候能发货');assertDispatch(f,reply);
  assert.equal(reply.meta.productStock.dispatchRuleVerified,true);assert.match(reply.body,/(?:付款|支付).{0,8}7.{0,2}天.{0,4}内/);assert.match(reply.body,/预售/);
});

test('without a known product the deferred fixed reply cannot replace asking which product to verify',async t=>{
  const f=await fixture(t),reply=await f.generate();
  assert.equal(reply.meta.action,'clarify');assert.match(reply.body,/哪(?:一)?款|商品卡片|款号/);assert.equal(f.inventoryReads().length,0);
  assert.notEqual(reply.body,deferred);assert.doesNotMatch(reply.body,/第一时间发出/);
});

test('a product card supplied after the missing-product question resumes the original dispatch lookup',async t=>{
  const f=await fixture(t),first=await f.generate();assert.equal(first.meta.action,'clarify');assert.match(first.body,/哪(?:一)?款|商品卡片|款号/);
  const cid=f.card();await f.wechat.generate(cid);await f.wechat.sync();const specification=f.latest();assertSpecificationPrompt(specification);
  assert.match(specification.meta.clarification.question,/我现在下单什么时候能发货/);
  const before=f.inventoryReads().length,reply=await f.generate('米灰L码');assertDispatch(f,reply);
  assert.ok(f.inventoryReads().length>before);assert.deepEqual(reply.meta.productStock.matchingSkuIds,['32002']);
});

test('an already placed order verifies its purchased SKU before stock and never borrows the current prospective product or another positive size',async t=>{
  const f=await fixture(t);f.known(otherPid);f.state.stock.get(pid).set('32001',0);
  assert.ok(f.state.stock.get(otherPid).get('33001')>0);assert.ok(f.state.stock.get(pid).get('32002')>0);
  const before=f.calls.length,reply=await f.generate('订单号374000000000088001，我已经下单了，什么时候发货？'),calls=f.calls.slice(before);
  assert.equal(reply.meta.mode,'ai-logistics');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.delivery,'sent');assert.notEqual(reply.meta.productStock?.inquiry,'dispatch');
  const orderIndex=calls.findIndex(value=>value.path==='/channels/ec/order/get');assert.ok(orderIndex>=0,'Existing orders must be checked before their exact product or inventory');
  const productReads=calls.filter(value=>value.path==='/channels/ec/product/get'),inventoryReads=calls.filter(value=>value.path==='/channels/ec/product/stock/batchget');
  assert.ok(productReads.length);assert.ok(inventoryReads.length);
  for(const read of productReads){assert.equal(read.body.product_id,pid);assert.ok(calls.indexOf(read)>orderIndex);}
  for(const read of inventoryReads){assert.deepEqual(read.body.product_id,[pid]);assert.ok(calls.indexOf(read)>orderIndex);}
  assert.deepEqual(reply.meta.orderDispatch.products.map(value=>({product:value.nativeProductId,sku:value.nativeSkuId,onlineStock:value.onlineStock})),[{product:pid,sku:'32001',onlineStock:0}]);
  const stockSource=reply.meta.sources.find(source=>source.source==='wechat-product-stock');assert.equal(stockSource.nativeProductId,pid);assert.deepEqual(stockSource.matchingSkuIds,['32001']);
  assert.equal(reply.meta.orderDispatch.products[0].merchantDispatchPolicy,undefined);assert.notEqual(reply.meta.fixedReplyId,'deferred-dispatch-fixed');
  assert.doesNotMatch(reply.body,/第一时间发出|标为现货|预计明天|付款后.{0,8}天/);
});

test('a human reception boundary prevents a new dispatch question from reviving the older product card',async t=>{
  const f=await fixture(t);f.known();f.add('human','人工已处理上一款问题。');const reply=await f.generate();
  assert.equal(f.inventoryReads().length,0);assert.equal(reply.meta.action,'clarify');assert.match(reply.body,/哪(?:一)?款|商品卡片|款号/);
  assert.notEqual(reply.body,deferred);
});
