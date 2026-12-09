import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {lstat,chmod,open,rename,unlink,statfs,realpath} from 'node:fs/promises';
import {isAbsolute,join,resolve,dirname} from 'node:path';

const q=value=>'"'+String(value).replaceAll('"','""')+'"';
const fail=code=>{const error=new Error(code);error.code=code;throw error;};
const safeNumber=value=>Number.isSafeInteger(value)&&value>=0;
async function regular(path){const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)fail('UNSAFE_DATABASE');return info;}
function check(db){if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())fail('DATABASE_INVALID');}
function rowidTables(db){
  const rows=db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  return rows.map(row=>{
    if(/\bVIRTUAL\s+TABLE\b/iu.test(row.sql||''))fail('COMPACTION_SCHEMA_UNSUPPORTED');
    if(/\bWITHOUT\s+ROWID\b/iu.test(row.sql||''))return {...row,withoutRowid:true};
    const columns=db.prepare('PRAGMA table_xinfo('+q(row.name)+')').all(),keys=columns.filter(column=>column.pk).sort((a,b)=>a.pk-b.pk);
    if(!keys.length||columns.some(column=>column.hidden)||columns.some(column=>['rowid','_rowid_','oid'].includes(column.name.toLowerCase())))fail('COMPACTION_SCHEMA_UNSUPPORTED');
    if(db.prepare('SELECT 1 FROM '+q(row.name)+' WHERE rowid<=0 OR '+keys.map(column=>q(column.name)+' IS NULL').join(' OR ')+' LIMIT 1').get())fail('COMPACTION_SCHEMA_UNSUPPORTED');
    return {...row,keys,integerKey:keys.length===1&&keys[0].type.toUpperCase()==='INTEGER'};
  });
}

/** Offline only. Compact a separate copy, restore hidden rowids, verify it,
 * then atomically replace the original. A plain VACUUM can renumber messages
 * and break the app's unread and learning cursors. No backup is retained. */
export async function compactChatDatabase({dataDirectory,freeSpace,afterCopy}={}){
  if(typeof dataDirectory!=='string'||!isAbsolute(dataDirectory)||resolve(dataDirectory)!==dataDirectory)fail('UNSAFE_DATA_DIRECTORY');
  const directory=await lstat(dataDirectory);if(!directory.isDirectory()||directory.isSymbolicLink()||await realpath(dataDirectory)!==dataDirectory)fail('UNSAFE_DATA_DIRECTORY');
  const database=join(dataDirectory,'store.sqlite'),initial=await regular(database),before=initial.size;
  const skip=reason=>({format:1,state:'skipped',reason,databaseBytesBefore:before,databaseBytesAfter:before});
  const capacity=freeSpace??await statfs(dataDirectory,{bigint:true}).then(value=>value.bavail*value.bsize);
  if(typeof capacity!=='bigint'||capacity<BigInt(before)*2n+64n*1024n*1024n)return skip('INSUFFICIENT_SPACE');
  let source,copy,temporary=null,swapped=false;
  try{
    source=new DatabaseSync(database);source.exec('PRAGMA busy_timeout=5000');
    check(source);const tables=rowidTables(source);
    const pageSize=source.prepare('PRAGMA page_size').get().page_size,freePages=source.prepare('PRAGMA freelist_count').get().freelist_count;
    if(!safeNumber(pageSize)||!safeNumber(freePages)||freePages===0)return skip('NO_FREE_PAGES');
    // Ensure the standalone replacement never meets a previous generation's
    // WAL. SQLite itself checkpoints/removes its own sidecars on close.
    const checkpoint=source.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();if(checkpoint.busy)fail('DATABASE_BUSY');
    const journal=source.prepare('PRAGMA journal_mode=DELETE').get();if(journal.journal_mode!=='delete')fail('DATABASE_BUSY');
    source.exec('PRAGMA synchronous=FULL');
    temporary=join(dataDirectory,'.chat-retention-compact-'+randomUUID()+'.sqlite');
    source.prepare('VACUUM INTO ?').run(temporary);await chmod(temporary,initial.mode&0o777);await regular(temporary);
    const snapshot=await regular(database),dataVersion=source.prepare('PRAGMA data_version').get().data_version;
    copy=new DatabaseSync(temporary);copy.exec('PRAGMA foreign_keys=OFF; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE');
    copy.prepare('ATTACH DATABASE ? AS retention_original').run(database);
    const triggers=copy.prepare("SELECT name,sql FROM main.sqlite_schema WHERE type='trigger' ORDER BY name").all();
    copy.exec('BEGIN IMMEDIATE');
    try{
      for(const trigger of triggers)copy.exec('DROP TRIGGER '+q(trigger.name));
      for(const table of tables){
        if(table.withoutRowid||table.integerKey)continue;
        const match=table.keys.map(key=>'original.'+q(key.name)+' IS target.'+q(key.name)).join(' AND ');
        copy.exec('UPDATE main.'+q(table.name)+' SET rowid=-rowid');
        copy.exec('UPDATE main.'+q(table.name)+' AS target SET rowid=(SELECT original.rowid FROM retention_original.'+q(table.name)+' AS original WHERE '+match+')');
      }
      for(const trigger of triggers)copy.exec(trigger.sql);
      copy.exec('COMMIT');
    }catch(error){if(copy.isTransaction)copy.exec('ROLLBACK');throw error;}
    for(const table of tables){
      if(table.withoutRowid)continue;
      const match=table.keys.map(key=>'original.'+q(key.name)+' IS target.'+q(key.name)).join(' AND ');
      const n=copy.prepare('SELECT COUNT(*) n FROM main.'+q(table.name)).get().n;
      if(n!==copy.prepare('SELECT COUNT(*) n FROM retention_original.'+q(table.name)).get().n
        ||copy.prepare('SELECT 1 FROM main.'+q(table.name)+' AS target LEFT JOIN retention_original.'+q(table.name)+' AS original ON '+match+' WHERE original.rowid IS NULL OR target.rowid!=original.rowid LIMIT 1').get())fail('ROWID_VERIFICATION_FAILED');
    }
    const schemas=db=>db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    if(JSON.stringify(schemas(source))!==JSON.stringify(schemas(copy)))fail('COMPACTION_SCHEMA_CHANGED');
    check(copy);const verifiedCopy=await regular(temporary);await afterCopy?.({database,temporary});
    const unchangedCopy=await regular(temporary);
    if(unchangedCopy.ino!==verifiedCopy.ino||unchangedCopy.dev!==verifiedCopy.dev||unchangedCopy.size!==verifiedCopy.size||unchangedCopy.mtimeMs!==verifiedCopy.mtimeMs)fail('COMPACTION_COPY_CHANGED');
    const final=await regular(database);
    if(final.ino!==snapshot.ino||final.dev!==snapshot.dev||final.size!==snapshot.size||final.mtimeMs!==snapshot.mtimeMs||source.prepare('PRAGMA data_version').get().data_version!==dataVersion)fail('DATABASE_CHANGED');
    copy.close();copy=null;source.close();source=null;
    const copied=await regular(temporary);
    if(copied.uid!==initial.uid||copied.gid!==initial.gid||(copied.mode&0o777)!==(initial.mode&0o777))fail('COMPACTION_OWNERSHIP_MISMATCH');
    if(copied.ino!==verifiedCopy.ino||copied.dev!==verifiedCopy.dev||copied.size!==verifiedCopy.size||copied.mtimeMs!==verifiedCopy.mtimeMs)fail('COMPACTION_COPY_CHANGED');
    if(copied.size>=before)return skip('NO_PHYSICAL_GAIN');
    const current=await regular(database);if(current.ino!==final.ino||current.dev!==final.dev||current.size!==final.size||current.mtimeMs!==final.mtimeMs)fail('DATABASE_CHANGED');
    for(const suffix of ['-wal','-shm','-journal']){
      try{await lstat(database+suffix);fail('DATABASE_BUSY');}catch(error){if(error.code!=='ENOENT')throw error;}
    }
    const file=await open(temporary,'r+');try{await file.sync();}finally{await file.close();}
    await rename(temporary,database);swapped=true;temporary=null;
    if(process.platform!=='win32'){const parent=await open(dirname(database),'r');try{await parent.sync();}finally{await parent.close();}}
    const result=await regular(database);
    return {format:1,state:'complete',databaseBytesBefore:before,databaseBytesAfter:result.size};
  }catch(error){
    if(swapped)throw error;
    const allowed=new Set(['COMPACTION_SCHEMA_UNSUPPORTED','DATABASE_BUSY','DATABASE_CHANGED','DATABASE_INVALID','COMPACTION_SCHEMA_CHANGED','COMPACTION_COPY_CHANGED','COMPACTION_OWNERSHIP_MISMATCH','ROWID_VERIFICATION_FAILED']);
    return skip(allowed.has(error.code)?error.code:'COMPACTION_FAILED');
  }finally{
    try{copy?.close();}catch{}try{source?.close();}catch{}
    // Only this invocation's generated, regular, same-directory temporary
    // files may be removed. Never remove the live DB or its WAL/SHM.
    if(temporary&&dirname(temporary)===dataDirectory)for(const suffix of ['','-journal','-wal','-shm']){
      const path=temporary+suffix;try{await regular(path);await unlink(path);}catch{}
    }
  }
}
