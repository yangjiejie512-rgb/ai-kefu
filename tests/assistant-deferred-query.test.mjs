import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now}from'../server/store.mjs';
import {makePreview}from'../server/assistant.mjs';

const response=reply=>Response.json({choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]});
const waiting={action:'answer',answerScope:'general',conversationIntent:'shopping',knowledgeCoverage:'not-needed',fixedReplyId:null,actionSourceId:null,reply:'稍等，我帮您查一下物流，查好马上回复您。',reason:'准备查询',sourceIds:[]};
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO fixed_replies VALUES(?,?,?,?,?,?,?)').run('lookup-guide',JSON.stringify(['查询快递']),'可以在订单详情查看物流轨迹。','exact',1,now(),now());
  return db;
}

test('a model lookup promise is repaired to substantive approved guidance instead of a completed wait',async t=>{
  const db=fixture(t);let calls=0;
  const result=await makePreview({db,question:'帮我查下物流',apiKey:'synthetic-key',fetchImpl:async()=>{
    calls++;return response(calls===1?waiting:{...waiting,fixedReplyId:'lookup-guide',reply:'',reason:'使用已配置的查询指引'});
  }});
  assert.equal(calls,2);assert.equal(result.action,'answer');assert.equal(result.fixedReplyId,'lookup-guide');assert.match(result.reply,/订单详情.*物流轨迹/);
  assert.doesNotMatch(result.reply,/稍等|查好马上/);
});

for(const action of ['answer','clarify'])test('repeated model promises without a lookup result cannot become a customer-facing completed '+action,async t=>{
  const db=fixture(t);let calls=0;
  await assert.rejects(makePreview({db,question:'帮我查下物流',apiKey:'synthetic-key',fetchImpl:async()=>{calls++;return response({...waiting,action});}}),/等候查询|查询结果/);
  assert.equal(calls,2);
});
