import test from 'node:test';import assert from 'node:assert/strict';
import {copyMessageText,messageCopyText,quoteMessagePreview,receivedCard,receivedMediaKind,mediaDataUrl} from '../src/message-actions.mjs';

test('message copy keeps original text and link punctuation without masking buyer words',()=>{
  const body='你个傻逼，看这里 https://example.com/item?id=12。';
  assert.equal(messageCopyText({body}),body);assert.equal(quoteMessagePreview({body}),body);
  assert.equal(quoteMessagePreview({body:'x'.repeat(300)}).length,240);
});
test('copy and quote use readable attachment labels instead of empty messages',()=>{
  assert.equal(messageCopyText({body:'',meta:{images:[{kind:'video',name:'实物.mp4'}]}}),'[视频] 实物.mp4');
  assert.equal(messageCopyText({body:'[买家发送了图片]',meta:{msgType:'image'}}),'[图片]');
  assert.equal(messageCopyText({body:'',meta:{images:[{isSticker:true,name:'微笑.gif'}]}}),'[表情包] 微笑.gif');
  assert.equal(messageCopyText({body:'',meta:{msgType:'voice'}}),'[语音]');
});
test('copy includes a visible quoted excerpt while quoting the reply uses its own body',()=>{
  const message={body:'这款是宽松版型。',meta:{quote:{role:'buyer',text:'这是什么版型？'}}};
  assert.equal(messageCopyText(message),'【引用买家：这是什么版型？】\n这款是宽松版型。');assert.equal(quoteMessagePreview(message),'这款是宽松版型。');
  assert.equal(messageCopyText({body:'好的',meta:{reference:{fromName:'买家A',text:'要蓝色'}}}),'【引用买家A：要蓝色】\n好的');
});
test('received cards keep native IDs and open only real safe supplied links',()=>{
  const product={body:'[商品卡片] 10001827983826',meta:{msgType:'product_share'}};
  assert.equal(receivedCard(product).id,'10001827983826');assert.equal(receivedCard(product).url,null);assert.match(messageCopyText(product),/商品卡片.*10001827983826/);
  const order={body:'[买家发送了订单卡片]',meta:{msgType:'order_share',orderCard:{id:'1234567890123456',title:'买家订单',url:'https://store.weixin.qq.com/order?id=123'}}};
  assert.equal(receivedCard(order).type,'order');assert.equal(receivedCard(order).url,'https://store.weixin.qq.com/order?id=123');assert.equal(messageCopyText(order),'1234567890123456');
  assert.equal(messageCopyText({body:'订单附加文字',meta:{msgType:'order_share',orderCard:{id:'3740376021448671232',title:'买家订单'},quote:{text:'原消息内容'}}}),'3740376021448671232');
  assert.equal(quoteMessagePreview(order),'订单卡片 · 买家订单 · ID 1234567890123456 · https://store.weixin.qq.com/order?id=123');
  assert.equal(messageCopyText({meta:{msgType:'order_share',orderCard:{title:'买家订单'}}}),'');
  assert.equal(receivedCard({meta:{msgType:'product_share',productCard:{id:'123',url:'javascript:alert(1)'}}}).url,null);
  assert.equal(receivedCard({meta:{msgType:'product_share',productCard:{url:'https://name:password@example.com/a'}}}).url,null);
  assert.equal(receivedCard({body:'text',meta:{msgType:'text'}}),null);
});
test('clipboard API copies the actual message and does not change it',async()=>{
  let copied='';const text='你好\n请稍等 😊';assert.equal(await copyMessageText({body:text},{navigator:{clipboard:{writeText:async value=>{copied=value;}}}}),text);assert.equal(copied,text);
});
test('clipboard denied falls back to a selected temporary text area and restores focus and selection',async()=>{
  const calls=[];const range={cloneRange:()=>({oldRange:true})},selection={rangeCount:1,getRangeAt:()=>range,removeAllRanges:()=>calls.push('clear-selection'),addRange:range=>calls.push(range.oldRange?'restore-selection':'bad')};
  const doc={activeElement:{focus:()=>calls.push('restore-focus')},getSelection:()=>selection,createElement:()=>({value:'',style:{},setAttribute:()=>{},focus:()=>calls.push('focus'),select:()=>calls.push('select'),remove:()=>calls.push('remove')}),body:{appendChild:field=>calls.push(field.value)},execCommand:action=>{calls.push(action);return true;}};
  await copyMessageText('带链接 https://example.com',{navigator:{clipboard:{writeText:async()=>{throw Error('denied');}}},document:doc});
  assert.deepEqual(calls,['带链接 https://example.com','focus','select','copy','remove','restore-focus','clear-selection','restore-selection']);
});
test('clipboard failure is actionable and never reports a false success',async()=>{
  await assert.rejects(copyMessageText('hello',{}),/Ctrl\+C/);
  const doc={createElement:()=>({style:{},setAttribute(){},focus(){},select(){},remove(){}}),body:{appendChild(){}},execCommand:()=>false};
  await assert.rejects(copyMessageText('hello',{document:doc}),/复制未完成/);
});

test('order IDs retain all supplied string digits and reject already-rounded numeric IDs',()=>{
  for(const id of ['3740446668582734337','003740446668582734337']){
    const value={body:'其他信息',meta:{msgType:'order_share',orderCard:{id,title:'买家发送的订单'}}};
    assert.equal(receivedCard(value).id,id);assert.equal(messageCopyText(value),id);
  }
  const rounded={meta:{msgType:'order_share',orderCard:{id:Number('3740446668582734337')}}};
  assert.equal(receivedCard(rounded).id,'');assert.equal(messageCopyText(rounded),'');
});

test('selection copy runs inside the click gesture before an async permission can consume it',async()=>{
  const calls=[],text='3740446668582734337';let selected='';
  const field={value:'',style:{},setAttribute(){},focus(){calls.push('focus');},select(){selected=this.value;},setSelectionRange(start,end){assert.equal(start,0);assert.equal(end,text.length);},remove(){}};
  const document={body:{appendChild(){}},createElement:()=>field,execCommand:()=>{calls.push('sync-copy');assert.equal(selected,text);return true;}};
  const result=copyMessageText(text,{document,navigator:{clipboard:{writeText:async()=>{calls.push('async-permission');throw Error('denied');}}}});
  assert.deepEqual(calls,['focus','sync-copy']);assert.equal(await result,text);
});

test('copy selection stays in its active native dialog and restores the composer selection',async()=>{
  const calls=[],dialog={appendChild:field=>calls.push(['dialog',field.value])};
  const active={selectionStart:2,selectionEnd:5,selectionDirection:'backward',closest:selector=>{assert.match(selector,/dialog\[open\]/);return dialog;},focus:()=>calls.push('restore-focus'),setSelectionRange:(...values)=>calls.push(['restore-input',...values])};
  const document={activeElement:active,body:{appendChild:()=>assert.fail('the inert document body cannot receive a modal copy selection')},createElement:()=>({style:{},setAttribute(){},focus(){},select(){},remove(){calls.push('remove');}}),execCommand:()=>true};
  await copyMessageText('3740446668582734337',{document});
  assert.deepEqual(calls,[['dialog','3740446668582734337'],'remove','restore-focus',['restore-input',2,5,'backward']]);
});

test('a failed or throwing selection copy can still use the native clipboard and never assumes success',async()=>{
  for(const execCommand of [()=>false,()=>{throw Error('restricted');}]){
    let copied='';const document={createElement:()=>({style:{},setAttribute(){},focus(){},select(){},remove(){}}),body:{appendChild(){}},execCommand};
    await copyMessageText('3740446668582734337',{document,navigator:{clipboard:{writeText:async value=>{copied=value;}}}});assert.equal(copied,'3740446668582734337');
    await assert.rejects(copyMessageText('3740446668582734337',{document,navigator:{clipboard:{writeText:async()=>{throw Error('denied');}}}}),/复制未完成.*Ctrl\+C/);
  }
});
test('media source allows only bounded data and raster/player types, with files forced to downloads',()=>{
  assert.equal(mediaDataUrl({mimeType:'image/png',data:'aGVsbG8='}),'data:image/png;base64,aGVsbG8=');
  assert.equal(mediaDataUrl({kind:'file',mimeType:'text/html',data:'aGVsbG8='}),'data:application/octet-stream;base64,aGVsbG8=');
  assert.throws(()=>mediaDataUrl({mimeType:'image/svg+xml',data:'aGVsbG8='}),/格式无效/);assert.throws(()=>mediaDataUrl({mimeType:'image/jpeg',data:'<script>'}),/格式无效/);
  assert.equal(receivedMediaKind({meta:{msgType:'image'}}),'image');assert.equal(receivedMediaKind({meta:{msgType:'order_share'}}),null);
});
