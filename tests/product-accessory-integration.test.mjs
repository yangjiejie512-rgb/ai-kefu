import test from'node:test';
import assert from'node:assert/strict';
import {once}from'node:events';
import {createApp}from'../server/app.mjs';
import {now}from'../server/store.mjs';
import {fixedReply,fixedCandidates}from'../server/fixed-replies.mjs';
import {retrieveApprovedKnowledge}from'../server/knowledge-retrieval.mjs';

const nativeId='10001000123456',otherId='10001000654321';
const reportedQuestion='您好:请问衣服发货时直接带围巾不';
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const product=(id=nativeId,overrides={})=>({product_id:id,status:5,title:'04388 合成冬季外套',spu_code:'ACCESSORY-'+id,
  head_imgs:[],desc_info:{desc:'',imgs:[]},attrs:[{attr_key:'配件',attr_value:'含围巾'}],size_chart:{enable:false},
  skus:[{sku_id:'33001',status:5,sku_attrs:[{attr_key:'尺码',attr_value:'M'}]}],...overrides});

// All shop, model and message operations are intercepted. This fixture never
// opens a production database or contacts a real buyer/provider.
async function fixture(t,{value=product(),apiKey='synthetic-accessory-test-key'}={}){
  let secrets={},sequence=0;
  const reads=[],sent=[],visionCalls=[],modelContexts=[],unexpected=[];
  const state={fabricateInclusion:false,products:new Map([[nativeId,value],[otherId,product(otherId,{attrs:[],desc_info:{desc:'',imgs:[]}})]]),
    scan:{claims:[{item:'围巾',included:true,quote:'包装清单：含围巾',imageIndex:1}],warnings:[]}};
  const app=createApp({dbPath:':memory:',seed:false,apiKey,wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=options.body?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-accessory-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/product/get'){
        reads.push(body);assert.equal(body.data_type,1);assert.ok(state.products.has(body.product_id));
        return Response.json({errcode:0,product:structuredClone(state.products.get(body.product_id))});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/accessory-test-'+body.product_id});
      if(url.hostname==='mmecimage.cn')return new Response(image,{headers:{'Content-Type':'image/png'}});
      if(path==='/channels/ec/commkf/sendmsg'){
        assert.equal(body.msg_type,'text');sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-accessory-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        const system=body.messages?.[0]?.content||'';
        if(body.model==='qwen3-vl-plus'&&typeof system==='string'&&system.includes('官方商品图片配件说明转写工具')){
          visionCalls.push(body);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(state.scan)}}],usage:{prompt_tokens:300,completion_tokens:40}});
        }
        assert.equal(typeof body.messages?.[1]?.content,'string','Only the dedicated accessory tool may receive images in this fixture');
        const context=JSON.parse(body.messages[1].content);modelContexts.push(context);
        if(state.fabricateInclusion){
          const source=context.knowledge.find(row=>row.source==='wechat-official-online-product');
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'complete',handoffCategory:null,
            fixedReplyId:null,actionSourceId:null,sourceIds:source?[source.id]:[],reply:'这款会随货赠送围巾。',reason:'根据商品资料判断配件。'})}}]});
        }
        const sourceIds=[];
        // A model without explicit inclusion evidence must not invent yes/no.
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'handoff',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'missing',handoffCategory:null,
          fixedReplyId:null,actionSourceId:null,sourceIds,reply:'请您稍等，这款配件内容还需要进一步核实。',reason:'当前可读资料缺少明确配件说明。'})}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected operation in isolated accessory test: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;
  };
  const {id:aid}=await request('/accounts','POST',{platform:'wechat',name:'合成配件咨询隔离店'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticAccessorySecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  function ingest(value){
    app.wechat.ingest(aid,{ToUserName:'gh_accessory_fixture_shop',FromUserName:'synthetic_accessory_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-accessory-in-'+(++sequence),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid();
  }
  const card=(id=nativeId)=>ingest({msg_type:'product_share',product_share:{product_id:id}});
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(value)=>{if(value!==undefined)ingest(value);await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-accessory-history-'+(++sequence),cid(),role,body,JSON.stringify(meta),now());
  return {...app,aid,state,reads,sent,visionCalls,modelContexts,request,cid,ingest,card,latest,generate,add};
}

function assertVerifiedAccessoryAnswer(f,reply,{id=nativeId,included=true,item='围巾'}={}){
  assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.delivery,'sent');
  assert.ok(reply.meta.handoffCategory==null);assert.notEqual(reply.meta.handoffBlocking,true);
  assert.ok(reply.meta.sources.some(source=>source.accountId===f.aid&&source.nativeProductId===id),'The answer must cite freshly scoped official product evidence');
  assert.doesNotMatch(reply.body,/哪一款|发一下.*链接|人工客服|稍等/);
  if(included){assert.match(reply.body,new RegExp('(?:含|带|包含|附送|附带).{0,5}'+item));assert.doesNotMatch(reply.body,/不(?:含|带|附带|包含)|另购|单独购买/);}
  else assert.match(reply.body,new RegExp('不(?:含|带|附带|包含).{0,5}'+item+'|'+item+'.{0,8}(?:另购|单独购买)'));
}

test('the reported scarf inquiry first asks for the missing product and resumes the exact question when its card arrives',async t=>{
  const f=await fixture(t),first=await f.generate(reportedQuestion);
  assert.equal(first.meta.action,'clarify',first.body);assert.equal(first.meta.delivery,'sent');assert.equal(first.meta.clarification.kind,'product');
  assert.match(first.body,/哪(?:一)?款|商品卡片|款号/);assert.equal(f.reads.length,0);assert.equal(f.modelContexts.length,0);
  assert.ok(first.meta.handoffCategory==null);
  f.card();const answer=await f.generate();assertVerifiedAccessoryAnswer(f,answer);
  assert.ok(f.reads.some(read=>read.product_id===nativeId));assert.equal(f.visionCalls.length,0,'Explicit official text needs no image call');
});

for(const [name,withFixed,withKnowledge]of [
  ['an unrelated fuzzy fixed-answer candidate',true,false],
  ['unrelated approved global knowledge',false,true],
  ['both unrelated saved-answer and global-knowledge candidates',true,true],
]){
  test('missing product identity is clarified despite '+name,async t=>{
    const f=await fixture(t),stamp=now();
    if(withFixed){
      f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('unrelated-shipping-fixed',JSON.stringify(['发货多久']),'亲亲，发货时间以商品和订单页显示为准。','exact',1,stamp,stamp);
      assert.equal(fixedReply(f.db,reportedQuestion),null,'This must be a fuzzy retrieval candidate rather than an exact approved answer');
      assert.ok(fixedCandidates(f.db,reportedQuestion).some(rule=>rule.id==='unrelated-shipping-fixed'));
    }
    if(withKnowledge){
      f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('unrelated-global-shipping',null,'发货与运费说明','一般发货时间请以商品和订单页显示为准；运费政策以当前活动说明为准。','policy','approved',stamp,stamp);
      assert.ok(retrieveApprovedKnowledge(f.db,reportedQuestion,null,f.aid).some(source=>source.id==='unrelated-global-shipping'));
    }
    const answer=await f.generate(reportedQuestion);
    assert.equal(answer.meta.action,'clarify',answer.body);assert.equal(answer.meta.delivery,'sent');
    assert.equal(answer.meta.clarification.kind,'product');assert.match(answer.meta.clarification.question,/围巾/);
    assert.match(answer.body,/哪(?:一)?款|商品卡片|款号/);assert.doesNotMatch(answer.body,/人工|运费|一般发货|发货时间/);
    assert.ok(answer.meta.handoffCategory==null);assert.deepEqual(answer.meta.sources,[]);
    assert.equal(f.modelContexts.length,0);assert.equal(f.visionCalls.length,0);assert.equal(f.reads.length,0);
  });
}

test('a known card is re-read for the scarf question instead of asking for the same product again',async t=>{
  const f=await fixture(t);f.card();f.add('assistant','您好，有什么商品问题可以帮您看？',{action:'clarify',mode:'rule'});
  const before=f.reads.length,answer=await f.generate('请问衣服发货时直接带围巾不');
  assertVerifiedAccessoryAnswer(f,answer);assert.ok(f.reads.length>before);
});

for(const [item,question]of [['腰带','这款自带腰带吗'],['帽子','这款发货包含帽子吗'],['胸针','这款带胸针不']]){
  test('objective '+item+' inclusion follows the same product lookup flow instead of a scarf-only exception',async t=>{
    const f=await fixture(t,{value:product(nativeId,{attrs:[{attr_key:'配件',attr_value:'含'+item}]})});
    f.card();assertVerifiedAccessoryAnswer(f,await f.generate(question),{item});assert.equal(f.visionCalls.length,0);
  });
}

test('explicit official accessory facts can answer without spending a model call',async t=>{
  const f=await fixture(t,{apiKey:''});f.card();const answer=await f.generate('这款带围巾吗');
  assertVerifiedAccessoryAnswer(f,answer);assert.equal(f.visionCalls.length,0);assert.equal(f.modelContexts.length,0);
});

test('an explicit exclusion in official details answers no without turning an accessory inquiry into an after-sales operation',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[],desc_info:{desc:'包装清单：外套一件，不含围巾，围巾需单独购买。',imgs:[]}})});
  f.card();const answer=await f.generate('这款衣服发货带不带围巾');assertVerifiedAccessoryAnswer(f,answer,{included:false});
  assert.equal(f.visionCalls.length,0);
});

test('official image text can supply inclusion evidence only after the exact product has been resolved',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[],head_imgs:['https://mmecimage.cn/accessory/official-main.png'],desc_info:{desc:'',imgs:['https://mmecimage.cn/accessory/packing-list.png']}})});
  f.card();const answer=await f.generate('这款带围巾吗');assertVerifiedAccessoryAnswer(f,answer);
  assert.ok(f.visionCalls.length);assert.ok(answer.meta.sources.some(source=>source.source==='official-product-accessory-image'));
});

test('seeing a scarf on a model without an explicit packing statement cannot become an inclusion promise',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[{attr_key:'领型',attr_value:'围巾领'}],head_imgs:['https://mmecimage.cn/accessory/model-photo.png'],desc_info:{desc:'模特穿搭展示。',imgs:[]}})});
  f.state.scan={claims:[],warnings:['图片中看到围巾，但没有明确随货附送说明。']};f.card();const answer=await f.generate('这款带围巾吗');
  assert.ok(f.visionCalls.length);assert.ok(['handoff','clarify','review'].includes(answer.meta.action));
  assert.doesNotMatch(answer.body,/(?:这款|本款|会|发货|随货).{0,10}(?:含|附带|赠送|送|带).{0,5}围巾/);
});

test('a model citing the real product source still cannot fabricate scarf inclusion from appearance or the title',async t=>{
  const f=await fixture(t,{value:product(nativeId,{title:'合成围巾领冬季外套',attrs:[{attr_key:'领型',attr_value:'围巾领'}],head_imgs:['https://mmecimage.cn/accessory/model-photo.png'],desc_info:{desc:'模特穿搭展示。',imgs:[]}})});
  // A relevant approved workflow keeps this on the model route. Pure absence
  // now stops earlier without spending a model call to guess package contents.
  f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('accessory-check-workflow',null,'围巾配件核实流程','买家问是否送围巾时，核对本款的配件说明。本流程未确认这款是否附送围巾。','商品说明','approved',now(),now());
  f.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('accessory-check-workflow',f.aid);
  f.state.scan={claims:[],warnings:['仅看到穿搭配饰，没有随货文字。']};f.state.fabricateInclusion=true;
  f.card();const answer=await f.generate('这款带围巾吗');
  assert.ok(f.modelContexts.length,'The fixture must exercise the hallucinated model answer, not only a local empty result');
  assert.ok(['handoff','clarify','review'].includes(answer.meta.action));assert.doesNotMatch(answer.body,/会随货赠送围巾|这款(?:商品)?(?:含|包含|附带)围巾/);
});

test('an exact owner-confirmed product accessory answers through the real conversation path without a paid image or model call',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[],head_imgs:['https://mmecimage.cn/accessory/model-photo.png'],desc_info:{desc:'',imgs:['https://mmecimage.cn/accessory/packing-list.png']}})});
  const settings=JSON.parse(f.db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  settings.approvedProductAccessories={version:1,entries:[{id:'synthetic-owner-scarf',accountId:f.aid,nativeProductId:nativeId,item:'围巾',included:true,quote:'这款会随衣附送围巾。',approvedBy:'owner',approvedAt:now(),enabled:true}]};
  f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  f.card();const answer=await f.generate('这有送围巾吗');
  assert.equal(answer.body,'有的，这款会随衣附送围巾。');assert.equal(answer.meta.action,'answer');assert.equal(answer.meta.delivery,'sent');
  assert.equal(answer.meta.mode,'merchant-product-accessory');assert.equal(f.visionCalls.length,0);assert.equal(f.modelContexts.length,0);
  assert.ok(f.reads.some(read=>read.product_id===nativeId));
  assert.deepEqual(answer.meta.sources.map(source=>({source:source.source,accountId:source.accountId,nativeProductId:source.nativeProductId})),[{source:'merchant-approved-product-accessory',accountId:f.aid,nativeProductId:nativeId}]);
});

for(const [relation,included]of [['attached-to-garment',true],['separate-from-garment',false]])test('the merchant attachment rule is applied to a scoped visual relationship: '+relation,async t=>{
  const f=await fixture(t,{value:product(nativeId,{title:'合成长裤',attrs:[],head_imgs:['https://mmecimage.cn/accessory/belt.png']})});
  const settings=JSON.parse(f.db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  settings.merchantAccessoryPolicy={version:1,enabled:true,approvedBy:'owner',approvedAt:now(),accountIds:[f.aid],attachedIncluded:true,separateIncluded:false,excludedItems:['项链']};
  f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  f.state.scan={claims:[],warnings:[],observations:[{item:'腰带',relation,imageIndex:1,confidence:'high',description:included?'腰带穿过裤子的腰带环，系在裤腰上，与裤子连接。':'腰带独立摆放在裤子旁边，与裤子没有连接。'}]};
  f.card();const answer=await f.generate('这款会附送腰带吗');
  assert.equal(answer.meta.action,'answer',answer.body);assert.equal(answer.meta.delivery,'sent');assert.equal(answer.meta.mode,'merchant-accessory-policy');
  if(included)assert.match(answer.body,/(?:随衣|随货|附送|一起|赠送|包含).{0,10}腰带|腰带.{0,10}(?:附送|一起|赠送|包含)/u);
  else assert.match(answer.body,/不(?:会|随衣|随货)?(?:附送|赠送|包含|含|送)|不会.*一起/u);
  assert.ok(answer.meta.sources.some(source=>source.source==='merchant-approved-accessory-policy'));
  assert.ok(answer.meta.sources.some(source=>source.source==='official-product-accessory-observation'));
  assert.equal(f.visionCalls.length,1);assert.equal(f.modelContexts.length,0);
});

test('unknown image relationships under the merchant rule ask for clarification rather than inventing inclusion or handing off',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[],head_imgs:['https://mmecimage.cn/accessory/unclear.png']})});
  const settings=JSON.parse(f.db.prepare('SELECT value FROM settings WHERE id=1').get().value);
  settings.merchantAccessoryPolicy={version:1,enabled:true,approvedBy:'owner',approvedAt:now(),accountIds:[f.aid],attachedIncluded:true,separateIncluded:false,excludedItems:['项链']};
  f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  f.state.scan={claims:[],warnings:[],observations:[]};f.card();const answer=await f.generate('这有送围巾吗');
  assert.equal(answer.meta.action,'clarify',answer.body);assert.equal(answer.meta.mode,'merchant-accessory-policy');assert.equal(answer.meta.handoffCategory??null,null);
  assert.doesNotMatch(answer.body,/人工客服|仅为模特搭配|不包含在发货清单|确认.*不送/u);assert.equal(f.modelContexts.length,0);
  const followup=await f.generate('挂在衣服上的');
  assert.equal(followup.meta.action,'answer',followup.body);assert.equal(followup.meta.mode,'merchant-accessory-policy');
  assert.ok(followup.meta.accessoryPolicy.items.some(item=>item.buyerReported===true));assert.equal(followup.meta.accessoryPolicy.verified,false);
  assert.match(followup.body,/围巾/);assert.doesNotMatch(followup.body,/还是单独摆放|哪一款|哪一种配件|人工客服/u);
  assert.ok(!followup.meta.sources.some(source=>source.source==='official-product-accessory-observation'));
  assert.equal(f.modelContexts.length,0);
});

for(const [name,claim]of [
  ['a visual-only observation',{item:'围巾',included:true,quote:'模特搭配围巾展示',imageIndex:1}],
  ['another accessory',{item:'腰带',included:true,quote:'包装清单：含腰带',imageIndex:1}],
  ['a nonexistent source image',{item:'围巾',included:true,quote:'包装清单：含围巾',imageIndex:9}],
]){
  test('invalid image evidence '+name+' cannot promise a free scarf',async t=>{
    const f=await fixture(t,{value:product(nativeId,{attrs:[],head_imgs:['https://mmecimage.cn/accessory/model-photo.png'],desc_info:{desc:'',imgs:[]}})});
    f.state.scan={claims:[claim],warnings:[]};f.card();const answer=await f.generate('这款带围巾吗');
    assert.ok(f.visionCalls.length);assert.ok(['handoff','clarify','review'].includes(answer.meta.action));
    assert.doesNotMatch(answer.body,/这款(?:商品)?(?:含|包含|附带|随货赠送)围巾/);
  });
}

test('contradictory inclusion text across official images cannot silently choose the positive claim',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[],head_imgs:['https://mmecimage.cn/accessory/model-photo.png'],desc_info:{desc:'',imgs:['https://mmecimage.cn/accessory/packing-list.png']}})});
  f.state.scan={claims:[{item:'围巾',included:true,quote:'包装清单：含围巾',imageIndex:1},{item:'围巾',included:false,quote:'本款不含围巾，需另购',imageIndex:2}],warnings:[]};
  f.card();const answer=await f.generate('这款带围巾吗');assert.ok(f.visionCalls.length);
  assert.ok(['handoff','clarify','review'].includes(answer.meta.action));
});

test('conflicting official inclusion statements cannot choose whichever answer promises an accessory',async t=>{
  const f=await fixture(t,{value:product(nativeId,{attrs:[{attr_key:'配件',attr_value:'含围巾'}],desc_info:{desc:'包装不含围巾。',imgs:[]}})});
  f.card();const answer=await f.generate('这款带围巾吗');
  assert.ok(['handoff','clarify','review'].includes(answer.meta.action));assert.doesNotMatch(answer.body,/这款(?:商品)?(?:含|包含|附带|随货赠送)围巾/);
});

test('a new product with no accessory proof cannot inherit the earlier coat inclusion answer',async t=>{
  const f=await fixture(t);f.card();assertVerifiedAccessoryAnswer(f,await f.generate('这款带围巾吗'));
  f.card(otherId);const answer=await f.generate('这款带围巾吗');
  assert.ok(f.reads.some(read=>read.product_id===otherId));assert.ok(['handoff','clarify','review'].includes(answer.meta.action));
  assert.equal((answer.meta.sources||[]).some(source=>source.nativeProductId===nativeId),false);
});

test('a human reply forms a boundary instead of borrowing the previously discussed product for a new inquiry',async t=>{
  const f=await fixture(t);f.card();f.add('human','刚才的问题已经处理完了。');const before=f.reads.length;
  const answer=await f.generate('请问衣服发货时直接带围巾不');
  assert.equal(answer.meta.action,'clarify',answer.body);assert.equal(f.reads.length,before);assert.deepEqual(answer.meta.sources,[]);
});

for(const [question,category]of [['我要人工客服核实这件衣服是否带围巾','manual'],['帮我开发票，顺便问问是否带围巾','invoice'],['收到衣服漏发了围巾，帮我补发','after-sales']]){
  test('required '+category+' requests stay ahead of accessory lookups',async t=>{
    const f=await fixture(t);f.card();const before=f.reads.length,answer=await f.generate(question);
    assert.equal(answer.meta.action,'handoff');assert.equal(answer.meta.handoffCategory,category);assert.equal(answer.meta.handoffBlocking,true);
    assert.equal(answer.meta.delivery,'sent');assert.equal(f.reads.length,before);assert.equal(f.visionCalls.length,0);
  });
}

test('a received-order missing scarf report is after-sales even without a replacement keyword',async t=>{
  const f=await fixture(t);f.card();const answer=await f.generate('收到的衣服没有围巾');
  assert.equal(answer.meta.action,'handoff');assert.equal(answer.meta.handoffCategory,'after-sales');
  assert.equal(answer.meta.delivery,'sent');assert.equal(f.visionCalls.length,0);
  assert.equal(answer.meta.accessoryReference,undefined,'A missing delivery report must not turn a catalog inclusion fact into a claim about this order');
  assert.doesNotMatch(answer.body,/明确标注随货包含围巾|这款会随货赠送围巾/);
});
