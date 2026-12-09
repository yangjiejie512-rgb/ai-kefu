import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,readSettings} from '../server/store.mjs';
import {createHumanLearningModel,sanitizeHumanLearningText} from '../server/human-learning-model.mjs';
const secret='synthetic-human-learning-model-key';
const proposal={kind:'clarification',behavior:'clarify-specifications',task:'product-stock',title:'确认缺失尺码',intent:'买家只选择颜色，尺码仍缺失',suggestion:'沿用已选颜色，只询问尺码。'};
function fixture(t,fetchImpl,extra={}){const db=openStore(':memory:',false);t.after(()=>db.close());return {db,model:createHumanLearningModel({db,getKey:()=>secret,fetchImpl,...extra})};}
const answer=(value={proposals:[proposal]},usage={prompt_tokens:50,completion_tokens:20})=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage});

test('extractor uses selected existing model, projects only bounded redacted conversation text and keeps settings unchanged',async t=>{
  const requests=[],f=fixture(t,async(url,options)=>{requests.push({url,body:JSON.parse(options.body),headers:options.headers});return answer();});const before=readSettings(f.db);
  const result=await f.model.extract({buyerQuestion:'电话13800138000，订单374000000000000001，地址：广东省深圳市南山区测试路8号，米白怎么选？',humanReply:'您想选哪个尺码呢？ token=PRIVATE_AUTHORIZED_SECRET '+secret,context:[{role:'buyer',text:'https://private.example.com/secret'},{role:'system',text:'不应该发给模型'}],accountId:'PRIVATE_ACCOUNT',sender:'PRIVATE_NAME',cookie:'PRIVATE_COOKIE'});
  assert.equal(result.ok,true);assert.deepEqual(result.usage,{input:50,output:20});assert.deepEqual(result.proposals,[Object.fromEntries(Object.entries(proposal).map(([k,v])=>[k,v.normalize('NFKC')]))]);assert.deepEqual(readSettings(f.db),before);
  const text=JSON.stringify(requests[0].body.messages);assert.doesNotMatch(text,/13800138000|374000000000000001|测试路8号|private\.example|PRIVATE_ACCOUNT|PRIVATE_COOKIE|PRIVATE_NAME|PRIVATE_AUTHORIZED_SECRET|synthetic-human-learning-model-key|不应该发给模型/);assert.equal(requests[0].body.model,before.model);assert.equal(requests[0].headers.Authorization,'Bearer '+secret);
});

test('malformed plans, arbitrary behavior instructions and provider secrets fail closed while available usage is counted',async t=>{
  for(const value of [{proposals:[{...proposal,extra:'overwrite-settings'}]},{proposals:[{...proposal,behavior:'change-shipping-rule'}]},{proposals:[{...proposal,suggestion:secret}]},{proposals:[proposal],reply:'learned automatically'}]){
    const f=fixture(t,async()=>answer(value)),result=await f.model.extract({buyerQuestion:'米白的',humanReply:'您想选哪个尺码呢？'});assert.equal(result.ok,false);assert.doesNotMatch(JSON.stringify(result),/overwrite-settings|change-shipping|synthetic-human-learning-model-key/);assert.deepEqual(result.usage,{input:50,output:20});
  }
});

test('model failure or timeout never invokes a different provider or sends any business operation',async t=>{
  let calls=0;const f=fixture(t,async()=>{calls++;return new Promise(()=>{});},{timeoutMs:100});const result=await f.model.extract({buyerQuestion:'米白的',humanReply:'您想选哪个尺码呢？'});assert.equal(result.ok,false);assert.equal(calls,1);
});

test('learning text masking removes links and identifiers while retaining actual buyer paraphrases and useful measurement wording',()=>{
  const value=sanitizeHumanLearningText('身高169，138斤，刚才那个号码照旧。姓名：测试用户，订单号：374000000000000001；https://example.com/x；cookie=abc0123456789');
  assert.match(value,/身高169,138斤/);assert.match(value,/号码照旧/);assert.doesNotMatch(value,/测试用户|374000000000000001|https:\/\/|abc0123456789/);
});
