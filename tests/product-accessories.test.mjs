import test from'node:test';
import assert from'node:assert/strict';
import {productAccessoryQuestion,accessoryClaimFromQuote,officialProductAccessoryReply}from'../server/product-accessories.mjs';

const at='2026-11-29T10:00:00.000Z',pid='10001673307382';
const official=(extra={})=>({id:'official:a:'+pid,source:'wechat-official-online-product',accountId:'a',nativeProductId:pid,status:5,dataType:1,fetchedAt:at,attrs:[],description:'',...extra});
const args=(evidence=official(),extra={})=>({question:'您好:请问衣服发货时直接带围巾不',accountId:'a',officialProduct:{accountId:'a',nativeProductId:pid,status:5},officialProductEvidence:Array.isArray(evidence)?evidence:[evidence],clock:()=>Date.parse(at),...extra});

test('the exact scarf shipment question is a product accessory inquiry',()=>{
  const inquiry=productAccessoryQuestion('您好:请问衣服发货时直接带围巾不');
  assert.equal(inquiry.item,'围巾');assert.deepEqual(inquiry.items,['围巾']);assert.equal(inquiry.general,false);
});
test('common accessories, aliases and package questions do not require a scarf-only keyword',()=>{
  for(const [question,item]of [['这款有配套腰带吗','腰带'],['买衣服会送围脖吗','围巾'],['发货会附备用纽扣吗','备用扣'],['外套和胸针一起发吗','胸针'],['Does this coat come with a scarf?','围巾']])assert.equal(productAccessoryQuestion(question)?.item,item,question);
  assert.equal(productAccessoryQuestion('请问包装清单包含哪些配件')?.general,true);
});
test('actual missing or damaged order accessories remain outside the informational lookup',()=>{
  for(const question of ['我收到衣服没有围巾，给我补发','围巾没收到怎么办','腰带坏了帮我换货','包裹里少发了围巾','我要人工查这件是否含围巾','帮我开发票，另外有围巾吗'])assert.equal(productAccessoryQuestion(question),null,question);
});
test('design, styling, price and fabric questions are not replaced by inclusion answers',()=>{
  for(const question of ['围巾什么颜色','腰带能拆卸吗','这围巾搭配什么好看','围巾多少钱','衣服的围巾面料是什么'])assert.equal(productAccessoryQuestion(question),null,question);
});
for(const quote of ['含围巾','包装清单：外套1件、围巾1条','配件：围巾、腰带','随衣附赠一条围脖','本款赠送围巾','围巾随衣服一起发货','是否包含围巾：是','是否含围巾：是','是否送围巾：有','衣服带围巾一起发货','本款发货时带围巾','Includes a scarf'])test('explicit positive package text proves inclusion: '+quote,()=>assert.equal(accessoryClaimFromQuote('围巾',quote),true));
for(const quote of ['不含围巾，需单独购买','围巾需另购','模特展示的围巾不随衣服发货','围巾不赠送','本款没有附带围巾','不额外赠送围巾','这款不会带围巾一起发货','是否包含围巾：否','Scarf is not included'])test('explicit negative package text proves exclusion: '+quote,()=>assert.equal(accessoryClaimFromQuote('围巾',quote),false));
test('absence, visual styling, conditional gifts, questions and contradictory statements never become an inclusion promise',()=>{
  for(const quote of ['领型：围巾领','含围巾领设计','配件：围巾领','配饰：围巾','配件：模特佩戴围巾','紫色短外套配围巾','图片上有围巾','模特戴着围巾','附带围巾吗？','买两件送围巾','围巾随机赠送','赠完即止，附赠围巾','不是不送围巾','不是赠送围巾，是搭配展示','不含围巾以外的配件','这款含围巾。这款不含围巾','围巾可能随衣附送'])assert.equal(accessoryClaimFromQuote('围巾',quote),null,quote);
  for(const quote of ['不能确认是否含围巾','尚不确定赠送围巾','详情没有标注包含围巾','并没有说不送围巾','请勿擅自承诺含围巾','赠送围巾仅限赠品款','非赠品围巾','赠送围巾款'])assert.equal(accessoryClaimFromQuote('围巾',quote),null,quote);
});
test('clear attribute declarations return a source-bound answer without a model',()=>{
  const source=official({attrs:[{name:'配件',value:'含围巾',sourcePath:'product.attrs[0]'}]}),r=officialProductAccessoryReply(args(source));
  assert.equal(r.action,'answer');assert.equal(r.mode,'official-product-accessory');assert.match(r.reply,/明确标注随货包含围巾/);assert.equal(r.model,null);assert.deepEqual(r.accessoryReference.items,[{item:'围巾',included:true}]);assert.deepEqual(r.sources,[source]);
});
test('a description explicitly requiring separate purchase answers no rather than handing off',()=>{
  const r=officialProductAccessoryReply(args(official({description:'本款不含围巾，需单独购买。'})));
  assert.equal(r.action,'answer');assert.match(r.reply,/不含围巾/);assert.deepEqual(r.accessoryReference.items,[{item:'围巾',included:false}]);
});
test('the title, ordinary collar field, SKU labels and absent fields cannot prove an included gift',()=>{
  for(const source of [official({title:'围巾领外套',attrs:[{name:'领型',value:'围巾领'}]}),official({attrs:[],description:''}),official({skuAttributes:[{name:'款式',value:'围巾款'}]})])assert.equal(officialProductAccessoryReply(args(source)),null);
});
test('every named item must be proven and contradictory current sources block an answer',()=>{
  const yes=official({attrs:[{name:'配件',value:'围巾'}]}),no=official({id:'negative',description:'不含围巾。'});
  assert.equal(officialProductAccessoryReply(args([yes,no])),null);
  assert.equal(officialProductAccessoryReply(args(yes,{question:'这款发货包含围巾和腰带吗'})),null);
  const both=officialProductAccessoryReply(args(official({attrs:[{name:'配件',value:'围巾、腰带'}]}),{question:'这款发货包含围巾和腰带吗'}));
  assert.equal(both.action,'answer');assert.deepEqual(both.accessoryReference.items.map(x=>x.item),['围巾','腰带']);
});
test('general packing questions report only accessories explicitly listed',()=>{
  const r=officialProductAccessoryReply(args(official({attrs:[{name:'包装清单',value:'外套1件、围巾1条、腰带1根'}]}),{question:'包装清单里面都包含什么配件'}));
  assert.equal(r.action,'answer');assert.match(r.reply,/围巾、腰带/);assert.match(r.reply,/明确写明/);
});
test('a clear universal no-accessory statement can answer general package queries',()=>{
  const r=officialProductAccessoryReply(args(official({description:'本商品不含任何配件。'}),{question:'这款有随货配件吗'}));
  assert.equal(r.action,'answer');assert.match(r.reply,/不含配件/);
});
test('OCR claims must agree with an explicit quote, not just a model boolean',()=>{
  const source=official({id:'scan',source:'official-product-accessory-image',claims:[{item:'围巾',included:true,quote:'发货清单：围巾1条',imageIndex:1}]}),r=officialProductAccessoryReply(args(source));
  assert.equal(r.action,'answer');assert.deepEqual(r.sources,[source]);
  for(const claim of [{item:'围巾',included:true,quote:'图片中有围巾',imageIndex:1},{item:'围巾',included:true,quote:'不含围巾',imageIndex:1},{item:'围巾',included:false,quote:'包含围巾',imageIndex:1},{item:'围巾',included:true,quote:'含围巾',imageIndex:0}])assert.equal(officialProductAccessoryReply(args({...source,claims:[claim]})),null);
});
test('foreign, stale, draft, malformed and off-sale data do not become current inclusion facts',()=>{
  const source=official({attrs:[{name:'配件',value:'含围巾'}]});
  for(const change of [{accountId:'b'},{nativeProductId:'9999'},{status:11},{dataType:2},{fetchedAt:'invalid'},{fetchedAt:'2026-11-29T09:54:59.000Z'},{source:'buyer-image'}])assert.equal(officialProductAccessoryReply(args({...source,...change})),null);
  for(const change of [{accountId:'b'},{nativeProductId:'9999'},{status:11}])assert.equal(officialProductAccessoryReply(args(source,{officialProduct:{accountId:'a',nativeProductId:pid,status:5,...change}})),null);
});
