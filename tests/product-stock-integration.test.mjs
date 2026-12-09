import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const productId='1200001';
const sku=(id,color,size,stock,type=0)=>({sku_id:id,status:5,stock_num:stock,
  sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码大小',attr_value:size}],
  sku_deliver_info:{stock_type:type,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7,
    presale_begin_time:0,presale_end_time:0,spot_after_presale_end:0}});

// The entire reception pipeline runs in an in-memory store. Every network
// request is intercepted; stock replies must not call a model or a real shop.
async function fixture(t){
  let secrets={},sequence=0;const calls=[],sent=[];
  const state={stockAvailable:true,stockError:null,stockBySku:{'3200001':8,'3200002':6},product:{product_id:productId,status:5,title:'49301 高腰宽松长款半身裙',spu_code:'SKIRT-STOCK-TEST',
    attrs:[{attr_key:'裙长',attr_value:'长裙'}],head_imgs:[],desc_info:{desc:'长款半身裙。',imgs:[]},size_chart:{enable:false},
    deliver_method:0,spu_deliver_info:{is_spu_range:0},
    skus:[sku('3200001','绿色','M',8),sku('3200002','绿色','L',6)]}};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-stock-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=options.body?JSON.parse(options.body):null;calls.push({path,body});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-stock-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[productId],next_key:'',total_num:1});
      if(path==='/channels/ec/product/get'){
        assert.equal(body.product_id,productId);assert.equal(body.data_type,1);
        return Response.json({errcode:0,product:structuredClone(state.product)});
      }
      if(path==='/channels/ec/product/stock/batchget'){
        assert.deepEqual(body.product_id,[productId]);assert.equal(body.stock_type,0);
        if(state.stockError==='http')return new Response('synthetic stock access denied',{status:403});
        if(state.stockError==='permission')return Response.json({errcode:48001,errmsg:'synthetic stock permission denied'});
        return Response.json({errcode:0,data:{spu_stock_list:state.stockAvailable?[{product_id:productId,
          sku_stock:state.product.skus.map(value=>({sku_id:value.sku_id,normal_stock_num:state.stockBySku[value.sku_id],total_stock_num:state.stockBySku[value.sku_id]}))}]:[]}});
      }
      if(path==='/channels/ec/commkf/sendmsg'){
        sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-stock-sent-'+sent.length});
      }
      assert.fail('Unexpected external request in isolated stock test: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
  };
  const {id:aid}=await request('/accounts','POST',{name:'合成库存隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticStockSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  app.wechat.catalog.start(aid);
  for(let index=0;index<100&&app.wechat.catalog.read(aid).sync.status!=='complete';index++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');
  const ingest=question=>{
    app.wechat.ingest(aid,{ToUserName:'synthetic-stock-shop',FromUserName:'synthetic-stock-buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',
      msg_id:'synthetic-stock-input-'+(++sequence),text:{content:question}});
    return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  };
  const generate=async question=>{
    const cid=ingest(question);await app.wechat.generate(cid);await app.wechat.sync();
    const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);
    assert.ok(row);return {...row,meta:JSON.parse(row.meta)};
  };
  const recommendation=await generate('我喜欢长裙，你帮我推荐一款，弹链接');
  assert.equal(recommendation.meta.action,'answer');assert.equal(recommendation.meta.delivery,'sent');
  assert.equal(recommendation.meta.productCard.id,productId);assert.equal(sent.at(-1).msg_type,'product_share');
  const reads=()=>calls.filter(call=>call.path==='/channels/ec/product/get').length;
  const stockReads=()=>calls.filter(call=>call.path==='/channels/ec/product/stock/batchget').length;
  return {...app,aid,state,calls,sent,ingest,generate,reads,stockReads};
}

function assertStockReply(f,reply,previousReads,{action='answer'}={}){
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.action,action,reply.body);
  assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.handoffCategory,undefined);
  assert.notEqual(reply.meta.handoffBlocking,true);assert.ok(f.reads()>previousReads,'The buyer stock question must fetch a fresh official product');
  if(reply.meta.productStock.needsSpecification===true){
    assert.equal(action,'clarify');assert.equal(reply.meta.productStock.stockVerified,false);assert.deepEqual(reply.meta.productStock.matchingSkuIds,[]);
    assert.doesNotMatch(reply.body,/现货|预售|库存(?:为|充足)|今天|明天/);assert.equal(reply.meta.sources.some(source=>source.source==='wechat-product-stock'),false);
  }else assert.ok(reply.meta.sources.some(source=>source.source==='wechat-product-stock'&&source.accountId===f.aid&&source.nativeProductId===productId));
  assert.equal(f.sent.at(-1).msg_type,'text');assert.doesNotMatch(reply.body,/人工客服|稍等.*人工|仓库(?:有|还剩|剩余|库存|无|没)|保证.{0,8}(?:发货|现货)|今天.*(?:发货|发出)/);
}

function legacyFixedStockAnswer(f,row,body='这款是预售款，具体要再核实。'){
  // A historical fixed reply has no reliable product/selection metadata.
  // Its stock/time assertion must never supply the current buyer's SKU.
  f.db.prepare('UPDATE messages SET body=?,meta=? WHERE id=?').run(body,JSON.stringify({mode:'fixed-answer',action:'answer',remote:true,delivery:'sent',sentAt:now()}),row.id);
}

test('legacy fixed replies cannot turn missing size into a whole-product stock or presale dispatch promise',async t=>{
  const f=await fixture(t);f.state.product.skus[1].sku_deliver_info.stock_type=1;
  let before=f.reads(),stockBefore=f.stockReads(),reply=await f.generate('绿色这款是现货还是预售');
  assertStockReply(f,reply,before,{action:'clarify'});assert.deepEqual(reply.meta.productStock.missingDimensions,['size']);assert.ok(f.stockReads()>stockBefore);
  for(const question of ['什么时候发货','预售时间是什么时候']){
    legacyFixedStockAnswer(f,reply,'这款是预售款，拍下十天发出。');before=f.reads();stockBefore=f.stockReads();
    reply=await f.generate(question);assertStockReply(f,reply,before,{action:'clarify'});
    assert.equal(reply.meta.productStock.inquiry,'dispatch',question);assert.deepEqual(reply.meta.productStock.missingDimensions,['size']);
    assert.ok(f.stockReads()>stockBefore,'Each follow-up must call official stock/batchget, not repeat the fixed reply');
    assert.doesNotMatch(reply.body,/十天|10天|全部预售|都有现货|已经查到.*0/);
  }
});

test('a buyer-confirmed color and size survive legacy stock replies while each presale-time follow-up rereads official inventory',async t=>{
  const f=await fixture(t);f.state.product.skus[1].sku_deliver_info.stock_type=1;
  let before=f.reads(),reply=await f.generate('绿色L码是现货还是预售');assertStockReply(f,reply,before);
  assert.deepEqual(reply.meta.productStock.matchingSkuIds,['3200002']);assert.match(reply.body,/预售/);
  for(const question of ['什么时候发货','预售时间是什么时候','那要等多久呢']){
    legacyFixedStockAnswer(f,reply);before=f.reads();const stockBefore=f.stockReads();reply=await f.generate(question);
    assert.equal(reply.meta.mode,'product-stock',question+': '+reply.body);assertStockReply(f,reply,before);assert.equal(reply.meta.productStock.inquiry,'dispatch',question);
    assert.deepEqual(reply.meta.productStock.matchingSkuIds,['3200002']);assert.equal(reply.meta.productStock.needsSpecification,false);
    assert.ok(f.stockReads()>stockBefore);assert.doesNotMatch(reply.body,/哪一款|哪个颜色|哪个尺码|都有现货|第一时间发出/);
  }
});

test('the exact reported stock question keeps the just-sent skirt and asks only for its missing size without a stock claim',async t=>{
  const f=await fixture(t),before=f.reads(),beforeStock=f.stockReads(),reply=await f.generate('是否有现货呢这款');
  assertStockReply(f,reply,before,{action:'clarify'});assert.equal(reply.meta.productStock.needsSpecification,true);
  assert.deepEqual(reply.meta.productStock.missingDimensions,['size']);assert.match(reply.body,/尺码/);assert.doesNotMatch(reply.body,/颜色/);
  assert.ok(f.stockReads()>beforeStock,'The stock-specific API must also be queried after the buyer message');
});

test('a storefront stock change after recommending the card is read again instead of repeating old availability',async t=>{
  const f=await fixture(t);for(const id of Object.keys(f.state.stockBySku))f.state.stockBySku[id]=0;
  const before=f.reads(),reply=await f.generate('绿色M码有现货吗');assertStockReply(f,reply,before);
  assert.match(reply.body,/线上(?:通用)?可售库存为\s*0|可售库存.{0,8}(?:为0|为 0|没有|售罄|无货)/);
  assert.doesNotMatch(reply.body,/库存充足|都有现货|可以直接下单/);
});

test('pre-sale SKU configuration is not presented as warehouse ready stock despite a positive stock number',async t=>{
  const f=await fixture(t);f.state.product.skus=f.state.product.skus.map(value=>({...value,sku_deliver_info:{...value.sku_deliver_info,stock_type:1}}));
  const before=f.reads(),reply=await f.generate('绿色M码有现货吗');assertStockReply(f,reply,before);
  assert.match(reply.body,/预售/);assert.doesNotMatch(reply.body,/是现货|有现货|现货销售|都有现货|下单就发/);
});

test('mixed stock and pre-sale variants clarify the requested specification instead of making one whole-item promise',async t=>{
  const f=await fixture(t);f.state.product.skus[1].sku_deliver_info.stock_type=1;
  const before=f.reads(),reply=await f.generate('是否有现货呢这款');assertStockReply(f,reply,before,{action:'clarify'});
  assert.equal(reply.meta.productStock.needsSpecification,true);assert.deepEqual(reply.meta.productStock.missingDimensions,['size']);assert.match(reply.body,/尺码|规格/);
  assert.doesNotMatch(reply.body,/都有现货|全部现货|全部预售/);
});

test('missing official stock data is disclosed rather than inferred from the title or on-sale status',async t=>{
  const f=await fixture(t);f.state.stockAvailable=false;
  const before=f.reads(),reply=await f.generate('绿色M码有现货吗');assertStockReply(f,reply,before,{action:'clarify'});
  assert.match(reply.body,/无法确认|不能(?:完整)?确认|未提供|缺少|尚未.*确认/);
  assert.doesNotMatch(reply.body,/库存充足|是现货|有现货|可以直接下单/);
});

test('an explicit request for a human still takes precedence over stock lookups',async t=>{
  const f=await fixture(t),before=f.reads(),reply=await f.generate('我要人工客服帮我核实这款现货');
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffBlocking,true);
  assert.equal(reply.meta.delivery,'sent');assert.equal(f.reads(),before);
});

test('a requested SKU with no stock does not inherit another size online inventory',async t=>{
  const f=await fixture(t);f.state.stockBySku['3200001']=0;
  const before=f.reads(),reply=await f.generate('绿色M码还有现货吗');assertStockReply(f,reply,before);
  assert.match(reply.body,/线上(?:通用)?可售库存为\s*0/);assert.doesNotMatch(reply.body,/有(?:通用)?可售库存|都有现货/);
});

test('a requested ready-stock SKU can be answered without treating another size pre-sale setting as its own',async t=>{
  const f=await fixture(t);f.state.product.skus[1].sku_deliver_info.stock_type=1;
  const before=f.reads(),reply=await f.generate('绿色M码还有现货吗');assertStockReply(f,reply,before);
  assert.match(reply.body,/标为现货/);assert.doesNotMatch(reply.body,/设置为预售|规格.*不一样/);
});

for(const [selected,nextState] of [['M码','zero'],['绿色M码','presale']]){
  test('a bare '+selected+' stock clarification and later L selection retain the card while using the latest requested size',async t=>{
    const f=await fixture(t);f.state.product.skus[1].sku_deliver_info.stock_type=1;
    const first=await f.generate('是否有现货呢这款');assert.equal(first.meta.action,'clarify');
    const beforeM=f.reads(),stockBeforeM=f.stockReads(),middle=await f.generate(selected);
    assertStockReply(f,middle,beforeM);assert.ok(f.stockReads()>stockBeforeM);
    assert.match(middle.body,/标为现货/);assert.match(middle.body,/绿色.*M/);
    assert.doesNotMatch(middle.body,/设置为预售/);
    if(nextState==='zero')f.state.stockBySku['3200002']=0;
    const beforeL=f.reads(),stockBeforeL=f.stockReads(),last=await f.generate('L码');
    assertStockReply(f,last,beforeL);assert.ok(f.stockReads()>stockBeforeL);
    assert.match(last.body,/绿色.*L/);assert.doesNotMatch(last.body,/标为现货/);
    if(nextState==='zero')assert.match(last.body,/线上(?:通用)?可售库存为\s*0/);
    else assert.match(last.body,/设置为预售/);
    assert.ok(last.meta.sources.some(source=>/尺码大小：L/.test(source.body)));
    assert.equal(last.meta.sources.some(source=>/尺码大小：M/.test(source.body)),false);
  });
}

for(const question of ['杏色有货吗','藏青色M码有货吗','42码有货吗']){
  test('an unknown requested specification '+question+' never receives another option availability',async t=>{
    const f=await fixture(t),before=f.reads(),reply=await f.generate(question);
    assertStockReply(f,reply,before,{action:'clarify'});
    assert.equal(reply.meta.productStock.needsSpecification,true);assert.match(reply.body,/颜色|尺码|规格/);
    assert.doesNotMatch(reply.body,/标为现货|有可售库存|设置为预售|库存为\s*0/);
  });
}

for(const failure of ['http','permission']){
  test('a live stock '+failure+' failure does not fall back to stale positive product fields',async t=>{
    const f=await fixture(t);f.state.stockError=failure;
    assert.ok(f.state.product.skus.every(value=>value.stock_num>0),'The misleading old product quantity remains positive');
    const before=f.reads(),beforeStock=f.stockReads(),reply=await f.generate('绿色M码有现货吗');
    assertStockReply(f,reply,before,{action:'clarify'});assert.ok(f.stockReads()>beforeStock);
    assert.match(reply.body,/无法确认|不能(?:完整)?确认|未提供|没有|未匹配|核对/);
    assert.doesNotMatch(reply.body,/标为现货|有可售库存|设置为预售|库存为\s*0/);
  });
}
