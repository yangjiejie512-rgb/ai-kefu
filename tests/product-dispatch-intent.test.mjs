import test from 'node:test';
import assert from 'node:assert/strict';
import {isProductDispatchQuestion} from '../shared/product-stock-context.mjs';

test('prospective dispatch questions require timing and distinguish a carrier from shipping speed',()=>{
  for(const question of ['我今天下单什么时候发货呢','现在拍下多久能发货','明天能发吗','这款发货快吗','我想买的这款现在下单什么时候发货','我准备买的这件最快什么时候发货'])assert.equal(isProductDispatchQuestion(question),true,question);
  for(const question of ['发货用哪家快递','你们发什么快递','发貨用哪家快遞','我已经下单了，什么时候发货','我买的这件什么时候发货','我想买的这款已经下单了，什么时候发货','我的订单怎么还没发货','帮我开发票'])assert.equal(isProductDispatchQuestion(question),false,question);
});
