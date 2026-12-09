import test from 'node:test';
import assert from 'node:assert/strict';
import {formatOfficialProductEvidence}from'../server/wechat/product-evidence.mjs';
import {officialProductStockReply,productStockQuestion}from'../server/product-stock.mjs';
import {isStockOptionsQuestion,stockFollowupContext}from'../shared/product-stock-context.mjs';

const pid='12345',at='2026-11-29T07:00:00.000Z';
function fixture({stockResponse=true}={}){
  const product={product_id:pid,title:'合成长裙',status:5,spu_deliver_info:{is_spu_range:0},skus:[
    {sku_id:'10',status:5,stock_num:999,sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'M(90-110斤)'}],sku_deliver_info:{stock_type:0}},
    {sku_id:'11',status:5,stock_num:999,sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'L(110-130斤)'}],sku_deliver_info:{stock_type:1}},
  ]};
  const evidence=formatOfficialProductEvidence({product,accountId:'shop-a',verifiedAccountId:'shop-a',nativeProductId:pid,fetchedAt:at,...(stockResponse?{stockResponse:{errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:[{sku_id:'10',normal_stock_num:3},{sku_id:'11',normal_stock_num:0}]}]}}}:{})});
  const args={question:'绿色M码有现货吗',accountId:'shop-a',officialProduct:{accountId:'shop-a',nativeProductId:pid,status:5},officialProductEvidence:[evidence],clock:()=>Date.parse(at)};
  return {args,evidence};
}

test('exact current SKU availability uses ordinary stock and exposes both quantity/configuration paths',()=>{
  const {args}=fixture(),result=officialProductStockReply(args);
  assert.equal(result.action,'answer');assert.match(result.reply,/绿色.*M.*现货.*可售库存/);
  assert.ok(result.sources[0].sourcePaths.some(path=>path.includes('normal_stock_num')));
  assert.ok(result.sources[0].sourcePaths.some(path=>path.includes('sku_deliver_info')));
});
test('unsupported sizes and colors cannot inherit available variants',()=>{
  const {args}=fixture();
  for(const question of ['紫色XL有现货吗','绿色XL有现货吗','紫色M码有货吗','M码和L码都有货吗']){
    const result=officialProductStockReply({...args,question});
    assert.equal(result.action,'clarify',question);assert.doesNotMatch(result.reply,/标为现货|有可售库存/);
  }
});
test('a latest explicit size replaces an earlier size instead of combining their quantities',()=>{
  const {args}=fixture();
  const result=officialProductStockReply({...args,question:'M码有现货吗',history:[{role:'buyer',body:'我想要L码'}]});
  assert.equal(result.action,'answer');assert.match(result.reply,/M.*现货/);assert.doesNotMatch(result.reply,/为0|预售/);
});
test('stale, cross-shop, mismatched native IDs and ambiguous product context cannot answer stock',()=>{
  const {args,evidence}=fixture();
  for(const change of [{accountId:'shop-b'},{officialProduct:{...args.officialProduct,nativeProductId:'54321'}},{clock:()=>Date.parse(at)+300001},{productMatch:{status:'ambiguous'}},{officialProductEvidence:[{...evidence,dataType:2}]}])assert.equal(officialProductStockReply({...args,...change}),null);
});
test('ordinary product snapshot quantities are not called a current dedicated inventory check',()=>{
  const {args}=fixture({stockResponse:false}),result=officialProductStockReply(args);
  assert.equal(result.action,'clarify');assert.doesNotMatch(result.reply,/标为现货|有可售库存/);
});
test('stock lookup never substitutes for an explicit material or measurement question',()=>{
  for(const question of ['有现货吗，衣长多少','你说有货，那面料是什么','现货的尺码表给我看'])assert.equal(productStockQuestion(question),false);
});
test('quantity answers use the requested current SKU rather than product snapshot or other sizes',()=>{
  const {args}=fixture(),result=officialProductStockReply({...args,question:'绿色M码库存有多少'});
  assert.equal(result.action,'answer');assert.match(result.reply,/线上(?:通用)?可售库存为3件/);assert.doesNotMatch(result.reply,/999/);
});

test('unfamiliar explicit colors and numeric sizes never inherit a green M result',()=>{
  const {args}=fixture();
  for(const question of ['杏色有现货吗','藏青色M码有现货吗','42码有现货吗','卡其有货吗','藏青有货吗',
    '深绿色M码有货吗','颜色：砂岩有现货吗','尺码42有现货吗','湖蓝有货吗','豆沙粉有货吗']){
    const result=officialProductStockReply({...args,question});
    assert.equal(result.action,'clarify',question);assert.doesNotMatch(result.reply,/标为现货|有(?:线上通用)?可售库存|库存为\s*0/);
  }
});
test('published arbitrary color labels match dynamically with and without the 色 suffix',()=>{
  for(const [published,questions] of [['藏青',['藏青M码有现货吗','藏青色M码有现货吗']],
    ['卡其',['卡其M码有现货吗','卡其色M码有现货吗']],
    ['砂岩色',['这款的砂岩色M码有货吗','颜色：砂岩，M码有货吗']],
    ['湖蓝',['湖蓝M码有货吗']],['豆沙粉',['豆沙粉M码有货吗']]]){
    const {args,evidence}=fixture();for(const sku of evidence.inventory.skus)sku.attrs[0].value=published;
    for(const question of questions){const result=officialProductStockReply({...args,question});assert.equal(result.action,'answer',question);assert.match(result.reply,/M.*标为现货/);}
  }
});
test('known numeric clothing sizes select only the matching current SKU',()=>{
  const {args,evidence}=fixture();evidence.inventory.skus[0].attrs[1].value='42(90-110斤)';evidence.inventory.skus[1].attrs[1].value='44(110-130斤)';
  for(const question of ['绿色42码有货吗','尺码42有现货吗']){
    const result=officialProductStockReply({...args,question});assert.equal(result.action,'answer',question);assert.match(result.reply,/42.*标为现货/);assert.doesNotMatch(result.reply,/为0|44/);
  }
});
test('2XL and 3XL aliases select their published XXL and XXXL options',()=>{
  for(const [published,asked]of [['XXL','2XL'],['2XL','XXL'],['XXXL','3XL'],['3XL','XXXL']]){
    const {args,evidence}=fixture();evidence.inventory.skus[0].attrs[1].value=published+'(130-150斤)';
    const result=officialProductStockReply({...args,question:'绿色'+asked+'码有货吗'});assert.equal(result.action,'answer',asked);assert.match(result.reply,/标为现货/);
  }
});
test('the newest color replaces an earlier unsupported color while other dimensions persist',()=>{
  const {args}=fixture(),result=officialProductStockReply({...args,question:'绿色M码有货吗',history:[{role:'buyer',body:'藏青色有货吗'}]});
  assert.equal(result.action,'answer');assert.match(result.reply,/绿色.*M.*现货/);
});
test('a product-card boundary clears old unsupported colors and sizes',()=>{
  const {args}=fixture(),result=officialProductStockReply({...args,question:'绿色M码有货吗',history:[
    {role:'buyer',body:'藏青42码有没有'},{role:'assistant',body:'',meta:{productCard:{id:pid}}},
  ]});
  assert.equal(result.action,'answer');assert.match(result.reply,/绿色.*M.*现货/);
});

test('legacy accumulated color clarifications select the newest exact color and keep only the original inquiry',()=>{
  const {args,evidence}=fixture();for(const sku of evidence.inventory.skus)sku.attrs[0].value='米白色';
  const initial='我想要这款，下单后什么时候能发货',legacy=initial+'\n白色，L码\n米白色';
  const history=[{role:'assistant',body:'您想要哪个颜色呢？',meta:{mode:'product-stock',action:'clarify',
    clarification:{kind:'product-stock',accountId:'shop-a',nativeProductId:pid,question:legacy,inquiry:'dispatch'},
    productStock:{inquiry:'dispatch',selectionContext:{accountId:'shop-a',nativeProductId:pid,confirmedSpecifications:{size:'L'}}}}}];
  const reply=officialProductStockReply({...args,history,question:legacy+'\n米白色'});
  assert.equal(reply.action,'answer');assert.deepEqual(reply.productStock.matchingSkuIds,['11']);assert.equal(reply.clarification.question,initial);
  assert.deepEqual(reply.productStock.selectionContext.confirmedSpecifications,{color:'米白',size:'L'});
});

test('a colors question with an explicit size field lists only published color labels and retains the buyer size',()=>{
  const {args,evidence}=fixture();for(const sku of evidence.inventory.skus)sku.attrs[0].value='米白色';
  const reply=officialProductStockReply({...args,question:'尺码L，有什么颜色？'});
  assert.equal(reply.productStock.inquiry,'options');assert.match(reply.reply,/米白色/);assert.match(reply.reply,/L码/);
  assert.deepEqual(reply.productStock.selectionContext.confirmedSpecifications,{size:'L'});assert.deepEqual(reply.productStock.missingDimensions,['color']);
  assert.doesNotMatch(reply.reply,/现货|库存|预售/);assert.equal(reply.sources[0].source,'wechat-product-options');
});

test('short restock timing needs a current stock reply and respects human, media, product and operation boundaries',()=>{
  const stock={role:'assistant',body:'鸢尾紫色L目前暂无现货。',meta:{mode:'product-stock',action:'answer',clarification:{kind:'product-stock',nativeProductId:pid,question:'L有现货吗',inquiry:'stock'}}};
  assert.equal(productStockQuestion('撒时候有？',[]),false);assert.equal(stockFollowupContext('撒时候有？',[]),null);
  assert.equal(stockFollowupContext('撒时候有？',[stock]).inquiry,'dispatch');
  const scoped={...stock,meta:{...stock.meta,clarification:{...stock.meta.clarification,accountId:'shop-a'}}};
  assert.ok(stockFollowupContext('撒时候有？',[scoped],{accountId:'shop-a',nativeProductId:pid}));
  assert.equal(stockFollowupContext('撒时候有？',[scoped],{accountId:'other-shop'}),null);
  assert.equal(stockFollowupContext('撒时候有？',[scoped],{nativeProductId:'other-product'}),null);
  assert.equal(stockFollowupContext('有什么颜色？',[scoped],{accountId:'shop-a',currentMessages:[{role:'buyer',meta:{msgType:'product_share',productCard:{id:'other'}}}]}),null);
  for(const boundary of [{role:'human',body:'人工处理完成。'},{role:'system',body:'新主题'},
    {role:'assistant',body:'已经开始另一个话题。',meta:{mode:'fixed',action:'answer'}},
    {role:'buyer',body:'新商品',meta:{msgType:'product_share',productCard:{id:'other'}}},
    {role:'buyer',body:'订单号123456789012，我已经下单了'},
    {role:'buyer',body:'帮我退款'}])assert.equal(stockFollowupContext('撒时候有？',[stock,boundary]),null);
});

test('published options stay separate from size advice, new shopping, styling, pricing, material and refund tasks',()=>{
  const stock={role:'assistant',body:'您想要哪个颜色呢？',meta:{mode:'product-stock',action:'clarify',clarification:{kind:'product-stock',accountId:'shop-a',nativeProductId:pid,question:'有现货吗？',inquiry:'stock'}}};
  for(const question of ['这款L码有什么颜色','有啥颜色','这款有什么尺码','L码颜色有哪些呢']){
    assert.equal(isStockOptionsQuestion(question),true,question);assert.ok(stockFollowupContext(question,[stock],{accountId:'shop-a'}),question);
  }
  for(const question of ['有什么颜色的棉服推荐','有什么颜色的棉服','这款有什么颜色好搭配','有什么颜色，能便宜点吗','有什么颜色，面料是什么',
    '我100斤穿什么尺码','身高165穿什么尺码','有什么尺码适合我','有什么颜色，帮我退款']){
    assert.equal(isStockOptionsQuestion(question),false,question);assert.equal(stockFollowupContext(question,[stock],{accountId:'shop-a'}),null,question);
  }
});
