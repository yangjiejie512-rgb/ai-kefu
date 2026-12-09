import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now,readSettings} from '../server/store.mjs';
import {approvedDispatchPolicy} from '../server/product-dispatch-policy.mjs';

const pid='100010432549',token='synthetic-stock-specification-employee-token';
const identity={companyId:'123',companyName:'合成库存公司',staffId:'456',name:'合成员工'};
const variants=[['43001','黑色','L',0],['43002','黑色','XL',11],['43003','白色','L',33],['43004','白色','XL',77]];
const variant=([id,color,size])=>({sku_id:id,status:5,sku_code:'04325-'+color+'-'+size,sale_price:13990,stock_num:9959,
  sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码',attr_value:size}],sku_deliver_info:{stock_type:0}});
async function fixture(t,{singleColor=false,policy=false}={}){
  let serial=0,channels={};const calls=[],sent=[],models=[],unexpected=[];
  const state={product:{product_id:pid,status:5,title:'04325 合成休闲裤',spu_code:'04325',attrs:[],head_imgs:[],
    desc_info:{desc:'本店当前商品资料。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},
    skus:variants.filter(row=>!singleColor||row[1]==='黑色').map(variant)},
    actual:new Map(variants.map(([id,,,stock])=>[id,stock])),missingDetail:false};
  const codeRows=()=>state.product.skus.filter(row=>row.sku_code).map(row=>({skuOuterId:row.sku_code,outerId:'04325',sysItemId:'11',sysSkuId:row.sku_id,wareHouseId:'10',availableStock:0,availableStockSum:0}));
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-stock-specification-model-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>channels,save:value=>{channels=structuredClone(value);}},
    kuaimaiEmployeeSecretStore:{available:true,load:()=>({accessToken:token,erpUrl:'https://erpa.superboss.cc/',identity,verifiedAt:now()}),save:()=>{}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path:url.pathname,body});
      if(url.hostname==='dashscope.aliyuncs.com'){models.push(body);assert.fail('Stock specification routing must not guess with a paid model');}
      if(url.href==='https://open-cli.kuaimai.com/api/forward'){
        assert.equal(options.method,'POST');assert.equal(body.method,'GET');assert.equal(body.targetHost,'https://erpa.superboss.cc/');assert.equal(new Headers(options.headers).get('accessToken'),token);
        if(body.path==='/user/info')return Response.json({result:1,data:identity});assert.equal(body.companyId,'123');
        if(body.path==='/print/warehouse/list')return Response.json({result:1,data:{list:[{id:'10',companyId:'123',name:'合成主仓',status:1,type:0}]}});
        if(body.path==='/item/stock/queryList'){
          assert.equal(body.queryParams.warehouseIds,'10');const wanted=body.queryParams.skuOuterId.split(',');
          return Response.json({result:1,suc:true,data:{list:codeRows().filter(row=>wanted.includes(row.skuOuterId))}});
        }
        if(body.path==='/stock/alarm/queryListV2'){
          assert.deepEqual(body.queryParams,{warehouseId:'10',outerIds:'04325',pageNo:'1',pageSize:'200'});
          return Response.json({result:1,suc:true,data:{list:codeRows().map(row=>({...row,detail4TotalStockList:state.missingDetail?[]:[{
            sysItemId:row.sysItemId,sysSkuId:row.sysSkuId,warehouseId:'10',availableNum:state.actual.get(row.sysSkuId),totalNum:Math.max(0,state.actual.get(row.sysSkuId)),lockNum:0}]}))}});
        }
        unexpected.push(body.path);assert.fail('Unexpected ERP mutation or method: '+body.path);
      }
      const path=url.pathname;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-stock-specification-platform-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(path==='/channels/ec/product/get'){assert.equal(body.product_id,pid);assert.equal(body.data_type,1);return Response.json({errcode:0,product:state.product});}
      if(path==='/channels/ec/product/stock/batchget'){
        assert.deepEqual(body.product_id,[pid]);assert.equal(body.stock_type,0);return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,
          sku_stock:state.product.skus.map(row=>({sku_id:row.sku_id,normal_stock_num:9959,total_stock_num:9959}))}]}});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/stock-specification'});
      if(path==='/channels/ec/commkf/sendmsg'){assert.equal(body.msg_type,'text');sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-stock-specification-out-'+sent.length});}
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated specification request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);assert.equal(models.length,0);});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成规格确认店'});await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticStockSpecificationSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  await request('/erp/kuaimai/inventory','PUT',{accountId:aid,warehouseId:'10',enabled:true});
  app.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(aid,pid,state.product.title,'04325','',5,now());
  if(policy)app.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(app.db),merchantDispatchPolicy:approvedDispatchPolicy([aid])}));
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_stock_specification',FromUserName:'synthetic_stock_specification_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-stock-specification-in-'+(++serial),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();
  };
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-stock-specification-history-'+(++serial),cid(),role,body,JSON.stringify(meta),now());
  const known=()=>{ingest({msg_type:'product_share',product_share:{product_id:pid}});add('assistant','这款商品卡片收到了，您想了解什么？',{mode:'rule',action:'clarify'});};
  const generate=async(question)=>{ingest(question);await app.wechat.generate(cid());await app.wechat.sync();
    const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());assert.ok(row);return {...row,meta:JSON.parse(row.meta)};};
  const erpStock=()=>calls.filter(row=>row.path==='/api/forward'&&['/item/stock/queryList','/stock/alarm/queryListV2'].includes(row.body.path));
  return {...app,state,aid,cid,calls,sent,models,request,ingest,add,known,generate,erpStock};
}
function safe(reply){assert.equal(reply.meta.delivery,'sent');assert.doesNotMatch(reply.body,/9959|已催仓库|已安排发货|第一时间发出/);assert.equal(JSON.stringify(reply).includes(token),false);}
function needs(reply,dimensions){safe(reply);assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.productStock.needsSpecification,true);
  assert.equal(reply.meta.productStock.stockVerified,false);assert.deepEqual(reply.meta.productStock.matchingSkuIds,[]);assert.deepEqual(reply.meta.productStock.missingDimensions,dimensions);
  assert.doesNotMatch(reply.body,/目前有现货|目前没有现货|暂无现货|可用库存\d+|库存为\d+/);
}
function exact(reply,id,quantity){safe(reply);assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.productStock.needsSpecification,false);assert.deepEqual(reply.meta.productStock.matchingSkuIds,[id]);
  assert.equal(reply.meta.kuaimaiInventory.status,'verified');assert.equal(reply.meta.kuaimaiInventory.items.length,1);assert.equal(reply.meta.kuaimaiInventory.items[0].nativeSkuId,id);assert.equal(reply.meta.kuaimaiInventory.items[0].availableStock,quantity);
}

test('color then size selects only that SKU; later dispatch reuses it and rereads the approved current delivery rule',async t=>{
  const f=await fixture(t,{policy:true});f.known();needs(await f.generate('有现货吗？'),['color','size']);assert.equal(f.erpStock().length,0);
  const color=await f.generate('黑色');needs(color,['size']);assert.doesNotMatch(color.body,/哪个颜色|什么颜色|颜色和尺码/);assert.equal(f.erpStock().length,0);
  const chosen=await f.generate('XL');exact(chosen,'43002',11);assert.equal(f.erpStock().filter(row=>row.body.path==='/item/stock/queryList').at(-1).body.queryParams.skuOuterId,'04325-黑色-XL');
  const before=f.erpStock().length;f.state.product.skus.find(row=>row.sku_id==='43002').sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:15};
  const dispatch=await f.generate('要几天发货？');exact(dispatch,'43002',11);assert.equal(dispatch.meta.productStock.inquiry,'dispatch');assert.match(dispatch.body,/一般10天左右/);
  assert.ok(f.erpStock().length>before);assert.doesNotMatch(dispatch.body,/哪一款|款号|哪个颜色|哪个尺码/);
  const changed=await f.generate('白色XL呢');exact(changed,'43004',77);assert.equal(f.erpStock().filter(row=>row.body.path==='/item/stock/queryList').at(-1).body.queryParams.skuOuterId,'04325-白色-XL');
});

test('a leading-zero typed style finds fresh shop goods without any local product archive',async t=>{
  const f=await fixture(t);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM products').get().n,0);
  const reply=await f.generate('04325有现货吗？');needs(reply,['color','size']);assert.equal(f.erpStock().length,0);
  assert.ok(f.calls.some(row=>row.path==='/channels/ec/product/get'&&row.body.product_id===pid));
  assert.equal(reply.meta.productMatch.officialVerified,true);assert.equal(reply.meta.productMatch.nativeProductId,pid);
});

test('a unique product color needs only the buyer size, while an assistant size recommendation is never a buyer selection',async t=>{
  const one=await fixture(t,{singleColor:true});one.known();needs(await one.generate('有现货吗？'),['size']);assert.equal(one.erpStock().length,0);
  exact(await one.generate('XL'),'43002',11);
  const recommended=await fixture(t);recommended.known();recommended.ingest('我要黑色');recommended.add('assistant','根据您的情况推荐XL码。',{mode:'size-reference',action:'answer'});
  needs(await recommended.generate('有现货吗？'),['size']);assert.equal(recommended.erpStock().length,0);
});

test('already stated buyer color and size are used once; owner-approved 10 and 7 day rules preserve the exact SKU',async t=>{
  for(const [days,pattern] of [[10,/预计.*5—7天/],[7,/最快3—5天/]]){
    const f=await fixture(t,{policy:true});f.state.product.skus.find(row=>row.sku_id==='43002').sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:days};
    f.known();const reply=await f.generate('这款黑色XL码现在下单要几天发货？');exact(reply,'43002',11);assert.match(reply.body,pattern);assert.doesNotMatch(reply.body,/哪个颜色|哪个尺码|哪一款/);
  }
});

test('zero and negative real availability remain different from missing merchant mapping or warehouse detail',async t=>{
  for(const amount of [0,-2]){const f=await fixture(t);f.state.actual.set('43002',amount);f.known();const reply=await f.generate('黑色XL码有现货吗？');exact(reply,'43002',amount);assert.match(reply.body,/暂无现货|没有现货/);assert.doesNotMatch(reply.body,/-2/);}
  for(const scenario of ['missing-code','missing-detail']){
    const f=await fixture(t);if(scenario==='missing-code')delete f.state.product.skus.find(row=>row.sku_id==='43002').sku_code;else f.state.missingDetail=true;
    f.known();const reply=await f.generate('黑色XL码有现货吗？');safe(reply);assert.equal(reply.meta.productStock.needsSpecification,false);
    assert.notEqual(reply.meta.kuaimaiInventory.status,'verified');assert.match(reply.body,/不能确认|未确认/);assert.doesNotMatch(reply.body,/目前没有现货|暂无现货|可用库存0件/);
    if(scenario==='missing-code')assert.equal(f.erpStock().length,0);
  }
});

test('an unsupported size is clarified without borrowing another size, and real invoice or refund requests retain human priority',async t=>{
  const f=await fixture(t);f.known();needs(await f.generate('黑色5XL码有现货吗？'),['size']);assert.equal(f.erpStock().length,0);
  for(const [question,category] of [['04325黑色XL，帮我开发票','invoice'],['04325黑色XL，帮我退款','after-sales']]){
    const locked=await fixture(t);locked.known();const reply=await locked.generate(question);safe(reply);assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);assert.equal(locked.erpStock().length,0);
  }
});

test('white resolves only to the sole verified white-family option; exact off-white followup keeps L and the original dispatch inquiry',async t=>{
  const f=await fixture(t);for(const row of f.state.product.skus)if(row.sku_attrs[0].attr_value==='白色')row.sku_attrs[0].attr_value='米白色';
  f.known();const question='我想要这款，下单后什么时候能发货';needs(await f.generate(question),['color','size']);
  const white=await f.generate('白色，L码');exact(white,'43003',33);assert.equal(white.meta.productStock.inquiry,'dispatch');
  assert.deepEqual(white.meta.productStock.selectionContext.confirmedSpecifications,{color:'米白',size:'L'});
  assert.deepEqual(white.meta.productStock.specificationAliases.color,{asked:'白',matched:'米白'});assert.doesNotMatch(white.body,/哪个颜色|哪个尺码/);
  const exactWhite=await f.generate('米白色');exact(exactWhite,'43003',33);assert.equal(exactWhite.meta.clarification.question,question.normalize('NFKC'));
  assert.doesNotMatch(exactWhite.body,/哪个颜色|哪个尺码/);
});

test('ambiguous white lists verified colors, then a color-options question retains L and selects the exact off-white SKU',async t=>{
  const f=await fixture(t);for(const row of f.state.product.skus)row.sku_attrs[0].attr_value=row.sku_attrs[0].attr_value==='白色'?'米白色':'奶白色';
  f.known();needs(await f.generate('我想要这款，下单后什么时候能发货'),['color','size']);
  const white=await f.generate('白色，L码');needs(white,['color']);assert.match(white.body,/米白色/);assert.match(white.body,/奶白色/);assert.equal(f.erpStock().length,0);
  const options=await f.generate('有什么颜色');needs(options,['color']);assert.equal(options.meta.productStock.inquiry,'options');
  assert.match(options.body,/米白色/);assert.match(options.body,/奶白色/);assert.match(options.body,/L码/);
  assert.deepEqual(options.meta.productStock.selectionContext.confirmedSpecifications,{size:'L'});assert.equal(f.erpStock().length,0);
  assert.equal(options.meta.shoppingTask,undefined);assert.doesNotMatch(options.body,/推荐|发.*商品卡片|哪一款/);
  const chosen=await f.generate('米白色');exact(chosen,'43003',33);assert.equal(chosen.meta.productStock.inquiry,'dispatch');
  assert.deepEqual(chosen.meta.productStock.selectionContext.confirmedSpecifications,{color:'米白',size:'L'});
});

test('a colloquial restock followup rechecks the same L SKU, answers verified presale timing, and never invents an arrival date or handoff',async t=>{
  for(const policy of [false,true]){
    const f=await fixture(t,{singleColor:true,policy});for(const row of f.state.product.skus)row.sku_attrs[0].attr_value='鸢尾紫色';
    f.state.product.skus[0].sku_deliver_info={stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:15};
    f.known();const first=await f.generate('L有现货吗？寒阳的');exact(first,'43001',0);assert.match(first.body,/鸢尾紫.*L.*暂无现货/);
    const before=f.erpStock().length,restock=await f.generate('撒时候有？');exact(restock,'43001',0);
    assert.equal(restock.meta.action,'answer');assert.equal(restock.meta.productStock.restockInquiry,true);assert.equal(restock.meta.productStock.dispatchRuleVerified,true);
    assert.ok(f.erpStock().length>before);assert.match(restock.body,/补货到货日期.*(?:未确认|没确认)/);assert.match(restock.body,policy?/一般10天左右/:/付款后15天内发货/);
    assert.doesNotMatch(restock.body,/转人工|人工客服|明天到货|今天到货|已安排|9959/);
    const receipt=restock.meta.sources.find(source=>source.source==='kuaimai-warehouse-stock');assert.deepEqual(receipt.matchingSkuIds,['43001']);
  }
});

test('without a verified restock or dispatch rule, timing stays unknown within the stock conversation',async t=>{
  const f=await fixture(t,{singleColor:true});f.known();exact(await f.generate('L有现货吗？'),'43001',0);
  const reply=await f.generate('什么时候有？');exact(reply,'43001',0);assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.productStock.dispatchRuleVerified,false);
  assert.match(reply.body,/补货到货日期.*(?:未确认|没确认)/);assert.doesNotMatch(reply.body,/\d+天|明天|后天|人工客服/);
});
