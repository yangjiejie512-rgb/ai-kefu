import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const anchorId='110001',secondAnchorId='110002',pantsId='220001',formalPantsId='220003',skirtId='220002';
const firstAsk='帮我搭配一下可以吗';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAIAAAAC64paAAAAGklEQVR4nGPomLmKbMQwqnlU86jmUc0DqxkAICfNT14/eRYAAAAASUVORK5CYII=','base64');
const photo=id=>'https://mmecimage.cn/pending-styling/'+id+'.png';
const product=(id,title,style)=>({product_id:id,title,status:5,spu_code:'PENDING-'+id,head_imgs:[photo(id)],
  attrs:[{attr_key:'风格',attr_value:style}],desc_info:{desc:'款式信息以商品说明为准。',imgs:[]},size_chart:{enable:false},skus:[]});
const completion=value=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:25}});

// The actual app, callback ingestion, visual ranker and outbound card delivery
// run against an in-memory database. All shop/provider requests are synthetic.
async function fixture(t){
  let saved={},serial=0,shopSerial=0;const sent=[],reads=[],rankings=[],modelCalls=[],unexpected=[];
  const ownProducts=new Map([
    product(anchorId,'浅灰色休闲短款外套','休闲风'),product(secondAnchorId,'深蓝色通勤长款外套','通勤风'),
    product(pantsId,'宽松黑色直筒牛仔裤','休闲风'),product(formalPantsId,'修身商务西裤','商务通勤'),product(skirtId,'黑色长款半身裙','休闲风'),
  ].map(value=>[value.product_id,value]));
  const shops=new Map();
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-pending-styling-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;
      const appId=url.searchParams.get('access_token')?.replace(/^synthetic-pending-token-/,'');
      const shop=shops.get(appId);
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-pending-token-'+body.appid,expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get'){
        assert.ok(shop);return Response.json({errcode:0,product_ids:[...shop.products.keys()],next_key:'',total_num:shop.products.size});
      }
      if(path==='/channels/ec/product/get'){
        assert.ok(shop);assert.equal(body.data_type,1);reads.push({accountId:shop.aid,...body});
        const value=shop.products.get(body.product_id);
        return value?Response.json({errcode:0,product:structuredClone(value)}):Response.json({errcode:10020065,errmsg:'synthetic product not in this shop'});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/pending-'+body.product_id});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/commkf/sendmsg'){
        assert.ok(shop);assert.ok(['text','product_share'].includes(body.msg_type));sent.push({accountId:shop.aid,...body});
        return Response.json({errcode:0,msg_id:'synthetic-pending-out-'+sent.length});
      }
      if(url.hostname==='mmecimage.cn'){
        assert.equal(options.redirect,'error');assert.ok([...shops.values()].some(value=>[...value.products.values()].some(item=>item.head_imgs.includes(url.href))));
        return new Response(png,{headers:{'Content-Type':'image/png'}});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        if(body.model==='qwen3-vl-plus'&&body.messages[0].content.includes('服装搭配选款工具')){
          const content=body.messages[1].content,context=JSON.parse(content.find(part=>part.type==='text').text);rankings.push({context,content});
          const selected=context.preference.style==='office'?formalPantsId:pantsId;
          return completion({productId:context.candidates.some(value=>value.id===selected)?selected:null,visual:true,
            reason:context.preference.style==='office'?'这件外套配深色直筒西裤，整体更简洁利落。':'浅灰外套搭配黑色直筒裤，配色简洁，整体更偏休闲。'});
        }
        assert.equal(typeof body.messages[1].content,'string','Only the dedicated outfit ranker may receive image parts');
        const context=JSON.parse(body.messages[1].content);modelCalls.push(context);
        return completion({action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',
          sourceIds:[],fixedReplyId:null,actionSourceId:null,reply:'请把想搭配的这件衣服商品卡片发我一下。'});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated pending-styling request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const account=async(products=ownProducts)=>{
    const index=++shopSerial,appId=index===1?'wx0123456789abcdef':'wx1234567890abcdef';
    const {id:aid}=await request('/accounts','POST',{name:'合成搭配隔离店'+index,platform:'wechat'});
    shops.set(appId,{aid,products});
    await request('/wechat/'+aid+'/setup','POST',{});
    await request('/wechat/'+aid+'/config','PUT',{appId,appSecret:'syntheticPendingStylingSecret2026',relayUrl:'https://callback.example.com'});
    await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
    app.wechat.catalog.start(aid);await app.wechat.catalog.wait(aid);assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');return aid;
  };
  const aid=await account();reads.length=0;
  const buyer=(name='primary',accountId=aid)=>({buyer:'synthetic_pending_'+name,aid:accountId,cid:null});
  const ingest=(ctx,value)=>{
    app.wechat.ingest(ctx.aid,{ToUserName:'gh_synthetic_pending_shop',FromUserName:ctx.buyer,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-pending-in-'+(++serial),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});
    ctx.cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(ctx.aid,ctx.buyer).conversation_id;return ctx.cid;
  };
  const card=(ctx,id=anchorId)=>ingest(ctx,{msg_type:'product_share',product_share:{product_id:id}});
  const latest=ctx=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(ctx.cid);return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const add=(ctx,role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-pending-history-'+(++serial),ctx.cid,role,body,JSON.stringify(meta),now());
  const generate=async ctx=>{await app.wechat.generate(ctx.cid);await app.wechat.sync();return latest(ctx);};
  const say=async(ctx,text)=>{ingest(ctx,text);return generate(ctx);};
  const seedLegacy=(ctx,{anchor=anchorId,style='休闲风',target='裤子',badPrompt=true}={})=>{
    ingest(ctx,firstAsk);
    add(ctx,'assistant','把想搭配的商品卡片发我一下。',{mode:'product-styling',action:'clarify',delivery:'sent',clarification:{kind:'styling',question:firstAsk},productMatch:{status:'unmatched'}});
    card(ctx,anchor);
    add(ctx,'assistant','您想配裤装、裙装，还是上衣呢？',{mode:'product-styling',action:'clarify',delivery:'sent',clarification:{kind:'styling',question:firstAsk},productMatch:{status:'unmatched'}});
    ingest(ctx,style);
    add(ctx,'assistant','按您说的'+style+'来搭配。您想配裤装、裙装，还是上衣呢？',{mode:'product-styling',action:'clarify',delivery:'sent',clarification:{kind:'styling',question:firstAsk+'\n'+style},productMatch:{status:'unmatched'}});
    ingest(ctx,target);
    if(badPrompt)add(ctx,'assistant','把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。',
      {mode:'styling-recommendation',action:'clarify',delivery:'sent',clarification:{kind:'styling',question:target},productMatch:{status:'unmatched'}});
  };
  return {...app,aid,shops,ownProducts,reads,sent,rankings,modelCalls,request,account,buyer,ingest,card,latest,add,generate,say,seedLegacy};
}

function assertStyledCard(f,ctx,reply,{anchor=anchorId,style='casual',selected=pantsId}={}){
  assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.mode,'product-recommendation',reply.body);
  assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.officialRecommendation,true);
  assert.equal(reply.meta.productCard.id,selected);assert.equal(reply.meta.productCard.accountId,ctx.aid);
  assert.equal(reply.meta.recommendation.category,'裤子');assert.equal(reply.meta.recommendation.styling.anchorId,anchor);
  assert.equal(reply.meta.recommendation.styling.style,style);assert.equal(reply.meta.recommendation.styling.visual,true);
  assert.doesNotMatch(reply.body,/人工客服|商品卡片或链接发我|想配裤装|休闲还是通勤/);
  const rank=f.rankings.findLast(value=>value.context.anchor.id===anchor&&value.context.preference.style===style);
  assert.ok(rank,'The original anchor and accumulated style must reach the actual image ranker');
  assert.equal(rank.context.preference.category,'裤子');assert.ok(rank.context.candidates.some(value=>value.id===selected));
  assert.ok(!rank.context.candidates.some(value=>value.id===anchor));
  assert.ok(rank.content.filter(part=>part.type==='image_url').some(part=>part.image_url.url===photo(anchor)));
  assert.ok(rank.content.filter(part=>part.type==='image_url').some(part=>part.image_url.url===photo(selected)));
  assert.ok(f.reads.some(value=>value.accountId===ctx.aid&&value.product_id===anchor));
  assert.ok(f.sent.some(value=>value.accountId===ctx.aid&&value.open_id===ctx.buyer&&value.msg_type==='product_share'&&value.product_share.product_id===selected),
    'The selected product card must actually be sent to this buyer');
}
function assertTargetClarification(reply){
  assert.equal(reply.meta.action,'clarify',reply.body);assert.match(reply.body,/裤装|裙装|上衣|哪一类/);
  assert.doesNotMatch(reply.body,/商品卡片.*发|链接.*发|人工客服/);
}
function assertPendingContext(f,ctx,reply,style=null){
  const pending=reply.meta.clarification?.stylingContext;
  assert.ok(pending,'The unresolved task must persist its verified anchor and buyer preferences');
  assert.equal(pending.accountId,ctx.aid);assert.equal(pending.anchorId,anchorId);assert.equal(pending.style,style);
  assert.equal(pending.key,null);assert.equal(pending.category,null);assert.match(pending.originalQuestion,/搭配/);
  assert.ok(Number.isFinite(Date.parse(pending.verifiedAt)));assert.deepEqual(reply.meta.stylingContext,pending);
  assert.ok(f.reads.some(value=>value.accountId===ctx.aid&&value.product_id===anchorId));
}

test('the full reported help-card-casual-pants sequence keeps the anchor and style until actual card delivery',async t=>{
  const f=await fixture(t),ctx=f.buyer();
  const first=await f.say(ctx,firstAsk);assert.equal(first.meta.action,'clarify');assert.match(first.body,/商品卡片|链接|款号/);
  f.card(ctx);const cardReply=await f.generate(ctx);assertTargetClarification(cardReply);assertPendingContext(f,ctx,cardReply);
  const styleReply=await f.say(ctx,'休闲风');assertTargetClarification(styleReply);assertPendingContext(f,ctx,styleReply,'casual');
  assertStyledCard(f,ctx,await f.say(ctx,'裤子'));assert.equal(f.rankings.length,1);assert.equal(f.modelCalls.length,0);
});

test('target and style supplied before the card are retained and trigger direct visual ranking when the card arrives',async t=>{
  const f=await fixture(t),ctx=f.buyer();
  const first=await f.say(ctx,'帮我搭配裤子，休闲风');
  assert.equal(first.meta.action,'clarify');assert.match(first.body,/商品卡片|链接|款号/);
  f.card(ctx);assertStyledCard(f,ctx,await f.generate(ctx));assert.equal(f.rankings.length,1);
});

for(const reminder of ['不是给你发了吗','你帮我搭配一下啊'])test('a legacy bad ask-card prompt recovers the real pending anchor, casual style and pants on: '+reminder,async t=>{
  const f=await fixture(t),ctx=f.buyer();f.seedLegacy(ctx);
  assertStyledCard(f,ctx,await f.say(ctx,reminder));assert.equal(f.rankings.length,1);
});

test('a new explicit product card replaces the pending anchor before a complete outfit request',async t=>{
  const f=await fixture(t),ctx=f.buyer();f.seedLegacy(ctx);f.card(ctx,secondAnchorId);
  assertStyledCard(f,ctx,await f.say(ctx,'这款帮我搭配休闲风的裤子并弹链接'),{anchor:secondAnchorId});
  assert.equal(f.rankings.some(value=>value.context.anchor.id===anchorId),false);
});

test('a real human message ends the older pending styling task',async t=>{
  const f=await fixture(t),ctx=f.buyer();f.seedLegacy(ctx);f.add(ctx,'human','这边已由我人工核对，请先处理其他问题。');
  const reply=await f.say(ctx,'裤子');assert.equal(f.rankings.length,0);assert.equal(reply.meta.productCard,undefined);
  assert.equal(f.sent.some(value=>value.msg_type==='product_share'),false);
});

for(const [text,category]of [['我要转人工帮我搭配裤子','manual'],['我要开发票，帮我搭配裤子','invoice'],['我要退货退款，帮我搭配裤子','after-sales']]){
  test('pending styling cannot bypass the required '+category+' operation',async t=>{
    const f=await fixture(t),ctx=f.buyer();f.seedLegacy(ctx);const reply=await f.say(ctx,text);
    assert.equal(reply.meta.action,'handoff',reply.body);assert.equal(reply.meta.handoffCategory,category);assert.equal(reply.meta.handoffBlocking,true);
    assert.equal(f.rankings.length,0);assert.equal(f.sent.some(value=>value.msg_type==='product_share'),false);
  });
}

test('an unresolved required after-sales operation remains blocking when the buyer later repeats the styling reminder',async t=>{
  const f=await fixture(t),ctx=f.buyer();f.seedLegacy(ctx);
  const first=await f.say(ctx,'我要退货退款');assert.equal(first.meta.handoffCategory,'after-sales');
  const reply=await f.say(ctx,'不是给你发了吗');
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,'after-sales');assert.equal(reply.meta.handoffBlocking,true);
  assert.equal(f.rankings.length,0);assert.equal(f.sent.some(value=>value.msg_type==='product_share'),false);
});

test('a pending styling context copied from another shop cannot authorize its anchor in this shop',async t=>{
  const f=await fixture(t),otherAid=await f.account(new Map([[ '990001',product('990001','另一店铺宽松黑色外套','休闲风') ]])),ctx=f.buyer('foreign-context',otherAid);
  f.ingest(ctx,'帮我搭配裤子');
  f.add(ctx,'assistant','按您说的休闲风来搭配，您想配哪一类？',{mode:'product-styling',action:'clarify',delivery:'sent',productMatch:{status:'unmatched'},
    clarification:{kind:'styling',question:'帮我搭配裤子',stylingContext:{accountId:f.aid,anchorId,style:'casual',key:'pants',category:'裤子',originalQuestion:firstAsk,question:firstAsk+'\n休闲风\n裤子',verifiedAt:now()}}});
  const before=f.reads.length,reply=await f.say(ctx,'裤子');
  assert.equal(f.rankings.length,0);assert.equal(reply.meta.productCard,undefined);
  assert.ok(f.reads.slice(before).every(value=>value.accountId===otherAid),'No foreign account may be queried from transplanted metadata');
  assert.equal(f.sent.some(value=>value.msg_type==='product_share'),false);
});

test('two interleaved buyers retain separate anchors and style choices through short target replies',async t=>{
  const f=await fixture(t),a=f.buyer('casual'),b=f.buyer('office');
  await f.say(a,firstAsk);await f.say(b,firstAsk);
  f.card(a,anchorId);assertTargetClarification(await f.generate(a));
  f.card(b,secondAnchorId);assertTargetClarification(await f.generate(b));
  assertTargetClarification(await f.say(a,'休闲风'));assertTargetClarification(await f.say(b,'通勤风'));
  assertStyledCard(f,b,await f.say(b,'裤子'),{anchor:secondAnchorId,style:'office',selected:formalPantsId});
  assertStyledCard(f,a,await f.say(a,'裤子'));
  assert.equal(f.rankings.length,2);assert.equal(f.sent.filter(value=>value.msg_type==='product_share'&&value.open_id===a.buyer).length,1);
  assert.equal(f.sent.filter(value=>value.msg_type==='product_share'&&value.open_id===b.buyer).length,1);
});
