import test from 'node:test';
import assert from 'node:assert/strict';
import {createProductThumbnailLoader} from '../src/product-thumbnail-view.mjs';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
const image=new Blob(['synthetic image'],{type:'image/png'});

function fixture(t,{accountId='shop-a',observation=true}={}){
  let update,scroll;
  const root={
    getBoundingClientRect:()=>({top:0,bottom:100}),
    addEventListener(name,listener){assert.equal(name,'scroll');scroll=listener;},
    removeEventListener(){scroll=undefined;},
  };
  const calls=[];
  const api=(path,method,body,options)=>{
    assert.equal(method,'GET');
    assert.equal(body,undefined);
    assert.equal(options.responseFormat,'blob');
    const match=/^\/wechat\/([^/]+)\/product-thumb\/(\d+)\?format=picker$/.exec(path);
    assert.ok(match);
    assert.equal(match[1],accountId);
    return new Promise(resolve=>{calls.push({id:match[2],resolve});});
  };
  class Observer{
    constructor(callback,options){update=callback;assert.equal(options.root,root);}
    observe(){}
    unobserve(){}
    disconnect(){}
  }
  const loader=createProductThumbnailLoader({api,accountId,getRoot:()=>root,Observer:observation?Observer:null});
  t.after(()=>loader.clear());
  function card(id,top,revision='cover-1'){
    const element={top,getBoundingClientRect:()=>({top:element.top,bottom:element.top+40})},events=[];
    let stop;
    const watch=(nextRevision=revision)=>{stop?.();stop=loader.watch(element,{productId:id,revision:nextRevision},result=>events.push(result));};
    watch();
    return {element,events,watch,stop:()=>stop()};
  }
  const show=(cards,near=true)=>update(cards.map(({element})=>({target:element,isIntersecting:near})));
  return {card,show,calls,loader,scroll:()=>scroll()};
}

test('catalog thumbnails fetch visible cards first and leave capacity when scrolling',async t=>{
  const f=fixture(t);
  const first=['1','2','3','4'].map((id,index)=>f.card(id,index*20));
  const ahead=f.card('5',110),another=f.card('6',180),distant=f.card('7',800);
  f.show([ahead,another,...first]);
  await settle();
  assert.deepEqual(f.calls.map(call=>call.id),['1','2','3','4']);
  f.calls[0].resolve(image);
  f.calls[1].resolve(image);
  await settle();
  assert.deepEqual(f.calls.map(call=>call.id),['1','2','3','4','5']);
  another.element.top=75;
  f.scroll();
  await settle();
  assert.deepEqual(f.calls.map(call=>call.id),['1','2','3','4','5','6']);
  assert.equal(distant.events.length,0);
});

test('stable thumbnail revisions reuse scoped binary images while changed revisions fetch again',async t=>{
  const f=fixture(t);
  const first=f.card('1',0);
  f.show([first]);
  await settle();
  f.calls[0].resolve(image);
  await settle();
  assert.equal(first.events.at(-1).blob,image);
  f.show([first],false);
  assert.equal(first.events.at(-1),null);
  f.show([first]);
  await settle();
  assert.equal(first.events.at(-1).blob,image);
  assert.equal(f.calls.length,1);
  first.watch('cover-2');
  f.show([first]);
  await settle();
  assert.equal(f.calls.length,2);
  const different=new Blob(['new cover'],{type:'image/jpeg'});
  f.calls[1].resolve(different);
  await settle();
  assert.equal(first.events.at(-1).blob,different);
  const secondShop=fixture(t,{accountId:'shop-b'});
  const second=secondShop.card('1',0,'cover-2');
  secondShop.show([second]);
  await settle();
  assert.equal(secondShop.calls.length,1);
  assert.equal(second.events.length,0);
});

test('hidden or disposed watchers never paint late responses',async t=>{
  const f=fixture(t);
  const first=f.card('1',0),second=f.card('2',40);
  f.show([first,second]);
  await settle();
  f.show([first],false);
  first.stop();
  f.calls[0].resolve(image);
  await settle();
  assert.deepEqual(first.events,[]);
  f.loader.clear();
  f.calls[1].resolve(image);
  await settle();
  assert.deepEqual(second.events,[]);
});

test('a failed thumbnail can load again on reentry without a burst when observation is unsupported',async t=>{
  const f=fixture(t,{observation:false});
  const first=f.card('1',0);
  f.card('2',1000);
  await settle();
  assert.deepEqual(f.calls.map(call=>call.id),['1']);
  f.calls[0].resolve(new Blob(['invalid'],{type:'text/plain'}));
  await settle();
  assert.deepEqual(first.events,[{failed:true}]);
  first.element.top=500;
  f.scroll();
  await settle();
  assert.equal(first.events.at(-1),null);
  first.element.top=0;
  f.scroll();
  await settle();
  f.calls[1].resolve(image);
  await settle();
  assert.equal(first.events.at(-1).blob,image);
});
