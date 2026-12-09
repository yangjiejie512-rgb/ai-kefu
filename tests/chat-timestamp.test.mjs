import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chatTimestamp} from '../src/chat-timestamp.mjs';

test('message timestamps include the recorded UTC+8 calendar date and minute',()=>{
  assert.deepEqual(chatTimestamp('2026-12-04T02:39:58.123Z'),{label:'2026/12/04 10:39',dateTime:'2026-12-04T02:39:58.123Z'});
  assert.deepEqual(chatTimestamp('2026-12-04T10:39:00+08:00'),{label:'2026/12/04 10:39',dateTime:'2026-12-04T02:39:00.000Z'});
});

test('the displayed date crosses midnight, months and years using UTC+8 rather than the browser timezone',()=>{
  assert.equal(chatTimestamp('2026-12-03T15:59:59Z').label,'2026/12/03 23:59');
  assert.equal(chatTimestamp('2026-12-03T16:00:00Z').label,'2026/12/04 00:00');
  assert.equal(chatTimestamp('2026-12-31T16:00:00Z').label,'2027/01/01 00:00');
  assert.equal(chatTimestamp('2024-02-29T23:30:00-08:00').label,'2024/03/01 15:30');
});

test('missing, ambiguous or impossible record timestamps never fabricate a current date',()=>{
  for(const value of [undefined,null,0,Date.now(),{},'','not a time','2026-12-04','2026-12-04T10:39:00','2026-02-30T10:39:00Z','2025-02-29T10:39:00Z','2026-13-04T10:39:00Z','2026-12-04T24:00:00Z','2026-12-04T10:60:00Z','2026-12-04T10:39:00+99:00']){
    assert.deepEqual(chatTimestamp(value),{label:'时间待核实',dateTime:undefined});
  }
});

test('colleagues in another system timezone see the same recorded Chinese business date',()=>{
  const moduleUrl=new URL('../src/chat-timestamp.mjs',import.meta.url).href;
  const script='import {chatTimestamp} from '+JSON.stringify(moduleUrl)+'; console.log(JSON.stringify(chatTimestamp("2026-12-03T16:00:00Z")));';
  const value=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,TZ:'America/Los_Angeles'},encoding:'utf8'}));
  assert.equal(value.label,'2026/12/04 00:00');assert.equal(value.dateTime,'2026-12-03T16:00:00.000Z');
});
