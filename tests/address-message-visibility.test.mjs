import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';
import {hasHiddenAddressOrPhone,shouldShowAddressVisibilityNotice} from '../shared/address-message-visibility.mjs';
import {chatTextParts} from '../src/chat-links.mjs';
import {splitWechatEmojis} from '../src/wechat-emojis.mjs';

const buyer=(body,meta={})=>({role:'buyer',body,meta});

test('obviously masked recipient text is identified without extracting personal details',()=>{
  for(const source of [
    '改成示例省********演示门店旁，199******00测试甲收',
    '手机号：199****0000',
    '联系电话：＊＊＊＊＊＊',
    '地址：********',
    '详细地址：●●●●●●',
    '示例市示例区*****演示路',
    '电话：１９９＊＊＊＊００００',
    '199xxxx0000',
  ])assert.equal(hasHiddenAddressOrPhone(source),true);
});

test('complete contacts, nicknames, product references, links and ordinary emphasis do not trigger',()=>{
  for(const source of [
    '请改成示例省示例市示例区演示路88号，测试甲收，电话19900000000',
    '*请尽快发货*',
    '**地址是示例市演示路**',
    '地址：**示例市演示路88号**',
    '***示例市演示路***',
    '昵称：小星***',
    '这个款号是04325***吗',
    '款号：199****0000',
    '订单号199****0000',
    '价格是199**元吗',
    '商品：https://example.com/199****0000',
    '***谢谢***',
    '',null,undefined,123,{},[],
  ])assert.equal(hasHiddenAddressOrPhone(source),false);
});

test('the warning is limited to buyer text rather than staff replies, cards, media or OCR',()=>{
  const body='联系电话：199****0000';
  for(const meta of [{},{msgType:'text'},{msgType:'reference'}])assert.equal(shouldShowAddressVisibilityNotice(buyer(body,meta)),true);
  for(const role of ['assistant','human','system'])assert.equal(shouldShowAddressVisibilityNotice({...buyer(body),role}),false);
  for(const msgType of ['image','video','file','voice','product_share','order_share','unknown'])assert.equal(shouldShowAddressVisibilityNotice(buyer(body,{msgType})),false);
  for(const meta of [{voice:{transcribed:true}},{images:[{id:'synthetic-image'}]},{attachments:[{id:'synthetic-attachment'}]}])assert.equal(shouldShowAddressVisibilityNotice(buyer(body,meta)),false);
});

test('inspection never changes the message or the text rendered for staff',()=>{
  for(const body of ['示例省******演示路，199******00测试甲收','示例省演示市演示路88号，19900000000测试甲收']){
    const source=Object.freeze({...buyer(body,Object.freeze({msgType:'text'}))});
    const before=JSON.stringify(source);
    shouldShowAddressVisibilityNotice(source);
    assert.equal(JSON.stringify(source),before);
    const rendered=chatTextParts(source.body).flatMap(part=>part.href?[part]:splitWechatEmojis(part.text)).map(part=>part.text).join('');
    assert.equal(rendered,body);
  }
});

// Compile the real, small JSX component for SSR without starting the app,
// reading a customer database, or loading the production browser entry point.
const source=await readFile(new URL('../src/AddressMessageVisibility.jsx',import.meta.url),'utf8');
const transformed=await transformWithOxc(source,'AddressMessageVisibility.jsx',{jsx:{runtime:'classic'}});
const moduleCode=transformed.code
  .replace(/(['"])react\1/g,JSON.stringify(import.meta.resolve('react')))
  .replace(/(['"])\.\.\/shared\/address-message-visibility\.mjs\1/g,JSON.stringify(new URL('../shared/address-message-visibility.mjs',import.meta.url).href))
  .replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
const {default:AddressMessageVisibility}=await import('data:text/javascript;base64,'+Buffer.from(moduleCode).toString('base64'));
const render=message=>renderToStaticMarkup(React.createElement(AddressMessageVisibility,{message}));

test('staff see a concise warning without copied contact details or a nonfunctional action',()=>{
  const html=render(buyer('示例省******演示路，199******00测试甲收'));
  assert.match(html,/地址或电话有隐藏部分，不能直接用于改址；请通过订单提交改址申请。/);
  assert.doesNotMatch(html,/示例省|199|<button|<a\b|onclick|已还原|平台已脱敏/i);
  assert.match(html,/class="address-message-visibility"/);
});

test('the actual warning component renders nothing for complete text, non-buyer text and media',()=>{
  for(const message of [buyer('电话19900000000'),buyer('**请修改地址**'),{...buyer('联系电话：199****0000'),role:'human'},buyer('联系电话：199****0000',{msgType:'image'})])assert.equal(render(message),'');
});
