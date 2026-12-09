import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const nativeId='10001000123456',otherId='10001000654321';
const question='请问截图里这款衣服发货会带围巾吗？';
const title='冬季宽松翻领加厚短款休闲外套合成商品甲';
const otherTitle='冬季宽松圆领拼色短款休闲外套合成商品乙';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAIAAAAC64paAAAAGklEQVR4nGPomLmKbMQwqnlU86jmUc0DqxkAICfNT14/eRYAAAAASUVORK5CYII=','base64');
const product=(id,name,included)=>({product_id:id,title:name,status:5,spu_code:'SCREENSHOT-'+id,
  head_imgs:['https://mmecimage.cn/screenshot-fixture/'+id+'.png'],attrs:[{attr_key:'配件',attr_value:included?'含围巾':'不含围巾'}],
  desc_info:{desc:'本店商品参数。',imgs:[]},size_chart:{enable:false},skus:[]});
const completion=value=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:25}});

// An in-memory app, genuine connector callbacks and real matching services are
// exercised together. Every platform/model/media call is intercepted here.
async function fixture(t,{apiKey='synthetic-screenshot-key',description={}}={}){
  let secrets={},sequence=0;
  const reads=[],sent=[],observations=[],comparisons=[],contexts=[],downloads=[],unexpected=[];
  const state={products:new Map([[nativeId,product(nativeId,title,true)],[otherId,product(otherId,otherTitle,false)]]),
    description:{summary:'买家截图是一件翻领短款休闲外套，正面有两个口袋。',text:'',buyerRequest:'',productTitle:'',productRefs:[],warnings:[],...description},
    comparison:{productId:nativeId,visual:true,reason:'截图与候选的翻领、双口袋和衣摆轮廓一致。'}};
  const app=createApp({dbPath:':memory:',seed:false,apiKey,wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-screenshot-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[...state.products.keys()],next_key:'',total_num:state.products.size});
      if(path==='/channels/ec/product/get'){
        reads.push(body);assert.equal(body.data_type,1);assert.ok(state.products.has(body.product_id),'Only synthetic shop products can be queried');
        return Response.json({errcode:0,product:structuredClone(state.products.get(body.product_id))});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/screenshot-'+body.product_id});
      if(url.hostname==='channels.weixin.qq.com'&&path==='/shop/commkf/downloadmedia'){
        downloads.push(url.href);return new Response(png,{headers:{'Content-Type':'image/png'}});
      }
      if(url.hostname==='mmecimage.cn'){
        assert.ok([...state.products.values()].some(value=>value.head_imgs.includes(url.href)));
        return new Response(png,{headers:{'Content-Type':'image/png'}});
      }
      if(path==='/channels/ec/commkf/sendmsg'){
        assert.ok(['text','product_share'].includes(body.msg_type));sent.push(body);
        return Response.json({errcode:0,msg_id:'synthetic-screenshot-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        const system=body.messages?.[0]?.content||'';
        if(typeof system==='string'&&system.includes('买家图片观察工具')){
          assert.equal(body.model,'qwen3-vl-plus');observations.push(body);return completion(state.description);
        }
        if(typeof system==='string'&&system.includes('买家截图商品比对工具')){
          assert.equal(body.model,'qwen3-vl-plus');comparisons.push(body);return completion(state.comparison);
        }
        assert.equal(typeof body.messages?.[1]?.content,'string','Unrecognized vision tool must not silently pass');
        const context=JSON.parse(body.messages[1].content);contexts.push(context);
        return completion({action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',
          fixedReplyId:null,actionSourceId:null,sourceIds:[],reply:'请发一下商品卡片或清楚的款号，我再核实。'});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated screenshot request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const {id:aid}=await request('/accounts','POST',{name:'合成截图商品隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticScreenshotSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  app.wechat.catalog.start(aid);await app.wechat.catalog.wait(aid);
  assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');reads.length=0;
  const ingest=(value,buyer='synthetic_screenshot_buyer')=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_screenshot_shop',FromUserName:buyer,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-screenshot-in-'+(++sequence),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});
    return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyer).conversation_id;
  };
  const image=(buyer)=>ingest({msg_type:'image',image:{cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic-screenshot-'+(++sequence)}},buyer);
  const card=(id=otherId)=>ingest({msg_type:'product_share',product_share:{product_id:id}});
  const latest=cid=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async cid=>{await app.wechat.generate(cid);await app.wechat.sync();return latest(cid);};
  const add=(cid,role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-screenshot-history-'+(++sequence),cid,role,body,JSON.stringify(meta),now());
  const screenshot=async()=>{const cid=ingest(question);image();return {cid,reply:await generate(cid)};};
  return {...app,aid,state,reads,sent,observations,comparisons,contexts,downloads,request,ingest,image,card,latest,generate,add,screenshot};
}

function assertFacts(f,reply,{id=nativeId,included=true}={}){
  assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.delivery,'sent');
  assert.ok(reply.meta.sources.some(source=>source.accountId===f.aid&&source.nativeProductId===id),'Facts must come from the freshly scoped official item');
  if(included){assert.match(reply.body,/(?:含|带|包含).{0,5}围巾/);assert.doesNotMatch(reply.body,/不(?:含|带|包含)/);}
  else assert.match(reply.body,/不(?:含|带|包含).{0,5}围巾/);
  assert.doesNotMatch(reply.body,/人工客服|哪一款/);
}
function assertCandidate(f,reply){
  assert.equal(reply.meta.action,'clarify',reply.body);assert.equal(reply.meta.mode,'screenshot-product-match');
  assert.equal(reply.meta.clarification.kind,'image-product');assert.equal(reply.meta.imageProductCandidate.accountId,f.aid);
  assert.equal(reply.meta.imageProductCandidate.nativeProductId,nativeId);assert.match(reply.meta.imageProductCandidate.question,/围巾/);
  assert.equal(reply.meta.imageProductCandidate.confirmationRequired,true);assert.deepEqual(reply.meta.sources,[]);
  assert.match(reply.body,/是这款|确认/);assert.doesNotMatch(reply.body,/随货包含围巾|会带围巾|赠送围巾/);
  assert.ok(f.sent.some(value=>value.msg_type==='product_share'&&value.product_share.product_id===nativeId),'Buyer must actually receive the candidate card to confirm');
}

test('a unique complete screenshot title binds to current official facts without visual guessing',async t=>{
  const f=await fixture(t,{description:{productTitle:title,text:'商品名称：'+title}}),{reply}=await f.screenshot();
  assertFacts(f,reply);assert.equal(f.observations.length,1);assert.equal(f.comparisons.length,0);assert.equal(f.contexts.length,0);
  assert.ok(f.reads.some(read=>read.product_id===nativeId));
  assert.ok(reply.meta.buyerUnderstanding.links.some(link=>/截图|图片/.test(link.label)));
  assert.doesNotMatch(JSON.stringify(reply.meta),/encrypted_param=|data:image/);
});

test('visual similarity sends a candidate card and requests confirmation before asserting any accessory facts',async t=>{
  const f=await fixture(t),{reply}=await f.screenshot();assertCandidate(f,reply);
  assert.equal(f.observations.length,1);assert.equal(f.comparisons.length,1);assert.equal(f.contexts.length,0);
  const images=f.comparisons[0].messages[1].content.filter(part=>part.type==='image_url');
  assert.ok(images.some(part=>part.image_url.url==='data:image/png;base64,'+png.toString('base64')));
  assert.ok(images.filter(part=>part.image_url.url.startsWith('https://mmecimage.cn/')).length>=2);
  assert.doesNotMatch(JSON.stringify(f.comparisons),/encrypted_param=/);
});

for(const change of ['title','photo'])test('changing the candidate '+change+' before delivery blocks both confirmation prose and product card',async t=>{
  const f=await fixture(t),cid=f.ingest(question);f.image();await f.wechat.generate(cid);
  assert.equal(f.latest(cid).meta.mode,'screenshot-product-match');assert.equal(f.sent.length,0);
  if(change==='title')f.state.products.get(nativeId).title='新改版商品名称，原截图款式信息已变化';
  else f.state.products.get(nativeId).head_imgs=['https://mmecimage.cn/screenshot-fixture/changed-product.png'];
  await f.wechat.sync();const reply=f.latest(cid);
  assert.equal(f.sent.length,0,'No confirmation text or stale candidate card may leave after its appearance changed');
  assert.ok(['failed','cancelled'].includes(reply.meta.delivery),JSON.stringify(reply.meta));
  assert.match(reply.meta.reason,/图片|名称|变化|识别/);
});

test('confirming a visual candidate restores the scarf question and reads current facts rather than cached candidate details',async t=>{
  const f=await fixture(t),{cid,reply}=await f.screenshot();assertCandidate(f,reply);
  const before=f.reads.length;f.state.products.get(nativeId).attrs=[{attr_key:'配件',attr_value:'不含围巾'}];
  f.ingest('是的');const answer=await f.generate(cid);assertFacts(f,answer,{included:false});
  assert.ok(f.reads.length>before);assert.equal(f.reads.at(-1).product_id,nativeId);
  assert.equal(f.observations.length,1);assert.equal(f.comparisons.length,1,'Confirmation does not compare the screenshot again');
});

test('rejecting a visual candidate asks for a card instead of applying its official facts',async t=>{
  const f=await fixture(t),{cid}=await f.screenshot(),before=f.reads.length;
  f.ingest('不是这款');const reply=await f.generate(cid);
  assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.mode,'screenshot-product-match');
  assert.equal(reply.meta.clarification.kind,'product');assert.match(reply.body,/刚才那款先不采用|商品.*卡片/);
  assert.deepEqual(reply.meta.sources,[]);assert.equal(f.reads.length,before);assert.equal(reply.meta.imageProductCandidate,undefined);
});

test('a substantive follow-up before confirmation does not silently treat visual resemblance as the confirmed product',async t=>{
  const f=await fixture(t),{cid}=await f.screenshot();f.ingest('这款到底会带围巾吗');
  const reply=await f.generate(cid);
  assert.equal(reply.meta.action,'clarify',reply.body);
  assert.ok(!(reply.meta.sources||[]).some(source=>source.nativeProductId===nativeId));
  assert.doesNotMatch(reply.body,/随货包含围巾|会带围巾|赠送围巾/);
});

test('a new explicit native card takes precedence over a pending visual candidate',async t=>{
  const f=await fixture(t),{cid}=await f.screenshot();f.card(otherId);f.ingest('这款带围巾吗');
  assertFacts(f,await f.generate(cid),{id:otherId,included:false});
  const before=f.reads.length;f.ingest('是的');const reply=await f.generate(cid);
  assert.equal(reply.meta.imageProductCandidate,undefined);assert.ok(f.reads.slice(before).every(read=>read.product_id!==nativeId));
  assert.ok(!(reply.meta.sources||[]).some(source=>source.nativeProductId===nativeId));
});

test('a human reception boundary prevents confirmation from reviving an older screenshot candidate',async t=>{
  const f=await fixture(t),{cid}=await f.screenshot();f.add(cid,'human','人工已核对其他问题。');const before=f.reads.length;
  f.ingest('是的');const reply=await f.generate(cid);
  assert.equal(f.reads.length,before);assert.equal(reply.meta.imageProductCandidate,undefined);
  assert.ok(!(reply.meta.sources||[]).some(source=>source.nativeProductId===nativeId));
});

test('a foreign-store candidate cannot be confirmed in this shop conversation',async t=>{
  const f=await fixture(t),{cid,reply}=await f.screenshot();
  const meta={...reply.meta,imageProductCandidate:{...reply.meta.imageProductCandidate,accountId:'different-store'}};
  f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(meta),reply.id);const before=f.reads.length;
  f.ingest('就是这款');const answer=await f.generate(cid);
  assert.equal(f.reads.length,before);assert.equal(answer.meta.imageProductCandidate,undefined);
  assert.ok(!(answer.meta.sources||[]).some(source=>source.nativeProductId===nativeId));
});

test('a second buyer cannot borrow a first buyer screenshot candidate by replying yes',async t=>{
  const f=await fixture(t);await f.screenshot();const before=f.reads.length,cid=f.ingest('是的','synthetic_other_buyer');
  const answer=await f.generate(cid);assert.equal(f.reads.length,before);assert.equal(answer.meta.imageProductCandidate,undefined);
  assert.ok(!(answer.meta.sources||[]).some(source=>source.nativeProductId===nativeId));
});

test('without image recognition credentials no candidate or official product facts are invented',async t=>{
  const f=await fixture(t,{apiKey:''}),{reply}=await f.screenshot();
  assert.equal(f.observations.length,0);assert.equal(f.comparisons.length,0);assert.equal(f.reads.length,0);
  assert.equal(reply.meta.imageProductCandidate,undefined);assert.ok(!(reply.meta.sources||[]).some(source=>source.nativeProductId));
  assert.doesNotMatch(reply.body,/随货包含围巾|会带围巾|赠送围巾/);
});

test('an inconclusive visual comparison never selects an arbitrary catalog product',async t=>{
  const f=await fixture(t);f.state.comparison={productId:null,visual:true,reason:'无法辨认同款。'};
  const {reply}=await f.screenshot();assert.equal(f.comparisons.length,1);assert.equal(reply.meta.imageProductCandidate,undefined);
  assert.ok(!(reply.meta.sources||[]).some(source=>source.nativeProductId));assert.doesNotMatch(reply.body,/随货包含围巾|会带围巾|赠送围巾/);
});
