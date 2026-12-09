import {DatabaseSync} from 'node:sqlite';
import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {planChatRetention,applyChatRetention} from '../../server/chat-retention.mjs';
import {compactChatDatabase} from './chat-retention-compact.mjs';

export async function runChatRetention(args){
  const options={};
  for(let i=0;i<args.length;i++){
    const name=args[i];if(name==='--permanent-delete-ack'){if(options.ack)throw Error('CONFIG_INVALID');options.ack=true;continue;}
    const keys={'--data':'data','--mode':'mode','--keep-months':'months','--now':'now','--expected-plan-hash':'hash'};
    if(!keys[name]||options[keys[name]]!==undefined||!args[i+1]||args[i+1].startsWith('--'))throw Error('CONFIG_INVALID');
    options[keys[name]]=args[++i];
  }
  if(!options.ack||options.months!=='2'||!['plan','apply','compact'].includes(options.mode)||!isAbsolute(options.data||'')||resolve(options.data)!==options.data)throw Error('CONFIG_INVALID');
  const at=Date.parse(options.now||'');if(!Number.isSafeInteger(at)||new Date(at).toISOString()!==options.now)throw Error('CONFIG_INVALID');
  const root=await lstat(options.data);if(!root.isDirectory()||root.isSymbolicLink()||await realpath(options.data)!==options.data)throw Error('CONFIG_INVALID');
  if(options.mode==='compact')return compactChatDatabase({dataDirectory:options.data});
  const path=join(options.data,'store.sqlite'),info=await lstat(path);
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)throw Error('CONFIG_INVALID');
  const db=new DatabaseSync(path,{readOnly:options.mode==='plan'});
  try{
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
    const config={enabled:true,keepMonths:2,permanentDeletionAcknowledged:true},clock=()=>at;
    const result=options.mode==='plan'?planChatRetention(db,{clock,config}):applyChatRetention(db,{clock,config,expectedPlanHash:options.hash});
    return {format:1,mode:options.mode,cutoffAt:result.cutoff,planHash:result.planHash,
      candidates:{messages:result.counts.messages,attachments:result.counts.chatAssets,conversations:result.counts.conversations},
      protectedConversations:Object.values(result.blockedCounts).reduce((sum,n)=>sum+n,0),
      ...(options.mode==='apply'?{complete:result.complete,completedAt:result.completedAt,deletedMessages:result.counts.messages,deletedAttachments:result.counts.chatAssets,
        reclaimedBlobBytes:result.counts.buyerMediaBytes+result.counts.chatAssetBytes,reusableDatabaseBytes:result.reusableBytesIncrease}:{}),
      batchLimited:result.batchLimited,physicalSpaceReclaimed:false};
  }finally{db.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  process.umask(0o077);
  try{console.log(JSON.stringify(await runChatRetention(process.argv.slice(2))));}
  catch(error){console.log(JSON.stringify({format:1,state:'failed',complete:false,errorCode:/^RETENTION_[A-Z_]+$/u.test(error.code||'')?error.code:'ENGINE_FAILED'}));process.exitCode=2;}
}
