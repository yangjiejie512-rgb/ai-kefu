import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';

test('billing denial is identified without leaking upstream payloads or pretending to answer',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('facts','sample-cardigan','商品版型','这款为宽松版型。','版型','approved',now(),now());
  await assert.rejects(makePreview({db,productId:'sample-cardigan',question:'这款是什么版型？',apiKey:'synthetic',fetchImpl:async()=>Response.json({error:{code:'Arrearage',message:'PRIVATE-UPSTREAM-PAYLOAD'}},{status:400})}),error=>{
    assert.equal(error.status,502);assert.match(error.message,/余额|计费/);assert.doesNotMatch(error.message,/PRIVATE|UPSTREAM/);return true;
  });
});

test('unrecognized upstream error bodies remain private',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('facts','sample-cardigan','商品版型','这款为宽松版型。','版型','approved',now(),now());
  await assert.rejects(makePreview({db,productId:'sample-cardigan',question:'这款是什么版型？',apiKey:'synthetic',fetchImpl:async()=>Response.json({error:{code:'Unknown',message:'PRIVATE-KEY-SENTINEL'}},{status:400})}),error=>{
    assert.match(error.message,/模型服务返回异常/);assert.doesNotMatch(error.message,/PRIVATE|SENTINEL/);return true;
  });
});
