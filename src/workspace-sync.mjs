// Reuse unchanged fields so polling does not reset editors that depend on props.
export function mergeWorkspaceSnapshot(previous,next){
  if(!previous)return next;
  let changed=false;const result={};
  for(const key of Object.keys(next)){
    const same=previous[key]===next[key]||JSON.stringify(previous[key])===JSON.stringify(next[key]);
    result[key]=same?previous[key]:next[key];if(!same)changed=true;
  }
  return changed||Object.keys(previous).length!==Object.keys(next).length?result:previous;
}

// A confirmed conversation change must not replace unrelated editor props
// with equivalent-but-new arrays retained in the synchronization controller.
export function mergeConfirmedConversationSnapshot(previous,next){
  return previous?{...previous,conversations:next.conversations,messages:next.messages}:next;
}

const revisionOf=value=>typeof value?.workspaceRevision==='string'&&value.workspaceRevision?value.workspaceRevision:null;
const versionNumber=value=>Number.isSafeInteger(value)&&value>=0;
const record=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const identifier=value=>typeof value==='string'&&!!value.trim()&&value.length<=128;
const sameMessage=(left,right)=>['id','conversation_id','role','body','created_at'].every(key=>left[key]===right[key])&&JSON.stringify(left.meta)===JSON.stringify(right.meta);

// Only a confirmed, scoped takeover has enough data to update immediately.
// Other operations and older servers still use a complete, awaited snapshot.
export async function reconcileWorkspaceMutation(sync,{path,method,body,result}={}){
  const match=typeof path==='string'&&/^\/conversations\/([^/?#]+)\/takeover$/u.exec(path);
  let conversationId='';try{if(match)conversationId=decodeURIComponent(match[1]);}catch{/* Fall back to the authoritative full snapshot. */}
  if(method==='POST'&&identifier(conversationId)&&['ai','human'].includes(body?.mode)&&result?.ok===true&&sync.commitConversationReceipt(result.conversationReceipt,{conversationId,mode:body.mode})){
    sync.refreshInBackground();
    return;
  }
  await sync.refresh();
}

// Keep timers and React out of the controller so manual saves, focus refreshes,
// and background checks all share the same ordering rules.
export function createWorkspaceSync({loadSnapshot,loadStatus,onSnapshot=()=>{},onHealthy=()=>{},onError=()=>{}}={}){
  if(typeof loadSnapshot!=='function'||typeof loadStatus!=='function')throw new Error('Workspace sync requires snapshot and status loaders');
  let snapshot=null,revision=null,generation=0,disposed=false,snapshotRequest=null,pollRequest=null,statusSupported=true,backgroundRequest=null,backgroundPending=false;
  function refresh(){
    if(disposed)return Promise.resolve(snapshot);
    const request=++generation;
    const task=Promise.resolve().then(loadSnapshot).then(result=>{
      if(!disposed&&request===generation){
        snapshot=result;revision=revisionOf(result);onSnapshot(result);onHealthy(result);
      }
      return !disposed&&request===generation?result:snapshot;
    }).catch(error=>{
      if(!disposed&&request===generation)onError(error);
      throw error;
    }).finally(()=>{if(snapshotRequest===task)snapshotRequest=null;});
    snapshotRequest=task;
    return task;
  }
  function poll(){
    if(disposed)return Promise.resolve(snapshot);
    if(snapshotRequest)return snapshotRequest;
    if(pollRequest)return pollRequest;
    if(!snapshot||!statusSupported)return refresh();
    const request=generation;
    const task=Promise.resolve().then(loadStatus).then(status=>{
      if(disposed||request!==generation)return snapshot;
      const nextRevision=revisionOf(status);
      if(!revision||!nextRevision||nextRevision!==revision)return refresh();
      onHealthy(status);
      return snapshot;
    },error=>{
      if(disposed||request!==generation)return snapshot;
      // A cached client can briefly meet an older local server during updates.
      // Other failures, especially authorization, remain visible to the caller.
      if([404,405].includes(error.status)){statusSupported=false;return refresh();}
      onError(error);throw error;
    }).finally(()=>{if(pollRequest===task)pollRequest=null;});
    pollRequest=task;
    return task;
  }
  function commitConversationReceipt(receipt,{conversationId,mode}={}){
    if(disposed||!record(receipt)||!Array.isArray(snapshot?.conversations)||!Array.isArray(snapshot?.messages)||!identifier(conversationId)||!['ai','human'].includes(mode))return false;
    const conversation=receipt.conversation,message=receipt.message;
    if(!record(conversation)||conversation.id!==conversationId||conversation.mode!==mode||!versionNumber(conversation.version)||!versionNumber(conversation.assignment_version))return false;
    if(typeof conversation.buyer!=='string'||!conversation.buyer.trim()||!identifier(conversation.seat_id)||typeof conversation.created_at!=='string'||!Number.isFinite(Date.parse(conversation.created_at)))return false;
    if(!Object.hasOwn(conversation,'assigned_user_id')||conversation.assigned_user_id!==null&&!identifier(conversation.assigned_user_id)||!['none','waiting','active','resolved'].includes(conversation.assignment_state))return false;
    const matches=snapshot.conversations.filter(item=>item.id===conversationId);
    if(matches.length!==1)return false;
    const previous=matches[0];
    if(!versionNumber(previous.version)||!versionNumber(previous.assignment_version)||conversation.version<previous.version||conversation.assignment_version<previous.assignment_version)return false;
    if(Object.hasOwn(previous,'account_id')&&conversation.account_id!==previous.account_id)return false;
    if(conversation.version===previous.version&&conversation.mode!==previous.mode)return false;
    if(conversation.assignment_version===previous.assignment_version&&['assigned_user_id','assignment_state'].some(key=>conversation[key]!==previous[key]))return false;
    if(!record(message)||!identifier(message.id)||message.conversation_id!==conversationId||message.role!=='system'||typeof message.body!=='string'||!message.body.trim()||typeof message.created_at!=='string'||!Number.isFinite(Date.parse(message.created_at)))return false;
    const existing=snapshot.messages.filter(item=>item.id===message.id);
    if(existing.length>1||existing.length===1&&!sameMessage(existing[0],message))return false;
    // A partial receipt is not a complete global revision. Invalidate older
    // requests and leave the last complete snapshot revision unchanged on wire.
    generation++;snapshotRequest=null;pollRequest=null;revision=null;
    snapshot={...snapshot,conversations:snapshot.conversations.map(item=>item.id===conversationId?conversation:item),messages:existing.length?snapshot.messages:[...snapshot.messages,message]};
    onSnapshot(snapshot,{confirmedMutation:true});
    return true;
  }
  function refreshInBackground(){
    if(disposed)return Promise.resolve(snapshot);
    backgroundPending=true;
    if(backgroundRequest)return backgroundRequest;
    const task=Promise.resolve().then(async()=>{
      try{
        while(backgroundPending&&!disposed){backgroundPending=false;try{await refresh();}catch{/* refresh already reports the current synchronization error once. */}}
        return snapshot;
      }finally{if(backgroundRequest===task)backgroundRequest=null;}
    });
    backgroundRequest=task;return task;
  }
  function dispose(){disposed=true;generation++;backgroundPending=false;}
  return {refresh,poll,commitConversationReceipt,refreshInBackground,dispose};
}
