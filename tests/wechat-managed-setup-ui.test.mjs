import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformWithOxc} from 'vite';
import React from 'react';

const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const hookUrl=moduleUrl(`import React from ${JSON.stringify(import.meta.resolve('react'))};
let values=[],cursor=0;
export function useState(initial){const index=cursor++;if(!(index in values))values[index]=initial;return[values[index],next=>{values[index]=typeof next==='function'?next(values[index]):next;}];}
export function reset(){values=[];cursor=0;}
export function render(component,props){cursor=0;return component(props);}
export default React;`);
const hooks=await import(hookUrl);
const code=(await transformWithOxc(await readFile(new URL('../src/WeChatSetup.jsx',import.meta.url),'utf8'),'WeChatSetup.jsx',{jsx:{runtime:'classic'}})).code;
const WeChatSetup=(await import(moduleUrl(code.replace(/from\s*["']react["']/,`from ${JSON.stringify(hookUrl)}`)))).default;
function nodes(tree){if(!React.isValidElement(tree))return[];return[tree,...React.Children.toArray(tree.props.children).flatMap(nodes)];}
const text=tree=>typeof tree==='string'?tree:React.isValidElement(tree)?React.Children.toArray(tree.props.children).map(text).join(''):'';
const button=(tree,label)=>nodes(tree).find(node=>node.type==='button'&&text(node)===label);
const input=(tree,label)=>nodes(tree).find(node=>node.type==='label'&&text(node).startsWith(label))?.props.children;
function field(tree,label){return React.Children.toArray(input(tree,label)).find(node=>node.type==='input');}
async function fixture({enabled=false,managedError}={}){
  hooks.reset();const calls=[];let changed=0;
  const saved={appId:'wx0123456789abcdef',relayUrl:'https://legacy.example.com',callbackUrl:'https://legacy.example.com/wechat/callback',enabled,hasSecret:true,callbackToken:'fixture-token',aesKey:'fixture-key',relayToken:'fixture-relay'};
  const props={accounts:[{id:'shop',name:'本店',platform:'wechat'}],api:async(path,method,body)=>{
    calls.push({path,method,body});
    if(path.endsWith('/setup'))return saved;
    if(path.endsWith('/managed-options')){
      if(managedError)throw Error(managedError);
      return{relayUrl:'http://127.0.0.1:4318',callbackUrl:'https://support.example.com/wechat/callback'};
    }
    assert.fail('managed address selection must not save, rotate tokens, verify or enable');
  },onChanged:async()=>{changed++;},onOpenAccount:()=>{}};
  const render=()=>hooks.render(WeChatSetup,props);
  await nodes(render()).find(node=>node.type==='select').props.onChange({target:{value:'shop'}});
  return{render,calls,changed:()=>changed};
}

test('self-service address selection preserves unsaved AppID and AppSecret and asks the owner to save and verify',async()=>{
  const f=await fixture();let tree=f.render();
  field(tree,'小店 AppID').props.onChange({target:{value:'wxfedcba9876543210'}});
  field(tree,'AppSecret').props.onChange({target:{value:'unsaved-secret-stays-in-form'}});
  tree=f.render();assert.equal(button(tree,'使用本服务器接入').props.disabled,false);
  await button(tree,'使用本服务器接入').props.onClick();tree=f.render();
  assert.equal(field(tree,'小店 AppID').props.value,'wxfedcba9876543210');
  assert.equal(field(tree,'AppSecret').props.value,'unsaved-secret-stays-in-form');
  assert.equal(field(tree,'加密中继地址').props.value,'http://127.0.0.1:4318');
  assert.equal(field(tree,'微信消息回调地址').props.value,'https://support.example.com/wechat/callback');
  assert.deepEqual(f.calls.map(call=>call.path),['/wechat/shop/setup','/wechat/shop/managed-options']);assert.equal(f.changed(),0);
  const notice=nodes(tree).find(node=>node.props.className==='training-success');
  assert.match(text(notice),/尚未保存或启用/);assert.match(text(notice),/保存.*验证.*复制本店.*超级管理员.*切换.*收发消息测试/);
});

test('missing multi-store receiver leaves all edited form values intact and shows the administrator action',async()=>{
  const message='请联系管理员启用新版多店接收服务';
  const f=await fixture({managedError:message});let tree=f.render();
  for(const [label,value] of [['小店 AppID','wxfedcba9876543210'],['AppSecret','unsaved-secret'],['加密中继地址','https://custom.example.com'],['微信消息回调地址','https://custom.example.com/wechat/callback']])field(tree,label).props.onChange({target:{value}});
  tree=f.render();await button(tree,'使用本服务器接入').props.onClick();tree=f.render();
  assert.equal(field(tree,'小店 AppID').props.value,'wxfedcba9876543210');assert.equal(field(tree,'AppSecret').props.value,'unsaved-secret');
  assert.equal(field(tree,'加密中继地址').props.value,'https://custom.example.com');assert.equal(field(tree,'微信消息回调地址').props.value,'https://custom.example.com/wechat/callback');
  assert.ok(nodes(tree).some(node=>node.props.role==='alert'&&text(node)===message));assert.equal(f.changed(),0);
});

test('enabled reception disables the self-service address button',async()=>{
  const f=await fixture({enabled:true}),tree=f.render();
  assert.equal(button(tree,'使用本服务器接入').props.disabled,true);
  assert.deepEqual(f.calls.map(call=>call.path),['/wechat/shop/setup']);
});
