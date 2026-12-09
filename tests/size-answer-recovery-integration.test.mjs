import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const nativeId='10001797963132';
const envelope=(id,value)=>({ToUserName:'gh_synthetic_size_recovery',FromUserName:'synthetic_size_recovery_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:id,...value});
const officialProduct=()=>({product_id:nativeId,status:5,title:'04325 官方尺码测试外套',spu_code:'04325',head_imgs:[],attrs:[{attr_key:'版型',attr_value:'宽松型'}],
  size_chart:{enable:false,specification_list:[]},desc_info:{desc:[]},
  skus:['M(90-110斤)','L(110-130斤)','XL(130-150斤)','2XL(150-170斤)'].map((size,index)=>({sku_id:String(index+1),status:5,sku_attrs:[{attr_key:'尺码',attr_value:size}]}))});

async function fixture(t,{responses=['normal']}={}){
  let secrets={},counter=0;
  const sent=[],contexts=[],modelInputs=[],productReads=[],unexpected=[],uploads=[],visions=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-size-recovery-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const parsed=new URL(url),path=parsed.pathname;
      if(/upload/i.test(path)){uploads.push(path);assert.fail('No material upload is authorized by a knowledge citation');}
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-size-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(path==='/channels/ec/product/get'){
        const input=JSON.parse(options.body);productReads.push(input);
        assert.equal(input.product_id,nativeId);assert.equal(input.data_type,1);
        return Response.json({errcode:0,product:officialProduct()});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-size-recovery'});
      if(path==='/channels/ec/commkf/sendmsg'){
        const input=JSON.parse(options.body);sent.push(input);assert.equal(input.msg_type,'text');
        return Response.json({errcode:0,msg_id:'synthetic-size-sent-'+sent.length});
      }
      if(parsed.hostname==='dashscope.aliyuncs.com'){
        const input=JSON.parse(options.body);
        if(input.model==='qwen3-vl-plus'){visions.push(input);assert.fail('Explicit official SKU weight ranges need no visual scan');}
        modelInputs.push(input);
        const context=JSON.parse(input.messages[1].content);contexts.push(context);
        const source=context.knowledge.find(item=>item.source==='wechat-official-online-product');
        assert.ok(source,'the real product/get path must supply official facts');
        assert.match(source.body,/M\(90-110斤\)/);assert.match(source.body,/L\(110-130斤\)/);
        assert.match(JSON.stringify({question:context.question,history:context.history}),/90斤/);
        const response=responses[Math.min(contexts.length-1,responses.length-1)];
        let reply={action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',fixedReplyId:null,actionSourceId:null,
          reply:'按本款官方SKU规格，90斤可先参考M码（90–110斤），尺码建议仅供参考。',sourceIds:[source.id]};
        if(response==='official-action')reply.actionSourceId=source.id;
        if(response==='official-media-claim'){reply.actionSourceId=source.id;reply.reply='已给您发送尺码图片，请查收，90斤参考M码。';}
        if(response==='unknown-action')reply.actionSourceId='not-an-approved-action';
        if(response==='overconfident')reply.reply='亲，这款M码建议90-110斤，您90斤穿M码很合适哦。';
        if(response==='unverified-body-fit')reply.reply='亲，您90斤建议选M码。该款M码对应90-110斤，适合您的体型。';
        if(response==='handoff')reply={action:'handoff',answerScope:'general',knowledgeCoverage:'missing',handoffCategory:'manual',fixedReplyId:null,actionSourceId:null,reply:'请稍等，需要人工核实。',sourceIds:[]};
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
      }
      unexpected.push(parsed.hostname+path);assert.fail('Unexpected isolated size integration request: '+parsed.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  };
  const account=await request('/accounts','POST',{platform:'wechat',name:'合成尺码恢复隔离店'});assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticSizeSecret012345',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{app.wechat.ingest(aid,envelope('size-recovery-input-'+(++counter),typeof value==='string'?{msg_type:'text',text:{content:value}}:value));return cid();};
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const start=()=>{ingest({msg_type:'product_share',product_share:{product_id:nativeId}});ingest('我90斤');ingest('穿多大？');return cid();};
  const seedReply=(body,meta)=>{
    const buyer=app.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(cid());
    const mid=app.wechat.enqueue(cid(),'assistant',body,{mode:'rule',...meta,replyTo:buyer.id});
    app.db.prepare("UPDATE wechat_outbox SET status='sent' WHERE id=?").run(mid);
    app.db.prepare("UPDATE messages SET meta=json_set(meta,'$.delivery','sent','$.sentAt',?) WHERE id=?").run(now(),mid);
  };
  const seedWait=({reason='回复动作示范无效，先提示等候再交人工。'}={})=>seedReply('请稍等，需要人工进一步核实。',{action:'handoff',handoffCategory:'manual',handoffBlocking:false,reason});
  const seedEmotion=()=>seedReply('我在，您想确认什么？',{action:'clarify',emotionOnly:true});
  return {...app,aid,request,cid,ingest,start,latest,generate,seedWait,seedEmotion,sent,contexts,modelInputs,productReads,uploads,visions,unexpected};
}

function assertM(f,message,{calls=1,mode}={}){
  assert.equal(message.meta.action,'answer',message.body);assert.equal(message.meta.delivery,'sent');
  assert.match(message.body,/M(?:码|碼)?/);assert.match(message.body,/90/);assert.doesNotMatch(message.body,/人工|稍等|转接|已下架/);
  assert.equal(message.meta.actionSourceId==null,true);assert.ok(message.meta.sources.some(item=>item.source==='wechat-official-online-product'));
  assert.equal(f.contexts.length,calls);assert.equal(f.visions.length,0);assert.equal(f.uploads.length,0);assert.equal(f.unexpected.length,0);
  assert.ok(f.productReads.length>=1);assert.equal(f.sent.at(-1).msg_type,'text');
  assert.equal(f.db.prepare("SELECT count(*) n FROM events WHERE kind='handoff'").get().n,0);
  if(mode)assert.equal(message.meta.mode,mode);
}

test('official knowledge IDs used in actionSourceId are normalized as citations with one model call',async t=>{
  const f=await fixture(t,{responses:['official-action']});f.start();assertM(f,await f.generate());
  assert.equal(f.sent.length,1);assert.equal(f.db.prepare("SELECT count(*) n FROM wechat_outbox WHERE kind='wait'").get().n,0);
});

test('a weight-range recommendation cannot become a confident guarantee of fit',async t=>{
  const f=await fixture(t,{responses:['overconfident']});f.start();const reply=await f.generate();assertM(f,reply,{mode:'official-size-reference'});
  assert.match(reply.body,/可先参考M/);assert.match(reply.body,/不能保证/);assert.doesNotMatch(reply.body,/很合适/);
});

test('a weight label alone cannot prove that the size fits the buyer body shape',async t=>{
  const f=await fixture(t,{responses:['unverified-body-fit']});f.start();const reply=await f.generate();assertM(f,reply,{mode:'official-size-reference'});
  assert.match(reply.body,/可先参考M/);assert.doesNotMatch(reply.body,/适合您的体型/);
});

test('a fact citation cannot authorize a promise that an unavailable size image was sent',async t=>{
  const f=await fixture(t,{responses:['official-media-claim','normal']});f.start();const reply=await f.generate();assertM(f,reply,{calls:2});
  assert.doesNotMatch(reply.body,/已.{0,8}(?:发|发送)|请查收/);assert.equal(f.uploads.length,0);
});

test('an unknown action ID is corrected once and a valid second answer reaches the buyer',async t=>{
  const f=await fixture(t,{responses:['unknown-action','normal']});f.start();assertM(f,await f.generate(),{calls:2});
  assert.ok(f.modelInputs[1].messages.some(item=>item.role==='user'&&/validationCorrection/.test(item.content)));
  assert.equal(f.sent.length,1);
});

for(const responses of [['unknown-action','unknown-action'],['handoff']])test('clear official SKU ranges recover safely after '+responses.join(' / '),async t=>{
  const f=await fixture(t,{responses});f.start();assertM(f,await f.generate(),{calls:responses.length,mode:'official-size-reference'});
  assert.match(f.latest().body,/参考|仅供参考|规格|标注/);assert.equal(f.sent.length,1);
});

test('a later short prompt resumes the same card and 90-jin sizing facts after a legacy soft action wait',async t=>{
  const f=await fixture(t,{responses:['official-action']});f.start();f.seedWait();f.ingest('你告诉我');
  assertM(f,await f.generate());assert.match(f.contexts[0].question,/90斤/);assert.equal(f.sent.length,1);assert.equal(f.contexts[0].buyerLinkEvidence.some(item=>item.productId===nativeId),true);
});

test('an intervening marked emotion reply and another missing-data soft wait preserve separate weight for deterministic recovery',async t=>{
  const f=await fixture(t,{responses:['handoff']});f.start();f.seedWait();f.seedEmotion();f.seedWait({reason:'商品资料需要进一步核实。'});f.ingest('你告诉我');
  assertM(f,await f.generate(),{mode:'official-size-reference'});assert.match(f.contexts[0].question,/90斤/);assert.match(f.contexts[0].question,/穿多大/);assert.equal(f.sent.length,1);
});

for(const [question,category] of [['我刚下单，帮我把M码改成L码','after-sales'],['我90斤，顺便帮我开发票','invoice']])test('mandatory '+category+' requests still take precedence over sufficient official sizing evidence',async t=>{
  const f=await fixture(t);f.start();f.ingest(question);const message=await f.generate();
  assert.equal(message.meta.action,'handoff');assert.equal(message.meta.handoffCategory,category);assert.equal(message.meta.handoffBlocking,true);
  assert.equal(f.contexts.length,0);assert.equal(f.uploads.length,0);assert.equal(f.visions.length,0);assert.equal(f.sent.length,1);
  assert.match(message.body,/人工|稍等|下班/);assert.doesNotMatch(message.body,/已(?:经)?(?:改|开票)/);
});
