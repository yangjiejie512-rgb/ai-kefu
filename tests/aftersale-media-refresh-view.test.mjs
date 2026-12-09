import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {transformWithOxc} from 'vite';
import {aftersaleEvidenceMediaIdentity,platformAftersaleEvidence} from '../src/aftersale-detail-view.mjs';

const data=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const reactUrl=import.meta.resolve('react');
const hookUrl=data(`import React from ${JSON.stringify(reactUrl)};
let values=[],cursor=0,effects=[],pending=[];
export function useState(initial){const index=cursor++;if(!(index in values))values[index]=typeof initial==='function'?initial():initial;return[values[index],next=>{values[index]=typeof next==='function'?next(values[index]):next;}];}
export function useRef(initial){const index=cursor++;if(!(index in values))values[index]={current:initial};return values[index];}
export function useEffect(work,deps){const index=cursor++,previous=effects[index];if(!previous||deps.some((value,i)=>value!==previous.deps[i])){pending.push(()=>{previous?.cleanup?.();effects[index]={deps,cleanup:work()};});}}
export function render(component,props){cursor=0;return component(props);}
export function flush(){const tasks=pending;pending=[];for(const work of tasks)work();}
export function reset(){for(const effect of effects)effect?.cleanup?.();values=[];effects=[];pending=[];cursor=0;}
export default React;`);
const hooks=await import(hookUrl);
let code=(await transformWithOxc((await readFile(new URL('../src/AftersaleDetail.jsx',import.meta.url),'utf8'))+'\nexport {EvidenceMedia};','AftersaleDetail.jsx',{jsx:{runtime:'classic'}})).code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
const replacements={react:hookUrl,'lucide-react':data('export const AlertCircle=()=>null,Copy=()=>null,FileText=()=>null,ImagePlus=()=>null,LoaderCircle=()=>null,RefreshCw=()=>null,Truck=()=>null,Upload=()=>null,Video=()=>null,X=()=>null;'),'./BuyerMedia.jsx':data('export function ZoomableImage(){return null;}')};
for(const specifier of new Set([...code.matchAll(/from\s*(['"])([^'"]+)\1/g)].map(match=>match[2]))){const url=replacements[specifier]||new URL('../src/'+specifier,import.meta.url).href;code=code.replaceAll(JSON.stringify(specifier),JSON.stringify(url)).replaceAll("'"+specifier+"'",JSON.stringify(url));}
const {EvidenceMedia}=await import(data(code));
const nodes=value=>Array.isArray(value)?value.flatMap(nodes):React.isValidElement(value)?[value,...nodes(value.props.children)]:[];
const text=value=>Array.isArray(value)?value.map(text).join(''):React.isValidElement(value)?text(value.props.children):value==null?'':String(value);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const item=(changes={})=>({id:'11111111-1111-4111-8111-111111111111',mediaRevision:'a'.repeat(64),kind:'image',durationSeconds:null,previewAvailable:true,label:'合成平台凭证',...changes});
const photo=()=>new Blob(['synthetic verified bytes'],{type:'image/png'});

function fixture(t,api){
  hooks.reset();const created=[],revoked=[],originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL;
  URL.createObjectURL=value=>{const src='blob:isolated-'+(created.length+1);created.push({src,value});return src;};URL.revokeObjectURL=src=>revoked.push(src);
  t.after(()=>{hooks.reset();URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;});
  const initial={api,cid:'chat',scope:'shop:buyer:actor:order:case',transport:'platform',item:item()};
  const render=async(props=initial)=>{hooks.render(EvidenceMedia,props);hooks.flush();await flush();return hooks.render(EvidenceMedia,props);};
  return{initial,created,revoked,render};
}

test('media identities accept only opaque verified fingerprints and retain legacy ID fallback',()=>{
  const valid=item(),rows=platformAftersaleEvidence([valid]);assert.equal(rows[0].mediaRevision,valid.mediaRevision);
  assert.equal(aftersaleEvidenceMediaIdentity(rows[0],true),valid.mediaRevision);
  for(const bad of ['https://private.example/video?ticket=never-expose','not-a-fingerprint','A'.repeat(64),'a'.repeat(63)]){
    const row=platformAftersaleEvidence([item({mediaRevision:bad})])[0];assert.equal('mediaRevision'in row,false);assert.equal(aftersaleEvidenceMediaIdentity(row,true),row.id);
  }
  assert.equal(aftersaleEvidenceMediaIdentity(valid,false),valid.id);
});

for(const kind of ['image','video'])test('refreshing an unchanged '+kind+' source keeps the loaded preview and a retry reads the newest opaque reference',async t=>{
  const requests=[],f=fixture(t,async path=>{requests.push(path);return new Blob(['synthetic verified bytes'],{type:kind==='video'?'video/mp4':'image/png'});});
  f.initial.item=item({kind});
  if(kind==='video'){const idle=await f.render();assert.equal(requests.length,0);nodes(idle).find(node=>node.type==='button'&&text(node).includes('加载视频')).props.onClick();}
  let tree=await f.render();assert.equal(requests.length,1);assert.equal(f.created.length,1);
  assert.ok(nodes(tree).some(node=>node.props.src==='blob:isolated-1'));
  const fresh={...f.initial,item:item({kind,id:'22222222-2222-4222-8222-222222222222'})};
  tree=await f.render(fresh);assert.equal(requests.length,1);assert.equal(f.created.length,1);assert.deepEqual(f.revoked,[]);
  assert.equal(nodes(tree).find(node=>node.type==='article').props.id,'platform-evidence-'+fresh.item.id);
  nodes(tree).find(node=>node.props.src&&typeof node.props.onError==='function').props.onError();
  tree=hooks.render(EvidenceMedia,fresh);nodes(tree).find(node=>node.type==='button'&&text(node).includes('重新加载')).props.onClick();
  await f.render(fresh);assert.equal(requests.length,2);assert.ok(requests[1].endsWith(fresh.item.id));assert.deepEqual(f.revoked,['blob:isolated-1']);
});

test('changed media fingerprints release the old image and display only the newly loaded content',async t=>{
  const gate=Promise.withResolvers();let calls=0;
  const f=fixture(t,async()=>++calls===1?photo():gate.promise);await f.render();
  const changed={...f.initial,item:item({id:'33333333-3333-4333-8333-333333333333',mediaRevision:'b'.repeat(64)})};
  let tree=await f.render(changed);assert.deepEqual(f.revoked,['blob:isolated-1']);assert.equal(nodes(tree).some(node=>node.props.src),false);
  gate.resolve(photo());await flush();tree=hooks.render(EvidenceMedia,changed);
  assert.ok(nodes(tree).some(node=>node.props.src==='blob:isolated-2'));assert.equal(calls,2);
});

test('a late media response from an old conversation or actor scope cannot revive the previous preview',async t=>{
  const old=Promise.withResolvers(),fresh=Promise.withResolvers();let calls=0;
  const f=fixture(t,()=>++calls===1?old.promise:fresh.promise);await f.render();
  const changed={...f.initial,cid:'another-chat',scope:'shop:another-buyer:another-actor:order:case',item:item({id:'44444444-4444-4444-8444-444444444444',mediaRevision:'c'.repeat(64)})};
  await f.render(changed);old.resolve(photo());await flush();assert.equal(f.created.length,0);
  fresh.resolve(photo());await flush();const tree=hooks.render(EvidenceMedia,changed);
  assert.equal(f.created.length,1);assert.ok(nodes(tree).some(node=>node.props.src==='blob:isolated-1'));
});
