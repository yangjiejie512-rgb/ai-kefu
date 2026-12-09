import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createTrainingConsult} from '../server/training-consult.mjs';

const valid=()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'已整理成待确认草案，请核对后启用。',proposals:[{type:'guidance',title:'先理解问题',content:'先结合当前问题和未完成的上下文判断。'}]})}}]});
function fixture(t,fetchImpl){const db=openStore(':memory:',false);t.after(()=>db.close());return {db,consult:createTrainingConsult({db,getKey:()=> 'synthetic-training-key',fetchImpl,sleep:async()=>{}})};}

for(const kind of ['network','rate-limit','server','invalid-json','truncated'])test('one bounded automatic training recovery: '+kind,async t=>{
  let calls=0;const f=fixture(t,async(_url,options)=>{calls++;assert.equal(options.redirect,'error');if(calls===2){assert.match(JSON.parse(JSON.parse(options.body).messages[1].content).note,/重新完整整理/);return valid();}
    if(kind==='network')throw Error('PRIVATE-network-stack');
    if(kind==='rate-limit')return new Response('rate limit',{status:429});
    if(kind==='server')return new Response('PRIVATE-provider-stack',{status:503});
    return Response.json({choices:[{finish_reason:kind==='truncated'?'length':'stop',message:{content:'{unfinished-json'}}]});
  });
  const settings=f.db.prepare('SELECT value FROM settings').get().value;
  const result=await f.consult({messages:[{role:'user',content:'刚才回答错了，先判断问题再回答。'}]});
  assert.equal(calls,2);assert.equal(result.recoveredAfterRetry,true);assert.equal(result.proposals.length,1);assert.equal(f.db.prepare('SELECT value FROM settings').get().value,settings);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|synthetic-training-key|已修复|已生效/);
});

for(const [status,body,expected] of [[401,'PRIVATE-key','密钥'],[403,'PRIVATE-authorization','权限'],[400,'PRIVATE-bad-request','暂时未正常返回'],[429,'{"error":{"code":"Arrearage"}}','余额'],[402,'insufficient_quota','计费']])test('permanent training configuration/billing failures do not retry: '+status+' '+expected,async t=>{
  let calls=0;const f=fixture(t,async()=>{calls++;return new Response(body,{status});});
  await assert.rejects(f.consult(),error=>error.status===502&&error.message.includes(expected)&&!/PRIVATE|synthetic-training-key/.test(error.message));assert.equal(calls,1);
});

test('persistent transient failure stops after two attempts and never edits settings or approves a rule',async t=>{
  let calls=0;const f=fixture(t,async()=>{calls++;throw Error('PRIVATE-network-URL');});
  await assert.rejects(f.consult(),error=>error.status===502&&/未启用任何新约定/.test(error.message)&&!/PRIVATE/.test(error.message));assert.equal(calls,2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
