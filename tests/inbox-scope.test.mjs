import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxConversations,scopeForConversation,SHARED_INBOX_SCOPE,isSharedInboxScope } from '../src/inbox-scope.mjs';

const accounts=[{id:'dy-a',platform:'douyin'},{id:'dy-b',platform:'douyin'},{id:'red-a',platform:'xiaohongshu'}];
const conversations=[{id:'one',account_id:'dy-a'},{id:'two',account_id:'dy-b'},{id:'three',account_id:'red-a'},{id:'local',account_id:null}];

test('account message navigation keeps same-platform accounts and local conversations separate',()=>{
  assert.deepEqual(inboxConversations(conversations,{platform:'douyin',accountId:'dy-a'}).map(c=>c.id),['one']);
  assert.deepEqual(inboxConversations(conversations,{platform:'douyin',accountId:'dy-b'}).map(c=>c.id),['two']);
  assert.deepEqual(inboxConversations(conversations,{platform:'local',accountId:'unassigned'}).map(c=>c.id),['local']);
  assert.deepEqual(inboxConversations(conversations,{platform:'douyin',accountId:''}),[]);
  assert.deepEqual(inboxConversations(conversations,{platform:'xiaohongshu',accountId:'missing'}),[]);
});

test('handoff links resolve the correct platform and account before selecting a conversation',()=>{
  for(const conversation of conversations){
    const scope=scopeForConversation(conversation,accounts);
    assert.equal(inboxConversations(conversations,scope)[0].id,conversation.id);
  }
  assert.deepEqual(scopeForConversation(conversations[2],accounts),{platform:'xiaohongshu',accountId:'red-a'});
});

test('the shared inbox shows all registered channel accounts while keeping local tests separate',()=>{
  assert.deepEqual(SHARED_INBOX_SCOPE,{platform:'all',accountId:'all'});
  assert.deepEqual(inboxConversations(conversations,SHARED_INBOX_SCOPE,accounts).map(c=>c.id),['one','two','three']);
  assert.deepEqual(inboxConversations(conversations,SHARED_INBOX_SCOPE).map(c=>c.id),['one','two','three']);
  assert.deepEqual(inboxConversations(conversations,{platform:'local',accountId:'unassigned'},accounts).map(c=>c.id),['local']);
  assert.deepEqual(inboxConversations(conversations,SHARED_INBOX_SCOPE,[]),[]);
});

test('only the complete shared scope selects all accounts',()=>{
  assert.equal(isSharedInboxScope(SHARED_INBOX_SCOPE),true);
  for(const scope of [undefined,null,{}, {platform:'all',accountId:''},{platform:'douyin',accountId:'all'},{platform:'all',accountId:'dy-a'}])assert.equal(isSharedInboxScope(scope),false);
  assert.deepEqual(inboxConversations(conversations,undefined),[]);
  assert.deepEqual(inboxConversations(conversations,{platform:'all',accountId:''}),[]);
  assert.deepEqual(inboxConversations(conversations,{platform:'all',accountId:'dy-a'}).map(c=>c.id),['one']);
});

test('the shared scope excludes unknown accounts without merging buyers or changing records',()=>{
  const a={id:'dy-buyer',account_id:'dy-a',buyer:'同名买家',assigned_user_id:'agent-a',meta:{operation:'quoted'}};
  const b={id:'red-buyer',account_id:'red-a',buyer:'同名买家',assigned_user_id:'agent-b',meta:{operation:'refund-prepared'}};
  const unknown={id:'unknown-buyer',account_id:'deleted-account',buyer:'同名买家'};
  const input=[a,b,unknown],before=JSON.stringify(input);
  const shared=inboxConversations(input,SHARED_INBOX_SCOPE,accounts);
  assert.deepEqual(shared.map(c=>c.id),['dy-buyer','red-buyer']);
  assert.equal(shared[0],a);assert.equal(shared[1],b);assert.equal(JSON.stringify(input),before);
  assert.deepEqual(inboxConversations(input,scopeForConversation(a,accounts),accounts),[a]);
  assert.deepEqual(inboxConversations(input,scopeForConversation(b,accounts),accounts),[b]);
});
