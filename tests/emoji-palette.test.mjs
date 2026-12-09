import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';
import {EMOJI_CATALOG,EMOJI_CATEGORIES,filterEmojiCatalog} from '../src/emoji-catalog.mjs';
import {WECHAT_NATIVE_EMOJIS} from '../src/wechat-emoji-artwork.mjs';

const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const reactUrl=import.meta.resolve('react');
async function paletteModule(react=reactUrl){
  const source=await readFile(new URL('../src/EmojiPalette.jsx',import.meta.url),'utf8');
  let code=(await transformWithOxc(source,'EmojiPalette.jsx',{jsx:{runtime:'classic'}})).code;
  for(const specifier of new Set([...code.matchAll(/from\s*(['"])([^'"]+)\1/g)].map(match=>match[2]))){
    const url=specifier==='react'?react:new URL('../src/'+specifier,import.meta.url).href;
    code=code.replaceAll(JSON.stringify(specifier),JSON.stringify(url)).replaceAll("'"+specifier+"'",JSON.stringify(url));
  }
  return (await import(moduleUrl(code))).default;
}
const EmojiPalette=await paletteModule();
// Only hooks are simulated for event-driven re-renders. The component, event
// handlers, catalog filtering and React elements are the production versions.
const hookUrl=moduleUrl(`import React from ${JSON.stringify(reactUrl)};
let values=[],cursor=0;
export function useState(initial){const index=cursor++;if(!(index in values))values[index]=initial;return[values[index],next=>{values[index]=typeof next==='function'?next(values[index]):next;}];}
export function useRef(initial){return useState({current:initial})[0];}
export function useEffect(){}
export function reset(){values=[];cursor=0;}
export function render(component,props){cursor=0;return component(props);}
export default React;`);
const hooks=await import(hookUrl),EventPalette=await paletteModule(hookUrl);
async function composerModule(){
  const source=await readFile(new URL('../src/ChatMedia.jsx',import.meta.url),'utf8');
  let code=(await transformWithOxc(source,'ChatMedia.jsx',{jsx:{runtime:'classic'}})).code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
  const stubs={
    './BuyerMedia.jsx':moduleUrl('export function ZoomableImage(){return null;}'),
    './ProductDetails.jsx':moduleUrl('export default function ProductDetails(){return null;}'),
    './EmojiPalette.jsx':moduleUrl('export default function EmojiPalette(){return null;}'),
    './use-outside-dismiss.mjs':moduleUrl('export function useOutsideDismiss(){}'),
  };
  for(const specifier of new Set([...code.matchAll(/from\s*(['"])([^'"]+)\1/g)].map(match=>match[2]))){
    const url=stubs[specifier]||(specifier==='react'?hookUrl:specifier.startsWith('.')?new URL('../src/'+specifier,import.meta.url).href:import.meta.resolve(specifier));
    code=code.replaceAll(JSON.stringify(specifier),JSON.stringify(url)).replaceAll("'"+specifier+"'",JSON.stringify(url));
  }
  return (await import(moduleUrl(code))).ComposerTools;
}
const EventComposer=await composerModule();
function elements(node){
  if(Array.isArray(node))return node.flatMap(elements);
  if(!React.isValidElement(node))return[];
  return[node,...elements(node.props.children)];
}
const text=node=>Array.isArray(node)?node.map(text).join(''):React.isValidElement(node)?text(node.props.children):node==null||typeof node==='boolean'?'':String(node);
const cells=tree=>elements(tree).filter(node=>node.type==='button'&&node.props.className==='emoji-palette-cell');
const search=tree=>elements(tree).find(node=>node.type==='input');
const category=(tree,label)=>elements(tree).find(node=>node.type==='button'&&text(node)===label);
const status=tree=>text(elements(tree).find(node=>node.props.role==='status'));

test('the default catalog contains 240 distinct Unicode entries across six usable categories',()=>{
  assert.equal(EMOJI_CATALOG.length,240);assert.equal(new Set(EMOJI_CATALOG.map(item=>item.id)).size,240);
  assert.equal(new Set(EMOJI_CATALOG.map(item=>item.emoji)).size,240);
  const categories=EMOJI_CATEGORIES.filter(item=>item.id!=='all');assert.equal(categories.length,6);
  assert.equal(new Set(categories.map(item=>item.id)).size,6);
  for(const item of EMOJI_CATALOG){
    assert.ok(item.label.trim());assert.match(item.emoji,/\p{Extended_Pictographic}/u);
    assert.doesNotMatch(item.emoji,/\[|\]|\/:|https?:/);
    assert.ok(categories.some(category=>category.id===item.category));
  }
  assert.deepEqual(filterEmojiCatalog(),EMOJI_CATALOG);
  assert.deepEqual(filterEmojiCatalog({category:'synthetic-unknown-category'}),EMOJI_CATALOG);
  const grouped=categories.flatMap(category=>{
    const matches=filterEmojiCatalog({category:category.id});assert.ok(matches.length>0);
    assert.ok(matches.every(item=>item.category===category.id));return matches.map(item=>item.id);
  });
  assert.equal(grouped.length,240);assert.equal(new Set(grouped).size,240);
});

test('search supports Chinese, English, mixed case, NFKC and exact Unicode across the selected category',()=>{
  for(const query of ['捂脸','facepalm','  FaCePaLm  ','ＦＡＣＥＰＡＬＭ','🤦']){
    const result=filterEmojiCatalog({query});assert.equal(result.length,1);assert.equal(result[0].emoji,'🤦');
  }
  assert.equal(filterEmojiCatalog({category:'food',query:'FACEPALM'})[0].emoji,'🤦','typing searches all categories');
  assert.ok(filterEmojiCatalog({query:'微笑'}).every(item=>item.label.includes('微笑')));
  assert.ok(filterEmojiCatalog({query:'thanks'}).some(item=>item.emoji==='🙏'));
  assert.deepEqual(filterEmojiCatalog({query:'绝对不存在的合成表情zzzzzz'}),[]);
  assert.deepEqual(filterEmojiCatalog({query:' \n\t '}),EMOJI_CATALOG);
  assert.deepEqual(filterEmojiCatalog({category:'food',query:null}),filterEmojiCatalog({category:'food'}));
});

test('the real palette SSR exposes all 240 labelled emoji controls plus category controls without submitting a form',()=>{
  const html=renderToStaticMarkup(React.createElement(EmojiPalette,{platform:'other',onInsert:()=>assert.fail('SSR must not insert anything')}));
  assert.equal((html.match(/class="emoji-palette-cell"/g)||[]).length,240);
  assert.equal((html.match(/<button\b/g)||[]).length,249);
  assert.equal((html.match(/type="button"/g)||[]).length,249);
  assert.equal((html.match(/aria-label="插入表情 /g)||[]).length,240);
  for(const label of ['表情库','搜索表情名称','表情分类','微笑','捂脸','当前 240 个 · 表情库共 240 个','点击插入回复框'])assert.ok(html.includes(label),label);
  assert.match(html,/type="search"/);assert.match(html,/maxLength="100"/);
  assert.equal(/<script\b|<form\b|<img\b|https?:\/\//.test(html),false);
});

test('production handlers switch categories, search globally and insert only Unicode without a network operation',t=>{
  hooks.reset();const inserted=[],network=[];const previousFetch=globalThis.fetch;
  globalThis.fetch=(...args)=>{network.push(args);assert.fail('Choosing a composer emoji must not send a network request');};
  t.after(()=>{globalThis.fetch=previousFetch;});
  const props={platform:'other',onInsert:value=>inserted.push(value)};let tree=hooks.render(EventPalette,props);
  assert.equal(cells(tree).length,240);assert.equal(category(tree,'全部').props['aria-pressed'],true);
  category(tree,'美食饮品').props.onClick();tree=hooks.render(EventPalette,props);
  assert.equal(cells(tree).length,filterEmojiCatalog({category:'food'}).length);
  assert.equal(category(tree,'美食饮品').props['aria-pressed'],true);assert.equal(search(tree).props.value,'');
  search(tree).props.onChange({target:{value:'ＦＡＣＥＰＡＬＭ'}});tree=hooks.render(EventPalette,props);
  assert.equal(cells(tree).length,1);assert.match(status(tree),/找到 1 个表情/);
  assert.equal(category(tree,'美食饮品').props['aria-pressed'],false);
  const button=cells(tree)[0];assert.equal(button.props['aria-label'],'插入表情 捂脸');button.props.onClick();
  assert.deepEqual(inserted,['🤦']);assert.deepEqual(network,[]);
  tree=hooks.render(EventPalette,props);assert.equal(cells(tree).length,1,'insertion leaves search state available for another selection');
  category(tree,'爱心祝福').props.onClick();tree=hooks.render(EventPalette,props);
  assert.equal(search(tree).props.value,'');assert.equal(category(tree,'爱心祝福').props['aria-pressed'],true);
  assert.equal(cells(tree).length,filterEmojiCatalog({category:'love'}).length);
  category(tree,'全部').props.onClick();tree=hooks.render(EventPalette,props);assert.equal(cells(tree).length,240);
  assert.deepEqual(inserted,['🤦']);assert.deepEqual(network,[]);
});

test('search Enter prevents submission and empty search results can be recovered by selecting a category',()=>{
  hooks.reset();let inserted=0;const props={onInsert:()=>inserted++};let tree=hooks.render(EventPalette,props),prevented=0;
  search(tree).props.onKeyDown({key:'Enter',preventDefault:()=>prevented++});assert.equal(prevented,1);assert.equal(inserted,0);
  search(tree).props.onKeyDown({key:'a',preventDefault:()=>prevented++});assert.equal(prevented,1);
  search(tree).props.onChange({target:{value:'绝对不存在的合成表情zzzzzz'}});tree=hooks.render(EventPalette,props);
  assert.equal(cells(tree).length,0);assert.match(status(tree),/找到 0 个表情/);
  assert.ok(text(tree).includes('没有找到这个表情，换个名称试试。'));
  category(tree,'全部').props.onClick();tree=hooks.render(EventPalette,props);assert.equal(cells(tree).length,240);assert.equal(search(tree).props.value,'');
  assert.ok(elements(tree).filter(node=>node.type==='button').every(node=>node.props.type==='button'));
});

test('disabled palettes disable search, category selectors and every insertion control',()=>{
  hooks.reset();const tree=hooks.render(EventPalette,{disabled:true,onInsert:()=>assert.fail('disabled controls must not be activated')});
  const controls=elements(tree).filter(node=>node.type==='input'||node.type==='button');
  assert.equal(controls.length,250);assert.ok(controls.every(node=>node.props.disabled===true));
  const html=renderToStaticMarkup(React.createElement(EmojiPalette,{disabled:true,onInsert:()=>{}}));
  assert.equal((html.match(/disabled=""/g)||[]).length,250);assert.equal(cells(tree).length,240);
});

test('WeChat starts with native artwork and real selection inserts only its original shortcode',t=>{
  hooks.reset();const inserted=[],previousFetch=globalThis.fetch;
  globalThis.fetch=()=>assert.fail('Selecting an emoji must not send a message or fetch platform data');
  t.after(()=>{globalThis.fetch=previousFetch;});
  const props={platform:'wechat',onInsert:value=>inserted.push(value)};let tree=hooks.render(EventPalette,props);
  assert.equal(category(tree,'微信表情').props['aria-pressed'],true);
  assert.equal(category(tree,'通用 Emoji').props['aria-pressed'],false);
  assert.equal(cells(tree).length,WECHAT_NATIVE_EMOJIS.length);
  assert.ok(WECHAT_NATIVE_EMOJIS.length>0);
  const html=renderToStaticMarkup(React.createElement(EmojiPalette,props));
  assert.equal((html.match(/class="wechat-inline-emoji"/g)||[]).length,WECHAT_NATIVE_EMOJIS.length);
  assert.equal((html.match(/<img\b/g)||[]).length,WECHAT_NATIVE_EMOJIS.length);
  assert.ok(html.includes('微信原版表情'));
  const item=WECHAT_NATIVE_EMOJIS[0];
  assert.equal(cells(tree)[0].props['aria-label'],'插入表情 '+item.label);
  cells(tree)[0].props.onClick();assert.deepEqual(inserted,[item.token]);
  assert.notEqual(inserted[0],EMOJI_CATALOG.find(row=>row.label===item.label)?.emoji);
  search(tree).props.onChange({target:{value:item.token}});tree=hooks.render(EventPalette,props);
  assert.ok(cells(tree).some(button=>button.props['aria-label']==='插入表情 '+item.label));
  category(tree,'通用 Emoji').props.onClick();tree=hooks.render(EventPalette,props);
  assert.equal(cells(tree).length,240);assert.equal(search(tree).props.value,'');
  category(tree,'微信表情').props.onClick();tree=hooks.render(EventPalette,props);
  assert.equal(cells(tree).length,WECHAT_NATIVE_EMOJIS.length);assert.deepEqual(inserted,[item.token]);
});

test('disabled native picker cannot insert even if its handler is invoked programmatically',()=>{
  hooks.reset();const tree=hooks.render(EventPalette,{platform:'wechat',disabled:true,onInsert:()=>assert.fail('disabled picker must not insert')});
  const controls=elements(tree).filter(node=>node.type==='input'||node.type==='button');
  assert.ok(controls.length>3);assert.ok(controls.every(node=>node.props.disabled===true));
  cells(tree)[0].props.onClick();
});

test('opening the real composer carries its platform to the picker and preserves the custom sticker entry',()=>{
  for(const platform of ['wechat','pdd']){
    hooks.reset();const inserted=[],props={platform,allowImages:true,disabled:false,onInsert:value=>inserted.push(value),api:()=>assert.fail('opening emojis must not call an API')};
    let tree=hooks.render(EventComposer,props);
    category(tree,'表情').props.onClick();tree=hooks.render(EventComposer,props);
    const picker=elements(tree).find(node=>typeof node.type==='function'&&node.type.name==='EmojiPalette');assert.ok(picker);
    assert.equal(picker.props.platform,platform);assert.equal(picker.props.onInsert,props.onInsert);
    assert.ok(category(tree,'我的表情包'));assert.deepEqual(inserted,[]);
    const html=renderToStaticMarkup(React.createElement(EmojiPalette,picker.props));
    assert.equal(html.includes('微信原版表情'),platform==='wechat');
  }
});
