import test from 'node:test';
import assert from 'node:assert/strict';
import {pointerIsOutside,topDismissLayer} from '../src/outside-dismiss.mjs';

function element(tagName='SECTION',{parent=null,open=true,connected=true,visible=true}={}){
  return {tagName,open,isConnected:connected,parent,
    getBoundingClientRect:()=>({left:100,top:80,right:500,bottom:400}),
    getClientRects:()=>visible?[{}]:[],
    contains(other){for(let item=other;item;item=item.parent)if(item===this)return true;return false;},
  };
}
const layer=node=>({ref:{current:node},current:{current:{onDismiss(){}}}});
const pointer=(target,clientX=50,clientY=50,extra={})=>({target,clientX,clientY,button:0,isPrimary:true,...extra});

test('native dialogs distinguish the real backdrop from empty padding inside the dialog',()=>{
  const dialog=element('DIALOG'),field=element('INPUT',{parent:dialog});
  assert.equal(pointerIsOutside(dialog,pointer(dialog,60,200)),true);
  assert.equal(pointerIsOutside(dialog,pointer(dialog,200,40)),true);
  assert.equal(pointerIsOutside(dialog,pointer(dialog,200,200)),false,'padding inside the dialog stays open');
  assert.equal(pointerIsOutside(dialog,pointer(field,200,200)),false,'fields stay editable');
  assert.equal(pointerIsOutside(dialog,{target:dialog,button:0}),false,'keyboard activation without a position cannot act as a backdrop click');
});

test('popover contents and shadow composed paths stay open, while a primary outside press dismisses',()=>{
  const panel=element(),input=element('INPUT',{parent:panel}),page=element('MAIN');
  assert.equal(pointerIsOutside(panel,pointer(input)),false);
  assert.equal(pointerIsOutside(panel,pointer(page)),true);
  assert.equal(pointerIsOutside(panel,pointer(page,50,50,{composedPath:()=>[page,panel]})),false);
  assert.equal(pointerIsOutside(panel,pointer(page,50,50,{button:2})),false);
  assert.equal(pointerIsOutside(panel,pointer(page,50,50,{isPrimary:false})),false);
});

test('a nested popup is the only dismiss target regardless of parent effect registration order',()=>{
  const parent=layer(element()),child=layer(element('SECTION',{parent:parent.ref.current}));
  assert.equal(topDismissLayer([parent,child]),child);
  assert.equal(topDismissLayer([child,parent]),child);
  child.current.current.disabled=true;
  assert.equal(topDismissLayer([child,parent]),child,'busy child remains a barrier rather than dismissing its parent');
});

test('a native confirmation protects all background layers, and may contain its own popup',()=>{
  const background=layer(element()),dialog=layer(element('DIALOG'));
  assert.equal(topDismissLayer([background],dialog.ref.current),null,'an unregistered native child must still protect the page');
  assert.equal(topDismissLayer([dialog,background],dialog.ref.current),dialog);
  const picker=layer(element('SECTION',{parent:dialog.ref.current}));
  assert.equal(topDismissLayer([picker,dialog,background],dialog.ref.current),picker);
});

test('closed, unmounted and hidden overlays cannot intercept the active sibling',()=>{
  const current=layer(element()),closed=layer(element('DIALOG',{open:false})),removed=layer(element('SECTION',{connected:false})),hidden=layer(element('SECTION',{visible:false}));
  assert.equal(topDismissLayer([current,closed,removed,hidden]),current);
  const later=layer(element());
  assert.equal(topDismissLayer([current,later]),later);
});
