import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';

const url=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const reactUrl=import.meta.resolve('react');
async function load(react=reactUrl){
  let code=(await transformWithOxc(await readFile(new URL('../src/MessageSendControl.jsx',import.meta.url),'utf8'),'MessageSendControl.jsx',{jsx:{runtime:'classic'}})).code;
  code=code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
  code=code.replace(/from\s*(['"])react\1/g,'from '+JSON.stringify(react));
  return import(url(code));
}
const real=await load(),staff={id:'staff-one',role:'support'};
const message=(changes={})=>({id:'outbound-one',role:'human',meta:{remote:true,delivery:'queued',senderUserId:staff.id,sendCancellationVersion:1,...changes}});
const hookUrl=url(`import React from ${JSON.stringify(reactUrl)};
let slots=[],cursor=0,effects=[];
export function useState(value){const i=cursor++;if(!(i in slots))slots[i]=value;return[slots[i],next=>{slots[i]=typeof next==='function'?next(slots[i]):next;}];}
export function useRef(value){const i=cursor++;if(!(i in slots))slots[i]={current:value};return slots[i];}
export function useEffect(effect,deps){const i=cursor++,prior=slots[i];if(!prior||deps.some((v,n)=>v!==prior.deps[n]))effects.push(()=>{prior?.cleanup?.();slots[i]={deps,cleanup:effect()};});}
export function reset(){slots=[];cursor=0;effects=[];}
export function render(component,props){cursor=0;const tree=component(props);const jobs=effects;effects=[];jobs.forEach(job=>job());return tree;}
export default React;`);
const hooks=await import(hookUrl),events=await load(hookUrl);
const nodes=node=>Array.isArray(node)?node.flatMap(nodes):React.isValidElement(node)?[node,...nodes(node.props.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):React.isValidElement(node)?text(node.props.children):node==null||typeof node==='boolean'?'':String(node);
const button=tree=>nodes(tree).find(node=>node.type==='button');

test('only definitely unsubmitted human messages from the current sender expose cancellation',()=>{
  assert.equal(real.messageSendControlState(message(),staff).kind,'cancellable');
  assert.equal(real.messageSendControlState(message(),{id:'owner',role:'owner'}).kind,'cancellable');
  for(const meta of [{senderUserId:'another-person'},{sendCancellationVersion:undefined},{sendAttemptStartedAt:'2026-12-05T03:00:00Z'},{delivery:'sent'},{delivery:'failed'}]){
    assert.equal(real.messageSendControlState(message(meta),staff).kind,'explanation');
  }
  assert.equal(real.messageSendControlState({...message(),role:'assistant'},staff).kind,'explanation');
  assert.equal(real.messageSendControlState({...message(),role:'buyer'},staff),null);
  assert.equal(real.messageSendControlState(message({remote:false}),staff),null);
  assert.equal(real.messageSendControlState(message({delivery:'cancelled'}),staff).kind,'cancelled');
});

test('actual SSR distinguishes cancelling an unsent message from explaining the platform recall limitation',()=>{
  const render=value=>renderToStaticMarkup(React.createElement(real.default,{message:value,conversationId:'chat-one',actor:staff,api:()=>assert.fail('render must not call an API')}));
  assert.match(render(message()),/>取消发送<\/button>/);
  const sent=render(message({delivery:'sent'}));assert.match(sent,/>撤回说明<\/button>/);assert.doesNotMatch(sent,/撤回成功|已取消发送/);
  assert.match(render(message({delivery:'cancelled',cancelSource:'manual'})),/已取消发送，未提交微信/);
  assert.equal(render({...message(),role:'buyer'}),'');
});

test('production click handlers coalesce double clicks and show a confirmed cancellation before background refresh finishes',async()=>{
  hooks.reset();const calls=[];let resolve,refreshes=0;
  const props={message:message(),conversationId:'chat-one',actor:staff,api:(...args)=>{calls.push(args);return new Promise(done=>{resolve=done;});},onChanged:()=>{refreshes++;return new Promise(()=>{});}};
  let tree=hooks.render(events.default,props);
  const pending=button(tree).props.onClick();await button(tree).props.onClick();assert.equal(calls.length,1);
  assert.deepEqual(calls[0],['/conversations/chat-one/messages/outbound-one/cancel-send','POST',{}]);
  tree=hooks.render(events.default,props);assert.equal(button(tree).props.disabled,true);
  resolve({ok:true,cancelled:true,platformRecalled:false});await pending;await Promise.resolve();
  tree=hooks.render(events.default,props);assert.match(text(tree),/已取消发送，未提交微信/);assert.equal(button(tree),undefined);assert.equal(refreshes,1);
});

test('an uncertain response or server rejection never becomes a successful cancellation',async()=>{
  for(const value of [{ok:true},new Error('这条消息已经开始发送')]){
    hooks.reset();const props={message:message(),conversationId:'chat-one',actor:staff,api:async()=>{if(value instanceof Error)throw value;return value;}};
    const tree=hooks.render(events.default,props);await button(tree).props.onClick();
    const final=hooks.render(events.default,props);assert.ok(nodes(final).some(node=>node.props.role==='alert'));assert.doesNotMatch(text(final),/已取消发送，未提交微信/);
  }
});

test('switching chats discards a late cancellation result and disabled controls cannot submit',async()=>{
  hooks.reset();let resolve,calls=0,refreshes=0;
  const props={message:message(),conversationId:'chat-one',actor:staff,api:()=>{calls++;return new Promise(done=>{resolve=done;});},onChanged:()=>refreshes++};
  let tree=hooks.render(events.default,{...props,disabled:true});await button(tree).props.onClick();assert.equal(calls,0);
  tree=hooks.render(events.default,props);const pending=button(tree).props.onClick();assert.equal(calls,1);
  const other={...props,message:{...message(),id:'outbound-two'},conversationId:'chat-two'};
  hooks.render(events.default,other);resolve({cancelled:true,platformRecalled:false});await pending;
  tree=hooks.render(events.default,other);assert.equal(text(button(tree)),'取消发送');assert.equal(refreshes,0);
});

test('the recall explanation performs no write and never hides or rewrites a sent message',()=>{
  hooks.reset();const sent=message({delivery:'sent'}),before=structuredClone(sent);
  const props={message:sent,conversationId:'chat-one',actor:staff,api:()=>assert.fail('recall explanation is not a platform API')};
  let tree=hooks.render(events.default,props);button(tree).props.onClick();tree=hooks.render(events.default,props);
  assert.match(text(tree),/不能撤回已经提交微信的消息/);assert.deepEqual(sent,before);
});
