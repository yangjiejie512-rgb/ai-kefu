import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from '../server/store.mjs';
import {runChatRetention} from '../deploy/cloud/chat-retention.mjs';

const at='2026-12-05T08:00:00.000Z',old='2026-09-01T08:00:00.000Z';
async function fixture(t){
  const boundary=await realpath(tmpdir()),root=await realpath(await mkdtemp(join(boundary,'synthetic-retention-cli-'))),file=join(root,'store.sqlite');
  const db=openStore(file,false);db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('closed-chat','合成已结束买家',null,'seat-presale','ai',0,old);
  const add=db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)');
  add.run('old-question','closed-chat','buyer','DO_NOT_PRINT_CUSTOMER_CONTENT','{}',old);
  add.run('old-answer','closed-chat','assistant','好的，不客气。',JSON.stringify({action:'answer',delivery:'sent'}),old);
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('protected-chat','合成订单买家',null,'seat-presale','ai',0,old);
  add.run('order','protected-chat','buyer','订单',JSON.stringify({orderCard:{id:'3700000000000000001'}}),old);
  add.run('newest','protected-chat','assistant','已保留订单资料。',JSON.stringify({action:'answer',delivery:'sent'}),old);db.close();
  t.after(async()=>{assert.ok(resolve(root).startsWith(resolve(boundary)+sep));await rm(root,{recursive:true,force:true});});
  const args=mode=>['--data',root,'--mode',mode,'--keep-months','2','--permanent-delete-ack','--now',at];
  return {root,file,args};
}

test('the offline CLI previews without deleting, applies only the exact frozen plan and keeps buyer/order associations',async t=>{
  const f=await fixture(t),preview=await runChatRetention(f.args('plan'));
  assert.equal(preview.format,1);assert.equal(preview.candidates.messages,1);assert.equal(preview.candidates.conversations,1);
  assert.equal(JSON.stringify(preview).includes('DO_NOT_PRINT'),false);assert.equal(JSON.stringify(preview).includes('370000'),false);
  let db=new DatabaseSync(f.file,{readOnly:true});assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n,4);db.close();
  const result=await runChatRetention([...f.args('apply'),'--expected-plan-hash',preview.planHash]);assert.equal(result.complete,true);assert.equal(result.deletedMessages,1);
  db=new DatabaseSync(f.file,{readOnly:true});assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations').get().n,2);assert.ok(db.prepare('SELECT id FROM messages WHERE id=?').get('order'));assert.equal(db.prepare('SELECT id FROM messages WHERE id=?').get('old-question'),undefined);db.close();
});

test('invalid policy, duplicate arguments, unsupported modes and stale plans cannot delete messages',async t=>{
  const f=await fixture(t);
  for(const args of [f.args('apply'),[...f.args('plan'),'--mode','apply'],f.args('plan').filter(value=>value!=='--permanent-delete-ack'),f.args('destroy'),f.args('plan').map(value=>value==='2'?'1':value)])await assert.rejects(()=>runChatRetention(args));
  const preview=await runChatRetention(f.args('plan'));
  const db=new DatabaseSync(f.file);db.prepare('UPDATE conversations SET version=version+1 WHERE id=?').run('closed-chat');db.close();
  await assert.rejects(()=>runChatRetention([...f.args('apply'),'--expected-plan-hash',preview.planHash]),/RETENTION_PLAN_CHANGED/);
  const verify=new DatabaseSync(f.file,{readOnly:true});try{assert.equal(verify.prepare('SELECT COUNT(*) n FROM messages').get().n,4);}finally{verify.close();}
});
