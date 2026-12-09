import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelConnections} from '../server/model-connections.mjs';

const key=id=>'synthetic-provider-'+id+'-key-123456789';
function fixture(){const saved={},stores=Object.fromEntries(['qwen','kimi','doubao'].map(id=>[id,{available:true,load:()=>saved[id]||null,save:value=>{saved[id]={apiKey:value};},clear:()=>{saved[id]={disabled:true};}}]));return {saved,stores};}
test('each vendor restores only its own saved credential and public status contains no key',()=>{
  const f=fixture();for(const id of Object.keys(f.stores))f.saved[id]={apiKey:key(id)};
  const connections=createModelConnections({stores:f.stores});for(const id of Object.keys(f.stores)){assert.equal(connections.key(id),key(id));assert.equal(connections.status(id).keySource,'encrypted');assert.ok(!JSON.stringify(connections.allStatus()).includes(key(id)));}
});
test('changing one provider preserves the other two and missing API key means keep saved value',()=>{
  const f=fixture(),connections=createModelConnections({stores:f.stores,apiKeys:{qwen:key('qwen'),kimi:key('kimi')}});
  const noChange=connections.prepare('kimi',{model:'new-model'});noChange.persist();noChange.activate();assert.equal(connections.key('kimi'),key('kimi'));
  const change=connections.prepare('doubao',{apiKey:key('doubao'),remember:true});change.persist();assert.equal(connections.key('doubao'),'');change.activate();assert.equal(connections.key('doubao'),key('doubao'));assert.equal(connections.key('qwen'),key('qwen'));assert.equal(connections.key('kimi'),key('kimi'));
  const clear=connections.prepare('kimi',{apiKey:''});clear.persist();clear.activate();assert.equal(connections.key('kimi'),'');assert.equal(connections.key('doubao'),key('doubao'));assert.equal(f.saved.kimi.disabled,true);
});
test('invalid parameters or failed persistence cannot change an active connection or expose errors',()=>{
  const f=fixture();f.stores.kimi.save=()=>{throw Error(key('kimi'));};const c=createModelConnections({stores:f.stores,apiKeys:{kimi:key('kimi')}});
  for(const input of [{apiKey:'short'},{apiKey:12},{apiKey:key('kimi'),remember:'yes'}])assert.throws(()=>c.prepare('kimi',input));
  const prepared=c.prepare('kimi',{apiKey:key('kimi')+'new',remember:true});assert.throws(()=>prepared.persist(),error=>error.status===500&&!error.message.includes(key('kimi')));assert.equal(c.key('kimi'),key('kimi'));
  assert.throws(()=>c.key('https://unknown.example'));
});
test('a damaged provider credential blocks only that provider and an explicit clear suppresses its old environment key',()=>{
  const f=fixture();f.saved.qwen={disabled:true};f.stores.kimi.load=()=>{throw Error('private-file-detail');};const c=createModelConnections({stores:f.stores,apiKeys:{qwen:key('qwen'),kimi:key('kimi'),doubao:key('doubao')}});
  assert.equal(c.key('qwen'),'');assert.equal(c.key('kimi'),'');assert.match(c.status('kimi').keyStorageWarning,/无法读取/);assert.equal(c.key('doubao'),key('doubao'));assert.ok(!JSON.stringify(c.allStatus()).includes('private-file-detail'));
});
