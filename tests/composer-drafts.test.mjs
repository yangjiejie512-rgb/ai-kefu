import test from 'node:test';
import assert from 'node:assert/strict';
import {createComposerDraftStore,cleanComposerDraft} from '../src/composer-drafts.mjs';

function tab(){const data=new Map();return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key),data};}
test('drafts restore after reopening a conversation or rebuilding the store and stay isolated by employee and buyer',()=>{
  const storage=tab(),first=createComposerDraftStore({actorId:'staff-one',storage});
  const value={text:'给买家确认尺码',images:[{id:'image-1',name:'尺码.png',kind:'image',bytes:123}],quote:{id:'msg-1',body:'买家问题'},productCard:{id:'10001797963132',title:'棉服'}};
  first.save('buyer-a',value);first.save('buyer-b',{text:'另一段会话'});
  assert.deepEqual(createComposerDraftStore({actorId:'staff-one',storage}).load('buyer-a'),value);
  assert.equal(first.load('buyer-b').text,'另一段会话');
  assert.equal(createComposerDraftStore({actorId:'staff-two',storage}).load('buyer-a').text,'');
  first.remove('buyer-a');assert.equal(first.load('buyer-a').text,'');assert.equal(first.load('buyer-b').text,'另一段会话');
});
test('draft storage is bounded and strips file contents, URLs, credentials and unknown fields',()=>{
  const cleaned=cleanComposerDraft({text:'x'.repeat(3000),password:'secret',images:[{id:'asset',name:'file',kind:'file',bytes:4,dataUrl:'secret-file',apiKey:'secret'}],quote:{id:'m',body:'z'.repeat(200),token:'secret'},productCard:{id:'p',title:'商品',url:'https://example.com/secret'}});
  assert.equal(cleaned.text.length,2000);assert.equal(cleaned.quote.body.length,120);
  assert.ok(!JSON.stringify(cleaned).includes('secret'));assert.deepEqual(Object.keys(cleaned.images[0]),['id','name','kind','bytes']);
});
test('expired drafts are removed and an empty draft clears persisted text',()=>{
  const storage=tab();let time=100;const store=createComposerDraftStore({actorId:'staff-expiry',storage,clock:()=>time});
  store.save('buyer',{text:'草稿'});time+=12*60*60*1000+1;
  assert.equal(store.load('buyer').text,'');assert.equal(storage.data.size,0);
  store.save('buyer',{text:'新草稿'});store.save('buyer',{text:''});assert.equal(storage.data.size,0);
});
test('storage errors and malformed tab data cannot stop composing, invalid identities never persist',()=>{
  const broken={getItem(){throw Error('denied');},setItem(){throw Error('quota');},removeItem(){throw Error('denied');}};
  const store=createComposerDraftStore({actorId:'staff-blocked',storage:broken});store.save('buyer',{text:'未发送'});assert.equal(store.load('buyer').text,'未发送');
  const noIdentity=createComposerDraftStore({actorId:null,storage:broken});noIdentity.save('buyer',{text:'secret'});assert.equal(noIdentity.load('buyer').text,'');
  assert.deepEqual(cleanComposerDraft({images:[{id:'../file'}],quote:{id:'<script>'},productCard:{id:'https://bad'}}),{text:'',images:[],quote:null,productCard:null});
});
