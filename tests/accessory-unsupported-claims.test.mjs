import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {makePreview} from '../server/assistant.mjs';
import {extractGeneratedAccessoryClaims} from '../server/product-accessories.mjs';
import {createOfficialAccessoryScan} from '../server/official-accessory-scan.mjs';

const accountId='accessory-claim-shop',pid='100010043950',productId='accessory-claim-local';
const at='2026-11-30T08:00:00.000Z',clock=()=>Date.parse(at),question='这款衣服发货会带围巾吗？';
const badReply='您好，这款商品详情页中未注明随货赠送围巾。图片中的围巾仅为模特搭配展示，标题中的“针织围巾叠穿”也是风格描述，不包含在发货清单内哦。';
function fixture(t,{withApprovedContext=true}={}){
  const db=openStore(':memory:',false);createAccessControl(db);t.after(()=>db.close());
  for(const id of [accountId,'other-accessory-shop'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  db.prepare('INSERT INTO products(id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(productId,'合成针织围巾叠穿外套','女装','04395','active',now(),now());
  if(withApprovedContext){
    db.prepare('INSERT INTO knowledge(id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run('accessory-reviewed-context',productId,'本款围巾配件咨询核实流程',
      '买家咨询这款衣服发货是否带围巾时，应核对当前商品明确的随货配件说明；这段流程本身没有确认围巾是否赠送。','商品说明','approved',now(),now());
    db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('accessory-reviewed-context',accountId);
  }
  const source={id:'accessory-claim-partial-image',source:'official-product-accessory-image',accountId,nativeProductId:pid,status:5,dataType:1,fetchedAt:at,
    title:'本店商品详情图配件说明',claims:[],body:'已检查的图片没有可确认的配件随货说明，不能把图片中出现配件当作赠送依据。',
    warnings:['没有读到明确随货原文，图片仅搭配的说法是模型猜测，不能作为商品事实。'],scan:{scannedCount:8,total:17,truncated:true},truncated:true};
  const args={db,question,accountId,productId,productMatch:{status:'matched',productId},officialProduct:{accountId,nativeProductId:pid,status:5,title:'04395 针织围巾叠穿外套'},
    officialProductEvidence:[source],apiKey:'synthetic-accessory-claims-model-key',clock};
  let calls=0,context;
  const preview=(reply,extra={})=>makePreview({...args,...extra,fetchImpl:async(_url,options)=>{
    calls++;context=JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.ok(context.knowledge.some(row=>row.id===source.id),'The forged answer must cite the actual partial OCR source in the model context');
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'complete',
      reply,sourceIds:[source.id],fixedReplyId:null,actionSourceId:null})}}],usage:{prompt_tokens:80,completion_tokens:30}});
  }});
  return {db,source,args,preview,calls:()=>calls,context:()=>context};
}
function blocked(result,unsupported){
  assert.notEqual(result.action,'answer',result.reply);assert.notEqual(result.reply,unsupported);assert.match(result.reply,/核实|确认|稍等/);
  assert.doesNotMatch(result.reply,/仅为模特搭配展示|仅用于搭配|只是风格描述|不包含在发货清单|明确不含围巾|会随货赠送围巾/);
}

for(const reply of ['围巾会随衣附送。','图片中的围巾仅用于搭配展示。','标题中的围巾叠穿只是风格描述。','本款不含任何配件。'])test('general package questions still verify each generated accessory claim: '+reply,async t=>{
  const f=fixture(t),result=await f.preview(reply,{question:'这款包装清单里有什么配件？'});
  blocked(result,reply);assert.equal(f.calls(),1);
});

test('the exact reported reply cannot turn missing wording and an 8-of-17 image scan into unsupported exclusion or styling facts',async t=>{
  const f=fixture(t),result=await f.preview(badReply);blocked(result,badReply);assert.equal(f.calls(),1);
  const source=f.context().knowledge.find(row=>row.id===f.source.id);assert.equal(source.scan.scannedCount,8);assert.equal(source.scan.total,17);assert.equal(source.scan.truncated,true);
});

test('a known official product with only unproven partial-image evidence is resolved safely before asking a model to guess',async t=>{
  const f=fixture(t,{withApprovedContext:false}),result=await f.preview(badReply);blocked(result,badReply);assert.equal(f.calls(),0);
});

for(const reply of [
  '这款会随货赠送围巾。',
  '这款不含围巾，需要单独购买。',
  '图片中的围巾仅用于搭配展示。',
  '标题中的针织围巾叠穿只是风格描述。',
  '商品资料没写配件信息。围巾不会随衣服发货。',
  '围巾是否赠送还没确认，但围巾仅仅是模特搭配。',
  '详情没有注明赠品。围巾肯定会一起寄给您。',
])test('an unsupported generated accessory conclusion is blocked even with a cited official OCR source: '+reply,async t=>{
  const f=fixture(t);blocked(await f.preview(reply),reply);assert.equal(f.calls(),1);
});

for(const reply of ['详情未注明赠送围巾。围巾不包含在发货清单内。','详情没有写是否送围巾。图片中的围巾仅作搭配展示。',
  '详情还没提到配件。标题里的围巾叠穿只是风格描述。'])test('a complete scan without a clear quote still cannot support a late generated conclusion: '+reply,async t=>{
  const f=fixture(t);f.source.scan={scannedCount:17,total:17,truncated:false};f.source.truncated=false;
  blocked(await f.preview(reply),reply);assert.equal(f.calls(),1);
  assert.equal(f.context().knowledge.find(row=>row.id===f.source.id).scan.truncated,false);
});

for(const reply of [
  '我已经看完全部17张详情图片，目前还不能确认围巾是否随货。',
  '商品详情图已经全部检查完了，暂未找到明确的围巾配件清单。',
])test('a partial scan cannot be described as a complete review: '+reply,async t=>{
  const f=fixture(t),result=await f.preview(reply);assert.notEqual(result.reply,reply);assert.notEqual(result.action,'answer');
  assert.doesNotMatch(result.reply,/已经.{0,8}(?:看完|检查完).{0,8}(?:全部|17张)|已经全部检查完/);
});

test('generated assertion extraction does not let an unknown prefix hide later inclusion, exclusion, display or title claims',()=>{
  const claims=extractGeneratedAccessoryClaims('围巾',badReply);
  assert.ok(claims.some(claim=>claim.kind==='exclusion'&&claim.included===false));
  assert.ok(claims.some(claim=>claim.kind==='display-only'));assert.ok(claims.some(claim=>claim.kind==='title-style-only'));
  assert.ok(extractGeneratedAccessoryClaims('围巾','详情没写配件。围巾会一起发货。').some(claim=>claim.included===true));
  assert.ok(extractGeneratedAccessoryClaims('围巾','是否含围巾还未确认。围巾不随衣服发出。').some(claim=>claim.included===false));
});

test('questions, conditional proposals and caution text do not become false exclusions or unconditional positive claims',()=>{
  for(const text of ['尚未确认是否赠送围巾。','如果送围巾，会一起发吗？','请不要承诺围巾会随货赠送。','配件说明未写围巾。']){
    assert.deepEqual(extractGeneratedAccessoryClaims('围巾',text),[],text);
  }
  assert.ok(extractGeneratedAccessoryClaims('围巾','如果带围巾，会一起发吗？这款不含围巾。').some(claim=>claim.kind==='exclusion'));
});

test('an adjacent omitted subject cannot transfer another accessory conclusion onto the asked scarf',()=>{
  const text='围巾是否赠送还没确认。腰带仅用于搭配展示，它不随货发出。';
  assert.deepEqual(extractGeneratedAccessoryClaims('围巾',text),[]);assert.ok(extractGeneratedAccessoryClaims('腰带',text).some(claim=>claim.included===false));
});

for(const [included,quote] of [[true,'包装清单：外套1件，含围巾1条。'],[false,'本款不含围巾，围巾需单独购买。']])test('a clear actual official '+(included?'inclusion':'exclusion')+' quote still answers without a model',async t=>{
  const f=fixture(t,{withApprovedContext:false});f.source.claims=[{item:'围巾',included,quote,imageIndex:3}];f.source.body='图片3清晰文字：'+quote;
  const result=await makePreview({...f.args,fetchImpl:()=>assert.fail('Explicit scoped official text needs no model guess')});
  assert.equal(result.action,'answer');assert.equal(result.mode,'official-product-accessory');assert.deepEqual(result.accessoryReference.items,[{item:'围巾',included}]);
  assert.equal(result.sources[0].accountId,accountId);assert.equal(result.sources[0].nativeProductId,pid);assert.doesNotMatch(result.reply,/全部17张|看完全部/);
});

test('a partial-source uncertainty answer is not interpreted as a negative packing claim',async t=>{
  const f=fixture(t),reply='目前还不能确认围巾是否随货，需要进一步核实。',result=await f.preview(reply);
  assert.ok(['answer','clarify','handoff'].includes(result.action));assert.doesNotMatch(result.reply,/明确不含|仅用于搭配|不包含在发货清单/);
});

test('raw visual-model warning prose cannot become official accessory evidence or be copied into knowledge warnings',async t=>{
  let calls=0;const scanner=createOfficialAccessoryScan({clock,getKey:()=> 'synthetic-accessory-scan-key',fetchImpl:async(_url,options)=>{
    calls++;const request=JSON.parse(options.body);assert.equal(request.model,'qwen3-vl-plus');
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({claims:[],warnings:[badReply]})}}]});
  }});t.after(()=>scanner.close());
  const source={id:'raw-accessory-source',source:'wechat-official-online-product',accountId,nativeProductId:pid,status:5,dataType:1,fetchedAt:at,
    title:'04395 针织围巾叠穿外套',body:'当前商品图片资料。',attrs:[],description:'',detailImages:Array.from({length:17},(_,index)=>'https://mmecimage.cn/synthetic-accessory-'+index+'.png')};
  const enriched=await scanner.enrich({question,accountId,officialProduct:{accountId,nativeProductId:pid,status:5,title:source.title},evidence:[source]});
  const scanned=enriched.find(row=>row.source==='official-product-accessory-image');assert.ok(scanned);assert.equal(calls,1);assert.deepEqual(scanned.claims,[]);
  assert.equal(scanned.scan.scannedCount,8);assert.equal(scanned.scan.total,17);assert.equal(scanned.scan.truncated,true);
  assert.equal(JSON.stringify(scanned.warnings).includes(badReply),false);assert.doesNotMatch(JSON.stringify(scanned.warnings),/仅为模特搭配展示|不包含在发货清单|也是风格描述/);
  assert.doesNotMatch(scanned.body,/仅为模特搭配展示|不包含在发货清单|也是风格描述/);
});

test('an applicable owner-approved fixed answer remains valid instead of being blocked for lacking an OCR quote',async t=>{
  const f=fixture(t),reply='店主已确认：这款随货包含围巾。';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('approved-accessory-fixed',JSON.stringify([question]),reply,'exact',1,now(),now());
  const result=await makePreview({...f.args,fetchImpl:()=>assert.fail('The exact approved answer should remain local')});
  assert.equal(result.action,'answer');assert.equal(result.mode,'fixed');assert.equal(result.fixedReplyId,'approved-accessory-fixed');assert.equal(result.reply,reply);
});

test('owner-approved QA remains usable only within its approved shop and product scope',async t=>{
  const f=fixture(t);f.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('accessory-owner','accessory-owner','店主','owner','synthetic-unused-hash',0,now(),now());
  const coach=createTrainingCoach({db:f.db,isMember:()=>true,consult:async()=>({reply:'未调用训练模型',proposals:[]})});
  const rule=coach.createRule({type:'qa',title:'已确认围巾范围',question,answer:'店主已确认：本款不含围巾。',status:'approved',accountId,productId},{id:'accessory-owner'});
  const approved=await makePreview({...f.args,fetchImpl:()=>assert.fail('The in-scope approved QA must stay local')});
  assert.equal(approved.action,'answer');assert.equal(approved.mode,'training-qa');assert.equal(approved.trainingRuleId,rule.id);assert.equal(approved.reply,rule.answer);
  f.db.prepare('UPDATE training_coach_rules SET account_id=? WHERE id=?').run('other-accessory-shop',rule.id);
  blocked(await f.preview(badReply),badReply);
});
