import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import WechatEmoji from '../src/WechatEmoji.mjs';
import {WECHAT_NATIVE_EMOJIS,getWechatEmojiArtwork} from '../src/wechat-emoji-artwork.mjs';

const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const reactUrl=import.meta.resolve('react');
const hookUrl=moduleUrl(`import React from ${JSON.stringify(reactUrl)};
let values=[],cursor=0;
export function useState(initial){const index=cursor++;if(!(index in values))values[index]=initial;return[values[index],next=>{values[index]=typeof next==='function'?next(values[index]):next;}];}
export function reset(){values=[];cursor=0;}
export function render(component,props){cursor=0;return component(props);}
export default React;`);
const hooks=await import(hookUrl);
const source=await readFile(new URL('../src/WechatEmoji.mjs',import.meta.url),'utf8');
const EventEmoji=(await import(moduleUrl(source.replace("from'react'",'from '+JSON.stringify(hookUrl)).replace("from'./wechat-emoji-artwork.mjs'",'from '+JSON.stringify(new URL('../src/wechat-emoji-artwork.mjs',import.meta.url).href))))).default;

test('known WeChat shortcode uses its original local artwork and source token',()=>{
  const item=WECHAT_NATIVE_EMOJIS.find(row=>row.label==='微笑');assert.ok(item);
  const original='/::)';
  const html=renderToStaticMarkup(React.createElement(WechatEmoji,{label:item.label,token:original}));
  assert.match(html,/<img\b/);assert.match(html,/class="wechat-inline-emoji"/);
  assert.ok(html.includes('src="'+item.src.replaceAll('&','&amp;')+'"'));
  assert.match(html,/data-wechat-emoji="\/::\)"/);assert.match(html,/alt="\/::\)"/);
  assert.match(html,/aria-label="微笑"/);assert.equal(html.includes('🙂'),false);
  assert.equal(getWechatEmojiArtwork(item.label).src,item.src);
});

test('a failed image returns the exact original shortcode instead of a visually different Unicode approximation',()=>{
  hooks.reset();const item=WECHAT_NATIVE_EMOJIS[0],original=item.token;
  let node=hooks.render(EventEmoji,{label:item.label,token:original});
  assert.equal(node.type,'img');assert.equal(node.props.src,item.src);
  node.props.onError();node=hooks.render(EventEmoji,{label:item.label,token:original});
  assert.equal(node.type,'span');assert.equal(node.props.children,original);
  assert.equal(node.props['data-wechat-emoji'],original);
  const next=WECHAT_NATIVE_EMOJIS.find(row=>row.src!==item.src);assert.ok(next);
  node=hooks.render(EventEmoji,{label:next.label,token:next.token});
  assert.equal(node.type,'img');assert.equal(node.props.src,next.src,'a different emoji retries its own image');
});

test('original token takes precedence over an older approximate label',()=>{
  const item=getWechatEmojiArtwork('/::)');assert.ok(item);
  const html=renderToStaticMarkup(React.createElement(WechatEmoji,{label:'大哭',token:'/::)'}));
  assert.ok(html.includes('src="'+item.src.replaceAll('&','&amp;')+'"'));
  assert.match(html,/aria-label="微笑"/);assert.equal(html.includes('aria-label="大哭"'),false);
});

test('unknown artwork keeps literal source and markup-like tokens remain escaped',()=>{
  const token='[<img src=x onerror=alert(1)>]';
  const html=renderToStaticMarkup(React.createElement(WechatEmoji,{label:'synthetic-unknown-artwork',token}));
  assert.equal(html.includes('<img'),false);assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('wechat-emoji-fallback'));
  hooks.reset();const node=hooks.render(EventEmoji,{label:'synthetic-unknown-artwork',token});
  assert.equal(node.type,'span');assert.equal(node.props.children,token);
  hooks.reset();const unsupported=hooks.render(EventEmoji,{label:'微笑',token:'[synthetic-unsupported-token]'});
  assert.equal(unsupported.type,'span');assert.equal(unsupported.props.children,'[synthetic-unsupported-token]','a former approximate label must not substitute a different WeChat image');
});

test('native palette images are decorative inside their already-labelled buttons',()=>{
  const item=WECHAT_NATIVE_EMOJIS[0];
  const html=renderToStaticMarkup(React.createElement(WechatEmoji,{label:item.label,token:item.token,ariaHidden:true}));
  assert.match(html,/aria-hidden="true"/);assert.match(html,/alt=""/);
  assert.equal(html.includes('aria-label='),false);
});
