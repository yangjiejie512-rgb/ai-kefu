import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {readFile} from 'node:fs/promises';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';
import {CHAT_RETENTION_POLL_MS,chatRetentionHealthView,formatRetentionBytes,createChatRetentionResource,chatRetentionResource} from '../src/chat-retention-view.mjs';

const now=Date.parse('2026-12-05T04:00:00.000Z'),iso=offset=>new Date(now+offset).toISOString();
const receipt=()=>({format:1,checkedAt:iso(0),state:'enabled',
  policy:{calendarMonths:2,timezone:'Asia/Shanghai',scope:'ended-conversations',permanent:true,triggerDiskUsedPercent:80},
  capacity:{usedPercent:85,triggerPercent:80,checkedAt:iso(0)},
  schedule:{state:'enabled',nextRunAt:iso(3600000)},
  lastRun:{state:'complete',completedAt:iso(-60000),deletedMessages:120,deletedAttachments:3,protectedConversations:2},cutoffAt:'2026-10-05T04:00:00.000Z'});
const view=value=>chatRetentionHealthView(value,{now});

test('enabled cleanup requires a matching rolling two-calendar-month policy and a current real schedule',()=>{
  const result=view(receipt());assert.equal(result.state,'enabled');assert.equal(result.policyVerified,true);assert.equal(result.label,'自动清理已启用');
  assert.equal(result.cutoffAt,'2026-10-05T04:00:00.000Z');assert.equal(result.lastRun.deletedMessages,120);
  for(const change of [{calendarMonths:60},{calendarMonths:1},{timezone:'UTC'},{scope:'all-conversations'},{permanent:false},{triggerDiskUsedPercent:undefined},{triggerDiskUsedPercent:90}]){
    const value=receipt();value.policy={...value.policy,...change};const result=view(value);
    assert.equal(result.state,'unknown');assert.equal(result.scheduleState,'unknown');assert.match(result.reason,/范围.*核验/);
  }
  for(const schedule of [{state:'disabled'},{state:'unknown'},{state:'enabled'},{state:'enabled',nextRunAt:iso(-1)}]){
    const value=receipt();value.schedule=schedule;assert.equal(view(value).state,'unknown');
  }
});

test('79.99% is a normal skipped check while the exact 80% boundary is eligible for selective cleanup',()=>{
  const value=receipt();value.capacity.usedPercent=79.99;value.lastRun={state:'skipped',reason:'BELOW_THRESHOLD',completedAt:iso(-1000),deletedMessages:0,deletedAttachments:0,protectedConversations:0};
  const below=view(value);assert.equal(below.state,'enabled');assert.equal(below.capacity.thresholdReached,false);assert.equal(below.lastRun.state,'skipped');assert.match(below.lastRun.label,/未达到80%.*未清理/);assert.equal(below.reason,'');
  const at=view({...receipt(),capacity:{usedPercent:80,triggerPercent:80,checkedAt:iso(0)}});assert.equal(at.state,'enabled');assert.equal(at.capacity.thresholdReached,true);assert.match(at.capacity.label,/已达到80%/);
  const conflict=receipt();conflict.lastRun={...value.lastRun};assert.equal(view(conflict).state,'unknown');
  value.lastRun.deletedMessages=3;assert.equal(view(value).state,'unknown');
});

test('unverified capacity never becomes a healthy zero or confirms automatic cleanup',()=>{
  for(const usedPercent of [undefined,null,NaN,-1,101,'80',false]){
    const value=receipt();value.capacity.usedPercent=usedPercent;const result=view(value);
    assert.equal(result.state,'unknown');assert.equal(result.capacity.usedPercent,null);assert.equal(result.capacity.thresholdReached,null);
  }
  for(const capacity of [undefined,null,{usedPercent:85,triggerPercent:90,checkedAt:iso(0)},{usedPercent:85,triggerPercent:80,checkedAt:iso(-36*3600000-1)},{usedPercent:85,triggerPercent:80,checkedAt:iso(6*60000)}]){
    const result=view({...receipt(),capacity});assert.equal(result.state,'unknown');assert.equal(result.capacity.usedPercent,null);
  }
  const zero=view({...receipt(),capacity:{usedPercent:0,triggerPercent:80,checkedAt:iso(0)}});assert.equal(zero.capacity.usedPercent,0);assert.equal(zero.capacity.thresholdReached,false);
});

test('stale, future and malformed receipt dates cannot appear enabled or display a confirmed next run',()=>{
  for(const checkedAt of [iso(-36*3600000-1),iso(6*60000)]){
    const value=receipt();value.checkedAt=checkedAt;const result=view(value);
    assert.equal(result.state,'unknown');assert.equal(result.scheduleState,'unknown');assert.equal(result.nextRunAt,null);assert.match(result.reason,/状态已过期/);
  }
  for(const checkedAt of ['2026-02-30T04:00:00Z','2026-12-05 04:00:00','not a date',null])assert.throws(()=>view({...receipt(),checkedAt}),/未取得/);
  assert.throws(()=>view({...receipt(),format:2}),/未取得/);
});

test('disabled, blocked, running and missing results remain separate without raw server diagnostics',()=>{
  const value=receipt();value.state='blocked';value.reasonCode='OPERATION_BUSY';value.privatePath='/var/private/data';value.rawError='Token=PRIVATE_DIAGNOSTIC';
  const result=view(value);assert.equal(result.state,'blocked');assert.match(result.reason,/其他维护任务/);assert.doesNotMatch(JSON.stringify(result),/private|PRIVATE|Token/);
  assert.equal(view({...receipt(),state:'disabled',schedule:{state:'disabled'},lastRun:{state:'none'}}).label,'自动清理尚未启用');
  assert.equal(view({...receipt(),state:'running'}).label,'正在清理过期聊天');
  assert.equal(view({...receipt(),state:'unknown',reasonCode:'/var/PRIVATE_SECRET'}).label,'自动清理状态未确认');
  assert.equal(view({...receipt(),state:'unknown',reasonCode:'/var/PRIVATE_SECRET'}).reason.includes('PRIVATE'),false);
  assert.equal(view({...receipt(),lastRun:{state:'failed'}}).lastRun.label,'上次清理未完成');
});

test('partial or invalid counters never become a successful zero and byte claims require actual numeric evidence',()=>{
  for(const count of [undefined,null,-1,NaN,'120',Number.MAX_SAFE_INTEGER+1]){
    const value=receipt();value.lastRun.deletedMessages=count;const result=view(value);
    assert.equal(result.lastRun.deletedMessages,null);assert.equal(result.lastRun.state,'unknown');
  }
  const future=receipt();future.lastRun.completedAt=iso(6*60000);assert.equal(view(future).lastRun.state,'unknown');
  assert.equal(view(receipt()).lastRun.diskReclaimedBytes,null);
  assert.equal(view({...receipt(),lastRun:{...receipt().lastRun,diskReclaimedBytes:0}}).lastRun.diskReclaimedBytes,0);
  assert.equal(formatRetentionBytes(0),'0 B');assert.equal(formatRetentionBytes(1536),'1.5 KB');assert.equal(formatRetentionBytes(1024**2),'1 MB');assert.equal(formatRetentionBytes(1024**3),'1 GB');assert.equal(formatRetentionBytes(-1),'未取得');
});

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const fresh=()=>{const value=receipt();value.checkedAt=new Date().toISOString();value.capacity.checkedAt=value.checkedAt;value.schedule.nextRunAt=new Date(Date.now()+3600000).toISOString();value.lastRun.completedAt=new Date(Date.now()-60000).toISOString();return value;};
function timer(){let fire,started=0,stopped=0;return {setIntervalImpl(callback,ms){assert.equal(ms,CHAT_RETENTION_POLL_MS);fire=callback;return ++started;},clearIntervalImpl(){stopped++;fire=null;},fire:()=>fire?.(),counts:()=>({started,stopped})};}

test('owner status GETs coalesce, polling performs no writes and transport failure clears stale enabled output',async()=>{
  const timing=timer(),first=deferred(),second=deferred(),calls=[];
  const resource=createChatRetentionResource((...args)=>{calls.push(args);return calls.length===1?first.promise:second.promise;},timing);
  const stop=resource.subscribe(()=>{}),one=resource.refresh(),two=resource.refresh();assert.equal(one,two);await tick();
  assert.equal(calls.length,1);assert.equal(calls[0][0],'/system/chat-retention-health');assert.equal(calls[0][1],'GET');assert.equal(calls[0][2],undefined);
  first.resolve(fresh());await one;assert.equal(resource.getSnapshot().data.state,'enabled');timing.fire();await tick();second.reject(Error('PRIVATE_REMOTE_ERROR'));await tick();
  assert.equal(resource.getSnapshot().data,null);assert.match(resource.getSnapshot().error,/不能确认服务器已开启/);assert.doesNotMatch(resource.getSnapshot().error,/PRIVATE/);stop();assert.deepEqual(timing.counts(),{started:1,stopped:1});
});

test('unmounted owner status cannot be repopulated by a late response or restart a polling timer',async()=>{
  const timing=timer(),late=deferred(),calls=[],seen=[];
  const resource=createChatRetentionResource((...args)=>{calls.push(args);return late.promise;},timing);
  const stop=resource.subscribe(value=>seen.push(value));await tick();const signal=calls[0][3].signal;stop();const count=seen.length;
  assert.equal(signal.aborted,true);late.resolve(fresh());await tick();assert.equal(seen.length,count);assert.deepEqual(resource.getSnapshot(),{data:null,loading:false,error:''});assert.deepEqual(timing.counts(),{started:1,stopped:1});
  const api=()=>{};assert.equal(chatRetentionResource(api),chatRetentionResource(api));
});

const source=await readFile(new URL('../src/ChatRetention.jsx',import.meta.url),'utf8');
const transformed=await transformWithOxc(source,'ChatRetention.jsx',{jsx:{runtime:'classic'}});
const code=transformed.code.replace(/(['"])react\1/g,JSON.stringify(import.meta.resolve('react')))
  .replace(/(['"])lucide-react\1/g,JSON.stringify(import.meta.resolve('lucide-react')))
  .replace(/(['"])\.\/chat-timestamp\.mjs\1/g,JSON.stringify(new URL('../src/chat-timestamp.mjs',import.meta.url).href))
  .replace(/(['"])\.\/chat-retention-view\.mjs\1/g,JSON.stringify(new URL('../src/chat-retention-view.mjs',import.meta.url).href));
const {default:ChatRetention,ChatRetentionDetails}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));

test('the actual owner panel explains selective permanent cleanup without issuing a cleanup or configuration action',()=>{
  let requests=0;const html=renderToStaticMarkup(React.createElement(ChatRetention,{api:()=>{requests++;}}));
  assert.equal(requests,0);assert.match(html,/保留最近两个月/);assert.match(html,/未处理、待人工或有待发消息/);assert.match(html,/本次清理不生成归档/);assert.match(html,/不能确认清理已启用/);
  assert.match(html,/使用率达到80%才清理，低于80%不删除/);
  assert.doesNotMatch(html,/立即清理|保存设置|全部清空|type="submit"|<input|<textarea|<select/);
});

test('actual details render measured counters separately from disk recovery and do not claim unknown bytes were freed',()=>{
  const result=view(receipt()),html=renderToStaticMarkup(React.createElement(ChatRetentionDetails,{view:result}));
  assert.match(html,/120 条/);assert.match(html,/3 个/);assert.match(html,/2026\/10\/05 12:00/);assert.doesNotMatch(html,/已确认释放/);
  result.lastRun.diskReclaimedBytes=1024;const measured=renderToStaticMarkup(React.createElement(ChatRetentionDetails,{view:result}));assert.match(measured,/已确认释放/);assert.match(measured,/1 KB/);
  assert.match(measured,/85%/);assert.match(measured,/自动清理触发线/);
  const unknown=view({...receipt(),capacity:undefined}),unverified=renderToStaticMarkup(React.createElement(ChatRetentionDetails,{view:unknown}));assert.match(unverified,/待核实/);assert.doesNotMatch(unverified,/>0%</);
});
