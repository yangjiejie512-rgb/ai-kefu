import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createWorkspaceRevision} from '../server/workspace-revision.mjs';
import {openStore} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAssignmentStore} from '../server/assignment.mjs';

const runtime=()=>({currentActor:{id:'owner'},agents:[],provider:{configured:false},appRelease:{version:'test',buildId:'first'}});

test('stable lightweight revisions do not read message history or write to SQLite',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec("CREATE TABLE messages(id TEXT PRIMARY KEY,body TEXT); INSERT INTO messages VALUES ('m','synthetic')");
  const queries=[];
  const revisions=createWorkspaceRevision({db:{prepare(sql){queries.push(sql);return db.prepare(sql);}}});
  const changes=()=>db.prepare('SELECT total_changes() AS n').get().n;
  const before=changes(),state=runtime(),first=revisions.read(state);
  for(let i=0;i<20;i++)assert.equal(revisions.read(structuredClone(state)),first);
  assert.equal(changes(),before);
  assert.deepEqual(queries,['PRAGMA data_version','SELECT total_changes() AS total_changes']);
  assert.ok(first.length<160);
});

test('revisions detect local edits, in-memory connection changes, actor changes and new builds',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('CREATE TABLE messages(body TEXT)');
  const revisions=createWorkspaceRevision({db}),state=runtime();let previous=revisions.read(state);
  db.prepare('INSERT INTO messages VALUES (?)').run('synthetic buyer');
  let next=revisions.read(state);assert.notEqual(next,previous);previous=next;
  for(const update of [()=>state.provider.configured=true,()=>state.currentActor.id='other',()=>state.appRelease.buildId='second']){
    update();next=revisions.read(state);assert.notEqual(next,previous);previous=next;
  }
  assert.equal(revisions.read({appRelease:state.appRelease,provider:state.provider,agents:state.agents,currentActor:state.currentActor}),previous);
  assert.notEqual(createWorkspaceRevision({db}).read(state),previous,'a restarted process has a new epoch even when its counters match');
});

test('another SQLite connection changing an existing row invalidates the revision',t=>{
  const directory=mkdtempSync(join(tmpdir(),'support-workspace-revision-')),file=join(directory,'test.sqlite');
  const db=new DatabaseSync(file);db.exec("PRAGMA journal_mode=WAL; CREATE TABLE messages(id TEXT PRIMARY KEY,body TEXT); INSERT INTO messages VALUES ('m','before')");
  const writer=new DatabaseSync(file);
  t.after(()=>{writer.close();db.close();for(const suffix of ['','-wal','-shm'])rmSync(file+suffix,{force:true});rmdirSync(directory);});
  const revisions=createWorkspaceRevision({db}),state=runtime(),before=revisions.read(state);
  writer.prepare('UPDATE messages SET body=? WHERE id=?').run('after','m');
  assert.notEqual(revisions.read(state),before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n,1);
});

test('snapshot assembly never acknowledges a concurrent write that its payload omitted',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('CREATE TABLE messages(body TEXT)');
  const revisions=createWorkspaceRevision({db}),state=runtime();
  const result=revisions.capture(()=>{
    const messages=db.prepare('SELECT body FROM messages').all();
    db.prepare('INSERT INTO messages VALUES (?)').run('arrived during assembly');
    return {...state,messages};
  });
  assert.deepEqual(result.messages,[]);
  assert.notEqual(result.workspaceRevision,revisions.read(state));
  const consistent=revisions.capture(()=>({...state,messages:[]}));
  assert.equal(consistent.workspaceRevision,revisions.read(state));
  assert.throws(()=>revisions.capture(()=>Promise.resolve(state)),/synchronous/);
});

function receptionFixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());let time=1_000_000;
  const access=createAccessControl(db,{clock:()=>time});
  for(const [uid,role] of [['owner','owner'],['staff','support']]){
    db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(uid,uid,uid,role,'unused-test-hash',0,'test','test');
    db.prepare('INSERT INTO access_memberships(user_id,status) VALUES (?,?)').run(uid,'active');
    db.prepare('INSERT INTO access_sessions VALUES (?,?,?,?)').run(uid,uid,time,time+1_000_000);
  }
  const assignments=createAssignmentStore({db,clock:()=>time,isMember:access.isMember,hasSessions:access.hasSessions});
  const actor={id:'owner',role:'owner'};
  const state=()=>({...runtime(),currentActor:actor,agents:assignments.agents(actor)});
  return {db,assignments,actor,state,advance(ms){time+=ms;}};
}

test('time-driven presence and session expiry invalidate a revision without any database write',t=>{
  const {db,assignments,state,advance}=receptionFixture(t),revisions=createWorkspaceRevision({db});
  assignments.heartbeat({id:'staff'},{status:'online'});
  const before=revisions.read(state()),changes=db.prepare('SELECT total_changes() AS n').get().n;
  advance(assignments.presenceTtlMs+1);
  assert.notEqual(revisions.read(state()),before);
  assert.equal(state().agents.find(agent=>agent.id==='staff').online,false);
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n,changes);
  assignments.heartbeat({id:'staff'},{status:'online'});
  db.prepare('UPDATE access_sessions SET expires_at=? WHERE user_id=?').run(1_000_000+assignments.presenceTtlMs+2,'staff');
  const connected=revisions.read(state()),afterChanges=db.prepare('SELECT total_changes() AS n').get().n;
  advance(2);
  assert.notEqual(revisions.read(state()),connected);
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n,afterChanges);
});

test('status-side assignment maintenance can reassign expired queues and detects membership removal',t=>{
  const {db,assignments,actor,state,advance}=receptionFixture(t),revisions=createWorkspaceRevision({db});
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('pending','Synthetic buyer',null,'seat-presale','ai',0,'test');
  assignments.heartbeat({id:'staff'},{status:'online'});
  assert.equal(assignments.handoff('pending').assigned_user_id,'staff');
  advance(60_000);
  assignments.heartbeat(actor,{status:'online'});
  const before=revisions.read(state());advance(assignments.presenceTtlMs-60_000+1);
  assignments.autoAssignPending();
  assert.equal(assignments.get('pending').assigned_user_id,'owner');
  assert.notEqual(revisions.read(state()),before);
  const member=revisions.read(state());
  db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id='staff'").run();
  assert.notEqual(revisions.read(state()),member);
  assert.equal(state().agents.some(agent=>agent.id==='staff'),false);
});
