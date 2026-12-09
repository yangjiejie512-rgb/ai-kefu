import test from 'node:test';
import assert from 'node:assert/strict';
import {enrichLegacyDeliveryMeta} from '../server/wechat/delivery-metadata.mjs';

const seconds=ms=>Math.floor(ms/1000);
const oldMeta=()=>({delivery:'failed',action:'handoff',reason:'发送失败：超过微信48小时回复窗口或5条消息限制，请人工处理。'});
const row=(id,role,createdAt,meta={remote:true},conversation_id='shop-conversation')=>({id,role,created_at:createdAt,meta,conversation_id});
test('old local restriction messages explain removal without mutating history or relabeling platform rejections',()=>{
  for(const deliveryBlock of ['reply-window','reply-quota','buyer-time-unavailable','reply-quota-unavailable']){
    const original={delivery:'failed',reason:'旧提示',wechatStage:'local-preflight',deliveryBlock},snapshot=JSON.stringify(original);
    const result=enrichLegacyDeliveryMeta(original);
    assert.match(result.reason,/本地限制现已移除/);assert.match(result.reason,/人工重试/);assert.equal(JSON.stringify(original),snapshot);
    assert.equal(result.wechatStage,'local-preflight');assert.equal(result.deliveryBlock,deliveryBlock);
  }
  const platform=enrichLegacyDeliveryMeta({delivery:'failed',reason:'平台拒绝',wechatStage:'send',deliveryBlock:'reply-window',wechatCode:10190009});
  assert.equal(platform.wechatSendStage,'send');assert.equal(platform.wechatErrorCode,10190009);assert.doesNotMatch(platform.reason,/限制现已移除/);
});
test('legacy expiry is inferred only from complete earlier conversation history, never later buyer activity or another shop',()=>{
  const original=oldMeta(),failed=row('failed','human','2026-11-28T05:12:29Z',original),prior=row('buyer','buyer','2026-11-25T13:46:08Z'),history=[prior,failed,row('new-buyer','buyer','2026-11-28T05:15:00Z'),row('other-buyer','buyer','2026-11-28T05:12:00Z',{remote:true},'other-conversation')];
  const snapshot=JSON.stringify(history),result=enrichLegacyDeliveryMeta(original,{message:failed,history,historyComplete:true});
  assert.equal(result.deliveryBlock,'reply-window');assert.equal(result.wechatStage,'historical-inference');assert.equal(result.lastBuyerTimeSource,'history-received-time-upper-bound');assert.match(result.reason,/48小时/);assert.doesNotMatch(result.reason,/5条/);assert.equal(result.remainingSlots,null);assert.equal(JSON.stringify(history),snapshot);assert.equal(original.deliveryBlock,undefined);
  assert.equal(enrichLegacyDeliveryMeta(original,{message:failed,history}),original);
  assert.equal(enrichLegacyDeliveryMeta(original,{message:failed,history:[],historyComplete:true}),original);
});
test('ambiguous old failures remain unknown and exact event times permit expiry proof at the real boundary',()=>{
  const original=oldMeta(),failed=row('failed','human','2026-11-28T05:12:29Z',original),recent=row('buyer','buyer','2026-11-28T05:10:00Z');
  const unknown=enrichLegacyDeliveryMeta(original,{message:failed,history:[recent,failed],historyComplete:true});assert.equal(unknown.deliveryBlock,'legacy-reply-limit-unknown');assert.equal(unknown.lastBuyerTime,null);
  const received=row('old','buyer','2026-11-26T05:12:00Z');
  assert.equal(enrichLegacyDeliveryMeta(original,{message:failed,history:[received,failed],historyComplete:true}).deliveryBlock,'legacy-reply-limit-unknown');
  received.meta.wechatBuyerTime=seconds(Date.parse('2026-11-26T05:12:00Z'));
  const exact=enrichLegacyDeliveryMeta(original,{message:failed,history:[received,failed],historyComplete:true});assert.equal(exact.deliveryBlock,'reply-window');assert.equal(exact.lastBuyerTimeSource,'history-platform-event');
});
