import test from 'node:test';
import assert from 'node:assert/strict';
import {createDuplicateConfirmationQueue,withDuplicateConfirmation} from '../src/duplicate-confirmation.mjs';
const duplicate=(token,overrides={})=>{const error=new Error('duplicate');error.code='DUPLICATE_CONTENT';error.details={duplicates:[{id:'same',title:'相同标题'}],duplicateCount:1,confirmationToken:token,...overrides};return error;};

test('an explicit continue retries only the reviewed body with its server token and preserves request options',async()=>{
  const calls=[],body={title:'尺码',body:'M码胸围105'},options={timeoutMs:120000};let reviews=0;
  const api=withDuplicateConfirmation(async(...args)=>{calls.push(args);if(calls.length===1)throw duplicate('signed-review');return {id:'saved'};},{confirm:async details=>{reviews++;assert.equal(details.confirmationToken,'signed-review');return true;}});
  assert.deepEqual(await api('/knowledge','POST',body,options),{id:'saved'});assert.equal(reviews,1);assert.equal(calls.length,2);assert.deepEqual(calls[1],[ '/knowledge','POST',{...body,duplicationConfirmation:'signed-review'},options ]);assert.equal(Object.hasOwn(body,'duplicationConfirmation'),false);
});

test('cancel leaves the write unsent and surfaces a distinct cancellation without treating it as a success',async()=>{
  let calls=0;const api=withDuplicateConfirmation(async()=>{calls++;throw duplicate('review');},{confirm:async()=>false});
  await assert.rejects(api('/fixed-replies','PUT',{keywords:['你好']}),error=>error.code==='DUPLICATE_CANCELLED');assert.equal(calls,1);
});

test('a concurrent duplicate change shows a fresh review rather than auto-approving the next token',async()=>{
  const reviews=[],sent=[];const api=withDuplicateConfirmation(async(path,method,body)=>{sent.push(body);if(sent.length<3){const error=duplicate('token-'+sent.length);error.details={details:error.details};throw error;}return {ok:true};},{confirm:async details=>{reviews.push(details.confirmationToken);return true;}});
  await api('/knowledge/k','PUT',{title:'重复'});assert.deepEqual(reviews,['token-1','token-2']);assert.equal(sent[1].duplicationConfirmation,'token-1');assert.equal(sent[2].duplicationConfirmation,'token-2');
});

test('ordinary failures, malformed warnings and reads never invoke a save confirmation',async()=>{
  let reviews=0;const api=withDuplicateConfirmation(async()=>{throw duplicate('review');},{confirm:async()=>{reviews++;return true;}});
  await assert.rejects(api('/knowledge','GET'),error=>error.code==='DUPLICATE_CONTENT');
  const invalid=withDuplicateConfirmation(async()=>{throw new Error('network');},{confirm:async()=>{reviews++;return true;}});
  await assert.rejects(invalid('/knowledge','POST',{}),/network/);assert.equal(reviews,0);
});

test('queued confirmations belong to their exact request and cancellation releases all pending editors',async()=>{
  const queue=createDuplicateConfirmationQueue(),unsubscribe=queue.subscribe(()=>{});
  const first=queue.request({confirmationToken:'first'}),firstId=queue.snapshot().id,second=queue.request({confirmationToken:'second'});
  assert.equal(queue.snapshot().details.confirmationToken,'first');assert.equal(queue.settle(Symbol('wrong'),true),false);assert.equal(queue.settle(firstId,true),true);assert.equal(await first,true);
  const secondId=queue.snapshot().id;assert.equal(queue.snapshot().details.confirmationToken,'second');assert.equal(queue.settle(firstId,true),false);queue.cancelAll();assert.equal(await second,false);assert.equal(queue.snapshot(),null);assert.equal(queue.settle(secondId,true),false);unsubscribe();
  await assert.rejects(queue.request({}),/尚未就绪/);
});
