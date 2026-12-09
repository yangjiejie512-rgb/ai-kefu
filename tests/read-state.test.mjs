import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createReadState} from '../server/read-state.mjs';

function fixture(t,{withUsers=true,assertMember}={}){
  const db=openStore(':memory:',false);createAccessControl(db);let time=1_800_000_000_000;
  const addUser=(id,name,role='support',disabled=false)=>db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,name,role,'fixture-password-hash',+disabled,'2026-01-01','2026-01-01');
  if(withUsers){addUser('owner','店主','owner');addUser('a','客服甲');addUser('b','客服乙');addUser('disabled','已停用','support',true);}
  const addConversation=id=>db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(id,'买家'+id,null,'seat-presale','ai',0,'2026-01-01');
  addConversation('c1');addConversation('c2');
  const message=(id,cid='c1',role='buyer',created='2026-01-01')=>db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,'消息 '+id,'{}',created);
  const reads=createReadState({db,assertMember,clock:()=>time});t.after(()=>db.close());
  return {db,reads,message,addUser,advance:ms=>{time+=ms;},a:{id:'a',role:'support'},b:{id:'b',role:'support'},owner:{id:'owner',role:'owner'}};
}

test('shop-shared unread counts only buyer messages in the correct conversation',t=>{
  const {reads,message}=fixture(t);message('one');message('assistant','c1','assistant');message('staff','c1','human');message('system','c1','system');message('other','c2');message('two');
  const initial=reads.get('c1');assert.equal(initial.unread_count,2);assert.equal(initial.is_unread,true);assert.equal(initial.last_read_message_id,null);assert.equal(initial.last_read_name,null);
  assert.equal(reads.get('c2').unread_count,1);
  const input=[{id:'c1',buyer:'A',assigned_user_id:'a'},{id:'c2',buyer:'B'}],decorated=reads.decorate(input);
  assert.equal(decorated[0].unread_count,2);assert.equal(decorated[1].unread_count,1);assert.equal(decorated[0].assigned_user_id,'a');assert.equal(input[0].unread_count,undefined);
});

test('marking the displayed message read never consumes a newer unseen arrival',t=>{
  const {reads,message,a}=fixture(t);message('displayed','c1','buyer','2030-01-01');message('new-unseen','c1','buyer','2020-01-01');
  const result=reads.mark('c1',a,{messageId:'displayed'});
  assert.equal(result.unread_count,1);assert.equal(result.last_read_message_id,'displayed');assert.equal(result.last_read_by,'a');assert.equal(result.last_read_name,'客服甲');assert.equal(result.read_at,'2027-01-15T08:00:00.000Z');
  assert.equal(reads.get('c1').unread_count,1);
  message('arrived-after-post');assert.equal(reads.get('c1').unread_count,2);
});

test('the same shared watermark is visible to everyone and stale read calls cannot rewind it',t=>{
  const {reads,message,a,b,advance}=fixture(t);message('first');message('last');
  const first=reads.mark('c1',a,{messageId:'first'});advance(1000);const latest=reads.mark('c1',b,{messageId:'last'});
  assert.equal(first.unread_count,1);assert.equal(latest.unread_count,0);assert.equal(latest.last_read_name,'客服乙');assert.equal(latest.read_version,2);
  advance(1000);assert.deepEqual(reads.mark('c1',a,{messageId:'first'}),latest);assert.deepEqual(reads.mark('c1',a,{messageId:'last'}),latest);
});

test('manual unread rewinds before the selected buyer message and records its shared operator',t=>{
  const {reads,message,a,b,advance}=fixture(t);message('first');message('reply','c1','human');message('second');message('third');
  const complete=reads.mark('c1',a,{messageId:'third'});advance(1000);
  const unread=reads.mark('c1',b,{messageId:'second',unread:true});
  assert.equal(unread.unread_count,2);assert.equal(unread.last_read_message_id,'first');assert.equal(unread.read_mark_kind,'unread');assert.equal(unread.read_marked_by,'b');assert.equal(unread.read_marked_name,'客服乙');assert.equal(unread.last_read_name,'客服甲');assert.equal(unread.read_at,complete.read_at);
  assert.equal(reads.mark('c1',b,{messageId:'first',unread:true}).unread_count,3);
  assert.equal(reads.mark('c1',a,{messageId:'third'}).unread_count,0);
});

test('marking a later message unread never accidentally reads earlier unread messages',t=>{
  const {reads,message,a}=fixture(t);message('one');message('two');message('three');
  const result=reads.mark('c1',a,{messageId:'three',unread:true});assert.equal(result.unread_count,3);assert.equal(result.last_read_message_id,null);assert.equal(result.last_read_by,null);assert.equal(result.read_at,null);
});

test('read targets must be buyer messages in the same conversation and client watermarks are rejected',t=>{
  const {reads,message,a}=fixture(t);message('one');message('human','c1','human');message('different','c2');
  for(const target of ['human','different','missing'])assert.throws(()=>reads.mark('c1',a,{messageId:target}),error=>error.status===404);
  for(const input of [{messageId:'one',rowid:9999},{messageId:'one',read_at:'2030-01-01'},{messageId:'one',watermark:9999},{messageId:'one',unread:'false'},{},null,[]])assert.throws(()=>reads.mark('c1',a,input),error=>error.status===400);
  assert.throws(()=>reads.mark('missing',a,{messageId:'one'}),error=>error.status===404);assert.equal(reads.get('c1').unread_count,1);assert.equal(reads.get('c1').read_version,0);
});

test('active staff are rechecked and display names come from stored membership',t=>{
  const {reads,message}=fixture(t);message('one');
  for(const actor of [null,{}, {id:'missing'},{id:'disabled'}, {id:'outsider'},{legacyLocal:true}])assert.throws(()=>reads.mark('c1',actor,{messageId:'one'}),error=>error.status===401);
  assert.equal(reads.mark('c1',{id:'a',role:'owner',displayName:'伪造昵称'},{messageId:'one'}).last_read_name,'客服甲');
});

test('legacy local reading works only until an owner is configured',t=>{
  const {reads,message,addUser}=fixture(t,{withUsers:false});message('one');message('two');
  const result=reads.mark('c1',{legacyLocal:true},{messageId:'one'});assert.equal(result.last_read_by,null);assert.equal(result.last_read_name,'本机店主');assert.equal(result.unread_count,1);
  addUser('owner','店主','owner');assert.throws(()=>reads.mark('c1',{legacyLocal:true},{messageId:'two'}),error=>error.status===401);
});

test('the optional membership guard protects shared state without creating private read rows',t=>{
  const calls=[];const {reads,message,a,b,db}=fixture(t,{assertMember:(cid,actor)=>{calls.push([cid,actor.id]);return actor.id==='a';}});message('one');
  assert.throws(()=>reads.mark('c1',b,{messageId:'one'}),error=>error.status===403);assert.equal(reads.get('c1').unread_count,1);
  reads.mark('c1',a,{messageId:'one'});assert.deepEqual(calls,[['c1','b'],['c1','a']]);assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_read_states').get().n,1);
});

test('read-state writes roll back atomically when the database rejects an update',t=>{
  const {reads,message,a,db}=fixture(t);message('one');message('two');reads.mark('c1',a,{messageId:'one'});const previous=reads.get('c1');
  db.exec("CREATE TRIGGER deny_read_update BEFORE UPDATE ON conversation_read_states BEGIN SELECT RAISE(ABORT,'fixture rejection'); END");
  assert.throws(()=>reads.mark('c1',a,{messageId:'two'}),/fixture rejection/);assert.deepEqual(reads.get('c1'),previous);assert.equal(db.isTransaction,false);
});
