import * as fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCodeRepairFiles} from '../server/code-repair-files.mjs';

const error=(message,code='CODE_REPAIR_RECOVERY_INVALID')=>Object.assign(new Error(message),{code});
function noLinks(value,{missing=false}={}){
  const absolute=path.resolve(value),parsed=path.parse(absolute);let current=parsed.root;
  for(const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)){
    current=path.join(current,part);let stat;
    try{stat=fs.lstatSync(current);}catch(caught){if(missing&&caught.code==='ENOENT')return;throw error('恢复目录暂时无法读取，未执行覆盖。');}
    if(stat.isSymbolicLink())throw error('恢复目录或记录含有链接，已停止覆盖。');
  }
}
function readJournal(file){
  noLinks(file);const before=fs.lstatSync(file);
  if(!before.isFile()||before.nlink>1||before.size>2*1024*1024)throw error('恢复记录不是有效的独立文件，已停止覆盖。');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let content;
  try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.dev!==before.dev||stat.ino!==before.ino||stat.nlink>1)throw error('恢复记录读取期间发生变化，已停止覆盖。');content=fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
  const after=fs.lstatSync(file);if(after.isSymbolicLink()||after.dev!==before.dev||after.ino!==before.ino||after.size!==Buffer.byteLength(content)||after.mtimeMs!==before.mtimeMs)throw error('恢复记录读取期间发生变化，已停止覆盖。');
  let value;try{value=JSON.parse(content);}catch{throw error('恢复记录损坏，已停止覆盖。');}
  if(value?.version!==1||typeof value.state!=='string')throw error('恢复记录版本或状态无效，已停止覆盖。');
  return value;
}
function safeLog(root,record){
  try{
    const directory=path.join(root,'logs');noLinks(directory,{missing:true});fs.mkdirSync(directory,{recursive:true});noLinks(directory);
    const file=path.join(directory,'code-repair-recovery.log');noLinks(file,{missing:true});const previous=fs.existsSync(file)?fs.lstatSync(file):null;
    if(previous&&(!previous.isFile()||previous.nlink>1))return false;
    const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW||0),0o600);
    try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink>1||previous&&(stat.dev!==previous.dev||stat.ino!==previous.ino))return false;fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    return true;
  }catch{return false;}
}

export function recoverLastCodeRepair({rootDir,clock=()=>Date.now(),createFiles=createCodeRepairFiles}={}){
  if(typeof rootDir!=='string'||!path.isAbsolute(rootDir))throw error('必须从客服项目文件夹运行恢复工具。');
  const root=path.resolve(rootDir),jobsDir=path.join(root,'data','code-repairs');let selected;
  try{
    noLinks(root);if(!fs.lstatSync(root).isDirectory())throw error('客服项目目录无效。');
    const candidates=[];
    noLinks(jobsDir,{missing:true});
    if(fs.existsSync(jobsDir)){
      noLinks(jobsDir);if(!fs.lstatSync(jobsDir).isDirectory())throw error('修复任务目录无效，未执行覆盖。');
      for(const entry of fs.readdirSync(jobsDir,{withFileTypes:true})){
        if(!/^[A-Za-z0-9_-]{1,100}$/.test(entry.name))continue;
        const directory=path.join(jobsDir,entry.name);noLinks(directory);
        if(!fs.lstatSync(directory).isDirectory())continue;
        const journalPath=path.join(directory,'apply.json');noLinks(journalPath,{missing:true});if(!fs.existsSync(journalPath))continue;
        const journal=readJournal(journalPath);if(!['applied-pending-restart','applying','rolling-back'].includes(journal.state))continue;
        const timestamp=Date.parse(journal.appliedAt||journal.createdAt||'');if(!Number.isFinite(timestamp))throw error('修复记录缺少有效应用时间，无法安全选择上次版本。');
        candidates.push({jobDir:directory,id:entry.name,state:journal.state,timestamp});
      }
    }
    candidates.sort((a,b)=>b.timestamp-a.timestamp||a.id.localeCompare(b.id));
    if(candidates.length>1&&candidates[0].timestamp===candidates[1].timestamp)throw error('最新两份应用记录时间相同，无法安全选择恢复目标。');
    selected=candidates[0];
    if(!selected){const logSaved=safeLog(root,{at:new Date(clock()).toISOString(),operation:'recover',result:'not-found'});return {ok:true,restored:false,logSaved};}
    const files=createFiles({rootDir:root,jobsRoot:jobsDir,clock}),restored=files.rollback({jobDir:selected.jobDir});
    if(restored?.state!=='rolled-back')throw error('恢复工具未返回完成结果，请核对备份后重试。');
    const logSaved=safeLog(root,{at:new Date(clock()).toISOString(),operation:'recover',jobId:selected.id,previousState:selected.state,result:'rolled-back'});
    return {ok:true,restored:true,jobId:selected.id,logSaved};
  }catch(caught){
    const reason=/^CODE_REPAIR_[A-Z_]+$/.test(caught?.code||'')?caught.code:'CODE_REPAIR_RECOVERY_FAILED';
    safeLog(root,{at:new Date(clock()).toISOString(),operation:'recover',...(selected?{jobId:selected.id}:{}),result:'failed',reason});
    if(reason==='CODE_REPAIR_ROLLBACK_CONFLICT')throw error('应用后的程序或页面又有修改，已拒绝覆盖。请保留当前文件并核对上次备份。',reason);
    if(reason==='CODE_REPAIR_BUSY')throw error('另一个程序应用或恢复任务正在运行，请完成后再试。',reason);
    if(caught?.code==='CODE_REPAIR_RECOVERY_INVALID')throw caught;
    throw error('未能安全恢复程序。备份已保留，请核对恢复记录和文件版本后重试。',reason);
  }
}

function main(){
  const rootDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  try{
    if(Number(process.versions.node.split('.')[0])<24)throw error('请安装 Node.js 24 或更新版本后重试。');
    console.log('正在核对最近应用的程序修复及其备份……');
    const result=recoverLastCodeRepair({rootDir});
    if(result.restored){console.log('恢复完成：已恢复这次修复前的程序和页面。');console.log('本工具没有启动或停止客服，没有修改客户订单或数据库。');console.log('请保存客服草稿，然后双击项目文件夹中的“重启客服.cmd”。');}
    else console.log('没有找到可恢复的已应用程序修复，本次没有修改程序。');
    if(!result.logSaved)console.log('恢复日志暂时无法保存，请保留本窗口结果。');
  }catch(caught){console.error('恢复未完成：'+caught.message);console.error('本工具没有启动或停止客服；请保留此窗口提示。');process.exitCode=1;}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main();
