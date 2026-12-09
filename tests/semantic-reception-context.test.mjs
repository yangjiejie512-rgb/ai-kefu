import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const pid='100019597099',orderId='3700000000000000099',buyerId='synthetic-semantic-context-buyer';
const variants=[['41001','黑色','M'],['41002','黑色','L'],['41003','米白','M'],['41004','米白','L']];
const tasks={
  'product-stock':['query_current_stock','check-availability'],
  'product-dispatch':['query_current_stock','check-dispatch-time'],
  'product-options':['read_current_product','list-product-options'],
  'order-logistics':['query_buyer_orders','check-order-logistics'],
};

// Only this loopback app receives real fetches. All shops, buyers, credentials,
// official product facts, orders and model protocol frames are synthetic.
async function fixture(t){
  let secrets={},sequence=0;const calls=[],models=[],sent=[];
  const created=Math.floor(Date.now()/1000)-86400;
  const state={task:'product-stock',slots:{color:'黑色',size:'M'},failCompletion:false,stock:new Map(variants.map(([id])=>[id,6]))};
  state.order={order_id:orderId,openid:buyerId,status:20,create_time:created,order_detail:{product_infos:[{product_id:pid,sku_id:'41001',title:'09597 合成上下文外套',sku_cnt:1}],pay_info:{pay_time:created+60},delivery_info:{deliver_method:0,delivery_product_info:[]},ext_info:{merchant_notes:'PRIVATE-ORDER-NOTE'}}};
  const product={product_id:pid,title:'09597 合成上下文冬季外套',spu_code:'09597',status:5,head_imgs:[],attrs:[],desc_info:{desc:'当前本店规格见官方参数。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},skus:variants.map(([sku_id,color,size])=>({sku_id,status:5,sku_code:'09597-'+color+'-'+size,stock_num:9999,sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码',attr_value:size}],sku_deliver_info:{stock_type:0}}))};
  const app=createApp({dbPath:':memory:',seed:false,enableSemanticReception:true,apiKey:'synthetic-semantic-context-model-key',providerApiKeys:{kimi:'',doubao:''},wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path:url.pathname,body:structuredClone(body)});
      if(url.hostname==='dashscope.aliyuncs.com'){
        models.push(body);assert.ok(Array.isArray(body.tools),'The enabled semantic path must use actual function tools');
        if(body.tool_choice==='none'){
          const returned=JSON.parse(body.messages.findLast(message=>message.role==='tool').content);
          const content=state.failCompletion?'not JSON':JSON.stringify({useVerifiedReply:true,sourceIds:returned.sources.map(source=>source.id)});
          return Response.json({choices:[{finish_reason:'stop',message:{content}}],usage:{prompt_tokens:12,completion_tokens:4}});
        }
        const [name,meaning]=tasks[state.task];assert.ok(body.tools.some(tool=>tool.function.name===name));
        return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:'context-tool-'+models.length,type:'function',function:{name,arguments:JSON.stringify({task:state.task,meaning,slots:state.slots})}}]}}],usage:{prompt_tokens:12,completion_tokens:4}});
      }
      if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-semantic-context-platform-token',expires_in:7200});
      if(url.pathname==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(url.pathname==='/relay/ack')return Response.json({ok:true});
      if(url.pathname==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(url.pathname==='/channels/ec/product/get'){assert.equal(body.product_id,pid);assert.equal(body.data_type,1);return Response.json({errcode:0,product:structuredClone(product)});}
      if(url.pathname==='/channels/ec/product/stock/batchget'){assert.deepEqual(body,{product_id:[pid],stock_type:0});return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:variants.map(([sku_id])=>({sku_id,normal_stock_num:state.stock.get(sku_id)}))}]}});}
      if(url.pathname==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-context-product'});
      if(url.pathname==='/channels/ec/order/list/get'){assert.equal(body.openid,buyerId);return Response.json({errcode:0,order_id_list:[orderId],has_more:false,next_key:''});}
      if(url.pathname==='/channels/ec/order/get'){assert.equal(body.order_id,orderId);return Response.json({errcode:0,order:structuredClone(state.order)});}
      if(url.pathname==='/channels/ec/commkf/sendmsg'){sent.push(structuredClone(body));return Response.json({errcode:0,msg_id:'synthetic-context-sent-'+sent.length});}
      assert.fail('Unexpected intercepted context service '+url.hostname+url.pathname);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;};
  assert.equal((await request('/health')).receptionPlanning,'semantic-tools-v1');
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成上下文隔离店'});
  for(const [path,method,value]of [['/wechat/'+aid+'/setup','POST',{}],['/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticContextSecret2026',relayUrl:'https://callback.example.com'}],['/wechat/'+aid+'/check','POST',{}],['/wechat/'+aid+'/enabled','POST',{enabled:true}]])await request(path,method,value);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyerId)?.conversation_id;
  const ingest=value=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_context',FromUserName:buyerId,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-context-in-'+(++sequence),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();};
  const known=()=>{const conversation=ingest({msg_type:'product_share',product_share:{product_id:pid}});app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-context-known-'+(++sequence),conversation,'assistant','想了解这款哪方面呢？',JSON.stringify({action:'clarify',mode:'rule'}),now());};
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(question,task='product-stock',slots={})=>{state.task=task;state.slots=slots;ingest(question);await app.wechat.generate(cid());await app.wechat.sync();const result=latest();assert.ok(result);return result;};
  const reads=path=>calls.filter(call=>call.path===path);
  return {...app,aid,state,calls,models,sent,request,cid,known,latest,generate,reads};
}

test('semantic options for a known current card list that product options instead of recommending other goods',async t=>{
  const f=await fixture(t);f.known();const reply=await f.generate('这款可挑的色号和号码都列来瞅瞅','product-options');
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.semanticReception.task,'product-options');assert.equal(reply.meta.productStock.inquiry,'options');
  assert.deepEqual(reply.meta.productStock.availableSpecifications,{color:['黑色','米白'],size:['M','L']});assert.equal(reply.meta.productCards,undefined);assert.equal(reply.meta.productCard,undefined);assert.equal(reply.meta.delivery,'sent');
  assert.ok(reply.meta.sources.every(source=>source.nativeProductId===pid&&source.accountId===f.aid));assert.equal(f.models.length,2);assert.ok(f.models[1].messages.some(message=>message.role==='tool'));
});

test('semantic color correction preserves selected size and a later same-SKU check uses fresh stock rather than the last answer',async t=>{
  const f=await fixture(t);f.known();
  const first=await f.generate('我选黑色M，这号还能安排不？','product-stock',{color:'黑色',size:'M'});assert.deepEqual(first.meta.productStock.matchingSkuIds,['41001']);
  const second=await f.generate('不看黑的了，要米白的，号码照旧','product-stock',{color:'米白',size:'M'});
  assert.deepEqual(second.meta.productStock.selectionContext.confirmedSpecifications,{color:'米白',size:'M'});assert.deepEqual(second.meta.productStock.matchingSkuIds,['41003']);
  const before=f.reads('/channels/ec/product/stock/batchget').length;f.state.stock.set('41003',0);
  const third=await f.generate('那份现在还能拿到不？','product-stock',{color:'米白',size:'M'});
  assert.deepEqual(third.meta.productStock.matchingSkuIds,['41003']);assert.equal(third.meta.productStock.stockVerified,true);assert.match(third.body,/为0|没有现货|暂无现货/);assert.ok(f.reads('/channels/ec/product/stock/batchget').length>before);assert.equal(third.meta.semanticReception.resultUsed,true);
});

test('semantic owned-order discovery without a card uses only the current buyer and refuses a foreign candidate',async t=>{
  const f=await fixture(t),reply=await f.generate('我上回那份现在走到哪段了？','order-logistics');
  assert.equal(reply.meta.mode,'ai-logistics',reply.body);assert.equal(reply.meta.logistics.orderId,orderId);assert.equal(reply.meta.semanticReception.task,'order-logistics');assert.equal(reply.meta.delivery,'sent');
  assert.ok(f.reads('/channels/ec/order/list/get').length);assert.ok(f.reads('/channels/ec/order/get').length);assert.ok(f.reads('/channels/ec/order/list/get').every(call=>call.body.openid===buyerId));
  assert.ok(reply.meta.sources.some(source=>source.source==='wechat-order-logistics'&&source.accountId===f.aid));assert.doesNotMatch(reply.body,/PRIVATE-ORDER-NOTE/);
  const other=await fixture(t);other.state.order.openid='foreign-owned-buyer';other.state.order.order_detail.product_infos[0].title='PRIVATE-FOREIGN-ORDER-DETAIL';
  const blocked=await other.generate('我上回那份现在走到哪段了？','order-logistics');assert.equal(blocked.meta.action,'clarify');assert.doesNotMatch(blocked.body,/PRIVATE-FOREIGN|PRIVATE-ORDER-NOTE/);assert.equal(blocked.meta.orderDispatch,undefined);
});

test('a new product card and explicit not-yet-purchased correction cannot reuse an earlier owned order when the planner chooses logistics',async t=>{
  const f=await fixture(t);await f.generate('我上回那份现在走到哪段了？','order-logistics');
  const before=f.reads('/channels/ec/order/get').length;f.known();
  const reply=await f.generate('我这次还没下单，黑色M一般几天发货？','order-logistics');
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.productStock.inquiry,'dispatch');assert.deepEqual(reply.meta.productStock.matchingSkuIds,['41001']);assert.equal(reply.meta.logistics,undefined);
  assert.equal(f.reads('/channels/ec/order/get').length,before,'A prospective question must not re-read the previous owned order');assert.doesNotMatch(reply.body,/订单卡片|订单号|哪天下单/);
});

test('an invalid final model confirmation still delivers the original verified backend reply and sources',async t=>{
  const f=await fixture(t);f.known();f.state.failCompletion=true;f.state.stock.set('41001',0);
  const reply=await f.generate('黑色M这号现在还能安排不？','product-stock',{color:'黑色',size:'M'});
  assert.equal(reply.meta.mode,'product-stock');assert.equal(reply.meta.delivery,'sent');assert.deepEqual(reply.meta.productStock.matchingSkuIds,['41001']);assert.equal(reply.meta.productStock.stockVerified,true);assert.match(reply.body,/为0|没有现货|暂无现货/);
  assert.equal(reply.meta.semanticReception.resultUsed,false);assert.equal(reply.meta.semanticReception.verifiedReplyPreserved,true);assert.ok(reply.meta.sources.some(source=>source.source==='wechat-product-stock'&&source.nativeProductId===pid));assert.doesNotMatch(reply.body,/not JSON/);assert.equal(f.models.length,2);
});
