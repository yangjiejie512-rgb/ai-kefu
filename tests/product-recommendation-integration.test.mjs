import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

// Exercises the real preview, connector and multipart outbox with isolated
// synthetic products and an intercepted platform. No real buyer is contacted.
async function fixture(t,{available=true,changesBeforeDelivery=false,productInput={},productAfterDelivery=null}={}){
  let secrets={},sequence=0,productReads=0;const sent=[],calls=[];
  const product={product_id:'123456',title:'短款白鸭绒羽绒服',status:5,spu_code:'DOWN-TEST',head_imgs:[],attrs:[{attr_key:'填充物',attr_value:'白鸭绒'},{attr_key:'面料',attr_value:'聚酯纤维'}],desc_info:{desc:'填充物：白鸭绒',imgs:[]},skus:[],size_chart:{enable:false},...productInput};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-recommendation-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const path=new URL(url).pathname,payload=options.body?JSON.parse(options.body):null;calls.push({path,payload});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-recommendation-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:available?['123456']:[],next_key:'',total_num:available?1:0});
      if(path==='/channels/ec/product/get'){
        productReads++;
        return Response.json({errcode:0,product:productReads>=3&&productAfterDelivery?{...product,...productAfterDelivery}:changesBeforeDelivery&&productReads>=3?{...product,attrs:[{attr_key:'填充物',attr_value:'聚酯纤维'}],desc_info:{desc:'填充物：聚酯纤维',imgs:[]}}:product});
      }
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(payload);return Response.json({errcode:0,msg_id:'synthetic-sent-'+sent.length});}
      assert.fail('Unexpected external request in isolated recommendation test: '+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){
    const res=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await res.json();assert.ok(res.ok,JSON.stringify(data));return data;
  }
  const {id:aid}=await request('/accounts','POST',{name:'合成推荐隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticRecommendationSecret',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  app.wechat.catalog.start(aid);
  for(let i=0;i<100&&app.wechat.catalog.read(aid).sync.status!=='complete';i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');
  const time=now();app.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('wrong-cotton',JSON.stringify(['直播间说是羽绒服']),'亲这款是棉服来的哦，主播可能讲错了','exact',1,time,time);
  const ingest=question=>{
    app.wechat.ingest(aid,{ToUserName:'synthetic-recommendation-shop',FromUserName:'synthetic-recommendation-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'synthetic-input-'+(++sequence),text:{content:question}});
    return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  };
  const generate=async question=>{const cid=ingest(question);await app.wechat.generate(cid);await app.wechat.sync();const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);return {...row,meta:JSON.parse(row.meta)};};
  return {...app,aid,sent,calls,ingest,generate};
}

test('both reported recommendations read a scoped current product and deliver an actual product card',async t=>{
  const f=await fixture(t);
  for(const question of ['我想买羽绒服帮我推荐一下','我让你推荐一下羽绒服一下链接啊']){
    const reply=await f.generate(question);
    assert.equal(reply.meta.mode,'product-recommendation');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.officialRecommendation,true);
    assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.productCard.id,'123456');assert.equal(reply.meta.productCard.accountId,f.aid);
    assert.doesNotMatch(reply.body,/棉服来的|主播|讲错/);
    assert.equal(f.sent.at(-1).msg_type,'product_share');assert.equal(f.sent.at(-1).product_share.product_id,'123456');
  }
  assert.ok(f.calls.filter(call=>call.path==='/channels/ec/product/get').length>=4,'Candidates are verified again at delivery');
  assert.ok(f.calls.filter(call=>call.path==='/channels/ec/product/get').every(call=>call.payload.data_type===1));
});

test('no verified down item asks shopping preferences and never sends a cotton card or requests a human',async t=>{
  const f=await fixture(t,{available:false}),reply=await f.generate('我让你推荐一下羽绒服一下链接啊');
  assert.equal(reply.meta.mode,'product-recommendation');assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.productCard,undefined);
  assert.equal(reply.meta.clarification.kind,'shopping');assert.equal(reply.meta.clarification.category,'羽绒服');
  assert.equal(reply.meta.handoffCategory,undefined);assert.notEqual(reply.meta.handoffBlocking,true);
  assert.doesNotMatch(reply.body,/棉服来的|主播|讲错|本店没有羽绒服/);
  assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);
  assert.match(reply.meta.reason,/核实|核对/);
});

test('a short buyer preference reply continues catalog lookup without a fabric correction or repeated preference questions',async t=>{
  const f=await fixture(t,{available:false});
  const first=await f.generate('我想买羽绒服帮我推荐一下');
  assert.equal(first.meta.action,'clarify');
  const second=await f.generate('短款，预算300以内');
  assert.equal(second.meta.mode,'product-recommendation');assert.equal(second.meta.action,'clarify');
  assert.equal(second.meta.clarification.stage,'unverified-catalog');assert.deepEqual(second.meta.clarification.missing,[]);
  assert.equal(second.meta.handoffCategory,undefined);assert.equal(second.meta.productCard,undefined);
  assert.doesNotMatch(second.body,/主播|棉服来的|预算多少|预算大概|长款还是短款|短款还是中长款|人工客服/);
  assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);
});

test('a product changing to synthetic filling before delivery sends neither its claim nor its card',async t=>{
  const f=await fixture(t,{changesBeforeDelivery:true}),reply=await f.generate('推荐一下羽绒服，发个链接');
  assert.equal(reply.meta.delivery,'failed');assert.equal(reply.meta.action,'handoff');assert.match(reply.meta.reason,/填充|重新核实/);
  assert.deepEqual(f.sent,[]);
});

const longSkirt={title:'49301 高腰宽松长款半身裙',spu_code:'SKIRT-TEST',attrs:[{attr_key:'裙长',attr_value:'长裙'},{attr_key:'裙型',attr_value:'A字裙'}],desc_info:{desc:'长款半身裙，裙长分类：长裙。',imgs:[]}};

test('the complete reported skirt conversation remembers long skirts and sends verified product links instead of repeating generic questions',async t=>{
  const f=await fixture(t,{productInput:longSkirt});
  for(const question of ['我想买裙子帮我推荐一下','我喜欢长裙你看着推荐就行','我都说了我喜欢长裙啊，你听不懂吗','你弹链接啊']){
    const reply=await f.generate(question);
    assert.equal(reply.meta.mode,'product-recommendation',question);assert.equal(reply.meta.action,'answer',question);
    assert.equal(reply.meta.delivery,'sent',question);assert.equal(reply.meta.productCard.id,'123456',question);
    assert.equal(reply.meta.handoffCategory,undefined,question);
    assert.doesNotMatch(reply.body,/哪一类衣服|喜欢什么款式|预算多少|人工客服|主播|棉服来的/,question);
    assert.equal(f.sent.at(-1).msg_type,'product_share',question);assert.equal(f.sent.at(-1).product_share.product_id,'123456',question);
  }
});

test('a link request recovers the buyer long-skirt preference across old generic prompts and a soft unneeded handoff',async t=>{
  const f=await fixture(t,{productInput:longSkirt}),cid=f.ingest('我想买裙子帮我推荐一下');
  const add=(id,role,body,meta={})=>f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,JSON.stringify(meta),now());
  add('old-question','assistant','您想找哪一类衣服，大概喜欢什么款式、预算多少呢？',{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping',category:''}});
  add('old-preference','buyer','我喜欢长裙你看着推荐就行');
  add('old-repeat','assistant','您想找哪一类衣服，大概喜欢什么款式、预算多少呢？',{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping',category:''}});
  add('old-correction','buyer','我都说了我喜欢长裙啊，你听不懂吗');
  add('old-soft-wait','assistant','请您稍等，这个问题需要人工客服进一步核实和处理。',{mode:'model',action:'handoff',handoffCategory:'manual',handoffBlocking:false});
  const reply=await f.generate('你弹链接啊');
  assert.equal(reply.meta.mode,'product-recommendation');assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.recommendation.category,'长裙');
  assert.equal(reply.meta.delivery,'sent');assert.equal(f.sent.at(-1).msg_type,'product_share');
  assert.doesNotMatch(reply.body,/哪一类衣服|预算多少|人工客服/);
});

test('a long skirt changing to a short skirt before delivery sends neither a stale recommendation nor its card',async t=>{
  const f=await fixture(t,{productInput:longSkirt,productAfterDelivery:{title:'49301 短款半身裙',attrs:[{attr_key:'裙长',attr_value:'短裙'}],desc_info:{desc:'短款半身裙。',imgs:[]}}});
  const reply=await f.generate('我喜欢长裙，发个链接');
  assert.equal(reply.meta.delivery,'failed');assert.equal(reply.meta.action,'handoff');assert.match(reply.meta.reason,/商品|分类|长度|重新核实/);
  assert.deepEqual(f.sent,[]);
});
