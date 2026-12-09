import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingHandoffs, workspaceHandoffs } from '../src/handoff-state.mjs';

const conversation={id:'a',buyer:'模拟买家',mode:'ai'};
const msg=(role,body,meta={},cid='a')=>({id:body,conversation_id:cid,role,body,meta});
const pending=(messages,conversations=[conversation])=>pendingHandoffs({conversations,messages});

test('only the receiving colleague sees a transfer reminder while ordinary handoff reminders remain available',()=>{
  const incoming={id:'transferred',buyer:'转交测试买家',mode:'human',assignment_state:'waiting',
    assignment_kind:'transfer',assigned_user_id:'receiving-agent',assignment_version:8};
  const unassigned={id:'unassigned',buyer:'待分配买家',mode:'human',assignment_state:'waiting',assignment_version:2};
  const data={conversations:[conversation,incoming,unassigned],messages:[msg('buyer','转人工')]};
  const recipient={id:'receiving-agent',role:'support'};
  const notifications=workspaceHandoffs(data,recipient);
  assert.deepEqual(notifications.map(item=>[item.id,item.kind]),[
    ['a','request'],['transferred','transfer'],['unassigned','request'],
  ]);
  assert.equal(notifications.find(item=>item.id==='transferred').messageId,'assignment-8');
  for(const actor of [{id:'previous-agent',role:'support'},{id:'other-owner',role:'owner'}]){
    assert.deepEqual(workspaceHandoffs(data,actor).map(item=>item.id),['a','unassigned']);
  }
  assert.deepEqual(workspaceHandoffs({...data,conversations:[{...incoming,assignment_state:'active'}]},recipient),[]);
});

test('explicit request alerts before the model runs, including with automatic replies disabled',()=>{
  for(const text of ['我想找人工客服','转人工','人工']){
    assert.equal(pending([msg('buyer',text)])[0].kind,'request');
  }
  assert.equal(pending([msg('buyer','你好，这件什么面料？')]).length,0);
});

test('an unresolved human request remains visible after follow-ups and AI responses',()=>{
  const state=pending([msg('buyer','转人工'),msg('assistant','请稍候',{action:'handoff',reason:'规则提示'}),msg('buyer','有人吗？'),msg('assistant','您好',{action:'answer'})]);
  assert.equal(state.length,1);assert.equal(state[0].reason,'买家明确要求人工客服');
});

test('takeover acknowledges the request and switching back to AI does not resurrect it',()=>{
  const messages=[msg('buyer','人工客服'),msg('system','人工已接管；尚未完成的 AI 草稿将被丢弃。'),msg('system','已交回 AI 测试模式。')];
  assert.equal(pending(messages).length,0);
  assert.equal(pending([...messages,msg('buyer','我想找人工客服')]).length,1);
});

test('human handling clears its own reminder without clearing another conversation',()=>{
  const state=pending([msg('buyer','转人工'),msg('buyer','转人工',{},'b'),msg('human','已处理')],[conversation,{...conversation,id:'b'}]);
  assert.deepEqual(state.map(c=>c.id),['b']);
  assert.equal(pending([msg('buyer','转人工')],[{...conversation,mode:'human'}]).length,0);
});

test('missing-knowledge handoffs also alert but ordinary model replies do not',()=>{
  assert.equal(pending([msg('assistant','请核实',{action:'handoff',reason:'没有已审核资料'})])[0].reason,'没有已审核资料');
  assert.equal(pending([msg('assistant','请提供尺码',{action:'clarify'})]).length,0);
});

test('a new AI answer clears only a soft handoff after it has actually been sent',()=>{
  const buyer=msg('buyer','你能做啥');
  const soft=msg('assistant','请稍等',{action:'handoff',handoffCategory:'manual',handoffBlocking:false,replyTo:buyer.id});
  const later=msg('buyer','运费险');
  assert.equal(pending([buyer,soft,later]).length,1);
  assert.equal(pending([buyer,soft,later,msg('assistant','有运费险',{action:'answer',remote:true,delivery:'queued'})]).length,1);
  assert.equal(pending([buyer,soft,later,msg('assistant','有运费险',{action:'answer',remote:true,delivery:'sent'})]).length,0);
  assert.equal(pending([buyer,soft,later,msg('assistant','有运费险',{action:'answer'})]).length,0);
  const legacy={...soft,meta:{action:'handoff',handoffCategory:'manual',replyTo:buyer.id}};
  assert.equal(pending([buyer,legacy,later,msg('assistant','有运费险',{action:'answer'})]).length,0);
});

test('a normal AI answer cannot dismiss required service or an explicit human request',()=>{
  for(const category of ['invoice','after-sales']){
    const buyer=msg('buyer','待处理问题');
    const wait=msg('assistant','请稍等',{action:'handoff',handoffCategory:category,replyTo:buyer.id});
    assert.equal(pending([buyer,wait,msg('assistant','有运费险',{action:'answer'})]).length,1);
  }
  const request=msg('buyer','找人工');
  const wait=msg('assistant','请稍等',{action:'handoff',handoffCategory:'manual',replyTo:request.id});
  assert.equal(pending([request,wait,msg('assistant','有运费险',{action:'answer'})]).length,1);
});

test('a handled human request does not make a later legacy soft handoff permanent',()=>{
  const buyer=msg('buyer','你能做啥');
  const soft=msg('assistant','请核实',{action:'handoff',handoffCategory:'manual',replyTo:buyer.id});
  const state=pending([msg('buyer','找人工'),msg('human','已处理'),buyer,soft,msg('assistant','有运费险',{action:'answer'})]);
  assert.equal(state.length,0);
});

test('old AI handoffs for threats or profanity no longer raise a reminder',()=>{
  for(const body of ['我让你全网都卖不了货','你个傻逼','你们人工客服都是废物']){
    const buyer=msg('buyer',body);
    for(const meta of [{action:'handoff',replyTo:buyer.id},{action:'handoff'}]){
      assert.deepEqual(pending([buyer,msg('assistant','请找人工客服',meta)]),[]);
    }
  }
});

test('ignoring an emotional handoff preserves an earlier unresolved request or actual issue',()=>{
  const emotion=msg('buyer','我让你全网都卖不了货');
  const emotionalReply=msg('assistant','请人工核实',{action:'handoff',replyTo:emotion.id});
  assert.equal(pending([msg('buyer','我要找人工客服'),emotion,emotionalReply])[0].kind,'request');
  const issue=msg('buyer','快递丢了，我要投诉赔偿');
  const issueReply=msg('assistant','需要核实这笔赔偿',{action:'handoff',replyTo:issue.id});
  assert.equal(pending([issue,issueReply,emotion,emotionalReply])[0].messageId,issueReply.id);
  assert.equal(pending([msg('buyer','你个傻逼，给我转人工')])[0].kind,'request');
});

test('required waiting reply refreshes an older unresolved reminder only after it has been saved',()=>{
  const request=msg('buyer','我要找人工客服');
  const buyer=msg('buyer','请帮我开发票');
  const before=pending([request,buyer]);
  assert.equal(before[0].messageId,request.id);
  const waiting=msg('assistant','请您稍等，发票问题需要人工处理',{
    action:'handoff',handoffCategory:'invoice',replyTo:buyer.id,
  });
  const after=pending([request,buyer,waiting]);
  assert.equal(after[0].messageId,waiting.id);
  assert.equal(after[0].kind,'required');
  assert.equal(after[0].handoffCategory,'invoice');
});
