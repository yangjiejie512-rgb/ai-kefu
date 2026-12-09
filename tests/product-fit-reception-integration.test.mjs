import test from 'node:test';
import assert from 'node:assert/strict';
import {once}from'node:events';
import {createApp}from'../server/app.mjs';
import {now}from'../server/store.mjs';
import {MERCHANT_FIT_KNOWLEDGE_TITLE,MERCHANT_FIT_KNOWLEDGE_BODY}from'../server/merchant-fit-policy.mjs';

const pid='8104391',policyId='synthetic-owner-fit-policy';
const product=()=>({product_id:pid,title:'04391 合成当前版型外套',spu_code:'04391',status:5,head_imgs:[],attrs:[{attr_key:'版型',attr_value:'宽松型'}],
  desc_info:{desc:[],imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},skus:['M(90-110斤)','L(110-130斤)'].map((size,index)=>({sku_id:String(439100+index),status:5,
    sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:size}],sku_deliver_info:{stock_type:0}}))});

// The real callback, product reads, policy lookup and outbox run in memory.
// Both shops and every provider response are synthetic; no real I/O is allowed.
async function fixture(t,{approved=true}={}){
  let secrets={},serial=0;const reads=[],stockReads=[],sent=[],contexts=[],unexpected=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-product-fit-key',wechatDebounceMs:1000000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,payload=typeof options.body==='string'?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:payload.appid==='wx1234567890abcdef'?'synthetic-fit-token-b':'synthetic-fit-token-a',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/product/get'){assert.equal(payload.product_id,pid);assert.equal(payload.data_type,1);reads.push({...payload,token:url.searchParams.get('access_token')});return Response.json({errcode:0,product:product()});}
      if(path==='/channels/ec/product/stock/batchget'){
        assert.deepEqual(payload,{product_id:[pid],stock_type:0});stockReads.push({...payload,token:url.searchParams.get('access_token')});
        return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:[{sku_id:'439100',normal_stock_num:4},{sku_id:'439101',normal_stock_num:9}]}]}});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-fit-product'});
      if(path==='/channels/ec/commkf/sendmsg'){sent.push({...payload,token:url.searchParams.get('access_token')});assert.equal(payload.msg_type,'text');return Response.json({errcode:0,msg_id:'synthetic-fit-receipt-'+sent.length});}
      if(url.hostname==='dashscope.aliyuncs.com'){
        const context=JSON.parse(payload.messages[1].content);contexts.push(context);
        const source=context.knowledge?.find(row=>row.source==='wechat-official-online-product');assert.ok(source,'A fallback may only discuss the freshly identified item');
        const fit=/遮肉|遮肚|小肚子|显肚|显胖/u.test(context.question);
        if(fit){assert.equal(context.knowledge.some(row=>row.id===policyId||String(row.body||'').includes(MERCHANT_FIT_KNOWLEDGE_BODY)),false,'Another shop or inactive policy cannot be supplied to the model');}
        const reply=fit?'这款参数标注宽松型，实际穿着效果还要结合身形和试穿情况。':'按这款规格，100斤可先参考M码（90–110斤），选码仅供参考。';
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',
          fixedReplyId:null,actionSourceId:null,sourceIds:[source.id],reply})}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated product-fit request '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;}
  async function shop(name,appId){const aid=(await request('/accounts','POST',{platform:'wechat',name})).id;await request('/wechat/'+aid+'/setup','POST',{});
    await request('/wechat/'+aid+'/config','PUT',{appId,appSecret:'syntheticFitSecret0123456789abcd',relayUrl:'https://fit-callback.example.com'});await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});return aid;}
  const aid=await shop('合成已审核遮肉口径店','wx0123456789abcdef'),otherAid=await shop('合成未审核其它店','wx1234567890abcdef');
  const stamp=now();app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(policyId,null,MERCHANT_FIT_KNOWLEDGE_TITLE,MERCHANT_FIT_KNOWLEDGE_BODY,'尺码版型',approved?'approved':'draft',stamp,stamp);
  app.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(policyId,aid);
  const cid=(accountId=aid)=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(accountId)?.conversation_id;
  const ingest=(value,accountId=aid)=>{app.wechat.ingest(accountId,{ToUserName:'gh_synthetic_fit_shop',FromUserName:'synthetic_fit_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-fit-in-'+(++serial),
    ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid(accountId);};
  const latest=(accountId=aid)=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid(accountId));return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(value,accountId=aid)=>{if(value!==undefined)ingest(value,accountId);await app.wechat.generate(cid(accountId));await app.wechat.sync();return latest(accountId);};
  const start=async(accountId=aid)=>{ingest({msg_type:'product_share',product_share:{product_id:pid}},accountId);const first=await generate('我100斤',accountId);assert.equal(first.meta.action,'answer',first.body);assert.match(first.body,/M(?:码|[（(])/);
    const second=await generate('穿多大',accountId);assert.equal(second.meta.action,'answer',second.body);assert.match(second.body,/M(?:码|[（(])/);assert.match(second.body,/100斤/);return second;};
  return {...app,aid,otherAid,reads,stockReads,sent,contexts,cid,ingest,latest,generate,start};
}

function assertSent(f,result,before){
  assert.equal(result.meta.delivery,'sent',JSON.stringify(result.meta));assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(result.id).status,'sent');
  assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text']);assert.equal(f.sent.at(-1).text.content,result.body);
}
function noUnsupportedPromise(reply){assert.doesNotMatch(reply,/绝对|絕對|一定(?:显瘦|遮住|遮肉)|保证(?:显瘦|遮住|遮肉)|完全遮住|瘦\d+|(?:腰围|胸围|衣长).{0,6}\d+|厘米|cm/u);}

test('04391 card then 100斤 and sizing answers retain the exact current item for three approved fit followups and send real text receipts',async t=>{
  const f=await fixture(t);await f.start();const modelCount=f.contexts.length;
  for(const question of ['衣服遮肉吗','遮肚子吗','小肚子穿会不会显']){
    const reads=f.reads.length,before=f.sent.length,result=await f.generate(question);assert.equal(result.meta.action,'answer',result.body);assertSent(f,result,before);
    assert.match(result.body,/遮肉|遮肚/);assert.doesNotMatch(result.body,/人工|稍等|哪一款|发一下.*(?:商品|链接)|购物问题吗|穿多大|身高体重/);noUnsupportedPromise(result.body);
    assert.ok(f.reads.slice(reads).some(row=>row.product_id===pid&&row.token==='synthetic-fit-token-a'),'The same-shop current product/get must be read again');
    assert.ok(result.meta.sources.some(source=>source.id===policyId),'An applicable current owner-approved policy must support the answer');
    assert.equal(result.meta.mode,'merchant-fit-policy');assert.equal(result.meta.productFit.accountId,f.aid);assert.equal(result.meta.productFit.nativeProductId,pid);
    assert.equal(result.meta.productFit.knowledgeId,policyId);assert.equal(result.meta.productFit.concealment,true);assert.equal(result.meta.productFit.visualSlimnessGuaranteed,false);
    assert.ok(result.meta.sources.some(source=>source.id===policyId&&source.source==='merchant-approved-fit-policy'&&source.accountId===f.aid));
    assert.equal(f.contexts.length,modelCount,'A known approved fit statement should not need another model to guess');
  }
});

test('another shop using the same native product ID cannot borrow this account owner-approved fit statement',async t=>{
  const f=await fixture(t);await f.start(f.otherAid);const reads=f.reads.length,before=f.sent.length,result=await f.generate('衣服遮肉吗',f.otherAid);
  assertSent(f,result,before);assert.ok(f.reads.slice(reads).some(row=>row.product_id===pid&&row.token==='synthetic-fit-token-b'));
  assert.equal((result.meta.sources||[]).some(source=>source.id===policyId||source.accountId===f.aid),false);
  assert.doesNotMatch(result.body,/本店(?:衣服|衣服款式|衣服版型)?都遮肉|我们(?:家|店)(?:衣服)?都遮肉|这款(?:很|可以|能)?遮肉/u);noUnsupportedPromise(result.body);
});

test('a draft fit policy does not authorize the same owner confirmation for an otherwise identified garment',async t=>{
  const f=await fixture(t,{approved:false});await f.start();const before=f.sent.length,result=await f.generate('衣服遮肉吗');assertSent(f,result,before);
  assert.equal((result.meta.sources||[]).some(source=>source.id===policyId),false);assert.doesNotMatch(result.body,/本店(?:衣服)?都遮肉|这款(?:很|可以|能)?遮肉/u);noUnsupportedPromise(result.body);
});

test('pausing an earlier approved fit statement stops new replies from treating the old confirmation as still active',async t=>{
  const f=await fixture(t);await f.start();const initial=await f.generate('衣服遮肉吗');assert.ok(initial.meta.sources.some(source=>source.id===policyId));
  f.db.prepare("UPDATE knowledge SET status='draft',updated_at=? WHERE id=?").run(now(),policyId);
  const before=f.sent.length,result=await f.generate('遮肚子吗');assertSent(f,result,before);assert.equal((result.meta.sources||[]).some(source=>source.id===policyId),false);
  assert.doesNotMatch(result.body,/本店(?:衣服)?都遮肉|这款(?:很|可以|能)?遮肉/u);noUnsupportedPromise(result.body);
});

test('fit questions do not bypass actual refund, invoice or explicit human requests',async t=>{
  for(const [question,category]of [['衣服遮肉吗，帮我退款','after-sales'],['遮肚子吗，帮我开发票','invoice'],['小肚子穿会不会显，我要人工客服','manual']]){
    const f=await fixture(t);await f.start();const before=f.sent.length,models=f.contexts.length,result=await f.generate(question);assert.equal(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,category);assert.equal(result.meta.handoffBlocking,true);assertSent(f,result,before);
    assert.equal(f.contexts.length,models);assert.equal((result.meta.sources||[]).some(source=>source.id===policyId),false);
  }
});

test('a mixed fit and exact-option stock inquiry keeps the verified current SKU answer and composes the approved fit statement into its real text receipt',async t=>{
  const f=await fixture(t);await f.start();const before=f.sent.length,reads=f.reads.length,stockReads=f.stockReads.length,modelCount=f.contexts.length;
  const result=await f.generate('遮肉吗，米灰M码有现货吗');assertSent(f,result,before);
  assert.equal(result.meta.mode,'product-stock');assert.equal(result.meta.action,'answer',JSON.stringify({reply:result.body,reason:result.meta.reason,stock:result.meta.productStock,fit:result.meta.productFit}));assert.equal(result.meta.handoffCategory,undefined);assert.notEqual(result.meta.handoffBlocking,true);
  assert.equal(result.meta.productStock.stockVerified,true);assert.equal(result.meta.productStock.needsSpecification,false);assert.deepEqual(result.meta.productStock.matchingSkuIds,['439100']);
  assert.ok(result.meta.productFit,JSON.stringify({reply:result.body,stock:result.meta.productStock,sources:result.meta.sources?.map(source=>({id:source.id,source:source.source}))}));
  assert.equal(result.meta.productFit.accountId,f.aid);assert.equal(result.meta.productFit.nativeProductId,pid);assert.equal(result.meta.productFit.knowledgeId,policyId);assert.equal(result.meta.productFit.visualSlimnessGuaranteed,false);
  const stockSource=result.meta.sources.find(source=>source.source==='wechat-product-stock'&&source.accountId===f.aid&&source.nativeProductId===pid&&source.countsSource==='batchgetstock');assert.ok(stockSource);
  assert.match(stockSource.body,/尺码：M\(90-110斤\).*线上通用可售库存：4/u);assert.doesNotMatch(stockSource.body,/L\(110-130斤\)|库存：9/u);
  assert.ok(stockSource.sourcePaths.includes('data.spu_stock_list[0].sku_stock[0].normal_stock_num'));
  assert.ok(result.meta.sources.some(source=>source.source==='merchant-approved-fit-policy'&&source.id===policyId&&source.accountId===f.aid));
  assert.match(result.body,/遮肉/);assert.match(result.body,/现货|库存/);assert.doesNotMatch(result.body,/哪一款|发一下商品|人工客服|稍等/);noUnsupportedPromise(result.body);
  assert.ok(f.reads.slice(reads).some(row=>row.product_id===pid&&row.token==='synthetic-fit-token-a'));
  assert.equal(f.stockReads.length,stockReads+1);assert.equal(f.stockReads.at(-1).token,'synthetic-fit-token-a');assert.equal(f.contexts.length,modelCount);
});
