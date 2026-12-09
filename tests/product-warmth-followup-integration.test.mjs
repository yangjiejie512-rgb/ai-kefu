import test from 'node:test';
import assert from 'node:assert/strict';
import {once}from'node:events';
import {createApp}from'../server/app.mjs';
import {now}from'../server/store.mjs';

const nativeId='810001',otherId='810002';
const item=(id,thickness='加厚')=>({product_id:id,status:5,title:'49980 冬季超暖保暖裤',spu_code:id===nativeId?'49980':'49981',head_imgs:[],
  attrs:[{attr_key:'厚薄',attr_value:thickness},{attr_key:'是否加绒',attr_value:'不加绒'},{attr_key:'面料',attr_value:'95%棉'}],desc_info:{desc:'',imgs:[]},size_chart:{enable:false},
  skus:[{sku_id:id+'1',status:5,sku_attrs:[{attr_key:'尺码',attr_value:'M(90-110斤)'}]},{sku_id:id+'2',status:5,sku_attrs:[{attr_key:'尺码',attr_value:'L(110-130斤)'}]}]});

// These are real app callback, current-product reads and outbox receipts. All
// credentials, conversations, products and network endpoints are intercepted.
async function fixture(t){
  let secrets={},serial=0;const sent=[],reads=[],models=[],unexpected=[];
  const products=new Map([[nativeId,item(nativeId)],[otherId,item(otherId,'薄款')]]);
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-warmth-followup-key',wechatDebounceMs:1000000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,payload=typeof options.body==='string'?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-warmth-followup-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/product/get'){assert.equal(payload.data_type,1);assert.ok(products.has(payload.product_id));reads.push(payload.product_id);return Response.json({errcode:0,product:structuredClone(products.get(payload.product_id))});}
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-warmth'});
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(payload);assert.equal(payload.msg_type,'text');return Response.json({errcode:0,msg_id:'synthetic-warmth-receipt-'+sent.length});}
      if(url.hostname==='dashscope.aliyuncs.com'){
        const context=JSON.parse(payload.messages[1].content);models.push(context);
        assert.match(context.question,/160|107|穿多大/,'Only the initial sizing conversation may call the model');
        const source=context.knowledge.find(value=>value.source==='wechat-official-online-product');assert.ok(source);
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',
          fixedReplyId:null,actionSourceId:null,sourceIds:[source.id],reply:'按这款尺码规格，107斤可先参考M码（90–110斤），选码仅供参考。'})}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated warmth request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;}
  const aid=(await request('/accounts','POST',{platform:'wechat',name:'合成厚薄追问隔离店'})).id;
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticWarmthFollowupSecret',relayUrl:'https://warmth-callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_warmth',FromUserName:'synthetic_warmth_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-warmth-in-'+(++serial),
    ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();};
  const card=(id=nativeId)=>ingest({msg_type:'product_share',product_share:{product_id:id}});
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const sizing=async()=>{card();ingest('160cm，107斤穿多大');const first=await generate();assert.equal(first.meta.action,'answer',first.body);assert.equal(first.meta.delivery,'sent');assert.match(first.body,/参考M(?:码|[（(])/);return first;};
  return {...app,aid,products,reads,sent,models,cid,ingest,card,generate,latest,sizing};
}

function assertThermal(f,result,{pid=nativeId,pattern=/加厚/,beforeReads,beforeSends}={}){
  assert.equal(result.meta.mode,'product-warmth',JSON.stringify({reply:result.body,meta:result.meta}));assert.equal(result.meta.action,'answer');assert.equal(result.meta.delivery,'sent');
  assert.equal(result.meta.productWarmth.accountId,f.aid);assert.equal(result.meta.productWarmth.nativeProductId,pid);assert.equal(result.meta.productWarmth.temperatureGuarantee,false);assert.equal(result.meta.productWarmth.temperatureVerified,false);
  assert.match(result.body,pattern);assert.doesNotMatch(result.body,/购物问题吗|这段内容|哪一款|发一下商品|人工客服|5.?10\s*(?:度|℃)|零下30|一定够暖|绝对|保证/);
  if(beforeReads!==undefined)assert.ok(f.reads.slice(beforeReads).includes(pid),'The fact answer needs a new read of the current item');
  if(beforeSends!==undefined)assert.deepEqual(f.sent.slice(beforeSends).map(part=>part.msg_type),['text']);
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(result.id).status,'sent');
}

test('after a real card and sizing answer the consecutive exact thickness and temperature fragments use that item fresh and send the actual answer',async t=>{
  const f=await fixture(t);await f.sizing();const beforeReads=f.reads.length,beforeSends=f.sent.length,modelCount=f.models.length;
  f.ingest('厚吗');f.ingest('多少度穿');const result=await f.generate();assertThermal(f,result,{beforeReads,beforeSends});
  assert.match(result.body,/不加绒/);assert.match(result.body,/具体适合多少度还不能确定/);assert.match(result.body,/您那边大概多少度/);assert.equal(f.models.length,modelCount);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM products').get().n,0,'No local catalog association is needed to read official native product facts');
});

test('separate thickness then temperature followups both retain the current garment and refresh its facts',async t=>{
  const f=await fixture(t);await f.sizing();const modelCount=f.models.length;
  for(const question of ['厚吗','多少度穿']){const beforeReads=f.reads.length,beforeSends=f.sent.length;f.ingest(question);assertThermal(f,await f.generate(),{beforeReads,beforeSends});}
  assert.equal(f.models.length,modelCount);
});

test('a fresh thin second card replaces the thick first garment for a short temperature question',async t=>{
  const f=await fixture(t);await f.sizing();f.card(otherId);f.ingest('厚吗');f.ingest('多少度穿');const beforeReads=f.reads.length,beforeSends=f.sent.length;
  const result=await f.generate();assertThermal(f,result,{pid:otherId,pattern:/薄款/,beforeReads,beforeSends});assert.doesNotMatch(result.body,/加厚/);
  assert.equal(f.reads.slice(beforeReads).includes(nativeId),false);
});

test('marketing titles and an unreviewed old temperature reply cannot turn missing official construction facts into a temperature promise',async t=>{
  const f=await fixture(t);await f.sizing();const modelCount=f.models.length,product=f.products.get(nativeId);product.attrs=[{attr_key:'面料',attr_value:'95%棉'}];product.title='零下30度超厚加绒保暖裤';
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-unreviewed-temperature',f.cid(),'assistant','这款5–10度穿，肯定够暖。',JSON.stringify({mode:'model',action:'answer'}),now());
  const beforeReads=f.reads.length,beforeSends=f.sent.length;f.ingest('厚吗');f.ingest('多少度穿');const result=await f.generate();
  assertThermal(f,result,{pattern:/还不能确认|还不能确定/,beforeReads,beforeSends});assert.equal(result.meta.productWarmth.verified,false);assert.deepEqual(result.meta.productWarmth.facts,[]);
  assert.doesNotMatch(result.body,/加厚|加绒|95%棉/);assert.equal(f.models.length,modelCount);
});

test('without a current product short garment-temperature questions ask for the item rather than treating them as off-topic',async t=>{
  const f=await fixture(t);f.ingest('厚吗');f.ingest('多少度穿');const result=await f.generate();assert.equal(result.meta.action,'clarify',result.body);
  assert.match(result.body,/哪一款|商品卡片|款号/);assert.doesNotMatch(result.body,/购物问题吗|这段内容|人工客服|零下|\d+度/);assert.equal(f.reads.length,0);assert.equal(f.models.length,0);
});

test('a thickness fragment cannot override real refund, invoice or human-request priority',async t=>{
  for(const [question,category]of [['厚吗，帮我退款','after-sales'],['厚吗，开发票','invoice'],['厚吗，找人工客服','manual']]){
    const f=await fixture(t);await f.sizing();f.ingest(question);const result=await f.generate();assert.equal(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,category);assert.equal(result.meta.handoffBlocking,true);assert.notEqual(result.meta.mode,'product-warmth');
  }
});
