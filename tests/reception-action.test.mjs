import test from 'node:test';
import assert from 'node:assert/strict';
import {createReceptionAction,isReceptionAction} from '../server/reception-action.mjs';

const accountId='shop',conversationId='buyer-thread',pid='100001';
const state={accountId,conversationId,product:{nativeProductId:pid,confirmedSpecifications:{color:'黑色',size:'L'}}};
const plan=(patch={})=>({ok:true,source:'reception-planner',protocol:'function-calling',task:'product-stock',action:'query_current_stock',meaning:'check-availability',slots:{},...patch});
const create=(value=plan(),options={})=>createReceptionAction(value,{question:'还有吗',state,accountId,conversationId,...options});

test('only actual frozen factory results have the private brand and scope can be narrowed by each handler',()=>{
  const action=create(plan({slots:{color:'黑',size:'l码'}}));
  assert.ok(isReceptionAction(action));assert.ok(Object.isFrozen(action));assert.ok(Object.isFrozen(action.slots));
  assert.deepEqual(action,{task:'product-stock',action:'query_current_stock',meaning:'check-availability',slots:{color:'黑',size:'L'},accountId,conversationId,nativeProductId:pid});
  assert.ok(isReceptionAction(action,{accountId,conversationId,tasks:['product-stock','product-dispatch']}));
  for(const fake of [JSON.parse(JSON.stringify(action)),{...action},Object.create(action),null,[],plan()])assert.equal(isReceptionAction(fake),false);
  for(const options of [{accountId:'foreign'},{conversationId:'another-buyer'},{tasks:['order-logistics']},{tasks:[]},{tasks:'product-stock'}])assert.equal(isReceptionAction(action,options),false);
  assert.throws(()=>{action.task='order-logistics';},TypeError);assert.throws(()=>{action.slots.size='XXL';},TypeError);
});

test('forged protocol, unknown task/action/meaning pairs and invalid category or subject cannot produce an action',()=>{
  for(const patch of [
    {ok:false},{source:'client'},{protocol:'json'},{action:'fetch_url'},{action:'constructor'},
    {task:'order-logistics'},{meaning:'check-order-price'},{slots:{orderId:'374000000000000001'}},{slots:[]},
    {categoryKey:'pants'},{subject:'sizing'},
  ])assert.equal(create(plan(patch)),null,JSON.stringify(patch));
  assert.equal(create({...plan({task:'recommendation',action:'search_shop_products',meaning:'find-products',categoryKey:'external-url'})}),null);
  assert.equal(create(plan({task:'product-question',action:'read_current_product',meaning:'ask-product-information',subject:'invented'})),null);
});

test('known capabilities allow only their matching tasks and optional bounded hints',()=>{
  for(const [action,task,meaning,extra]of [
    ['read_current_product','product-options','list-product-options'],
    ['read_current_product','product-question','ask-product-information',{subject:'measurement'}],
    ['query_current_stock','product-dispatch','check-dispatch-time'],
    ['query_buyer_orders','order-logistics','check-order-logistics'],
    ['query_order_price','order-price','check-order-price'],
    ['search_shop_products','recommendation','find-products',{categoryKey:'pants'}],
    ['answer_from_approved_information','product-question','ask-product-information'],
    ['answer_from_approved_information','conversation','ordinary-conversation'],
    ['ask_missing_information','clarify','missing-information'],
    ['retain_existing_route','legacy','existing-business-route'],
  ])assert.ok(isReceptionAction(create(plan({action,task,meaning,...extra}))),action+' '+task);
});

test('new raw color corrections and size aliases are grounded without copying stale unrelated dimensions',()=>{
  const action=create(plan({slots:{color:'米白色',size:'l'}}),{question:'不要黑的了，改看米白，尺码还是L'});
  assert.deepEqual(action.slots,{color:'米白',size:'L'});
  for(const [question,chosen]of [['要2XL','XXL'],['要XXL','2xl码'],['要 ＸＬ 码','XL'],['尺码均碼','均码'],['大号还有吗','大號']]){
    const found=create(plan({slots:{size:chosen}}),{question,state:{accountId,conversationId,product:{nativeProductId:pid,confirmedSpecifications:{}}}});
    assert.ok(found,question+' '+chosen);
  }
  assert.ok(create(plan({slots:{color:'red',size:'M'}}),{question:'Do you have red M?',state:{accountId,conversationId}}));
  assert.ok(create(plan({slots:{color:'Light Blue'}}),{question:'Light Blue please',state:{accountId,conversationId}}));
  assert.equal(create(plan({slots:{color:'red'}}),{question:'Can I pay by credit?',state:{accountId,conversationId}}),null);
});

test('a hallucinated selection cannot borrow evidence from old buyer history, pending text, images or model IDs',()=>{
  const untrusted={...state,history:[{role:'buyer',text:'以前要米白色XXL'}],buyer:{statements:[{text:'米白色XXL'}]},pending:{question:'米白色XXL'}};
  assert.equal(create(plan({slots:{color:'米白'}}),{state:untrusted}),null);
  assert.equal(create(plan({slots:{size:'XXL'}}),{state:untrusted}),null);
  assert.equal(create(plan({slots:{size:'168'}}),{state:{accountId,conversationId,product:{confirmedSpecifications:{size:'168'}}}}),null);
  assert.equal(create(plan({slots:{color:'blue'}})),null);
  assert.equal(create(plan({slots:{color:'https://outside.invalid'}}),{question:'https://outside.invalid'}),null);
  assert.equal(create(plan({slots:{size:'123456789'}}),{question:'123456789码'}),null);
  const injected=create({...plan(),nativeProductId:'999',orderId:'374000000000000001',url:'https://outside.invalid',canonicalQuestion:'查999商品'});
  assert.equal(injected.nativeProductId,pid);assert.equal(Object.hasOwn(injected,'orderId'),false);assert.equal(Object.hasOwn(injected,'url'),false);assert.equal(Object.hasOwn(injected,'canonicalQuestion'),false);
});

test('numeric body measurements are never SKU sizes unless the raw turn explicitly names a size',()=>{
  const empty={accountId,conversationId,product:{nativeProductId:pid,confirmedSpecifications:{}}};
  for(const question of ['身高168cm体重100斤','我168厘米','体重100公斤','胸围100，腰围80','我今年168，体重一百','I am 168cm and 100kg',"I'm 168cm",'尺码是168cm','编号1168码','168/88A码']){
    const proposed=question.includes('100')?'100':'168';
    assert.equal(create(plan({slots:{size:proposed}}),{question,state:empty}),null,question);
  }
  for(const [question,chosen]of [['168码还有吗','168'],['尺码168还有吗','168'],['尺碼：168','168码'],['size 168 please','168'],['168/88A码','168/88A'],['尺码 168/88A','168/88a']]){
    assert.ok(create(plan({slots:{size:chosen}}),{question,state:empty}),question);
  }
  assert.ok(create(plan({slots:{size:'168'}}),{question:'再查一下',state:{...empty,product:{nativeProductId:pid,confirmedSpecifications:{size:'168'}}}}));
  assert.equal(create(plan({slots:{size:'M'}}),{question:"I'm 168cm",state:empty}),null);
});

test('scope mismatches, non-product slot use and malformed input fail closed',()=>{
  for(const patch of [{accountId:'foreign'},{conversationId:'another'},{state:{...state,accountId:'foreign'}},{state:{...state,conversationId:'another'}},{state:null},{question:''},{question:'x'.repeat(6001)},{question:'\ud800'}])assert.equal(create(plan(),patch),null);
  for(const product of [{...state.product,accountId:'foreign'},{...state.product,conversationId:'another'}])assert.equal(create(plan(),{state:{...state,product}}),null);
  for(const [task,action,meaning]of [['order-logistics','query_buyer_orders','check-order-logistics'],['recommendation','search_shop_products','find-products'],['conversation','answer_from_approved_information','ordinary-conversation']]){
    assert.equal(create(plan({task,action,meaning,slots:{color:'黑'}})),null);
  }
});
