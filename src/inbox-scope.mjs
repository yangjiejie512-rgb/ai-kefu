export const SHARED_INBOX_SCOPE=Object.freeze({platform:'all',accountId:'all'});

export function isSharedInboxScope(scope){
  return scope?.platform==='all'&&scope?.accountId==='all';
}

export function scopeForConversation(conversation,accounts=[]){
  if(!conversation?.account_id)return {platform:'local',accountId:'unassigned'};
  const account=accounts.find(account=>account.id===conversation.account_id);
  return {platform:account?.platform||'local',accountId:conversation.account_id};
}

export function inboxConversations(conversations,scope,accounts){
  if(isSharedInboxScope(scope)){
    const registered=Array.isArray(accounts)?new Set(accounts.map(account=>account.id)):null;
    return conversations.filter(conversation=>!!conversation.account_id&&(!registered||registered.has(conversation.account_id)));
  }
  if(!scope)return [];
  if(scope.accountId==='unassigned')return conversations.filter(conversation=>!conversation.account_id);
  if(!scope.accountId)return [];
  return conversations.filter(conversation=>conversation.account_id===scope.accountId);
}
