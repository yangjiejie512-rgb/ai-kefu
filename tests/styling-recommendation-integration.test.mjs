import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import sharp from 'sharp';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const anchorId='110001',pantsId='220001',formalPantsId='220003',skirtId='220002';
const image=id=>'https://mmecimage.cn/styling-test/'+id+'.png';
const makeProduct=(id,title,attrs)=>({product_id:id,title,status:5,spu_code:'STYLING-'+id,head_imgs:[image(id)],attrs,
  desc_info:{desc:'商品参数以店铺标注为准。',imgs:[]},size_chart:{enable:false},skus:[]});

// Reception, catalog lookup, ranking, fresh delivery verification and actual
// product-share multipart sends are exercised in memory. All platform/model
// requests are intercepted; this fixture cannot reach real buyers or shops.
async function fixture(t,{apiKey='synthetic-styling-key',images=true}={}){
  let saved={},sequence=0;const sent=[],calls=[],rankings=[];
  const picture=await sharp({create:{width:128,height:160,channels:3,background:'#69786f'}}).png().toBuffer();
  const products=new Map([
    makeProduct(anchorId,'浅灰色休闲短款外套',[{attr_key:'风格',attr_value:'休闲风'},{attr_key:'颜色',attr_value:'浅灰色'}]),
    makeProduct(formalPantsId,'修身商务西裤',[{attr_key:'风格',attr_value:'商务通勤'},{attr_key:'颜色',attr_value:'深蓝色'}]),
    makeProduct(pantsId,'宽松黑色直筒牛仔裤',[{attr_key:'风格',attr_value:'休闲风'},{attr_key:'颜色',attr_value:'黑色'},{attr_key:'裤型',attr_value:'直筒'}]),
    makeProduct(skirtId,'黑色长款半身裙',[{attr_key:'风格',attr_value:'休闲风'},{attr_key:'裙长',attr_value:'长裙'}]),
  ].map(product=>[product.product_id,product]));
  if(!images)for(const product of products.values())product.head_imgs=[];
  const state={products,result:{productId:pantsId,reason:'浅灰外套搭配黑色直筒裤，配色简洁，整体更偏休闲。',visual:images},onRanking:null};
  const app=createApp({dbPath:':memory:',seed:false,apiKey,wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=options.body&&typeof options.body==='string'?JSON.parse(options.body):null;
      calls.push({path,body});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-styling-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[...products.keys()],next_key:'',total_num:products.size});
      if(path==='/channels/ec/product/get'){
        assert.equal(body.data_type,1);const product=products.get(body.product_id);assert.ok(product,'Only fixture-scoped products may be read');
        return Response.json({errcode:0,product:structuredClone(product)});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/styling-test-'+body.product_id});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(url.hostname==='mmecimage.cn'){
        assert.equal(options.redirect,'error');assert.ok([...products.values()].some(product=>product.head_imgs.includes(url.href)));
        return new Response(picture,{headers:{'content-type':'image/png'}});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        assert.equal(body.model,'qwen3-vl-plus','Aesthetic matching must use the dedicated ranking path, not a generic handoff model');
        assert.match(body.messages[0].content,/服装搭配选款工具/);
        const content=body.messages[1].content,context=JSON.parse(content.find(part=>part.type==='text').text);
        rankings.push({context,content});await state.onRanking?.(context);
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(state.result)}}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}});
      }
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-styling-send-'+sent.length});}
      assert.fail('Unexpected operation in isolated styling fixture: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
  };
  const {id:aid}=await request('/accounts','POST',{name:'合成审美搭配隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticStylingSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  app.wechat.catalog.start(aid);await app.wechat.catalog.wait(aid);
  assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'synthetic-styling-shop',FromUserName:'synthetic-styling-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-styling-input-'+(++sequence),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});
    return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  };
  const cid=ingest({msg_type:'product_share',product_share:{product_id:anchorId}});
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-styling-history-'+(++sequence),cid,role,body,JSON.stringify(meta),now());
  const seedClarification=({legacy=false,systemNotes=false,softWait=false}={})=>{
    ingest('这款配什么裤子好看');
    add('assistant','这款外套风格比较休闲百搭，想搭配裤装还是裙装呢？平时偏好休闲风还是通勤风呀？',
      {mode:'model',action:'clarify',answerScope:'general',delivery:'sent',...(legacy?{}:{clarification:{kind:'styling',question:'这款配什么裤子好看'}})});
    if(systemNotes){add('system','人工已接管；尚未完成的 AI 草稿将被丢弃。');add('system','已交回 AI；从下一条买家消息开始自动接待。');}
    if(softWait)add('assistant','请您稍等，这个问题需要人工客服进一步核实和处理。',{mode:'rule',action:'handoff',handoffCategory:'manual',handoffBlocking:false});
  };
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async question=>{ingest(question);await app.wechat.generate(cid);await app.wechat.sync();return latest();};
  return {...app,aid,cid,state,calls,sent,rankings,request,ingest,add,seedClarification,generate,latest};
}

function assertActualStylingCard(f,reply){
  assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.mode,'product-recommendation',reply.body);
  assert.equal(reply.meta.officialRecommendation,true);assert.equal(reply.meta.delivery,'sent');
  assert.equal(reply.meta.productCard.id,pantsId);assert.equal(reply.meta.productCard.accountId,f.aid);
  assert.equal(reply.meta.recommendation.category,'裤子');assert.equal(reply.meta.handoffCategory,undefined);
  assert.doesNotMatch(reply.body,/人工客服|裤装还是裙装|休闲还是通勤|预算多少|哪一类衣服/);
  assert.equal(f.sent.at(-1).msg_type,'product_share');assert.equal(f.sent.at(-1).product_share.product_id,pantsId);
  assert.ok(f.rankings.length);const rank=f.rankings.at(-1);
  assert.equal(rank.context.anchor.id,anchorId);assert.equal(rank.context.preference.category,'裤子');
  assert.ok(rank.context.candidates.some(row=>row.id===pantsId));
  assert.equal(rank.context.candidates.some(row=>[anchorId,skirtId].includes(row.id)),false);
  assert.ok(rank.content.filter(part=>part.type==='image_url').length>=2,'The anchor and candidate pictures must actually be supplied to visual ranking');
  assert.ok(f.calls.filter(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pantsId).length>=3,'Candidate is revalidated after ranking and again for delivery');
}

test('an explicit pants styling request ranks the anchor and candidates and sends the selected pants card',async t=>{
  const f=await fixture(t),reply=await f.generate('这款配什么裤子好看，帮我推荐休闲风的并弹链接');
  assertActualStylingCard(f,reply);assert.equal(f.rankings.at(-1).context.preference.style,'casual');
});

test('the short casual-style answer continues the already named pants request without repeating target questions',async t=>{
  const f=await fixture(t);f.seedClarification();const reply=await f.generate('休闲风');
  assertActualStylingCard(f,reply);assert.equal(f.rankings.at(-1).context.preference.style,'casual');
});

test('the exact multi-turn target clarification retains the known top, casual style and newly requested pants',async t=>{
  const f=await fixture(t);f.state.products.get(anchorId).title='合成白色立领宽松上衣';
  const initial=await f.generate('这款帮我选个搭配');
  assert.equal(initial.meta.action,'clarify',initial.body);assert.equal(initial.meta.clarification?.kind,'styling');
  assert.doesNotMatch(initial.body,/商品卡片.*发|发.*商品卡片|人工客服/);assert.equal(f.rankings.length,0);
  const style=await f.generate('休闲的');
  assert.equal(style.meta.action,'clarify',style.body);assert.equal(style.meta.clarification?.style,'casual');
  assert.match(style.body,/休闲/);assert.doesNotMatch(style.body,/休闲还是通勤|偏好.*风格|商品卡片.*发|人工客服/);assert.equal(f.rankings.length,0);
  const reply=await f.generate('裤装，需要裤子');
  assertActualStylingCard(f,reply);assert.equal(f.rankings.at(-1).context.preference.style,'casual');
  assert.equal(f.rankings.at(-1).context.anchor.title,'合成白色立领宽松上衣');
});

test('re-sending the same top card alone after a legacy styling card request resumes the chosen casual pants task',async t=>{
  const f=await fixture(t);f.state.products.get(anchorId).title='合成白色立领宽松上衣';
  f.ingest('这款帮我选个搭配');
  f.add('assistant','想搭配裤装还是裙装呢？平时喜欢休闲风还是通勤风呀？',{mode:'model',action:'clarify',delivery:'sent'});
  f.ingest('休闲的');
  f.add('assistant','按您说的休闲风来搭配。您想配裤装、裙装，还是上衣呢？',{mode:'model',action:'clarify',delivery:'sent'});
  f.ingest('裤装，需要裤子');
  f.add('assistant','把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。',{mode:'rule',action:'clarify',delivery:'sent'});
  f.ingest('就需要你发我搭配啊，搭配这个上衣的裤子');
  f.add('assistant','把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。',{mode:'rule',action:'clarify',delivery:'sent'});
  f.ingest({msg_type:'product_share',product_share:{product_id:anchorId}});
  await f.wechat.generate(f.cid);await f.wechat.sync();const reply=f.latest();
  assertActualStylingCard(f,reply);assert.equal(f.rankings.at(-1).context.preference.style,'casual');
  assert.equal(f.rankings.at(-1).context.anchor.title,'合成白色立领宽松上衣');
});

test('legacy card-only recovery cannot cross human, system, topic-reset or blocking after-sales boundaries',async t=>{
  const boundaries=[
    ['human','已处理上一段咨询。',{}],
    ['system','人工已接管；尚未完成的 AI 草稿将被丢弃。',{}],
    ['assistant','上一段咨询已结束。',{action:'answer',ordinaryConversation:{endsPreviousTopic:true}}],
    ['assistant','售后问题需要人工核实。',{action:'handoff',handoffBlocking:true,handoffCategory:'after-sales'}],
  ];
  for(const [role,body,meta]of boundaries){
    const f=await fixture(t);f.ingest('这款配什么裤子好看，休闲风');f.add(role,body,meta);
    f.add('assistant','把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。',{mode:'rule',action:'clarify',delivery:'sent'});
    f.ingest({msg_type:'product_share',product_share:{product_id:anchorId}});await f.wechat.generate(f.cid);await f.wechat.sync();
    assert.equal(f.rankings.length,0,role+' boundary must end the old styling task');assert.equal(f.sent.some(message=>message.msg_type==='product_share'),false,role+' boundary must not send an outfit');
  }
});

test('a new refund request or product question before a legacy card prompt cannot revive the earlier outfit task',async t=>{
  for(const question of ['我需要退货','这件上衣是什么面料？']){
    const f=await fixture(t);f.ingest('这款配什么裤子好看，休闲风');f.ingest(question);
    f.add('assistant','把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。',{mode:'rule',action:'clarify',delivery:'sent'});
    f.ingest({msg_type:'product_share',product_share:{product_id:anchorId}});await f.wechat.generate(f.cid);await f.wechat.sync();
    assert.equal(f.rankings.length,0,question+' must not be converted to styling');assert.equal(f.sent.some(message=>message.msg_type==='product_share'),false);
  }
});

test('asking for the outfit link again retains the original outerwear anchor after the pants card was sent',async t=>{
  const f=await fixture(t);assertActualStylingCard(f,await f.generate('这款配什么裤子好看，休闲风，弹链接'));
  const reply=await f.generate('再弹个链接');assertActualStylingCard(f,reply);
  assert.equal(reply.meta.recommendation.styling.anchorId,anchorId);
});

test('the legacy untagged style clarification and return-to-AI notices retain the buyer product and pants preference',async t=>{
  const f=await fixture(t);f.seedClarification({legacy:true,systemNotes:true});const reply=await f.generate('休闲风');
  assertActualStylingCard(f,reply);assert.equal(f.rankings.at(-1).context.preference.style,'casual');
});

test('repeating the casual preference after the old nonblocking failed answer still resumes the same outfit task',async t=>{
  const f=await fixture(t);f.seedClarification({legacy:true,systemNotes:true});f.ingest('休闲风');
  f.add('assistant','请您稍等，这个问题需要人工客服进一步核实和处理。',{mode:'model',action:'handoff',handoffCategory:'manual',handoffBlocking:false});
  const reply=await f.generate('休闲风');assertActualStylingCard(f,reply);
});

test('an appearance change between prepared styling and delivery blocks both prose and the old product card',async t=>{
  const f=await fixture(t);f.ingest('这款配什么裤子好看，休闲风，弹链接');await f.wechat.generate(f.cid);
  assert.equal(f.latest().meta.recommendation.styling.visual,true);assert.equal(f.sent.length,0);
  f.state.products.get(pantsId).head_imgs=['https://mmecimage.cn/styling-test/changed-style.png'];
  await f.wechat.sync();assert.equal(f.sent.length,0);assert.equal(f.latest().meta.delivery,'failed');assert.match(f.latest().meta.reason,/图片|款式资料/);
});

test('a candidate going off sale after aesthetic ranking is never delivered from the earlier snapshot',async t=>{
  const f=await fixture(t);f.state.onRanking=()=>{f.state.products.get(pantsId).status=11;};
  const reply=await f.generate('这款配什么裤子好看，休闲风，弹链接');
  assert.ok(reply.meta.productCard?.id!==pantsId||reply.meta.delivery!=='sent');
  assert.equal(f.sent.some(part=>part.msg_type==='product_share'&&part.product_share.product_id===pantsId),false);
  assert.ok(f.rankings.length);
});

test('a candidate changing garment category after ranking cannot send a skirt for a pants request',async t=>{
  const f=await fixture(t);f.state.onRanking=()=>{f.state.products.get(pantsId).title='长款半身裙';};
  const reply=await f.generate('这款配什么裤子好看，休闲风，弹链接');
  assert.ok(reply.meta.productCard?.id!==pantsId||reply.meta.delivery!=='sent');
  assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);assert.ok(f.rankings.length);
});

for(const [question,category]of [['我要人工帮我搭配裤子','manual'],['帮我开发票，顺便推荐裤子','invoice']]){
  test('mandatory '+category+' requests take priority over aesthetic recommendations',async t=>{
    const f=await fixture(t),reply=await f.generate(question);
    assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);assert.equal(reply.meta.handoffBlocking,true);
    assert.equal(f.rankings.length,0);assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);
  });
}

test('an out-of-catalog model choice cannot create an arbitrary product link',async t=>{
  const f=await fixture(t);f.state.result={productId:'9999999',reason:'搭配建议',visual:true};
  const reply=await f.generate('这款配什么裤子好看，休闲风，弹链接');
  assert.equal(reply.meta.productCard,undefined);assert.notEqual(reply.meta.action,'handoff');
  assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);
});

test('without a configured visual provider the system does not claim to have seen product images',async t=>{
  const f=await fixture(t,{apiKey:''});const reply=await f.generate('这款配什么裤子好看，休闲风，弹链接');
  assert.ok(reply);assert.doesNotMatch(reply.body,/我看了.*(?:图片|照片)|图片(?:里|中|上)|看图|图中.*(?:颜色|版型)/);
  assert.equal(f.rankings.length,0);assert.notEqual(reply.meta.action,'handoff');
});

test('missing product photos do not silently turn the first catalog row into an aesthetic recommendation',async t=>{
  const f=await fixture(t,{images:false}),reply=await f.generate('这款配什么裤子好看，休闲风，弹链接');
  assert.equal(reply.meta.productCard,undefined);assert.notEqual(reply.meta.action,'handoff');
  assert.equal(f.rankings.length,0);assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);
  assert.doesNotMatch(reply.body,/我看了.*(?:图片|照片)|图片(?:里|中|上)|图中.*(?:颜色|版型)/);
});
