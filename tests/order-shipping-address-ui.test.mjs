import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';
import {createOrderShippingAddressReader,shippingAddressError,shippingAddressResult,shippingAddressScope} from '../src/order-shipping-address-state.mjs';

const context=overrides=>({conversation:{id:'synthetic-cid-a',account_id:'synthetic-shop-a'},actor:{id:'synthetic-staff-a',role:'support'},orderId:'123456789012345678',checkedAt:'2026-12-03T10:00:00.000Z',...overrides});
const currentAddress=()=>({source:'wechat-sensitiveinfo-decode',recipientName:'合成收件人甲',province:'示例省',city:'示例市',district:'示例区',detail:'当前演示路88号',houseNumber:'演示一室',phone:'19900000000',phoneType:'platform-returned',masked:false,virtualPhone:null});
const response=(ctx=context())=>({accountId:ctx.conversation.account_id,orderId:ctx.orderId,checkedAt:'2026-12-03T10:01:00.000Z',source:'wechat-sensitiveinfo-decode',writeEnabled:false,current:currentAddress(),pending:null,warnings:[]});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('shipping details are fetched only by a manual read with only the selected order identifier',async()=>{
  const calls=[],states=[],ctx=context(),reader=createOrderShippingAddressReader({api:async(...args)=>{calls.push(args);return response(ctx);},onChange:value=>states.push(value)}),key=shippingAddressScope(ctx);
  reader.setScope(key);assert.equal(calls.length,0);assert.equal(reader.snapshot(key).result,null);
  await reader.read(ctx);
  assert.deepEqual(calls,[[`/conversations/${ctx.conversation.id}/shipping-address`,'POST',{orderId:ctx.orderId},{timeoutMs:30000}]]);
  assert.equal(reader.snapshot(key).status,'visible');assert.equal(reader.snapshot(key).result.current.recipientName,'合成收件人甲');
  assert.equal(states[1].status,'loading');assert.equal(states[1].result,null);
});

test('hide clears displayed details and reopening performs a fresh query',async()=>{
  let calls=0;const ctx=context(),key=shippingAddressScope(ctx),reader=createOrderShippingAddressReader({api:async()=>{calls++;return response(ctx);}});
  await reader.read(ctx);reader.clear();
  assert.deepEqual(reader.snapshot(key),{scope:key,status:'hidden',result:null,error:''});
  await reader.read(ctx);assert.equal(calls,2);assert.equal(reader.snapshot(key).status,'visible');
});

test('hiding a pending read rejects its late result and repeated clicks do not duplicate the request',async()=>{
  const request=deferred(),ctx=context(),key=shippingAddressScope(ctx);let calls=0;
  const reader=createOrderShippingAddressReader({api:()=>{calls++;return request.promise;}});
  const pending=reader.read(ctx);await reader.read(ctx);assert.equal(calls,1);
  reader.clear();request.resolve(response(ctx));await pending;
  assert.equal(reader.snapshot(key).status,'hidden');assert.equal(reader.snapshot(key).result,null);
});

test('conversation, account, actor, order and refresh changes immediately hide and invalidate old details',async()=>{
  for(const changed of [
    context({conversation:{id:'synthetic-cid-b',account_id:'synthetic-shop-a'}}),
    context({conversation:{id:'synthetic-cid-a',account_id:'synthetic-shop-b'}}),
    context({actor:{id:'synthetic-staff-b',role:'support'}}),
    context({actor:{id:'synthetic-staff-a',role:'owner'}}),
    context({orderId:'123456789012345679'}),
    context({checkedAt:'2026-12-03T10:00:01.000Z'}),
  ]){
    const request=deferred(),ctx=context(),reader=createOrderShippingAddressReader({api:()=>request.promise}),pending=reader.read(ctx),next=shippingAddressScope(changed);
    assert.equal(reader.snapshot(next).result,null);assert.equal(reader.snapshot(next).status,'hidden');
    reader.setScope(next);request.resolve(response(ctx));await pending;
    assert.equal(reader.snapshot(next).result,null);assert.equal(reader.snapshot(next).status,'hidden');
  }
});

test('returning to an earlier order cannot revive its old request after a newer response',async()=>{
  const first=deferred(),second=deferred(),ctx=context(),key=shippingAddressScope(ctx);let calls=0;
  const reader=createOrderShippingAddressReader({api:()=>++calls===1?first.promise:second.promise});
  const stale=reader.read(ctx);reader.setScope(shippingAddressScope(context({orderId:'99'})));reader.setScope(key);
  const fresh=reader.read(ctx),newResult=response(ctx);newResult.current.recipientName='合成收件人乙';second.resolve(newResult);await fresh;
  first.resolve(response(ctx));await stale;assert.equal(reader.snapshot(key).result.current.recipientName,'合成收件人乙');
});

test('wrong-account results and unverified result types are not displayed',async()=>{
  const ctx=context(),key=shippingAddressScope(ctx);
  for(const delta of [{accountId:'synthetic-other-shop'},{orderId:'99'},{writeEnabled:true},{source:'unexpected'},{pending:{status:'approved',effective:true,address:currentAddress()}}]){
    const reader=createOrderShippingAddressReader({api:async()=>({...response(ctx),...delta})});await reader.read(ctx);
    assert.equal(reader.snapshot(key).status,'error');assert.equal(reader.snapshot(key).result,null);assert.doesNotMatch(reader.snapshot(key).error,/合成收件人|19900000000|INVALID/);
  }
});

test('server and platform error contents never appear in friendly error messages',async()=>{
  const secretText='synthetic-private-upstream-payload';
  for(const [error,expected] of [
    [{code:'SHIPPING_ADDRESS_LIMIT',message:secretText},/额度/],
    [{code:'SHIPPING_ADDRESS_PERMISSION',message:secretText},/权限/],
    [{status:409,message:secretText},/刷新订单/],
    [{code:'SHIPPING_ADDRESS_UNAVAILABLE',message:secretText},/暂时无法读取/],
    [{status:500,message:secretText},/暂时无法读取/],
  ]){
    assert.match(shippingAddressError(error),expected);assert.doesNotMatch(shippingAddressError(error),/synthetic-private/);
    const ctx=context(),reader=createOrderShippingAddressReader({api:async()=>{throw error;}});await reader.read(ctx);assert.doesNotMatch(reader.snapshot(shippingAddressScope(ctx)).error,/synthetic-private/);
  }
});

const source=await readFile(new URL('../src/OrderShippingAddress.jsx',import.meta.url),'utf8');
const transformed=await transformWithOxc(source,'OrderShippingAddress.jsx',{jsx:{runtime:'classic'}});
const code=transformed.code.replace(/(['"])react\1/g,JSON.stringify(import.meta.resolve('react')))
  .replace(/(['"])\.\/order-shipping-address-state\.mjs\1/g,JSON.stringify(new URL('../src/order-shipping-address-state.mjs',import.meta.url).href))
  .replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
const {default:OrderShippingAddress,ShippingAddressDetails}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));

test('initial UI offers a working manual query without fetching, displaying or copying contact details',()=>{
  let calls=0;const html=renderToStaticMarkup(React.createElement(OrderShippingAddress,{...context(),api:()=>{calls++;}}));
  assert.match(html,/查看收货信息/);assert.match(html,/aria-expanded="false"/);assert.equal(calls,0);
  assert.doesNotMatch(html,/合成收件人|19900000000|复制|发送|<input|<textarea|<a\b/);
});

test('current and pending addresses remain separate and pending information is explicitly not effective',()=>{
  const ctx=context(),raw=response(ctx);raw.pending={source:'wechat-order-get',status:'pending-review',effective:false,appliedAt:'2026-12-03T10:00:00Z',address:{...currentAddress(),recipientName:'合成收件人乙',detail:'待审批演示路99号'}};
  const result=shippingAddressResult(raw,ctx),html=renderToStaticMarkup(React.createElement(ShippingAddressDetails,{result}));
  assert.match(html,/当前订单收货信息/);assert.match(html,/待审批的新收货信息（尚未生效）/);assert.match(html,/尚未替换当前订单地址/);
  assert.ok(html.indexOf('当前演示路88号')<html.indexOf('待审批的新收货信息'));assert.ok(html.indexOf('待审批演示路99号')>html.indexOf('待审批的新收货信息'));
  assert.doesNotMatch(html,/复制|发送|<button|<a\b|<input|<textarea/);
});

test('masked and virtual phone information is labelled accurately and cannot be mistaken for a real phone number',()=>{
  const raw=response();raw.current={...currentAddress(),phone:'199****0000',phoneType:'masked',masked:true,virtualPhone:{number:'17000000000',extension:'1234',expiresAt:'2026-12-04T10:00:00Z',expired:true}};
  const html=renderToStaticMarkup(React.createElement(ShippingAddressDetails,{result:shippingAddressResult(raw,context())}));
  assert.match(html,/号码仍有隐藏部分/);assert.match(html,/不能据此补齐或修改地址/);assert.match(html,/平台隐私号码（已过期）/);assert.match(html,/该隐私号码已过期，请重新查询/);
  assert.doesNotMatch(html,/真实手机号：|完整手机号/);
});

test('address-looking markup remains escaped text in actual shipping details UI',()=>{
  const raw=response();raw.current.detail='<img src=x onerror=synthetic()>';
  const html=renderToStaticMarkup(React.createElement(ShippingAddressDetails,{result:shippingAddressResult(raw,context())}));
  assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img\b/);
});
