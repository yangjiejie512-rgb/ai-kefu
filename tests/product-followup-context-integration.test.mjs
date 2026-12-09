import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const nativeId='10001796554228';
const sizingQuestion='112斤，个高157多大合适';
const product=()=>({
  product_id:nativeId,status:5,title:'49257 高端欧货秋冬加厚弯刀牛仔裤',spu_code:'49257',head_imgs:[],
  attrs:[{attr_key:'版型',attr_value:'宽松弯刀版型'},{attr_key:'厚度',attr_value:'加厚'},{attr_key:'是否加绒',attr_value:'不加绒'}],
  size_chart:{enable:false,specification_list:[]},desc_info:{desc:[]},
  skus:['M(90-110斤)','L(110-130斤)','XL(130-150斤)'].map((size,index)=>({sku_id:String(index+1),status:5,sku_attrs:[{attr_key:'尺码',attr_value:size}]})),
});

// Full reception is exercised in memory. Every external operation is mocked;
// no production store, model service or real buyer can be accessed by this file.
async function fixture(t){
  let secrets={},sequence=0;
  const sent=[],contexts=[],reads=[],unexpected=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-product-followup-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-followup-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/product/get'){
        const body=JSON.parse(options.body);reads.push(body);
        assert.equal(body.product_id,nativeId);assert.equal(body.data_type,1);
        return Response.json({errcode:0,product:product()});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-followup-pants'});
      if(path==='/channels/ec/commkf/sendmsg'){
        const body=JSON.parse(options.body);sent.push(body);assert.equal(body.msg_type,'text');
        return Response.json({errcode:0,msg_id:'synthetic-followup-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        const input=JSON.parse(options.body),context=JSON.parse(input.messages[1].content);contexts.push(context);
        const source=context.knowledge.find(row=>row.source==='wechat-official-online-product');
        if(!source)return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'clarify',answerScope:'general',conversationIntent:'shopping',knowledgeCoverage:'needs-buyer-info',handoffCategory:null,fixedReplyId:null,actionSourceId:null,sourceIds:[],reply:'请发一下当前商品卡片，我再按对应资料帮您核对。'})}}]});
        assert.equal(source.nativeProductId,nativeId);assert.equal(source.accountId,context.productAvailability.accountId);
        assert.match(source.body,/宽松弯刀版型/);assert.match(source.body,/不加绒/);
        const base={answerScope:'knowledge',conversationIntent:'shopping',handoffCategory:null,fixedReplyId:null,actionSourceId:null,sourceIds:[source.id]};
        const answer=/版型/.test(context.question)?{...base,action:'answer',knowledgeCoverage:'complete',reply:'这款官方属性标注的是宽松弯刀版型。'}
          :/加绒|加厚|厚度/.test(context.question)?{...base,action:'answer',knowledgeCoverage:'complete',reply:'这款官方属性标注为加厚、不加绒。'}
            :/112斤/.test(context.question)?{...base,action:'answer',knowledgeCoverage:'complete',reply:'按本款官方尺码规格，112斤可先参考L码（110–130斤），选码仅供参考，不能保证合身。'}
              :{...base,action:'clarify',knowledgeCoverage:'needs-buyer-info',reply:'您好，这款是弯刀牛仔裤。您平时穿多大码，或者提供身高和体重，我帮您查看对应规格。'};
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected operation in isolated product follow-up fixture: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  const created=await request('/accounts','POST',{platform:'wechat',name:'合成商品追问隔离店'});assert.equal(created.status,201);const aid=created.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticFollowupSecret2026',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  function ingest(value){
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_followup_shop',FromUserName:'synthetic_followup_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-followup-in-'+(++sequence),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});
    return cid();
  }
  const card=()=>ingest({msg_type:'product_share',product_share:{product_id:nativeId}});
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  function seedReply(body,meta){
    const buyer=app.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(cid());
    const mid=app.wechat.enqueue(cid(),'assistant',body,{mode:'rule',...meta,replyTo:buyer.id});
    app.db.prepare("UPDATE wechat_outbox SET status='sent' WHERE message_id=?").run(mid);
    app.db.prepare("UPDATE messages SET meta=json_set(meta,'$.delivery','sent','$.sentAt',?) WHERE id=?").run(now(),mid);
  }
  const askForLink=(question=sizingQuestion)=>seedReply('您想问哪一款呢？发一下商品卡片、链接或款号，我再结合您说的情况，对照这款的尺码表帮您看。',
    {action:'clarify',clarification:{kind:'product',question}});
  return {...app,aid,cid,request,ingest,card,generate,latest,seedReply,askForLink,sent,contexts,reads};
}

function assertProductAnswer(f,reply,pattern){
  assert.ok(reply,'a reply should be recorded');assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.delivery,'sent');
  assert.match(reply.body,pattern);assert.doesNotMatch(reply.body,/哪一款|发一下商品|发一下.*链接|购物问题吗|人工|稍等/);
  assert.equal(reply.meta.conversationIntent==='off-topic',false);
  assert.ok(reply.meta.sources.some(row=>row.source==='wechat-official-online-product'&&row.nativeProductId===nativeId));
  assert.equal(f.sent.at(-1).msg_type,'text');assert.ok(f.reads.length>0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM products').get().n,0,'fresh native facts must work without inventing a local product row');
}

test('a card followed by a sizing clarification still supplies its official fit attributes to the next question',async t=>{
  const f=await fixture(t);f.card();const welcome=await f.generate();assert.equal(welcome.meta.action,'clarify');
  const before=f.contexts.length;f.ingest('这款版型正吗');const reply=await f.generate();
  assertProductAnswer(f,reply,/宽松弯刀版型/);assert.equal(f.contexts.length,before+1);assert.equal(f.contexts.at(-1).question,'这款版型正吗');
  assert.ok(f.contexts.at(-1).history.some(row=>row.productCardId===nativeId));
});

test('an earlier AI request to resend a link does not hide the card from new buyer measurements',async t=>{
  const f=await fixture(t);f.card();f.ingest('这款版型正吗');f.askForLink('这款版型正吗');
  f.ingest(sizingQuestion);const reply=await f.generate();
  assertProductAnswer(f,reply,/112斤.*L码/);assert.equal(f.contexts.length,1);
  assert.match(f.contexts[0].question,/112斤/);assert.match(f.contexts[0].question,/157/);
  assert.equal(f.contexts[0].buyerLinkEvidence.some(row=>row.productId===nativeId),true);
});

test('confirming the already-sent card by its short garment name resumes the unanswered sizing request',async t=>{
  const f=await fixture(t);f.card();f.ingest(sizingQuestion);f.askForLink();f.ingest('弯刀牛仔裤');
  const reply=await f.generate();assertProductAnswer(f,reply,/112斤.*L码/);assert.equal(f.contexts.length,1);
  assert.match(f.contexts[0].question,/112斤/);assert.match(f.contexts[0].question,/157/);assert.match(f.contexts[0].question,/弯刀牛仔裤/);
});

test('a different garment name never receives the earlier pants facts or their size recommendation',async t=>{
  const f=await fixture(t);f.card();f.ingest(sizingQuestion);f.askForLink();f.ingest('羊毛大衣');
  const reply=await f.generate();
  assert.ok(['clarify','handoff'].includes(reply.meta.action));
  assert.equal(f.contexts.some(context=>context.knowledge.some(row=>row.nativeProductId===nativeId)),false);
  assert.deepEqual(reply.meta.sources||[],[]);assert.doesNotMatch(reply.body,/112斤.*L码|宽松弯刀版型|加厚.*不加绒/);
});

test('a technical soft wait does not detach a later thickness question from its existing product card',async t=>{
  const f=await fixture(t);f.card();f.ingest('直播多少价格？');
  f.seedReply('请您稍等，这个问题需要人工客服跟进一步核实和处理。',{action:'handoff',handoffCategory:'manual',handoffBlocking:false,reason:'直播价格资料暂缺。'});
  f.ingest('秋冬加厚？你们是加绒还是厚度？');const reply=await f.generate();
  assertProductAnswer(f,reply,/加厚.*不加绒/);assert.equal(f.contexts.length,0,'Verified thickness and lining no longer need a model answer');
  assert.equal(reply.meta.mode,'product-warmth');assert.equal(reply.meta.productWarmth.nativeProductId,nativeId);
  assert.ok(reply.meta.productWarmth.facts.some(fact=>fact.value==='加厚'));assert.ok(reply.meta.productWarmth.facts.some(fact=>fact.value==='不加绒'));
});

for(const [question,category] of [['我要人工客服','manual'],['帮我开发票','invoice'],['帮我把收货地址改成新地址','after-sales']]){
  test('mandatory '+category+' requests still block automated product facts despite the earlier card',async t=>{
    const f=await fixture(t);f.card();f.ingest(question);const reply=await f.generate();
    assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);assert.equal(reply.meta.handoffBlocking,true);
    assert.equal(reply.meta.delivery,'sent');assert.match(reply.body,/人工|稍等|下班/);assert.equal(f.contexts.length,0);
    const sent=f.sent.length,reads=f.reads.length;f.ingest('这款版型正吗');await f.generate();
    assert.equal(f.contexts.length,0);assert.equal(f.sent.length,sent);assert.equal(f.reads.length,reads);
    assert.equal(f.latest().meta.handoffBlocking,true);
  });
}
