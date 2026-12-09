import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {approvedDispatchPolicy} from '../server/product-dispatch-policy.mjs';
import {now} from '../server/store.mjs';

const pid='790357',oid='374000000000057001',buyerId='synthetic-fragment-buyer',at=Date.now();
async function fixture(t){
  let secrets={},serial=0;const calls=[],sent=[],models=[];
  const product={product_id:pid,status:5,title:'49967 合成弯刀裤',spu_code:'49967',attrs:[],head_imgs:[],desc_info:{desc:'当前商品资料以实时配置为准。',imgs:[]},spu_deliver_info:{is_spu_range:0},skus:[['61001','绿色','M'],['61002','绿色','L'],['61003','黑色','M'],['61004','黑色','L']].map(([id,color,size])=>({sku_id:id,status:5,sku_code:'49967-'+color+'-'+size,sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码',attr_value:size}],sku_deliver_info:{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:15}}))};
  const state={order:{order_id:oid,openid:buyerId,status:20,create_time:Math.floor(at/1000)-20*86400,order_detail:{product_infos:[{product_id:pid,sku_id:'61001',title:'合成弯刀裤',sku_cnt:1,sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'M'}]}],pay_info:{pay_time:Math.floor(at/1000)-20*86400+60},delivery_info:{deliver_method:0,delivery_product_info:[]}}}};
  const app=createApp({dbPath:':memory:',seed:false,clock:()=>Date.now(),apiKey:'synthetic-fragment-no-model',wechatDebounceMs:1000000,channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
    const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path,body});
    if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-fragment-token',expires_in:7200});
    if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});if(path==='/relay/ack')return Response.json({ok:true});
    if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
    if(path==='/channels/ec/product/get'){assert.equal(body.product_id,pid);assert.equal(body.data_type,1);return Response.json({errcode:0,product:structuredClone(product)});}
    if(path==='/channels/ec/product/stock/batchget'){assert.deepEqual(body.product_id,[pid]);return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:product.skus.map(row=>({sku_id:row.sku_id,normal_stock_num:0,total_stock_num:999}))}]}});}
    if(path==='/channels/ec/order/list/get'){assert.equal(body.openid,buyerId);return Response.json({errcode:0,order_id_list:[oid],has_more:false,next_key:''});}
    if(path==='/channels/ec/order/get'){assert.equal(body.order_id,oid);return Response.json({errcode:0,order:structuredClone(state.order)});}
    if(path==='/channels/ec/commkf/sendmsg'){sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-fragment-out-'+sent.length});}
    if(url.hostname==='dashscope.aliyuncs.com'){models.push(body);assert.fail('Dispatch fragments must not fall through to a generic paid answer');}
    assert.fail('Unexpected isolated fragment request '+url.hostname+path);
  }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.equal(models.length,0);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;};
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成分段发货隔离店'});await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticFragmentSecret2026',relayUrl:'https://fragment-callback.example.com'});await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const settings=JSON.parse(app.db.prepare('SELECT value FROM settings WHERE id=1').get().value);app.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...settings,merchantDispatchPolicy:approvedDispatchPolicy([aid],new Date(at-86400000).toISOString())}));
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyerId)?.conversation_id;
  const ingest=value=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_fragment',FromUserName:buyerId,CreateTime:Math.floor(at/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-fragment-in-'+(++serial),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();};
  const card=()=>ingest({msg_type:'product_share',product_share:{product_id:pid}}),order=()=>ingest({msg_type:'order_share',order_share:{order_id:oid}});
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const flush=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const generate=async question=>{ingest(question);return flush();};
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-fragment-history-'+(++serial),cid(),role,body,JSON.stringify(meta),now());
  return {...app,aid,state,product,calls,sent,models,ingest,card,order,generate,flush,latest,add};
}
function common(reply){
  assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.mode,'product-stock',JSON.stringify({body:reply.body,meta:reply.meta}));assert.equal(reply.meta.action,'answer',JSON.stringify({body:reply.body,stock:reply.meta.productStock,sources:reply.meta.sources}));assert.match(reply.body,/付款后10天左右/);assert.doesNotMatch(reply.body,/12月15|12\/15|有现货|已加急|已催|工厂|原料不足/);assert.equal(reply.meta.productStock.needsSpecification,true);assert.deepEqual(reply.meta.productStock.matchingSkuIds,[]);assert.equal(reply.meta.kuaimaiInventory,undefined);assert.equal(reply.meta.merchantDispatchPolicy.scope,'matching-specifications-common-rule');
}

test('actual callbacks combine a known product with earlier shipping, screenshot-date text and a short complaint into the fresh common presale window',async t=>{
  const f=await fixture(t);f.card();f.ingest('可以早点发货吗');f.ingest('显示12月15号发货');f.ingest('好久');const reply=await f.flush();common(reply);assert.ok(f.calls.some(row=>row.path==='/channels/ec/product/get'));assert.ok(f.calls.some(row=>row.path==='/channels/ec/product/stock/batchget'));assert.equal(f.calls.some(row=>row.path.includes('/order/')),false);assert.equal(f.sent.length,1);
});

test('the same product timing remains verifiable across separate buyer turns without adopting the displayed screenshot date or asking size again',async t=>{
  const f=await fixture(t);f.card();common(await f.generate('可以早上发货吗'));const before=f.calls.filter(row=>row.path==='/channels/ec/product/get').length;common(await f.generate('显示12月15号发货'));common(await f.generate('好久'));assert.ok(f.calls.filter(row=>row.path==='/channels/ec/product/get').length>before);assert.equal(f.sent.length,3);
});

test('an owned order card and split purchase-age fragments reread only its exact SKU and do not restart an elapsed presale estimate',async t=>{
  const f=await fixture(t);f.order();f.ingest('好久发货');f.ingest('11月下的单了');f.ingest('十天啦！');const reply=await f.flush();assert.equal(reply.meta.mode,'ai-logistics');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.logistics.orderId,oid);assert.equal(reply.meta.orderDispatch.products[0].nativeSkuId,'61001');assert.match(reply.body,/付款后10天左右/);assert.match(reply.body,/已超过这个参考时效/);assert.doesNotMatch(reply.body,/再等10天|从今天|明天|已催|已加急|工厂|原料不足/);assert.ok(f.calls.some(row=>row.path==='/channels/ec/order/get'));assert.ok(f.calls.some(row=>row.path==='/channels/ec/product/stock/batchget'));
  const reads=f.calls.filter(row=>row.path==='/channels/ec/order/get').length,followup=await f.generate('好久发货哦');assert.equal(followup.meta.mode,'ai-logistics');assert.ok(f.calls.filter(row=>row.path==='/channels/ec/order/get').length>reads);assert.equal(followup.meta.orderDispatch.products[0].nativeSkuId,'61001');
});

test('actual refund and invoice execution retain human priority over the newly recognized earlier-dispatch phrasing',async t=>{
  for(const question of ['可以早点发货吗，我要退款','好久发货，我要开票']){const f=await fixture(t);f.order();const reply=await f.generate(question);assert.equal(reply.meta.action,'handoff');assert.ok(['invoice','after-sales'].includes(reply.meta.handoffCategory));assert.equal(f.calls.some(row=>row.path==='/channels/ec/order/get'),false);assert.equal(f.calls.some(row=>row.path==='/channels/ec/product/stock/batchget'),false);}
});
