import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now,readSettings} from '../server/store.mjs';
import {approvedDispatchPolicy} from '../server/product-dispatch-policy.mjs';

const pid='100019921047',sid='32047',oid='374000000000047001',buyer='synthetic_turn_context_buyer';
const product={product_id:pid,status:5,title:'49921 合成冬季休闲裤',spu_code:'49921',attrs:[],head_imgs:[],
  desc_info:{desc:'合成商品当前资料。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},
  skus:[{sku_id:sid,status:5,sku_code:'49921-黑色-M',sale_price:17900,stock_num:999,
    sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]};
const order={order_id:oid,openid:buyer,status:20,create_time:Math.floor(Date.now()/1000)-3600,
  order_detail:{price_info:{order_price:19900},product_infos:[{product_id:pid,sku_id:sid,title:product.title,sku_cnt:1,real_price:19900,
    sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}]}],delivery_info:{deliver_method:0,delivery_product_info:[],
    address_info:{user_name:'PRIVATE buyer',detail_info:'PRIVATE address',tel_number:'PRIVATE phone'}}}};

// In-memory callback-to-outbox fixture. All external requests are intercepted;
// it has no real tokens, credentials, model calls, ERP writes or buyer sends.
async function fixture(t,{mapping=false}={}){
  let serial=0,saved={};const calls=[],sent=[],models=[],unexpected=[];
  const state={product:structuredClone(product),quantity:8};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-turn-context-model-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path,body});
      if(url.hostname==='dashscope.aliyuncs.com'){models.push(body);assert.fail('These turn-context repairs must not use a model guess');}
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-turn-context-platform-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/order/get'){assert.equal(body.order_id,oid);return Response.json({errcode:0,order});}
      if(path==='/channels/ec/product/get'){assert.equal(body.product_id,pid);assert.equal(body.data_type,1);return Response.json({errcode:0,product:state.product});}
      if(path==='/channels/ec/product/stock/batchget'){
        assert.deepEqual(body.product_id,[pid]);assert.equal(body.stock_type,0);
        return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:state.product.skus.map(sku=>({sku_id:sku.sku_id,normal_stock_num:state.quantity,total_stock_num:999}))}]}});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/turn-context'});
      if(path==='/channels/ec/commkf/sendmsg'){assert.equal(body.msg_type,'text');sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-turn-context-out-'+sent.length});}
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated turn-context request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);assert.equal(models.length,0);});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成会话上下文隔离店'});
  if(mapping)app.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(app.db),merchantDispatchPolicy:approvedDispatchPolicy([aid])}));
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticTurnContextSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_turn_context',FromUserName:buyer,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',
      msg_id:'synthetic-turn-context-in-'+(++serial),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();
  };
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-turn-context-history-'+(++serial),cid(),role,body,JSON.stringify(meta),now());
  const orderCard=()=>ingest({msg_type:'order_share',order_share:{order_id:oid}});
  const knownProduct=async()=>{
    ingest({msg_type:'product_share',product_share:{product_id:pid}});await app.wechat.readProduct(aid,pid);
    add('assistant','这款商品卡片收到了，您想了解什么？',{mode:'rule',action:'clarify'});
  };
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());assert.ok(row);return {...row,meta:JSON.parse(row.meta)};};
  const flush=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const generate=async(text)=>{ingest(text);return flush();};
  const reads=path=>calls.filter(call=>call.path===path);
  return {...app,state,aid,cid,calls,sent,models,ingest,add,orderCard,knownProduct,flush,generate,reads};
}
function safe(reply){assert.equal(reply.meta.delivery,'sent');assert.doesNotMatch(reply.body,/PRIVATE|已催(?:促)?仓库|已经催(?:促)?仓库|已通知仓库|已(?:经)?安排发货|第一时间(?:发|寄)|保证.*(?:今天|明天).*发/);}
function dispatch(f,reply){
  safe(reply);assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.productStock.inquiry,'dispatch');assert.notEqual(reply.meta.action,'handoff');
  assert.equal(reply.meta.productStock.dispatchDateVerified,false);assert.ok(reply.meta.sources.some(source=>source.accountId===f.aid&&source.nativeProductId===pid));
  assert.doesNotMatch(reply.body,/订单卡片|完整订单号|已经发货|已发货|已签收/);
}

test('an order card with no question asks what to consult without a model call, speculative lookup or handoff',async t=>{
  const f=await fixture(t);f.orderCard();const reply=await f.flush();safe(reply);assert.equal(reply.meta.action,'clarify');
  assert.match(reply.body,/订单.*(?:什么|哪|咨询)|想(?:问|咨询|了解)/);assert.doesNotMatch(reply.body,/人工|稍等|需要进一步核实|已发货|尚未发货/);
  assert.equal(f.calls.some(call=>/\/order\//.test(call.path)),false);assert.equal(f.models.length,0);
});

test('a standalone order card still completes a pending explicit logistics or price query',async t=>{
  for(const question of ['我的快递怎么还没到？','为什么现在便宜了呢/:,@@']){
    const f=await fixture(t),first=await f.generate(question);assert.equal(first.meta.action,'clarify');f.orderCard();const reply=await f.flush();safe(reply);
    assert.equal(reply.meta.action,'answer',reply.body);assert.ok(f.reads('/channels/ec/order/get').some(call=>call.body.order_id===oid));
    assert.doesNotMatch(reply.body,/您想咨询.*什么|您想了解.*什么/);
  }
});

test('pure thanks ends a soft logistics clarification with a short acknowledgment instead of asking for the order again',async t=>{
  const f=await fixture(t),first=await f.generate('我的快递怎么还没到？');assert.equal(first.meta.action,'clarify');
  const before=f.calls.length,reply=await f.generate('谢谢啦');safe(reply);assert.equal(reply.meta.action,'answer');
  assert.match(reply.body,/不客气|不用谢|应该的/);assert.ok(reply.body.length<=30,reply.body);assert.doesNotMatch(reply.body,/订单|快递|人工|发货|咨询什么|什么问题/);
  assert.equal(f.calls.slice(before).some(call=>/\/order\//.test(call.path)),false);
});

test('already exchanged goods with a dispatch request and thanks are not treated as a new exchange operation',async t=>{
  const f=await fixture(t),reply=await f.generate('亲，帮我换好的裤子抓紧发出来吧！谢谢啦');safe(reply);
  assert.equal(reply.meta.action,'answer',reply.body);assert.doesNotMatch(reply.body,/需要人工|人工客服|已经发货|已发货|订单卡片|完整订单号/);
  assert.match(reply.body,/好的|收到/);assert.match(reply.body,/不客气|不用谢/);assert.ok(reply.body.length<=30,reply.body);
  assert.equal(f.calls.some(call=>/\/order\//.test(call.path)),false);
});

test('thanks does not hide a real exchange, change, invoice, refund or explicit human request',async t=>{
  for(const [question,category] of [['帮我换裤子，谢谢','after-sales'],['帮我换好再发，谢谢','after-sales'],['帮我改成L，谢谢','after-sales'],
    ['请帮我开发票，谢谢','invoice'],['帮我退款，谢谢啦','after-sales'],['谢谢，请转人工客服','manual']]){
    const f=await fixture(t),reply=await f.generate(question);safe(reply);assert.equal(reply.meta.action,'handoff',question);assert.equal(reply.meta.handoffCategory,category,question);assert.equal(reply.meta.handoffBlocking,true);
  }
});

test('a standalone order card does not bypass an active real human, invoice or refund handoff',async t=>{
  for(const [question,category] of [['我要人工客服','manual'],['请帮我开发票','invoice'],['请帮我退款','after-sales']]){
    const f=await fixture(t),first=await f.generate(question);assert.equal(first.meta.action,'handoff');f.orderCard();const reply=await f.flush();safe(reply);
    assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);assert.equal(reply.meta.handoffBlocking,true);
    assert.equal(f.reads('/channels/ec/order/get').length,0);
  }
});

test('a later not-yet-ordered correction and 49921 reminders replace the earlier purchased-order context and reread real product stock',async t=>{
  const f=await fixture(t);await f.knownProduct();const first=await f.generate('我已经下单49921了，什么时候发货？');assert.equal(first.meta.action,'clarify');
  assert.match(first.body,/订单卡片|完整订单号/);const orderReads=f.reads('/channels/ec/order/get').length;
  for(const question of ['我还没下单，我是问如果现在拍下什么时候发货？','我说的是49921','49921']){
    const before=f.reads('/channels/ec/product/stock/batchget').length,reply=await f.generate(question);
    assert.equal(reply.meta.mode,'product-stock',question+' → '+reply.body);dispatch(f,reply);
    assert.ok(f.reads('/channels/ec/product/stock/batchget').length>before,question);
    assert.equal(f.reads('/channels/ec/order/get').length,orderReads,question);
  }
});

test('the authorized 15, 10 and 7 day estimates require the current exact product payment-based presale rule',async t=>{
  for(const [days,expected] of [[15,/一般.{0,4}10天左右/],[10,/预计.{0,4}5\s*[-—–～~至到]\s*7天/],[7,/最快.{0,4}3\s*[-—–～~至到]\s*5天/]]){
    const f=await fixture(t,{mapping:true});f.state.product.skus[0].sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:days,presale_end_time:0};
    await f.knownProduct();const before=f.reads('/channels/ec/product/get').length,reply=await f.generate('49921现在下单什么时候发货？');dispatch(f,reply);
    assert.match(reply.body,expected);assert.ok(f.reads('/channels/ec/product/get').length>before);assert.ok(f.reads('/channels/ec/product/stock/batchget').length>0);
    assert.equal(reply.meta.productStock.dispatchRuleVerified,true);assert.doesNotMatch(reply.body,/已发货|已通知仓库|已催仓库/);
  }
});

test('unknown timing, mixed SKU rules and a presale-end deadline do not inherit a payment-based estimate',async t=>{
  for(const scenario of ['unknown','mixed','presale-end']){
    const f=await fixture(t,{mapping:true}),first=f.state.product.skus[0];
    if(scenario==='mixed'){
      first.sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:15};
      f.state.product.skus.push({...structuredClone(first),sku_id:'32048',sku_code:'49921-黑色-L',
        sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}],
        sku_deliver_info:{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7}});
    }
    if(scenario==='presale-end')first.sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:1,full_payment_presale_delivery_time:15,presale_end_time:Math.floor(Date.now()/1000)+86400};
    await f.knownProduct();const reply=await f.generate('49921现在下单什么时候发货？');
    if(scenario==='mixed'){
      safe(reply);assert.equal(reply.meta.mode,'product-stock');assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.productStock.needsSpecification,true);
      assert.equal(reply.meta.productStock.stockVerified,false);assert.deepEqual(reply.meta.productStock.missingDimensions,['size']);
      assert.deepEqual(reply.meta.productStock.matchingSkuIds,[]);assert.deepEqual(reply.meta.sources,[]);assert.equal(reply.meta.merchantDispatchPolicy,undefined);
      assert.match(reply.body,/尺码|多大码/);
    }else dispatch(f,reply);
    assert.doesNotMatch(reply.body,/一般.{0,4}10天左右|预计.{0,4}5\s*[-—–～~至到]\s*7天|最快.{0,4}3\s*[-—–～~至到]\s*5天|现在拍.{0,6}明天发/);
  }
});

test('only explicit current product text promising 48-hour spot dispatch enables the approved tomorrow estimate',async t=>{
  const f=await fixture(t,{mapping:true});f.state.product.desc_info.desc='商品发货时效：现货48小时内发货。';
  await f.knownProduct();const before=f.reads('/channels/ec/product/get').length,reply=await f.generate('49921现在拍下什么时候发货？');dispatch(f,reply);
  assert.match(reply.body,/现在拍下预计明天发出/);assert.equal(reply.meta.merchantDispatchPolicy.kind,'spot-48-hours');assert.equal(reply.meta.merchantDispatchPolicy.configuredHours,48);
  assert.ok(f.reads('/channels/ec/product/get').length>before);assert.ok(reply.meta.sources.some(source=>source.source==='merchant-approved-dispatch-policy'&&source.accountId===f.aid&&source.nativeProductId===pid));
});
