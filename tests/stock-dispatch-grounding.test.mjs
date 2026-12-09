import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {makePreview} from '../server/assistant.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {applyMerchantDispatchPolicy,approvedDispatchPolicy} from '../server/product-dispatch-policy.mjs';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

const accountId='grounding-shop',nativeProductId='10000000001001',stamp='2026-12-04T06:00:00.000Z';
const canned='合成旧话术：这款是预售，预计付款后三天发出。';
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(accountId,'wechat','合成核验店','','',stamp,stamp);
  let calls=0;
  const fixed=(question,id='saved-presale')=>{
    db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify([question]),canned,'exact',1,stamp,stamp);
    return id;
  };
  const preview=patch=>makePreview({db,accountId,clock:()=>Date.parse(stamp),apiKey:'synthetic-not-a-real-key',
    fetchImpl:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',fixedReplyId:'saved-presale',reply:'',sourceIds:[]})}}]});},...patch});
  return {db,fixed,preview,get calls(){return calls;}};
}
function assertNoUngroundedAnswer(result){
  assert.ok(['clarify','answer'].includes(result.action),result.reply);
  assert.notEqual(result.reply,canned);
  assert.equal(result.fixedReplyId==null,true);
  assert.notEqual(result.mode,'training-qa');
  assert.doesNotMatch(result.reply,/(?:这款|本款).{0,8}(?:是预售|有现货|是现货)|三天发出|定位定制|品质|运费险/);
  assert.equal(result.productStock?.stockVerified===true,false);
}
const knownProduct=()=>({accountId,nativeProductId,title:'合成休闲外套',status:5,dataType:1,fetchedAt:stamp});
function evidence(){
  return formatOfficialProductEvidence({accountId,verifiedAccountId:accountId,nativeProductId,fetchedAt:stamp,
    product:{product_id:nativeProductId,title:'合成休闲外套',status:5,spu_deliver_info:{is_spu_range:0},skus:[{
      sku_id:'1001',status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰色'},{attr_key:'尺码',attr_value:'M'}],
      sku_deliver_info:{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7},
    }]},stockResponse:{errcode:0,data:{spu_stock_list:[{product_id:nativeProductId,sku_stock:[{sku_id:'1001',normal_stock_num:4}]}]}}});
}

for(const question of ['现货还是预售','什么时候发货','预售时间是什么时候']){
  test('an exact saved response cannot replace missing current stock/dispatch evidence: '+question,async t=>{
    const f=fixture(t);f.fixed(question);
    const result=await f.preview({question});assertNoUngroundedAnswer(result);
    assert.equal(result.action,'clarify');assert.match(result.reply,/商品|链接|款号|哪款/);
    assert.equal(f.calls,0);assert.equal(f.db.prepare('SELECT reply FROM fixed_replies').get().reply,canned,'The saved rule must stay unchanged.');
  });
}

test('semantic fixed selection is not offered a chance to label an unidentified item preorder',async t=>{
  const f=fixture(t);f.fixed('合成预售等待安抚说明');
  const result=await f.preview({question:'这件现在拍要等几天才会寄出？'});
  assertNoUngroundedAnswer(result);assert.equal(result.action,'clarify');assert.equal(f.calls,0);
});

test('approved training QA still needs current product evidence for an operational stock question',async t=>{
  const f=fixture(t);createAccessControl(f.db);
  f.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('trainer','trainer','合成店主','owner','synthetic-unused-hash',0,now(),now());
  const coach=createTrainingCoach({db:f.db,isMember:()=>true,consult:async()=>({reply:'',proposals:[]})});
  const rule=coach.createRule({type:'qa',title:'合成预售标准话术',question:'现货还是预售',answer:canned,status:'approved'},{id:'trainer'});
  const result=await f.preview({question:rule.question});assertNoUngroundedAnswer(result);
  assert.equal(result.action,'clarify');assert.equal(f.calls,0);
  assert.equal(f.db.prepare('SELECT answer,status FROM training_coach_rules WHERE id=?').get(rule.id).answer,canned);
});

test('a known item with missing, stale, other-shop or other-product evidence cannot fall back or ask for its card again',async t=>{
  const f=fixture(t);f.fixed('米灰M码什么时候发货');
  for(const officialProductEvidence of [[],[{...evidence(),fetchedAt:'2026-12-03T06:00:00.000Z'}],[{...evidence(),accountId:'different-shop'}],[{...evidence(),nativeProductId:'10000000001002'}]]){
    const result=await f.preview({question:'米灰M码什么时候发货',officialProduct:knownProduct(),officialProductEvidence});
    assertNoUngroundedAnswer(result);assert.equal(result.mode,'product-stock-unverified');
    assert.doesNotMatch(result.reply,/发.{0,5}(?:商品卡|链接)|哪(?:一)?款|款号/);
  }
  assert.equal(f.calls,0);
});

test('fresh same-shop exact-SKU evidence takes precedence over saved boilerplate without a model call',async t=>{
  const f=fixture(t);f.fixed('米灰M码有现货吗');
  const result=await f.preview({question:'米灰M码有现货吗',officialProduct:knownProduct(),officialProductEvidence:[evidence()]});
  assert.equal(result.mode,'product-stock');assert.equal(result.productStock.stockVerified,true);
  assert.deepEqual(result.productStock.matchingSkuIds,['1001']);assert.match(result.reply,/预售/);
  assert.notEqual(result.reply,canned);assert.equal(f.calls,0);
});

test('fresh selected-option dispatch evidence keeps the approved seven-day to three-to-five-day estimate',async t=>{
  const f=fixture(t);f.fixed('米灰M码什么时候发货');
  const officialProduct=knownProduct(),officialProductEvidence=[evidence()];
  const preview=await f.preview({question:'米灰M码什么时候发货',officialProduct,officialProductEvidence});
  const result=applyMerchantDispatchPolicy({result:preview,officialProduct,officialProductEvidence,accountId,
    policy:approvedDispatchPolicy([accountId],'2026-12-03T06:00:00.000Z'),clock:()=>Date.parse(stamp)});
  assert.equal(result.mode,'product-stock');assert.equal(result.productStock.dispatchRuleVerified,true);
  assert.equal(result.merchantDispatchPolicy.configuredDays,7);assert.deepEqual(result.merchantDispatchPolicy.estimateDays,[3,5]);
  assert.match(result.reply,/3.{0,2}5天/);assert.notEqual(result.reply,canned);assert.equal(f.calls,0);
});

test('an already purchased order cannot use a product preorder fixed reply in standalone preview',async t=>{
  const f=fixture(t),question='我昨天已经下单了，什么时候发货';f.fixed(question);
  const result=await f.preview({question});assertNoUngroundedAnswer(result);
  assert.equal(result.action,'clarify');assert.match(result.reply,/订单/);assert.equal(f.calls,0);
});

test('ordinary nonoperational saved policies keep their original exact answer',async t=>{
  const f=fixture(t),question='衣服怎么收纳',reply='合成已审核说明：请折叠放在干燥处。';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('storage-policy',JSON.stringify([question]),reply,'exact',1,stamp,stamp);
  const result=await f.preview({question});assert.equal(result.mode,'fixed');assert.equal(result.reply,reply);assert.equal(f.calls,0);
});

test('an exact approved explanation about a long wait remains available when no stock or dispatch estimate is requested',async t=>{
  const f=fixture(t),question='预售时间太长了',reply='合成已审核安抚说明：谢谢您的理解，具体以商品标注的时效为准。';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('wait-explanation',JSON.stringify([question]),reply,'exact',1,stamp,stamp);
  const result=await f.preview({question});assert.equal(result.mode,'fixed');assert.equal(result.reply,reply);assert.equal(f.calls,0);
});

test('explicit human and actual order-change instructions retain mandatory handoff priority',async t=>{
  const f=fixture(t);
  for(const question of ['现货还是预售，转人工','我已经下单，把米灰M码改为L码']){
    const result=await f.preview({question});assert.equal(result.action,'handoff');assert.equal(result.handoffBlocking,true);
  }
  assert.equal(f.calls,0);
});

async function purchasedOrderApp(t,task,{question='我昨天已经下单了，什么时候发货？',purchased=true,priorCanned=false}={}){
  const orderId='370000000000002001',purchasedPid='10000000002002',buyer='synthetic-grounding-order-buyer';
  const selectedPid=purchased?purchasedPid:nativeProductId;
  const created=Math.floor(Date.now()/1000)-3600;let secrets={},sequence=0;const calls=[],modelCalls=[];
  const product={product_id:selectedPid,title:'合成核验长裤',status:5,spu_code:'SYNTHETIC',attrs:[],head_imgs:[],
    desc_info:{desc:'',imgs:[]},spu_deliver_info:{is_spu_range:0},skus:[{sku_id:'2001',status:5,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}],
      sku_deliver_info:{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7}}]};
  const order={order_id:orderId,openid:buyer,status:20,create_time:created,order_detail:{
    product_infos:[{product_id:purchasedPid,sku_id:'2001',title:'合成已购长裤',sku_cnt:1,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}]}],
    pay_info:{pay_time:created+60},delivery_info:{deliver_method:0,delivery_product_info:[]}}};
  const app=createApp({dbPath:':memory:',seed:false,enableAutonomousReception:true,apiKey:'synthetic-order-grounding-key',
    wechatDebounceMs:1_000_000,channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path:url.pathname,body});
      if(url.hostname==='dashscope.aliyuncs.com'){
        modelCalls.push(body);assert.ok(body.tools?.some(tool=>tool.function.name==='respond_to_buyer'));
        const observed=body.messages.findLast(message=>message.role==='tool');
        const choices={
          'product-stock':['query_current_stock','check-availability'],
          'product-dispatch':['query_current_stock','check-dispatch-time'],
          recommendation:['search_shop_products','find-products'],
          'product-question':['read_current_product','ask-product-information'],
        };
        const [tool,meaning]=choices[task],name=observed?'respond_to_buyer':tool;
        const value=observed?(()=>{const result=JSON.parse(observed.content);return {reply:result.reply,sourceIds:result.sources.map(source=>source.id),answerType:'evidence',missingFields:[]};})()
          :{task,meaning,slots:{},...(task==='product-question'?{subject:'other'}:{})};
        return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{
          id:'synthetic-grounding-tool-'+modelCalls.length,type:'function',function:{name,arguments:JSON.stringify(value)},
        }]}}],usage:{prompt_tokens:10,completion_tokens:5}});
      }
      if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-order-grounding-token',expires_in:7200});
      if(url.pathname==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(url.pathname==='/relay/ack')return Response.json({ok:true});
      if(url.pathname==='/channels/ec/order/list/get'){
        assert.equal(body.openid,buyer,'Discovery must remain scoped to the actual native buyer.');
        return Response.json({errcode:0,order_id_list:[orderId],has_more:false,next_key:''});
      }
      if(url.pathname==='/channels/ec/order/get'){assert.equal(body.order_id,orderId);return Response.json({errcode:0,order:structuredClone(order)});}
      if(url.pathname==='/channels/ec/product/get'){
        assert.equal(body.product_id,selectedPid,'Only the current verified task product may supply evidence.');
        return Response.json({errcode:0,product:structuredClone(product)});
      }
      if(url.pathname==='/channels/ec/product/stock/batchget'){
        assert.deepEqual(body.product_id,[selectedPid]);
        return Response.json({errcode:0,data:{spu_stock_list:[{product_id:selectedPid,sku_stock:[{sku_id:'2001',normal_stock_num:0}]}]}});
      }
      assert.fail('Unexpected isolated order-grounding upstream '+url.hostname+url.pathname);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},
      ...(value===undefined?{}:{body:JSON.stringify(value)})});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成已购订单核验店'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticOrderGroundingSecret2026',relayUrl:'https://callback.example.invalid'});
  await request('/wechat/'+aid+'/check','POST',{});
  await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const settings=JSON.parse(app.db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  app.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...settings,merchantDispatchPolicy:approvedDispatchPolicy([aid],new Date(Date.now()-86400000).toISOString())}));
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_grounding',FromUserName:buyer,CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-grounding-input-'+(++sequence),...value});
    return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyer).conversation_id;
  };
  const cid=ingest({msg_type:'product_share',product_share:{product_id:nativeProductId}});
  app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-grounding-known',cid,'assistant','想了解这款哪方面呢？',JSON.stringify({mode:'rule',action:'clarify'}),now());
  if(priorCanned){
    ingest({msg_type:'text',text:{content:'这款什么时候发货？'}});
    app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-grounding-old-canned',cid,'assistant',canned,JSON.stringify({mode:'fixed-ai',action:'answer',fixedReplyId:'historical-synthetic-canned'}),now());
  }
  ingest({msg_type:'text',text:{content:question}});
  const generate=async()=>{
    await app.wechat.generate(cid);
    const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);
    assert.ok(row);return {...JSON.parse(row.meta),reply:row.body};
  };
  return {app,cid,calls,modelCalls,orderId,purchasedPid,generate};
}

for(const [task,question,priorCanned]of [['recommendation','这款什么时候发货？',false],['product-question','这款什么时候发货？',false],['recommendation','那要等多久？',true],['product-question','那要等多久？',true]]){
  test('the app grounds '+question+' in current stock despite a mistaken '+task+' tool'+(priorCanned?' after old boilerplate':''),async t=>{
    const f=await purchasedOrderApp(t,task,{question,purchased:false,priorCanned}),result=await f.generate();
    assert.equal(result.mode,'product-stock');assert.equal(result.action,'answer');assert.deepEqual(result.productStock.matchingSkuIds,['2001']);
    assert.equal(result.merchantDispatchPolicy.configuredDays,7);assert.match(result.reply,/3.{0,2}5天/);assert.notEqual(result.reply,canned);
    assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/stock/batchget'));
    assert.equal(f.calls.some(call=>call.path.includes('/channels/ec/order/')),false);
    assert.ok(f.modelCalls.length>=1);assert.equal(f.calls.some(call=>/sendmsg|acceptapply|genaftersaleorder/.test(call.path)),false);
  });
}

for(const task of ['product-stock','product-dispatch']){
  test('the app re-reads the actual buyer order despite a mistaken autonomous '+task+' tool and unrelated product card',async t=>{
    const f=await purchasedOrderApp(t,task),result=await f.generate();
    assert.equal(result.mode,'ai-logistics');assert.equal(result.action,'answer');assert.equal(result.logistics.orderId,f.orderId);
    assert.equal(result.orderDispatch.products[0].nativeProductId,f.purchasedPid);
    assert.equal(result.orderDispatch.products[0].nativeSkuId,'2001');
    assert.match(result.reply,/3.{0,2}5天/);assert.notEqual(result.reply,canned);
    const discovery=f.calls.findIndex(call=>call.path==='/channels/ec/order/list/get');
    const lookup=f.calls.findIndex(call=>call.path==='/channels/ec/order/get');
    const productRead=f.calls.findIndex(call=>call.path==='/channels/ec/product/get');
    assert.ok(discovery>=0&&lookup>discovery&&productRead>lookup,'Buyer-scoped discovery and ownership lookup must precede purchased-SKU inspection.');
    assert.ok(f.modelCalls.length>=1);assert.equal(f.app.db.prepare('SELECT COUNT(*) AS count FROM wechat_outbox').get().count,1);
    assert.equal(f.calls.some(call=>/sendmsg|acceptapply|genaftersaleorder|address\/update/.test(call.path)),false);
  });
}
