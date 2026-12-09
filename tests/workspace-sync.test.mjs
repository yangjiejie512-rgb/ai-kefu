import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeWorkspaceSnapshot,mergeConfirmedConversationSnapshot,createWorkspaceSync,reconcileWorkspaceMutation} from '../src/workspace-sync.mjs';

test('background snapshots retain unchanged settings and lists so local editors are not reset',()=>{
  const previous={settings:{brandTone:'自然'},accounts:[{id:'shop'}],conversations:[{id:'buyer',mode:'human'}],messages:[]};
  const next=structuredClone(previous);next.messages.push({id:'new-reply',role:'human'});
  const merged=mergeWorkspaceSnapshot(previous,next);
  assert.equal(merged.settings,previous.settings);assert.equal(merged.accounts,previous.accounts);assert.equal(merged.conversations,previous.conversations);assert.equal(merged.messages,next.messages);
});
test('another operator changes all shared bootstrap fields rather than just message data',()=>{
  const previous={settings:{brandTone:'自然'},accounts:[],knowledge:[],fixedReplies:[],seats:[],messages:[]};
  const next={...structuredClone(previous),settings:{brandTone:'耐心'},accounts:[{id:'new-shop'}],knowledge:[{id:'approved'}],fixedReplies:[{id:'greeting'}],seats:[{enabled:false}]};
  const merged=mergeWorkspaceSnapshot(previous,next);
  for(const key of ['settings','accounts','knowledge','fixedReplies','seats'])assert.deepEqual(merged[key],next[key]);
  assert.equal(merged.messages,previous.messages);
});
test('identical polls preserve the snapshot and removed fields do not linger',()=>{
  const previous={messages:[],settings:{a:1}};
  assert.equal(mergeWorkspaceSnapshot(previous,structuredClone(previous)),previous);
  assert.deepEqual(mergeWorkspaceSnapshot(previous,{messages:[]}),{messages:[]});
});

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const state=revision=>({workspaceRevision:revision,settings:{brandTone:'自然'},messages:[]});

test('unchanged status checks keep history out of background requests and retain snapshot identity',async()=>{
  let snapshots=0,statuses=0,healthy=0;const applied=[];
  const sync=createWorkspaceSync({loadSnapshot:async()=>{snapshots++;return state('one');},loadStatus:async()=>{statuses++;return {workspaceRevision:'one'};},onSnapshot:value=>applied.push(value),onHealthy:()=>healthy++});
  const initial=await sync.refresh();
  for(let i=0;i<12;i++)assert.equal(await sync.poll(),initial);
  assert.equal(snapshots,1);assert.equal(statuses,12);assert.equal(healthy,13);assert.deepEqual(applied,[initial]);
  sync.dispose();
});

test('a changed revision refreshes every shared field once and a manual refresh always reloads',async()=>{
  let snapshots=0,currentRevision='one',statusRevision='one';const applied=[];
  const sync=createWorkspaceSync({loadSnapshot:async()=>{snapshots++;return {...state(currentRevision),accounts:[{id:currentRevision}]};},loadStatus:async()=>({workspaceRevision:statusRevision}),onSnapshot:value=>applied.push(value)});
  await sync.refresh();currentRevision=statusRevision='two';
  const changed=await sync.poll();
  assert.equal(changed.accounts[0].id,'two');assert.equal(snapshots,2);
  await sync.poll();assert.equal(snapshots,2);
  await sync.refresh();assert.equal(snapshots,3);assert.equal(applied.length,3);
  sync.dispose();
});

test('manual refresh supersedes a pending status check without fetching an extra stale snapshot',async()=>{
  const check=deferred();let snapshots=0;const applied=[];
  const sync=createWorkspaceSync({loadSnapshot:async()=>state(String(++snapshots)),loadStatus:()=>check.promise,onSnapshot:value=>applied.push(value)});
  await sync.refresh();const poll=sync.poll();await Promise.resolve();
  const latest=await sync.refresh();check.resolve({workspaceRevision:'obsolete'});
  assert.equal(await poll,latest);assert.equal(snapshots,2);assert.equal(applied.length,2);
  sync.dispose();
});

test('overlapping explicit refreshes publish only the newest response and suppress old errors',async()=>{
  const requests=[deferred(),deferred(),deferred(),deferred()],applied=[],errors=[];let next=0;
  const sync=createWorkspaceSync({loadSnapshot:()=>requests[next++].promise,loadStatus:async()=>({}),onSnapshot:value=>applied.push(value),onError:error=>errors.push(error)});
  const older=sync.refresh(),newer=sync.refresh();await Promise.resolve();
  requests[1].resolve(state('newer'));await newer;requests[0].resolve(state('older'));await older;
  assert.deepEqual(applied.map(value=>value.workspaceRevision),['newer']);
  const failingOld=sync.refresh(),latest=sync.refresh();await Promise.resolve();
  requests[3].resolve(state('latest'));await latest;
  requests[2].reject(new Error('old connection'));await assert.rejects(failingOld,/old connection/);
  assert.equal(errors.length,0);assert.deepEqual(applied.map(value=>value.workspaceRevision),['newer','latest']);
  sync.dispose();
});

test('polling deduplicates concurrent checks and waits for an already running full refresh',async()=>{
  const first=deferred(),check=deferred();let snapshots=0,statuses=0;
  const sync=createWorkspaceSync({loadSnapshot:()=>{snapshots++;return first.promise;},loadStatus:()=>{statuses++;return check.promise;}});
  const refresh=sync.refresh();assert.equal(sync.poll(),refresh);await Promise.resolve();
  assert.equal(snapshots,1);assert.equal(statuses,0);first.resolve(state('one'));await refresh;
  const poll=sync.poll();assert.equal(sync.poll(),poll);await Promise.resolve();assert.equal(statuses,1);
  check.resolve({workspaceRevision:'one'});await poll;sync.dispose();
});

test('missing revisions and older servers retain full-refresh compatibility',async()=>{
  let snapshots=0,statuses=0;
  const sync=createWorkspaceSync({loadSnapshot:async()=>{snapshots++;return state('one');},loadStatus:async()=>{statuses++;if(statuses===1)return {};throw Object.assign(new Error('old server'),{status:404});}});
  await sync.refresh();await sync.poll();assert.equal(snapshots,2);
  await sync.poll();assert.equal(snapshots,3);await sync.poll();assert.equal(snapshots,4);assert.equal(statuses,2);
  sync.dispose();
});

test('authorization and connection failures remain visible and a later poll can recover',async()=>{
  let unauthorized=true,snapshots=0;const errors=[];
  const sync=createWorkspaceSync({loadSnapshot:async()=>{snapshots++;return state('one');},loadStatus:async()=>{if(unauthorized)throw Object.assign(new Error('login required'),{status:401});return {workspaceRevision:'one'};},onError:error=>errors.push(error)});
  await sync.refresh();await assert.rejects(sync.poll(),error=>error.status===401);assert.equal(errors.length,1);assert.equal(snapshots,1);
  unauthorized=false;await sync.poll();assert.equal(errors.length,1);assert.equal(snapshots,1);
  sync.dispose();
});

test('a changed status with a failed snapshot reports one error and retries the snapshot next time',async()=>{
  let snapshots=0;const errors=[];
  const sync=createWorkspaceSync({loadSnapshot:async()=>{if(++snapshots===2)throw new Error('snapshot disconnected');return state(snapshots===1?'one':'two');},loadStatus:async()=>({workspaceRevision:'two'}),onError:error=>errors.push(error)});
  await sync.refresh();await assert.rejects(sync.poll(),/snapshot disconnected/);assert.equal(errors.length,1);
  assert.equal((await sync.poll()).workspaceRevision,'two');assert.equal(snapshots,3);sync.dispose();
});

test('disposed sync ignores pending work and starts no more requests',async()=>{
  const request=deferred();let snapshots=0,statuses=0;const applied=[],healthy=[];
  const sync=createWorkspaceSync({loadSnapshot:()=>{snapshots++;return request.promise;},loadStatus:async()=>{statuses++;return {};},onSnapshot:value=>applied.push(value),onHealthy:value=>healthy.push(value)});
  const initial=sync.refresh();await Promise.resolve();sync.dispose();request.resolve(state('late'));await initial;
  await sync.poll();await sync.refresh();assert.equal(snapshots,1);assert.equal(statuses,0);assert.deepEqual(applied,[]);assert.deepEqual(healthy,[]);
});

const conversation=(overrides={})=>({id:'c',buyer:'合成买家',seat_id:'seat',created_at:'2026-12-04T00:00:00Z',account_id:'shop',mode:'human',version:3,assignment_version:2,assigned_user_id:'operator',assignment_state:'active',...overrides});
const workspace=()=>({...state('before'),conversations:[conversation()],knowledge:[{id:'draft'}],accounts:[{id:'shop'}]});
const receipt=(overrides={})=>({conversation:conversation({mode:'ai',version:4,assignment_version:3,assigned_user_id:null,assignment_state:'resolved',...overrides}),message:{id:'system-confirmed',conversation_id:'c',role:'system',body:'已交回 AI',meta:{},created_at:'2026-12-04T00:00:01Z'}});
const expected={conversationId:'c',mode:'ai'};

test('a confirmed conversation patch preserves unrelated editor references without serializing their contents',()=>{
  const previous=workspace(),next=structuredClone(previous);
  previous.knowledge[0].toJSON=()=>assert.fail('confirmed acknowledgement must not serialize editor data');
  next.conversations=[receipt().conversation];next.messages=[receipt().message];next.settings={brandTone:'unrelated raw reference'};
  const merged=mergeConfirmedConversationSnapshot(previous,next);
  assert.equal(merged.knowledge,previous.knowledge);assert.equal(merged.settings,previous.settings);assert.equal(merged.accounts,previous.accounts);
  assert.equal(merged.conversations,next.conversations);assert.equal(merged.messages,next.messages);assert.equal(merged.workspaceRevision,previous.workspaceRevision);
});

test('confirmed mode changes invalidate old snapshots and status requests without acknowledging the whole workspace revision',async()=>{
  const old=deferred(),check=deferred(),applied=[];let reads=0;
  const sync=createWorkspaceSync({loadSnapshot:()=>++reads===1?workspace():old.promise,loadStatus:()=>check.promise,onSnapshot:value=>applied.push(value)});
  await sync.refresh();const poll=sync.poll();await Promise.resolve();const late=sync.refresh();await Promise.resolve();
  assert.equal(sync.commitConversationReceipt(receipt(),expected),true);
  const confirmed=applied.at(-1);assert.equal(confirmed.conversations[0].mode,'ai');assert.equal(confirmed.messages.length,1);assert.equal(confirmed.workspaceRevision,'before');
  check.resolve({workspaceRevision:'obsolete'});old.resolve(workspace());await poll;assert.equal(await late,confirmed);
  assert.equal(applied.at(-1),confirmed);assert.equal(reads,2);sync.dispose();
});

test('wrong, partial, stale, cross-shop and colliding receipts cannot unlock a conversation',async()=>{
  const sync=createWorkspaceSync({loadSnapshot:async()=>workspace(),loadStatus:async()=>state('before')});await sync.refresh();
  const cases=[receipt({id:'other'}),receipt({mode:'human'}),receipt({version:2}),receipt({assignment_version:1}),receipt({account_id:'other-shop'}),receipt({version:3}),receipt({assignment_version:2}),receipt({buyer:''}),receipt({seat_id:null}),receipt({created_at:'invalid'}),receipt({assignment_state:'unknown'})];
  const missing=receipt();delete missing.conversation.assigned_user_id;cases.push(missing);
  for(const patch of [{role:'human'},{conversation_id:'other'},{created_at:'invalid'},{id:''}]){const value=receipt();Object.assign(value.message,patch);cases.push(value);}
  for(const value of cases)assert.equal(sync.commitConversationReceipt(value,expected),false);
  const collision=workspace();collision.messages=[{...receipt().message,conversation_id:'other'}];
  const other=createWorkspaceSync({loadSnapshot:async()=>collision,loadStatus:async()=>state('before')});await other.refresh();assert.equal(other.commitConversationReceipt(receipt(),expected),false);
  other.dispose();sync.dispose();
});

test('an identical already-observed system acknowledgement is not appended twice',async()=>{
  const current=workspace(),confirmed=receipt();current.messages=[confirmed.message];
  const applied=[];const sync=createWorkspaceSync({loadSnapshot:async()=>current,loadStatus:async()=>state('before'),onSnapshot:value=>applied.push(value)});await sync.refresh();
  assert.equal(sync.commitConversationReceipt(confirmed,expected),true);assert.equal(sync.commitConversationReceipt(confirmed,expected),true);assert.equal(applied.at(-1).messages.length,1);sync.dispose();
});

test('a successful takeover finishes before background history and a failed sync does not turn it into a failed operation',async()=>{
  const slow=deferred(),errors=[],applied=[];let reads=0;
  const sync=createWorkspaceSync({loadSnapshot:()=>++reads===1?workspace():slow.promise,loadStatus:async()=>state('before'),onSnapshot:value=>applied.push(value),onError:error=>errors.push(error)});await sync.refresh();
  await reconcileWorkspaceMutation(sync,{path:'/conversations/c/takeover',method:'POST',body:{mode:'ai'},result:{ok:true,conversationReceipt:receipt()}});
  assert.equal(applied.at(-1).conversations[0].mode,'ai');await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);
  slow.reject(new Error('background unavailable'));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(errors.length,1);assert.equal(applied.at(-1).conversations[0].mode,'ai');sync.dispose();
});

test('older servers and incomplete acknowledgements retain the authoritative awaited refresh fallback',async()=>{
  for(const mutation of [
    {path:'/conversations/c/takeover',method:'POST',body:{mode:'ai'},result:{ok:true}},
    {path:'/conversations/c/takeover',method:'POST',body:{mode:'ai'},result:{ok:true,conversationReceipt:receipt({mode:'human'})}},
    {path:'/settings',method:'PUT',body:{},result:{ok:true,conversationReceipt:receipt()}},
  ]){
    const slow=deferred();let reads=0,finished=false;
    const sync=createWorkspaceSync({loadSnapshot:()=>++reads===1?workspace():slow.promise,loadStatus:async()=>state('before')});await sync.refresh();
    const result=reconcileWorkspaceMutation(sync,mutation).then(()=>{finished=true;});await Promise.resolve();assert.equal(finished,false);
    slow.resolve(workspace());await result;assert.equal(reads,2);sync.dispose();
  }
});

test('background refreshes coalesce repeated requests, retain a later queued refresh and stop on disposal',async()=>{
  const first=deferred(),second=deferred();let reads=0;
  const sync=createWorkspaceSync({loadSnapshot:()=>++reads===1?workspace():reads===2?first.promise:second.promise,loadStatus:async()=>state('before')});await sync.refresh();
  const pending=sync.refreshInBackground();await Promise.resolve();await Promise.resolve();
  assert.equal(sync.refreshInBackground(),pending);assert.equal(sync.refreshInBackground(),pending);
  first.resolve(workspace());await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,3);
  second.resolve(workspace());await pending;sync.dispose();await sync.refreshInBackground();assert.equal(reads,3);assert.equal(sync.commitConversationReceipt(receipt(),expected),false);
});
