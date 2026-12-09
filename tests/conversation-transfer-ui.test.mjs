import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';

const sourceFile=new URL('../src/ConversationTransfer.jsx',import.meta.url);
const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const reactUrl=import.meta.resolve('react');
const dismissUrl=moduleUrl('export function useOutsideDismiss(){}');
async function load(react){
  let code=(await transformWithOxc(await readFile(sourceFile,'utf8'),'ConversationTransfer.jsx',{jsx:{runtime:'classic'}})).code;
  code=code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
  code=code.replace(/from\s*(['"])([^'"]+)\1/g,(_,quote,link)=>'from '+JSON.stringify(link==='react'?react:link==='./use-outside-dismiss.mjs'?dismissUrl:link.startsWith('.')?new URL(link,sourceFile).href:import.meta.resolve(link)));
  return (await import(moduleUrl(code))).default;
}

const hooksUrl=moduleUrl('import React from '+JSON.stringify(reactUrl)+';\n'+
  'let slots=[],cursor=0,effects=[];\n'+
  'export function useState(value){const i=cursor++;if(!(i in slots))slots[i]=value;return[slots[i],next=>{slots[i]=typeof next==="function"?next(slots[i]):next;}];}\n'+
  'export function useRef(value){const i=cursor++;if(!(i in slots))slots[i]={current:value};return slots[i];}\n'+
  'export function useId(){return "id-"+cursor++;}\n'+
  'export function useEffect(effect,deps){const i=cursor++,prior=slots[i];if(!prior||deps.some((v,n)=>v!==prior.deps[n]))effects.push(()=>{prior?.cleanup?.();slots[i]={deps,cleanup:effect()};});}\n'+
  'export function reset(){slots.forEach(slot=>slot?.cleanup?.());slots=[];cursor=0;effects=[];}\n'+
  'export function render(component,props){cursor=0;const tree=component(props);const jobs=effects;effects=[];jobs.forEach(job=>job());return tree;}\n'+
  'export default React;');

const production=await load(reactUrl),component=await load(hooksUrl),hooks=await import(hooksUrl);
const actor={id:'one',role:'support'};
const conversation={id:'chat-1',assigned_user_id:actor.id,mode:'human',assignment_state:'active',assignment_version:6};
const agents=[
  {id:'one',displayName:'本人',status:'online'},
  {id:'two',displayName:'客服乙',status:'online'},
  {id:'three',displayName:'客服丙',status:'away'},
  {id:'four',displayName:'已断开',status:'offline',receptionStatus:'online'},
  {id:'five',displayName:'已停用',status:'online',disabled:true},
];
const props={conversation,actor,agents,api:()=>assert.fail('Unexpected API call')};
const receipt={assigned_user_id:'two',assignment_state:'waiting',assignment_kind:'transfer',assignment_version:7};
const nodes=node=>Array.isArray(node)?node.flatMap(nodes):React.isValidElement(node)?[node,...nodes(node.props.children)]:[];
const node=(tree,type)=>nodes(tree).find(element=>element.type===type);
const text=tree=>Array.isArray(tree)?tree.map(text).join(''):React.isValidElement(tree)?text(tree.props.children):typeof tree==='string'?tree:'';
const render=input=>hooks.render(component,input);
const event={preventDefault(){}};
function choose(input,target='two'){
  node(render(input),'button').props.onClick();
  node(render(input),'select').props.onChange({target:{value:target}});
  return node(render(input),'form');
}

test('the transfer entry applies to the current human assignment only',()=>{
  const view=changes=>renderToStaticMarkup(React.createElement(production,{...props,...changes}));
  assert.match(view(),/转交会话/);
  assert.match(view({actor:{id:'one',role:'owner'}}),/转交会话/);
  assert.match(view({conversation:{...conversation,assignment_state:'waiting'}}),/转交会话/);
  assert.equal(view({conversation:{...conversation,mode:'ai'}}),'');
  assert.equal(view({conversation:{...conversation,assignment_state:'resolved'}}),'');
  assert.equal(view({actor:{id:'three',role:'owner'}}),'');
  assert.equal(view({actor:{...actor,legacyLocal:true}}),'');
});

test('the opened picker lists connected colleagues and gives an empty state when applicable',()=>{
  for(const team of [agents,agents.slice(0,1)]){
    hooks.reset();
    const config={...props,agents:team};
    node(render(config),'button').props.onClick();
    const tree=render(config);
    const options=nodes(tree).filter(element=>element.type==='option').map(element=>[element.props.value,text(element)]);
    if(team.length>1)assert.deepEqual(options,[['','选择接待客服'],['two','客服乙 · 在线'],['three','客服丙 · 挂机']]);
    else{
      assert.deepEqual(options,[]);
      assert.match(text(tree),/暂无在线或挂机的其他客服/);
      assert.equal(nodes(tree).find(element=>element.props.type==='submit').props.disabled,true);
    }
  }
});

test('a transfer sends exactly one versioned request and closes on confirmed assignment',async()=>{
  hooks.reset();
  const calls=[],dialogs=[];let resolve,refreshes=0;
  const config={...props,api:(...args)=>{calls.push(args);return new Promise(done=>{resolve=done;});},
    onChanged:()=>{refreshes++;},onDialogChange:value=>dialogs.push(value)};
  const form=choose(config);
  const pending=form.props.onSubmit(event);
  await form.props.onSubmit(event);
  assert.deepEqual(calls,[['/conversations/chat-1/assignment','POST',{action:'transfer',userId:'two',expectedVersion:6}]]);
  assert.match(text(render(config)),/正在转交/);
  resolve(receipt);await pending;
  const result=render(config);
  assert.match(text(result),/已转交给 客服乙/);
  assert.equal(node(result,'dialog'),undefined);
  assert.equal(node(result,'button'),undefined);
  assert.deepEqual(dialogs,[true,false]);
  assert.equal(refreshes,1);
  const returned=render({...config,conversation:{...conversation,assignment_version:8}});
  assert.doesNotMatch(text(returned),/已转交给/);
  assert.ok(node(returned,'button'));
});

test('a failed or unconfirmed transfer retains the picker and never announces success',async()=>{
  for(const reply of [new Error('会话分配已被其他人更新，请刷新后重试。'),{...receipt,assigned_user_id:'three'},{...receipt,assignment_version:6}]){
    hooks.reset();
    const config={...props,api:async()=>{if(reply instanceof Error)throw reply;return reply;},onChanged:()=>assert.fail('unconfirmed transfer')};
    await choose(config).props.onSubmit(event);
    const result=render(config);
    assert.ok(node(result,'dialog'));
    assert.match(text(nodes(result).find(element=>element.props.role==='alert')),reply instanceof Error?/其他人更新/:/暂未取得转交确认/);
    assert.doesNotMatch(text(result),/已转交给/);
    assert.equal(node(result,'select').props.value,'two');
  }
});

test('an assignee going offline during selection cannot receive the transfer',async()=>{
  hooks.reset();
  choose(props);
  const config={...props,agents:agents.map(agent=>agent.id==='two'?{...agent,status:'offline'}:agent)};
  const result=render(config);
  assert.equal(node(result,'select').props.value,'');
  assert.equal(nodes(result).find(element=>element.props.type==='submit').props.disabled,true);
  await node(result,'form').props.onSubmit(event);
});
