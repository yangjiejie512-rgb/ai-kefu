import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createTrainingConsult} from '../server/training-consult.mjs';

test('training consult includes extracted table rows and reading limits while omitting raw uploads and private descriptor fields',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());let body;
  const consult=createTrainingConsult({db,getKey:()=> 'synthetic-key',fetchImpl:async(url,options)=>{body=JSON.parse(options.body);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'根据尺码资料已整理草案，请核对。',proposals:[]})}}]});}});
  await consult({messages:[{role:'user',content:'学习这张表',attachments:[{name:'尺码.xlsx',kind:'table',text:'工作表：外套\n商品ID 1000179963132\nM 胸围105cm 建议体重90-110斤',warnings:['另一个工作表未读取'],truncated:true,coverage:{sheetsRead:1,sheetsTotal:2},data:'PRIVATE-RAW-DATA',createdBy:'PRIVATE-OWNER'}]}]});
  const evidence=JSON.parse(body.messages[1].content).history[0].attachments[0];
  assert.match(evidence.text,/1000179963132/);assert.match(evidence.text,/90-110斤/);assert.equal(evidence.truncated,true);assert.match(evidence.warnings[0],/未读取/);
  assert.doesNotMatch(JSON.stringify(body),/PRIVATE-RAW|PRIVATE-OWNER/);assert.match(body.messages[0].content,/不能声称读完原文件/);
});
test('one 24000-character budget prioritizes recent attachment text and labels omitted earlier content',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());let data;
  const consult=createTrainingConsult({db,getKey:()=> 'synthetic-key',fetchImpl:async(url,options)=>{data=JSON.parse(JSON.parse(options.body).messages[1].content);return Response.json({choices:[{finish_reason:'stop',message:{content:'{"reply":"请核对部分资料。","proposals":[]}'}}]});}});
  await consult({messages:[{role:'user',content:'旧文件',attachments:[{name:'old.txt',text:'A'.repeat(20000)}]},{role:'assistant',content:'已收到'},{role:'user',content:'新文件',attachments:[{name:'new.txt',text:'B'.repeat(20000)}]}]});
  const old=data.history[0].attachments[0],recent=data.history[2].attachments[0];
  assert.equal(recent.text.length,20000);assert.equal(old.text.length,4000);assert.equal(old.truncated,true);assert.match(old.warnings[0],/仅部分提供/);assert.equal(old.text.length+recent.text.length,24000);
});
