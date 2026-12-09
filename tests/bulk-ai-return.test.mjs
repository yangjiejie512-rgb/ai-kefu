import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAssignmentStore} from '../server/assignment.mjs';
import {createConversationActivity} from '../server/conversation-activity.mjs';
import {createBulkAIReturn} from '../server/bulk-ai-return.mjs';

function fixture(t,{failMessageAt,failCleanupAt,withOwner=true}={}){
  const db=openStore(':memory:',false);createAccessControl(db);t.after(()=>db.close());
  const owner={id:'bulk-owner',role:'owner'},support={id:'bulk-support',role:'support'},other={id:'bulk-other',role:'support'},revoked=new Set();
  for(const person of [...(withOwner?[owner]:[]),support,other,{id:'bulk-disabled-owner',role:'support'}])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)')
    .run(person.id,person.id,person.id,person.role,'synthetic-unused-hash',+(person.id==='bulk-disabled-owner'),now(),now());
  const assignments=createAssignmentStore({db,isMember:id=>!revoked.has(id)}),conversationActivity=createConversationActivity({db,isMember:id=>!revoked.has(id)});
  for(const [id,platform] of [['bulk-wx','wechat'],['bulk-dy','douyin'],['bulk-xhs','xiaohongshu']])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,platform,id,'','',now(),now());
  const humanIds=['bulk-h1','bulk-h2','bulk-h3','bulk-h4','bulk-h5','bulk-unlinked'];
  for(const [index,cid] of [...humanIds,'bulk-ai'].entries()){
    db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,cid,null,'seat-presale',cid==='bulk-ai'?'ai':'human',index+3,now());
    if(cid!=='bulk-unlinked')db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,['bulk-wx','bulk-dy','bulk-xhs'][index%3]);
  }
  if(withOwner){assignments.assign('bulk-h1',owner,{userId:support.id});assignments.assign('bulk-h2',owner,{userId:other.id});assignments.assign('bulk-h3',owner,{userId:owner.id});assignments.assign('bulk-ai',owner,{userId:support.id});}
  db.exec('CREATE TABLE synthetic_cleanup_queue(conversation_id TEXT PRIMARY KEY,status TEXT NOT NULL)');
  for(const cid of humanIds)db.prepare('INSERT INTO synthetic_cleanup_queue VALUES (?,?)').run(cid,'queued');
  const taken=[];
  const message=(cid,role,body,meta={})=>{
    if(cid===failMessageAt)throw new Error('synthetic marker failure');const mid=randomUUID();
    db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(mid,cid,role,body,JSON.stringify(meta),now());return mid;
  };
  const service=createBulkAIReturn({db,assignments,conversationActivity,wechat:{takeover:cid=>{
    assert.equal(db.isTransaction,true,'Queued cancellation belongs to the same transaction');taken.push(cid);
    db.prepare("UPDATE synthetic_cleanup_queue SET status='cancelled' WHERE conversation_id=?").run(cid);
    if(cid===failCleanupAt)throw new Error('synthetic queued cleanup failure');
  }},message});
  const snapshot=()=>({conversations:db.prepare('SELECT * FROM conversations ORDER BY id').all(),assignments:db.prepare('SELECT * FROM conversation_assignments ORDER BY conversation_id').all(),
    messages:db.prepare('SELECT * FROM messages ORDER BY rowid').all(),activity:db.prepare('SELECT * FROM conversation_operations ORDER BY rowid').all(),logs:db.prepare('SELECT * FROM conversation_assignment_log ORDER BY rowid').all(),
    queue:db.prepare('SELECT * FROM synthetic_cleanup_queue ORDER BY conversation_id').all()});
  return {db,owner,support,other,revoked,assignments,conversationActivity,service,taken,humanIds,snapshot};
}

test('one owner operation returns every human conversation across all channels, accounts and assignment owners',t=>{
  const f=fixture(t),before=f.snapshot(),oldVersions=new Map(before.conversations.map(c=>[c.id,c.version])),oldAI=f.assignments.get('bulk-ai');
  const result=f.service.returnAll({...f.owner,role:'support'});
  assert.equal(result.ok,true);assert.equal(result.returnedCount,6);assert.deepEqual([...result.conversationIds].sort(),[...f.humanIds].sort());
  assert.deepEqual([...f.taken].sort(),[...f.humanIds].sort());
  for(const cid of f.humanIds){
    const c=f.db.prepare('SELECT * FROM conversations WHERE id=?').get(cid);assert.equal(c.mode,'ai');assert.equal(c.version,oldVersions.get(cid)+1);
    const assignment=f.assignments.get(cid);assert.equal(assignment.assigned_user_id,null);assert.equal(assignment.assignment_state,'resolved');
    const previous=before.assignments.find(row=>row.conversation_id===cid);assert.equal(assignment.assignment_version,(previous?.version||0)+1);
    const marker=f.db.prepare('SELECT * FROM messages WHERE conversation_id=?').all(cid);assert.equal(marker.length,1);assert.equal(marker[0].role,'system');assert.match(marker[0].body,/下一条买家消息/);
    assert.ok(f.conversationActivity.list(cid,f.owner).items.some(item=>item.kind==='returned-to-ai'&&item.actorId===f.owner.id));
  }
  assert.deepEqual(f.db.prepare('SELECT * FROM conversations WHERE id=?').get('bulk-ai'),before.conversations.find(c=>c.id==='bulk-ai'));
  assert.deepEqual(f.assignments.get('bulk-ai'),oldAI);assert.equal(f.db.prepare('SELECT count(*) n FROM messages WHERE conversation_id=?').get('bulk-ai').n,0);
});

test('client channel, account, selected-ID or seat filters cannot silently turn the global operation into a partial return',t=>{
  const f=fixture(t),result=f.service.returnAll(f.owner,{accountId:'bulk-wx',channel:'wechat',platform:'wechat',seatId:'not-a-seat',conversationIds:['bulk-h1'],filter:{mode:'human'}});
  assert.equal(result.returnedCount,6);assert.deepEqual([...result.conversationIds].sort(),[...f.humanIds].sort());assert.equal(f.db.prepare("SELECT count(*) n FROM conversations WHERE mode='human'").get().n,0);
});

test('a repeat global return is idempotent and creates no duplicate markers, activity, assignment versions or cancellation calls',t=>{
  const f=fixture(t);f.service.returnAll(f.owner);const before=f.snapshot(),calls=f.taken.length;
  assert.deepEqual(f.service.returnAll(f.owner),{ok:true,returnedCount:0,conversationIds:[]});assert.deepEqual(f.snapshot(),before);assert.equal(f.taken.length,calls);
});

test('authorization comes from the current active owner database row and shop membership, never the supplied role or legacy flags',t=>{
  const f=fixture(t),before=f.snapshot();
  for(const actor of [{...f.support,role:'owner'},{id:'missing',role:'owner'},{id:'bulk-disabled-owner',role:'owner'},{legacyLocal:true,role:'owner'},null]){
    assert.throws(()=>f.service.returnAll(actor),error=>[401,403].includes(error.status));assert.deepEqual(f.snapshot(),before);
  }
  f.revoked.add(f.owner.id);assert.throws(()=>f.service.returnAll(f.owner),error=>[401,403].includes(error.status));assert.deepEqual(f.snapshot(),before);
  f.revoked.delete(f.owner.id);f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.owner.id);
  assert.throws(()=>f.service.returnAll(f.owner),error=>error.status===401);assert.deepEqual(f.snapshot(),before);
  f.db.prepare('UPDATE access_users SET disabled=0,role=? WHERE id=?').run('support',f.owner.id);
  assert.throws(()=>f.service.returnAll(f.owner),error=>error.status===403);assert.equal(f.taken.length,0);
});

test('a legacy local actor cannot run this high-scope operation even before a valid owner is created',t=>{
  const f=fixture(t,{withOwner:false}),before=f.snapshot();f.db.prepare('DELETE FROM access_users WHERE id=?').run('bulk-disabled-owner');
  assert.throws(()=>f.service.returnAll({legacyLocal:true,role:'owner'}),error=>[401,403].includes(error.status));assert.deepEqual(f.snapshot(),before);assert.equal(f.taken.length,0);
});

test('a transaction failure rolls back every changed mode, version, assignment and audit marker before any connector cancellation',t=>{
  const f=fixture(t,{failMessageAt:'bulk-h3'}),before=f.snapshot();assert.throws(()=>f.service.returnAll(f.owner),/synthetic marker failure/);
  assert.deepEqual(f.snapshot(),before);assert.deepEqual(f.taken,[]);assert.equal(f.db.isTransaction,false);
});

test('a later queued-cleanup failure rolls back earlier cancellations with all modes, versions and audit changes',t=>{
  const f=fixture(t,{failCleanupAt:'bulk-h2'}),before=f.snapshot();assert.throws(()=>f.service.returnAll(f.owner),/synthetic queued cleanup failure/);
  assert.deepEqual(f.taken,['bulk-h1','bulk-h2']);assert.deepEqual(f.snapshot(),before);assert.equal(f.db.isTransaction,false);
});

test('the new global owner capability does not relax the existing single-conversation ownership rule',t=>{
  const f=fixture(t);assert.throws(()=>f.assignments.complete('bulk-h1',f.other),error=>error.status===409);
  assert.throws(()=>f.assignments.complete('bulk-h1',f.owner),error=>error.status===409);
  assert.equal(f.assignments.get('bulk-h1').assigned_user_id,f.support.id);assert.equal(f.service.returnAll(f.owner).returnedCount,6);
});
