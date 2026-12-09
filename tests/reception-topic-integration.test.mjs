import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const pid='10001660904391',foreignPid='10001660999999';
const product=()=>({product_id:pid,title:'04391 合成当前尺码外套',spu_code:'04391',status:5,head_imgs:[],
  attrs:[{attr_key:'版型',attr_value:'宽松型'}],desc_info:{desc:[],imgs:[]},size_chart:{enable:false,specification_list:[]},
  skus:['M(90-110斤)','L(110-130斤)','XL(130-150斤)'].map((size,index)=>({sku_id:String(439100+index),status:5,
    sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:size}]}))});

// All application, callback, assignment and outbox behavior is real. Only
// external I/O is intercepted, with synthetic credentials and an in-memory DB.
async function fixture(t){
  let secrets={},sequence=0;const sent=[],reads=[],contexts=[],unexpected=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-topic-integration-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,payload=typeof options.body==='string'?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-topic-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/product/get'){
        reads.push(payload);assert.equal(payload.product_id,pid,'Only the fresh current-shop card may be read');assert.equal(payload.data_type,1);
        return Response.json({errcode:0,product:product()});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-topic-product'});
      if(path==='/channels/ec/commkf/sendmsg'){
        sent.push(payload);assert.equal(payload.msg_type,'text');return Response.json({errcode:0,msg_id:'synthetic-topic-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        assert.notEqual(payload.model,'qwen3-vl-plus','This fixture uses explicit text size ranges, not a vision guess');
        const context=JSON.parse(payload.messages[1].content);contexts.push(context);
        const source=context.knowledge?.find(row=>row.source==='wechat-official-online-product');
        assert.ok(source,'Only a final sizing response backed by fresh official facts may use the mock model');
        assert.equal(source.nativeProductId,pid);assert.equal(source.accountId,context.productAvailability.accountId);
        assert.match(source.body,/M\(90-110斤\)/);
        assert.match(JSON.stringify({question:context.question,history:context.history}),/100斤/,'Buyer measurements must survive the new-topic view');
        assert.doesNotMatch(JSON.stringify(context.history),/我需要退款|客服已经下班/,'Unresolved refund text must not contaminate a sizing prompt');
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',
          knowledgeCoverage:'complete',conversationIntent:'shopping',handoffCategory:null,fixedReplyId:null,actionSourceId:null,
          reply:'按这款标注的规格，100斤可先参考M码（90–110斤），您也可以告诉我身高，选码仅供参考。',sourceIds:[source.id]})}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated topic request '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成退款新话题隔离店'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticTopicSecret2026',relayUrl:'https://topic-callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const {id:otherAid}=await request('/accounts','POST',{platform:'wechat',name:'另一家合成店铺'});
  app.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(otherAid,foreignPid,'04391 外店不同商品','04391','',5,now());
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_topic_shop',FromUserName:'synthetic_topic_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-topic-in-'+(++sequence),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();
  };
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async value=>{if(value!==undefined)ingest(value);await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const pending=async()=>pendingHandoffs(await request('/bootstrap')).filter(row=>row.id===cid());
  const assertSent=reply=>{
    assert.equal(reply.meta.delivery,'sent',JSON.stringify(reply.meta));assert.equal(app.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(reply.id)?.status,'sent');
    assert.equal(sent.at(-1).text.content,reply.body);
  };
  const beginRefund=async()=>{
    const reply=await generate('我需要退款');assertSent(reply);assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,'after-sales');
    assert.equal(reply.meta.handoffBlocking,true);assert.equal((await pending()).some(row=>row.handoffCategory==='after-sales'&&row.handoffBlocking),true);return reply;
  };
  return {...app,aid,otherAid,cid,request,ingest,latest,generate,pending,beginRefund,assertSent,sent,reads,contexts};
}

function assertIndependent(f,reply){
  f.assertSent(reply);assert.ok(['answer','clarify'].includes(reply.meta.action),reply.body);assert.notEqual(reply.meta.handoffBlocking,true);
  assert.equal(reply.meta.handoffCategory==null,true);assert.doesNotMatch(reply.body,/售后|退款|稍等|人工客服已经|人工客服进一步|早上8点|客服已经下班/);
}

test('refund pending -> identity -> recommendation clarification -> greeting -> 04391 sizing really sends independent replies while preserving and resuming the refund',async t=>{
  const f=await fixture(t),refund=await f.beginRefund();
  let reply=await f.generate('你是谁');assertIndependent(f,reply);assert.match(reply.body,/AI客服|智能客服/);assert.equal(f.contexts.length,0);
  reply=await f.generate('给我推荐几个款');assertIndependent(f,reply);assert.match(reply.body,/哪一类|哪类|什么款|哪种|上衣|裤装|裙装|衣服/);assert.equal(reply.meta.productCard,undefined);assert.equal(f.contexts.length,0);
  reply=await f.generate('你好');assertIndependent(f,reply);assert.equal(f.contexts.length,0);
  const reads=f.reads.length,before=f.sent.length;
  f.ingest({msg_type:'product_share',product_share:{product_id:pid}});f.ingest('我100斤');reply=await f.generate();
  assertIndependent(f,reply);assert.ok(f.reads.length>reads,'The current same-store product/get must actually run');
  assert.ok(reply.meta.sources.some(source=>source.source==='wechat-official-online-product'&&source.accountId===f.aid&&source.nativeProductId===pid));
  assert.match(reply.body,/M(?:码|[（(])|身高|平时穿/);assert.match(reply.body,/100|身高/);assert.doesNotMatch(reply.body,/发一下.*(?:商品|链接)|哪一款|保证合身/);
  const priorReads=f.reads.length;reply=await f.generate('穿什么码数');assertIndependent(f,reply);
  assert.ok(f.reads.length>priorReads,'The separate size follow-up must refresh the same current product rather than reuse an old snapshot');
  assert.match(reply.body,/100斤/,'The earlier buyer weight is preserved across an assistant answer');assert.match(reply.body,/M(?:码|[（(])|身高|平时穿/);
  assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text','text']);assert.equal(f.db.prepare('SELECT count(*) n FROM products').get().n,0);
  const stored=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(refund.id).meta);
  assert.equal(stored.handoffBlocking,true);assert.equal(stored.delivery,'sent');assert.equal((await f.pending()).some(row=>row.handoffCategory==='after-sales'&&row.handoffBlocking),true);
  assert.notEqual(f.db.prepare('SELECT state FROM conversation_assignments WHERE conversation_id=?').get(f.cid())?.state,'resolved');
  const resumed=await f.generate('退款好了没');f.assertSent(resumed);assert.equal(resumed.meta.action,'handoff');assert.equal(resumed.meta.handoffCategory,'after-sales');assert.equal(resumed.meta.handoffBlocking,true);
  assert.equal((await f.pending()).some(row=>row.handoffCategory==='after-sales'),true);
});

test('stored erroneous waits for later recommendation/card messages do not re-lock a pending refund topic',async t=>{
  const f=await fixture(t);await f.beginRefund();
  f.ingest('给我推荐几个款');const trigger=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(f.cid());
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-stored-wrong-wait',f.cid(),'assistant','售后需要人工客服处理，人工已经下班。',JSON.stringify({mode:'rule',action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,remote:true,delivery:'sent',sentAt:now(),replyTo:trigger.id}),now());
  f.ingest({msg_type:'product_share',product_share:{product_id:pid}});f.ingest('我100斤，穿什么码数');const before=f.reads.length,reply=await f.generate();
  assertIndependent(f,reply);assert.ok(f.reads.length>before);assert.match(reply.body,/M(?:码|[（(])|身高/);assert.equal((await f.pending()).some(row=>row.handoffCategory==='after-sales'),true);
  assert.equal(JSON.parse(f.db.prepare("SELECT meta FROM messages WHERE id='synthetic-stored-wrong-wait'").get().meta).handoffBlocking,true,'The fix is a routing view, never a historical rewrite');
});

test('explicit human requests retain priority over subsequent new-topic attempts',async t=>{
  const f=await fixture(t);await f.beginRefund();const manual=await f.generate('我要人工客服');assert.equal(manual.meta.action,'handoff');assert.equal(manual.meta.handoffCategory,'manual');
  const before=f.sent.length,models=f.contexts.length,reads=f.reads.length;
  const reply=await f.generate('你好，给我推荐几个款');assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,'manual');
  assert.equal(f.sent.slice(before).some(part=>/哪类|哪一类|想看什么/.test(part.text?.content||'')),false);assert.equal(f.contexts.length,models);assert.equal(f.reads.length,reads);
});

test('an actual human takeover never allows AI to answer later greetings, shopping or sizing',async t=>{
  const f=await fixture(t);await f.beginRefund();await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'human'});
  const before=f.sent.length,models=f.contexts.length,reads=f.reads.length,assistantCount=f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid()).n;
  for(const question of ['你是谁','给我推荐几个款','你好','我100斤，穿什么码数'])await f.generate(question);
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(f.cid()).mode,'human');assert.equal(f.sent.length,before);assert.equal(f.contexts.length,models);assert.equal(f.reads.length,reads);
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid()).n,assistantCount);
});

test('an original queued refund survives a new product topic and cancelled technical soft wait while the fresh sizing answer is actually sent',async t=>{
  const f=await fixture(t);f.ingest('我需要退款');await f.wechat.generate(f.cid());const refund=f.latest();
  assert.equal(refund.meta.action,'handoff');assert.equal(refund.meta.handoffBlocking,true);assert.equal(refund.meta.delivery,'queued');
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(refund.id).status,'queued');
  f.ingest({msg_type:'product_share',product_share:{product_id:pid}});f.ingest('这款尺码怎么选');
  const trigger=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(f.cid());
  const soft=f.wechat.enqueue(f.cid(),'assistant','请稍等，商品接口暂时没有查成功。',{mode:'rule',action:'handoff',handoffCategory:'manual',handoffBlocking:false,reason:'商品接口暂时不可用',replyTo:trigger.id});
  f.ingest('我100斤，穿什么码数');
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(soft).status,'cancelled');
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(refund.id).status,'queued','The original refund wait must not be cancelled with the technical soft wait');
  const reads=f.reads.length,reply=await f.generate();assertIndependent(f,reply);assert.ok(f.reads.length>reads);assert.match(reply.body,/100斤/);assert.match(reply.body,/M(?:码|[（(])/);
  assert.ok(reply.meta.sources.some(source=>source.source==='wechat-official-online-product'&&source.accountId===f.aid&&source.nativeProductId===pid));
  const stored=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(refund.id).meta);
  assert.equal(stored.action,'handoff');assert.equal(stored.handoffBlocking,true);assert.equal(stored.delivery,'sent');
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(refund.id).status,'sent');
  assert.equal(f.db.prepare('SELECT state FROM conversation_assignments WHERE conversation_id=?').get(f.cid()).state,'waiting');
  assert.equal((await f.pending()).some(row=>row.handoffCategory==='after-sales'&&row.handoffBlocking),true);
  assert.equal(f.sent.some(part=>/商品接口暂时没有查成功/.test(part.text?.content||'')),false);assert.deepEqual(f.sent.map(part=>part.msg_type),['text','text']);
});
