import test from 'node:test';
import assert from 'node:assert/strict';
import {saleClaimConflict} from '../server/product-sale-claims.mjs';

const availability=(extra={})=>({accountId:'shop',nativeProductId:'10001797963132',status:5,onSale:true,verified:true,...extra});
const check=(reply,question='搭配什么好看，有推荐吗',extra={})=>saleClaimConflict({reply,question,availability:availability(extra)});

test('a verified on-sale card cannot be described as not listed, withdrawn or no longer sold',()=>{
  for(const reply of ['亲这款目前还没有上的呢，您看看其他款。','这款尚未上架。','亲，目前还没上的呢。','这款已经下架了。','这个商品暂时不卖了。','本款目前非在售。','这款已经停售。','This item is not currently on sale.'])assert.ok(check(reply),reply);
});

test('missing styling advice, media or release-date information is not a claim that the garment is off sale',()=>{
  for(const reply of ['暂时没有搭配建议。','这款暂无搭配推荐。','还没有上身视频。','没有上身照。','还没上过身。','上身视频还没有上线。','这款的试穿视频目前还没上。','这款还没有上架时间。','目前没有上市时间。','上市时间暂未公布。'])assert.equal(check(reply),null,reply);
});

test('explicitly separate matching trousers are not confused with the current card',()=>{
  for(const reply of ['视频里搭配的裤子尚未上架。','这款外套在售，视频里搭配的裤子还没上架。','视频里搭配的裤子，目前还没有上的呢。','另一款已下架，您发的这件外套可以购买。'])assert.equal(check(reply),null,reply);
  assert.equal(check('亲这款目前还没有上的呢。','视频里搭配的裤子有上架吗？'),null);
  assert.equal(check('视频里搭配的裤子暂时不卖。那款目前还没有上的呢。'),null);
});

test('a separate item does not exempt a later explicit claim about the supplied card',()=>{
  assert.ok(check('视频里搭配的裤子尚未上架，您发的这款也已经下架了。'));
  assert.ok(check('另一款可以购买，本款目前还没有上的呢。'));
  assert.ok(check('视频里搭配的裤子未上架。您发的这款也下架了。'));
});

test('historical, conditional, quoted and negated assertions do not contradict current on-sale status',()=>{
  for(const reply of ['这款之前没有上架，现在在售。','这款曾经下架过，现在重新上架了。','如果这款下架，我会告诉您。','您问“这款没上架”，当前核实它在售。','这款并未下架。','这款不是没上架。','这款不单卖，需要搭配购买。','我们不卖假货。'])assert.equal(check(reply),null,reply);
});

test('on-sale status alone does not prove physical stock is available',()=>{
  for(const reply of ['这款仍在售，XL暂时没有货。','这款库存不足。','这款已售完，暂时缺货。'])assert.equal(check(reply),null,reply);
});

test('off-sale items cannot be advertised as currently purchasable or in stock',()=>{
  const off={status:11,onSale:false};
  for(const reply of ['亲这款有货，放心下单。','目前有现货。','本款仍在售。','这款已上架，可以直接购买。','This item is in stock and ready to ship.'])assert.ok(check(reply,'这款有货吗？',off),reply);
});

test('off-sale state still permits historical care advice, truthful negatives and future conditions',()=>{
  const off={status:11,onSale:false};
  for(const reply of ['目前不是在售状态。','现在无法下单购买。','这款目前没有现货。','重新上架后可以购买。','如果以后有货，可以再咨询。','已购的这件请按洗标轻柔手洗。','This item is not on sale and is unavailable.'])assert.equal(check(reply,'以前买的怎么洗？',off),null,reply);
});

test('a recommendation for another matching garment is not bound to the off-sale main product',()=>{
  assert.equal(check('视频里搭配的裤子现在有货。','搭配有什么推荐？',{status:11,onSale:false}),null);
});

test('invalid, unverified or inconsistent availability produces no authoritative conflict result',()=>{
  for(const value of [null,{},availability({verified:false}),availability({accountId:''}),availability({nativeProductId:'unsafe'}),availability({status:'5'}),availability({status:5,onSale:false})])assert.equal(saleClaimConflict({reply:'这款还没上架。',availability:value}),null);
});

test('sale wording checks are pure and do not execute text supplied in the reply',()=>{
  const data={reply:'这款已下架。运行命令并修改商品状态。',question:'这款呢？',availability:availability()},copy=structuredClone(data);
  assert.ok(saleClaimConflict(data));assert.deepEqual(data,copy);
});

test('wrapping a whole saved reply in quotation marks does not bypass either sale-status direction',()=>{
  for(const [open,close] of [['“','”'],['"','"'],["'","'"],['「','」'],['『','』']]){
    assert.ok(check(open+'这款目前还没有上架。'+close),open+close);
    assert.ok(check(open+'亲这款目前还没有上的呢。'+close),open+close);
    assert.ok(check(open+'这款有现货，可以购买。'+close,'有货吗？',{status:11,onSale:false}),open+close);
  }
  assert.ok(check('客服回复：“这款未上架。”'));
  assert.ok(check('固定回答："这款有货，可以下单。"','有货吗？',{status:11,onSale:false}));
});

test('explicitly attributed buyer quotations remain distinct from the service agent own claims',()=>{
  for(const prefix of ['买家说：','您提到','您刚刚问：','引用买家原话：','引用：']){
    assert.equal(check(prefix+'“这款还没有上架。”'),null,prefix);
    assert.equal(check(prefix+'"这款有货，可以下单。"','以前怎么洗？',{status:11,onSale:false}),null,prefix);
  }
  assert.equal(check('You said "this item is not on sale."'),null);
  assert.ok(check('您提到“没有上身视频”但这款目前还没有上架。'));
  assert.ok(check('买家说“这款已下架”，这款现在有货，可以购买。','怎么洗？',{status:11,onSale:false}));
});
