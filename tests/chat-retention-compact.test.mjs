import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,mkdir,writeFile,readFile,readdir,lstat,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,sep} from 'node:path';
import {compactChatDatabase} from '../deploy/cloud/chat-retention-compact.mjs';

const q=value=>'"'+String(value).replaceAll('"','""')+'"';
const normalize=value=>value instanceof Uint8Array?{blob:Buffer.from(value).toString('base64')}:value;
function inspect(file){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const tables=schema.filter(row=>row.type==='table');
    const data={};
    for(const table of tables){
      const without=/\bWITHOUT\s+ROWID\b/iu.test(table.sql||'');
      const values=db.prepare('SELECT '+(without?'':'rowid AS "__test_hidden_rowid",')+'* FROM '+q(table.name)).all();
      data[table.name]=values.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,normalize(value)])))
        .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return {schema,data,quick:db.prepare('PRAGMA quick_check').get().quick_check,foreign:db.prepare('PRAGMA foreign_key_check').all()};
  }finally{db.close();}
}
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'synthetic-chat-compact-'))),directory=join(root,'data');await mkdir(directory);
  t.after(async()=>{const target=await realpath(root),parent=await realpath(tmpdir());assert.ok(target.startsWith(parent+sep)&&target!==parent);await rm(target,{recursive:true,force:true});});
  const database=join(directory,'store.sqlite'),db=new DatabaseSync(database);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY,name TEXT NOT NULL);
    CREATE TABLE conversations(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),mode TEXT NOT NULL);
    CREATE TABLE messages(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),role TEXT NOT NULL,body TEXT NOT NULL,meta TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE unread_state(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),last_read_rowid INTEGER NOT NULL);
    CREATE TABLE human_learning_watermarks(account_id TEXT PRIMARY KEY REFERENCES accounts(id),last_message_rowid INTEGER NOT NULL);
    CREATE TABLE orders(order_id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),buyer_id TEXT NOT NULL,amount_cents INTEGER NOT NULL);
    CREATE TABLE aftersales_plans(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(order_id),state TEXT NOT NULL,handling_note TEXT NOT NULL);
    CREATE TABLE refund_audit(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(order_id),amount_cents INTEGER NOT NULL,state TEXT NOT NULL);
    CREATE TABLE shared_media(id TEXT PRIMARY KEY,bytes BLOB NOT NULL,mime_type TEXT NOT NULL);
    CREATE TABLE message_attachments(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id),media_id TEXT NOT NULL REFERENCES shared_media(id));
    CREATE TABLE settings(id INTEGER PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE composite_scope(account_id TEXT NOT NULL,local_id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(account_id,local_id));
    CREATE TABLE without_rowid_scope(account_id TEXT NOT NULL,local_id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(account_id,local_id)) WITHOUT ROWID;
    CREATE TABLE trigger_counter(id TEXT PRIMARY KEY,updates INTEGER NOT NULL);
    CREATE TABLE discarded_payload(id TEXT PRIMARY KEY,payload BLOB NOT NULL);
    CREATE INDEX messages_conversation ON messages(conversation_id);
    CREATE VIEW order_totals AS SELECT account_id,SUM(amount_cents) total FROM orders GROUP BY account_id;
    INSERT INTO trigger_counter VALUES('counter',7);
    CREATE TRIGGER messages_update_count AFTER UPDATE ON messages BEGIN UPDATE trigger_counter SET updates=updates+1 WHERE id='counter'; END;`);
  db.prepare('INSERT INTO accounts(rowid,id,name) VALUES(?,?,?)').run(5,'account-a','合成测试店');
  db.prepare('INSERT INTO conversations(rowid,id,account_id,mode) VALUES(?,?,?,?)').run(21,'chat-a','account-a','ai');
  const insert=db.prepare('INSERT INTO messages(rowid,id,conversation_id,role,body,meta,created_at) VALUES(?,?,?,?,?,?,?)');
  for(const [rowid,id,role,body]of [[1,'message-a','buyer','合成历史咨询'],[13,'message-b','human','已核实，等待收货'],[92,'message-c','buyer','最新问题']]){
    insert.run(rowid,id,'chat-a',role,body,JSON.stringify({synthetic:true,orderCard:rowid===13?{id:'3700000000000000001'}:undefined}),'2026-12-05T04:00:00Z');
  }
  db.prepare('INSERT INTO unread_state(rowid,conversation_id,last_read_rowid) VALUES(?,?,?)').run(33,'chat-a',13);
  db.prepare('INSERT INTO human_learning_watermarks(rowid,account_id,last_message_rowid) VALUES(?,?,?)').run(56,'account-a',92);
  db.prepare('INSERT INTO orders(rowid,order_id,account_id,buyer_id,amount_cents) VALUES(?,?,?,?,?)').run(76,'3700000000000000001','account-a','synthetic-buyer',15630);
  db.prepare('INSERT INTO aftersales_plans(rowid,id,order_id,state,handling_note) VALUES(?,?,?,?,?)').run(44,'return-a','3700000000000000001','MERCHANT_WAIT_RECEIPT','合成验货备注');
  db.prepare('INSERT INTO refund_audit(rowid,id,order_id,amount_cents,state) VALUES(?,?,?,?,?)').run(62,'refund-a','3700000000000000001',1500,'submitted');
  db.prepare('INSERT INTO shared_media(rowid,id,bytes,mime_type) VALUES(?,?,?,?)').run(14,'shared-a',Buffer.from([0,1,2,255,254,128]),'image/png');
  db.prepare('INSERT INTO message_attachments(rowid,id,message_id,media_id) VALUES(?,?,?,?)').run(7,'attachment-a','message-a','shared-a');
  db.prepare('INSERT INTO message_attachments(rowid,id,message_id,media_id) VALUES(?,?,?,?)').run(31,'attachment-c','message-c','shared-a');
  db.prepare('INSERT INTO settings(id,value) VALUES(?,?)').run(19,JSON.stringify({model:'synthetic-model',merchantPolicy:'preserve'}));
  db.prepare('INSERT INTO composite_scope(rowid,account_id,local_id,value) VALUES(?,?,?,?)').run(47,'account-a','part-a','合成复合主键');
  db.prepare('INSERT INTO without_rowid_scope VALUES(?,?,?)').run('account-a','part-a','合成无隐藏行号表');
  const garbage=db.prepare('INSERT INTO discarded_payload VALUES(?,?)');
  for(let index=0;index<96;index++)garbage.run('discard-'+index,Buffer.alloc(16384,index));
  db.exec("DELETE FROM discarded_payload WHERE id!='discard-0'");
  assert.ok(db.prepare('PRAGMA freelist_count').get().freelist_count>0);db.close();
  await writeFile(join(directory,'keep-backup.sqlite'),'synthetic-neighbor');
  await writeFile(join(directory,'.chat-retention-compact-not-owned.sqlite'),'synthetic-unowned-neighbor');
  const initial=inspect(database);
  return {root,directory,database,initial,run:options=>compactChatDatabase({dataDirectory:directory,freeSpace:1024n**4n,...options})};
}
async function assertNoTemporaryFiles(f){
  const names=await readdir(f.directory);assert.deepEqual(names.filter(name=>name.startsWith('.chat-retention-compact-')&&name!=='.chat-retention-compact-not-owned.sqlite'),[]);
  assert.equal(await readFile(join(f.directory,'keep-backup.sqlite'),'utf8'),'synthetic-neighbor');
  assert.equal(await readFile(join(f.directory,'.chat-retention-compact-not-owned.sqlite'),'utf8'),'synthetic-unowned-neighbor');
}

test('real SQLite compaction physically shrinks the file while restoring hidden rowids, cursors, references and every protected value',async t=>{
  const f=await fixture(t),beforeInfo=await lstat(f.database),before=beforeInfo.size,result=await f.run(),afterInfo=await lstat(f.database),after=afterInfo.size;
  assert.equal(result.state,'complete',JSON.stringify(result));assert.equal(result.databaseBytesBefore,before);assert.equal(result.databaseBytesAfter,after);assert.ok(after<before);
  assert.deepEqual(inspect(f.database),f.initial);
  assert.deepEqual([afterInfo.uid,afterInfo.gid,afterInfo.mode&0o777],[beforeInfo.uid,beforeInfo.gid,beforeInfo.mode&0o777]);
  const db=new DatabaseSync(f.database);try{
    assert.equal(db.prepare("SELECT rowid FROM messages WHERE id='message-b'").get().rowid,13);
    assert.equal(db.prepare("SELECT last_read_rowid FROM unread_state WHERE conversation_id='chat-a'").get().last_read_rowid,13);
    assert.equal(db.prepare("SELECT last_message_rowid FROM human_learning_watermarks WHERE account_id='account-a'").get().last_message_rowid,92);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM message_attachments WHERE media_id='shared-a'").get().n,2);
    assert.equal(db.prepare("SELECT updates FROM trigger_counter WHERE id='counter'").get().updates,7,'Restoring hidden rowids must not run live application triggers.');
    db.prepare("UPDATE messages SET body=? WHERE id='message-c'").run('合成更新以验证触发器仍存在');
    assert.equal(db.prepare("SELECT updates FROM trigger_counter WHERE id='counter'").get().updates,8);
  }finally{db.close();}
  await assertNoTemporaryFiles(f);
});

test('insufficient free space skips compaction without changing the database, schema or neighboring files',async t=>{
  const f=await fixture(t),before=await readFile(f.database),result=await f.run({freeSpace:0n});
  assert.equal(result.state,'skipped');assert.equal(result.reason,'INSUFFICIENT_SPACE');assert.deepEqual(await readFile(f.database),before);assert.deepEqual(inspect(f.database),f.initial);await assertNoTemporaryFiles(f);
});

for(const [name,sql]of [
  ['no primary key','CREATE TABLE unsupported_no_key(value TEXT); INSERT INTO unsupported_no_key VALUES(\'synthetic\')'],
  ['nullable primary key','CREATE TABLE unsupported_nullable(id TEXT PRIMARY KEY); INSERT INTO unsupported_nullable VALUES(NULL)'],
  ['nonpositive hidden rowid','CREATE TABLE unsupported_nonpositive(id TEXT PRIMARY KEY); INSERT INTO unsupported_nonpositive(rowid,id) VALUES(-1,\'synthetic\')'],
  ['virtual table','CREATE VIRTUAL TABLE unsupported_virtual USING fts5(body)'],
])test('unsupported '+name+' aborts safely before replacing source data or schema',async t=>{
  const f=await fixture(t),db=new DatabaseSync(f.database);db.exec(sql);db.close();const before=inspect(f.database),result=await f.run();
  assert.equal(result.state,'skipped');assert.equal(result.reason,'COMPACTION_SCHEMA_UNSUPPORTED');assert.deepEqual(inspect(f.database),before);await assertNoTemporaryFiles(f);
});

test('an exception before the atomic swap leaves all source data, rowids, schema and trigger counters unchanged',async t=>{
  const f=await fixture(t),before=await readFile(f.database);let copied=false;
  const result=await f.run({afterCopy:async({database,temporary})=>{assert.equal(database,f.database);assert.equal((await lstat(temporary)).isFile(),true);copied=true;throw Error('synthetic-copy-hook-failure');}});
  assert.equal(copied,true);assert.equal(result.state,'skipped');assert.equal(result.reason,'COMPACTION_FAILED');assert.deepEqual(await readFile(f.database),before);assert.deepEqual(inspect(f.database),f.initial);await assertNoTemporaryFiles(f);
});

test('a source update after the copy aborts instead of replacing the newer database with a stale compacted generation',async t=>{
  const f=await fixture(t);let latest;
  const result=await f.run({afterCopy:async()=>{const db=new DatabaseSync(f.database);db.prepare("UPDATE messages SET body=? WHERE id='message-c'").run('合成并发新内容');db.close();latest=inspect(f.database);}});
  assert.equal(result.state,'skipped');assert.equal(result.reason,'DATABASE_CHANGED');assert.deepEqual(inspect(f.database),latest);
  const db=new DatabaseSync(f.database,{readOnly:true});try{assert.equal(db.prepare("SELECT body FROM messages WHERE id='message-c'").get().body,'合成并发新内容');}finally{db.close();}
  await assertNoTemporaryFiles(f);
});

test('a changed temporary generation after verification cannot replace the untouched source database',async t=>{
  const f=await fixture(t),before=await readFile(f.database);
  const result=await f.run({afterCopy:async({temporary})=>{
    const copy=new DatabaseSync(temporary);
    try{copy.exec('CREATE TABLE injected_generation(id TEXT PRIMARY KEY,value TEXT); INSERT INTO injected_generation VALUES(\'synthetic\',\'must never enter source\')');}finally{copy.close();}
  }});
  assert.equal(result.state,'skipped');assert.equal(result.reason,'COMPACTION_COPY_CHANGED');assert.deepEqual(await readFile(f.database),before);assert.deepEqual(inspect(f.database),f.initial);await assertNoTemporaryFiles(f);
});
