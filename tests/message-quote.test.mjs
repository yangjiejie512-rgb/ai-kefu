import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';
import {createMessageQuoteIndex,resolveMessageQuote,quotedMessageElement} from '../src/message-quote.mjs';

const cid='synthetic-quote-conversation';
const incoming=(id,nativeId,meta={})=>({id,conversation_id:cid,role:'buyer',body:'[买家发送了图片]',meta:{remote:true,wechatMsgId:nativeId,msgType:'image',...meta}});
const reference=(id,overrides={})=>({id:'synthetic-reference',conversation_id:cid,role:'buyer',body:'买的是这件',meta:{reference:{id,text:'[图片]',msgType:2,fromName:'合成买家',...overrides}}});
const local=(id)=>({id:'synthetic-local-reply',conversation_id:cid,role:'human',meta:{quote:{id,text:'[图片]',role:'buyer'}}});

test('a native image quote resolves the exact original buyer message inside the same conversation',()=>{
  const original=incoming('local-image','native-image'),value=resolveMessageQuote(reference('native-image'),[original]);
  assert.equal(value.source,original);assert.equal(value.incomingMedia,true);assert.equal(value.unavailable,false);
  assert.equal(value.sender,'合成买家');assert.equal(value.text,'[图片]');assert.deepEqual(value.images,[]);
});

test('native IDs never select another conversation, an unverified local ID, a system row or the quoting message itself',()=>{
  const request=reference('native-image'),foreign={...incoming('foreign','native-image'),conversation_id:'different-shop-cid'};
  for(const candidates of [[foreign],[{...incoming('local-image','native-image'),role:'system'}],[{...incoming('local-image','native-image'),meta:{wechatMsgId:'native-image',msgType:'image'}}],[{...request,meta:{...request.meta,remote:true,wechatMsgId:'native-image'}}]]){
    const value=resolveMessageQuote(request,candidates);assert.equal(value.unavailable,true);assert.equal(value.source,null);assert.equal(value.incomingMedia,false);
  }
  assert.equal(resolveMessageQuote(request,[foreign],'different-shop-cid'),null);
  assert.equal(resolveMessageQuote({...request,meta:{reference:{id:123,text:'[图片]'}}},[incoming('123','123')]).unavailable,true);
});

test('multipart platform receipts select only the exact quoted outgoing image, never a neighbouring image or URL',()=>{
  const original={id:'synthetic-send',conversation_id:cid,role:'human',body:'请看这几张',meta:{
    images:[{id:'image-a',name:'第一张',kind:'image'},{id:'image-b',name:'第二张',kind:'image'}],attachments:[{id:'knowledge-c',caption:'资料图'}],
    wechatSentParts:[{msgId:'sent-text',kind:'text'},{msgId:'sent-a',kind:'image',assetId:'image-a',assetSource:'chat'},
      {msgId:'sent-b',kind:'image',assetId:'image-b',assetSource:'chat'},
      {msgId:'sent-c',kind:'image',assetId:'knowledge-c',assetSource:'knowledge'}],
  }};
  const image=resolveMessageQuote(reference('sent-b'),[original]);assert.equal(image.source,original);
  assert.deepEqual(image.images,[original.meta.images[1]]);assert.deepEqual(image.attachments,[]);assert.equal(image.incomingMedia,false);
  assert.deepEqual(resolveMessageQuote(reference('sent-c'),[original]).attachments,original.meta.attachments);
  assert.deepEqual(resolveMessageQuote(reference('sent-text'),[original]).images,[]);
  const unknown=resolveMessageQuote(reference('sent-not-stored',{text:'https://example.test/unverified-image.jpg'}),[original]);
  assert.equal(unknown.source,null);assert.equal(unknown.incomingMedia,false);assert.deepEqual(unknown.images,[]);
});

test('a local quote preserves its same-conversation media and rejects foreign IDs rather than matching excerpts',()=>{
  const original={id:'local-send',conversation_id:cid,role:'human',body:'您好，这是图片',meta:{images:[{id:'image-a',name:'合成图片',kind:'image'}]}};
  const value=resolveMessageQuote(local(original.id),[original]);assert.equal(value.text,original.body);assert.deepEqual(value.images,original.meta.images);
  assert.equal(resolveMessageQuote(local(original.id),[{...original,conversation_id:'foreign-cid'}]).source,null);
  assert.equal(resolveMessageQuote(reference(original.id),[original]).source,null,'native and local ID namespaces do not alias');
  assert.equal(resolveMessageQuote({conversation_id:cid,body:'无引用'},[original]),null);
});

test('ambiguous native references and unavailable historical sender receipts retain a safe explanatory excerpt',()=>{
  const first=incoming('first','duplicate-native'),second=incoming('second','duplicate-native');
  const duplicate=resolveMessageQuote(reference('duplicate-native'),[first,second]);assert.equal(duplicate.unavailable,true);assert.equal(duplicate.source,null);
  const old={id:'old',conversation_id:cid,role:'human',body:'',meta:{images:[{id:'old-image',kind:'image'}],delivery:'sent'}};
  const value=resolveMessageQuote(reference('old-native'),[old]);assert.equal(value.unavailable,true);assert.deepEqual(value.images,[]);
  assert.equal(value.text,'[图片]');assert.equal(value.source,null);
});

test('recalled records expose neither their original text nor their media in reference previews',()=>{
  for(const extra of [{recalled:true},{recall:{status:'recalled'}}]){
    const original={id:'recalled',conversation_id:cid,role:'human',body:'原文不应预览',meta:{...extra,images:[{id:'original-image',kind:'image'}]}};
    const value=resolveMessageQuote(local(original.id),[original]);assert.equal(value.recalled,true);assert.equal(value.text,'[原消息已撤回]');assert.deepEqual(value.images,[]);
  }
});

test('a shared per-conversation index resolves many quotes without rescanning the message list',()=>{
  const rows=[incoming('image-a','native-a'),incoming('image-b','native-b')],index=createMessageQuoteIndex(rows,cid);
  const poison=new Proxy(rows,{get(target,key){if(key===Symbol.iterator)assert.fail('an existing index must be reused');return Reflect.get(target,key);}});
  for(let i=0;i<100;i++)assert.equal(resolveMessageQuote(reference(i%2?'native-a':'native-b'),poison,cid,index).source.id,i%2?'image-a':'image-b');
  const foreign=createMessageQuoteIndex([{...rows[0],conversation_id:'other-cid'}],'other-cid');
  assert.equal(resolveMessageQuote(reference('native-a'),rows,cid,foreign).source.id,'image-a');
});

test('location lookup compares dataset IDs literally and never builds a selector from untrusted text',()=>{
  const expected={dataset:{messageId:'native" [odd]'}},other={dataset:{messageId:'something-else'}},selectors=[];
  const container={querySelectorAll(selector){selectors.push(selector);return[other,expected];}};
  assert.equal(quotedMessageElement(container,'native" [odd]'),expected);assert.deepEqual(selectors,['[data-message-id]']);
  assert.equal(quotedMessageElement(container,'missing'),null);assert.equal(quotedMessageElement(null,'anything'),null);
});

const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const reactUrl=import.meta.resolve('react');
const fakeMedia=moduleUrl(`import React from ${JSON.stringify(reactUrl)};export default function BuyerMedia({message,conversationId}){return React.createElement('i',{'data-original-media':message.id,'data-conversation':conversationId});}`);
const fakeChat=moduleUrl(`import React from ${JSON.stringify(reactUrl)};export function ChatText({text}){return React.createElement('span',null,text);}export function ChatImages({images=[]}){return React.createElement('div',{'data-local-images':images.map(image=>image.id).join(',')});}`);
async function component(){
  let code=(await transformWithOxc(await readFile(new URL('../src/MessageQuote.jsx',import.meta.url),'utf8'),'MessageQuote.jsx',{jsx:{runtime:'classic'}})).code;
  code=code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
  for(const specifier of new Set([...code.matchAll(/from\s*(['"])([^'"]+)\1/g)].map(match=>match[2]))){
    const url=specifier==='./BuyerMedia.jsx'?fakeMedia:specifier==='./ChatMedia.jsx'?fakeChat:specifier.startsWith('.')?new URL('../src/'+specifier,import.meta.url).href:import.meta.resolve(specifier);
    code=code.replaceAll(JSON.stringify(specifier),JSON.stringify(url)).replaceAll("'"+specifier+"'",JSON.stringify(url));
  }
  return(await import(moduleUrl(code))).default;
}
const MessageQuote=await component();
const nodes=value=>Array.isArray(value)?value.flatMap(nodes):React.isValidElement(value)?[value,...nodes(value.props.children)]:[];

test('the production quote component previews the original media and offers a location click with that local message ID',()=>{
  const original=incoming('target-local-id','target-native-id'),message=reference('target-native-id'),located=[],props={message,messages:[original],conversationId:cid,onLocate:id=>located.push(id),api:()=>assert.fail('SSR must not load media')};
  const html=renderToStaticMarkup(React.createElement(MessageQuote,props));
  assert.ok(html.includes('data-original-media="target-local-id"'));assert.ok(html.includes('定位原消息'));assert.ok(html.includes('aria-label="定位所引用的原消息"'));
  const tree=MessageQuote(props),button=nodes(tree).find(node=>node.type==='button');assert.equal(button.props.type,'button');button.props.onClick();assert.deepEqual(located,['target-local-id']);
});

test('unknown references explain the missing source and do not render or fetch an unverified image URL',()=>{
  const url='https://example.test/attacker-photo.jpg',props={message:reference('missing',{text:url}),messages:[],conversationId:cid,api:()=>assert.fail('unknown references must not load media'),onLocate:()=>assert.fail('unknown references cannot locate')};
  const html=renderToStaticMarkup(React.createElement(MessageQuote,props));
  assert.ok(html.includes('原消息不在当前记录中'));assert.ok(html.includes(url));assert.equal(html.includes('data-original-media'),false);assert.equal(html.includes('<img'),false);assert.equal(html.includes('定位原消息'),false);
});
