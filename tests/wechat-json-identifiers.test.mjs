import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWeChatJson} from '../server/wechat/protocol.mjs';

test('buyer order-list numeric ID arrays preserve uint64 precision before lookup',()=>{
  const value=parseWeChatJson('{"order_id_list":[3740138196513776800,3740138196513776801,"00000123456789012345",10001],"has_more":false,"next_key":""}');
  assert.deepEqual(value.order_id_list,['3740138196513776800','3740138196513776801','00000123456789012345',10001]);
  assert.notEqual(value.order_id_list[0],value.order_id_list[1]);
});

test('return address identifiers preserve exact uint64 digits before a return is prepared',()=>{
  const value=parseWeChatJson('{"address_id_list":[18446744073709551615],"address_detail":{"address_id":18446744073709551615,"recv_addr":1,"default_recv":0}}');
  assert.equal(value.address_id_list[0],'18446744073709551615');assert.equal(value.address_detail.address_id,value.address_id_list[0]);assert.equal(value.address_detail.recv_addr,1);
});

test('official order and waybill uint64 tokens keep their exact digits',()=>{
  const value=parseWeChatJson('{"order":{"order_id":3740138196513776800,"status":30,"order_detail":{"product_infos":[{"product_id":9007199254740993,"sku_id":9007199254740995}]},"amount":18990},"ewaybill_order_id":18446744073709551615,"ec_order_id":3740138196513776800}');
  assert.equal(value.order.order_id,'3740138196513776800');
  assert.equal(value.ewaybill_order_id,'18446744073709551615');
  assert.equal(value.ec_order_id,'3740138196513776800');
  assert.equal(value.order.order_detail.product_infos[0].product_id,'9007199254740993');
  assert.equal(value.order.order_detail.product_infos[0].sku_id,'9007199254740995');
  assert.equal(value.order.status,30);assert.equal(value.order.amount,18990);
});

test('safe IDs, strings, descriptions and ordinary numeric values are not rewritten',()=>{
  const value=parseWeChatJson('{"order_id":10001,"text":"order_id:3740138196513776800","waybill_id":"0000012345","status":0,"amount":1.25,"update_time":1795680000,"nested":{"order_id":"00000123456789012345"}}');
  assert.deepEqual(value,{order_id:10001,text:'order_id:3740138196513776800',waybill_id:'0000012345',status:0,amount:1.25,update_time:1795680000,nested:{order_id:'00000123456789012345'}});
});

test('nonliteral integer ID formats remain unsafe for the order verifier to reject',()=>{
  const value=parseWeChatJson('{"order_id":3.7401381965137768e18,"ewaybill_order_id":-9007199254740994}');
  assert.equal(typeof value.order_id,'number');assert.equal(Number.isSafeInteger(value.order_id),false);
  assert.equal(typeof value.ewaybill_order_id,'number');
  assert.throws(()=>parseWeChatJson('{"order_id":3740138196513776800,}'),SyntaxError);
});
