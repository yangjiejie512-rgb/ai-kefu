import test from 'node:test';
import assert from 'node:assert/strict';
import {orderNoteSyncStatus} from '../shared/order-note-status.mjs';

const timestamp='2026-11-29T06:00:00.000Z';
const platform=(text='订单备注',extra={})=>({available:true,text,verifiedAt:timestamp,...extra});
const plan=(state='submitted',extra={})=>({state,text:'订单备注',result:{submission:'accepted'},...extra});
test('accepted receipts and legacy success labels cannot prove sync without a real readback',()=>{
  for(const state of ['submitted','saved','reconciled','unknown']){
    assert.equal(orderNoteSyncStatus({plan:plan(state)}).verified,false);
    assert.equal(orderNoteSyncStatus({plan:plan(state),platform:platform('旧备注')}).verified,false);
  }
});
test('a current matching readback verifies the platform note while explicitly leaving warehouse unconfirmed',()=>{
  for(const state of ['submitted','saved','reconciled','unknown']){
    const result=orderNoteSyncStatus({plan:plan(state),platform:platform()});
    assert.equal(result.verified,true);assert.match(result.title,/微信.*核实/);assert.match(result.message,/仓库/);
    assert.doesNotMatch(result.message,/仓库已(?:收到|接收|读)/);
  }
});
test('preview, execution and platform rejection are not green even if another actor saved matching text',()=>{
  for(const state of ['prepared','executing','failed','expired'])assert.equal(orderNoteSyncStatus({plan:plan(state),platform:platform()}).verified,false);
});
test('a later changed platform note supersedes a historical matched receipt',()=>{
  const receipt=plan('saved',{result:{submission:'accepted',verification:'matched',verifiedAt:timestamp}});
  assert.equal(orderNoteSyncStatus({plan:receipt}).verified,true);
  assert.equal(orderNoteSyncStatus({plan:receipt,platform:platform('后来修改的备注',{verifiedAt:'2026-11-29T06:01:00.000Z'})}).verified,false);
});
test('missing notes, unknown timestamps and unavailable platform snapshots never verify an empty clear',()=>{
  const cleared=plan('submitted',{text:''});
  for(const candidate of [{available:true,verifiedAt:timestamp},{text:'',verifiedAt:timestamp},{available:true,text:'',verifiedAt:'invalid'},{available:false,text:'',verifiedAt:timestamp}])assert.equal(orderNoteSyncStatus({plan:cleared,platform:candidate}).verified,false);
  assert.equal(orderNoteSyncStatus({plan:cleared,platform:platform('')}).verified,true);
});
