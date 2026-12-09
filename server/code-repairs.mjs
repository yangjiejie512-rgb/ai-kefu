import*as fs from'node:fs';
import path from'node:path';
import{randomUUID}from'node:crypto';
import{createCodeRepairFiles}from'./code-repair-files.mjs';
import{assertCodeRepairReport}from'./code-repair-docker.mjs';
import{AppError}from'./assistant.mjs';
import{redactCoachText}from'./training-coach.mjs';

const fail=(message,status=400,code='CODE_REPAIR_INVALID')=>{const error=new AppError(message,status);Object.assign(error,{status,code});throw error;};
const field=(value,label,min,max)=>{if(typeof value!=='string'||!value.isWellFormed()||value.trim().length<min||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))fail(label+'格式无效。');return value.trim();};
const parse=value=>JSON.parse(value);
const waitAbort=(promise,signal)=>new Promise((resolve,reject)=>{const abort=()=>reject(new Error('cancelled'));if(signal.aborted)return abort();signal.addEventListener('abort',abort,{once:true});Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
export function createCodeRepairs({db,rootDir,jobsDir=path.join(rootDir,'data','code-repairs'),isMember=()=>false,propose,validate,capabilities,clock=()=>Date.now(),redact=redactCoachText}={}){
  if(!db||typeof propose!=='function'||typeof validate!=='function'||typeof capabilities!=='function')throw Error('Invalid code repair configuration');
  const files=createCodeRepairFiles({rootDir,jobsRoot:jobsDir,clock}),running=new Map();let closed=false;
  db.exec(`CREATE TABLE IF NOT EXISTS code_repair_jobs(id TEXT PRIMARY KEY,created_by TEXT NOT NULL,create_request TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(created_by,create_request));
    CREATE TABLE IF NOT EXISTS code_repair_requests(job_id TEXT NOT NULL,request_id TEXT NOT NULL,PRIMARY KEY(job_id,request_id));`);
  const stamp=()=>new Date(clock()).toISOString();
  function actor(value){if(closed)fail('程序修复服务已关闭。',503);const row=typeof value?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;if(!row||row.disabled||value?.legacyLocal)fail('请先登录超级管理员。',401,'AUTH_REQUIRED');if(row.role!=='owner'||!isMember(row.id))fail('只有当前店铺的超级管理员可以处理程序修复。',403,'ACCESS_FORBIDDEN');return row;}
  function load(id){if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))fail('程序修复编号无效。');const row=db.prepare('SELECT payload FROM code_repair_jobs WHERE id=?').get(id);if(!row)fail('程序修复任务不存在。',404);return parse(row.payload);}
  function save(job){job.updatedAt=stamp();job.version++;db.prepare('UPDATE code_repair_jobs SET payload=? WHERE id=?').run(JSON.stringify(job),job.id);return job;}
  function view(job){const out={};for(const key of['id','title','description','expected','files','state','version','summary','changes','testReport','patchHash','lastError','createdAt','updatedAt','appliedAt','activatedAt','rolledBackAt'])if(job[key]!==undefined)out[key]=job[key];return out;}
  const caps=async()=>{const current=await capabilities();return{canGenerate:current.canGenerate===true,canRunSandbox:current.canRunSandbox===true,canApply:current.canApply===true,canRollback:current.canRollback===true,reasons:Array.isArray(current.reasons)?current.reasons.filter(x=>typeof x==='string').slice(0,8):[],model:current.model||'',provider:current.provider||''};};
  for(const row of db.prepare('SELECT payload FROM code_repair_jobs').all()){
    const job=parse(row.payload);
    if(['generating','testing'].includes(job.state)){job.state='failed';job.lastError='上次程序修复中断。原程序未自动替换，请重新生成。';save(job);}
    if(job.jobDir&&fs.existsSync(path.join(job.jobDir,'apply.json')))try{
      let activation=files.checkActivation({jobDir:job.jobDir});
      if(['applying','rolling-back'].includes(activation.state)){files.rollback({jobDir:job.jobDir});activation=files.checkActivation({jobDir:job.jobDir});}
      if(activation.state==='rolled-back'){if(job.state!=='rolled-back'){job.state='rolled-back';job.rolledBackAt=stamp();job.lastError='已恢复应用前的程序文件。';save(job);}}
      else if(activation.state==='applied-pending-restart'&&activation.matches){job.state='applied';job.activatedAt=stamp();job.lastError='';save(job);}
      else{job.state='applied-pending-restart';job.lastError='应用文件与记录不一致，无法确认新版生效。请核对备份，必要时恢复。';save(job);}
    }catch{job.state='applied-pending-restart';job.lastError='上次应用或恢复中断，自动恢复受阻。备份已保留，请使用独立恢复工具核实。';save(job);}
    else if(['applying','rolling-back'].includes(job.state)){job.state='failed';job.lastError='上次应用在替换程序前中断，请重新生成并核对。';save(job);}
  }
  async function list(value){actor(value);const capabilities=await caps();actor(value);return{capabilities,jobs:db.prepare('SELECT payload FROM code_repair_jobs ORDER BY rowid DESC LIMIT 50').all().map(row=>view(parse(row.payload))),files:files.catalog()};}
  async function get(id,value){actor(value);const capabilities=await caps();actor(value);return{job:view(load(id)),capabilities};}
  async function create(input,value){const owner=actor(value),request=field(input?.requestId,'请求标识',1,100);const duplicate=db.prepare('SELECT payload FROM code_repair_jobs WHERE created_by=? AND create_request=?').get(owner.id,request);if(duplicate)return{job:view(parse(duplicate.payload))};
    const description=field(redact(field(input.description,'故障说明',20,6000)),'故障说明',20,6000),expected=field(redact(field(input.expected,'预期结果',5,3000)),'预期结果',5,3000),catalog=new Set(files.catalog().map(file=>file.path));
    if(!Array.isArray(input.files)||input.files.length<1||input.files.length>6||new Set(input.files).size!==input.files.length||input.files.some(file=>!catalog.has(file)))fail('请选择 1 至 6 个允许修复的业务文件。');
    const job={id:randomUUID(),title:description.slice(0,60),description,expected,files:[...input.files],createdBy:owner.id,state:'new',version:1,summary:'',changes:[],testReport:null,patchHash:'',lastError:'',createdAt:stamp(),updatedAt:stamp()};
    db.prepare('INSERT INTO code_repair_jobs VALUES(?,?,?,?)').run(job.id,owner.id,request,JSON.stringify(job));return{job:view(job)};
  }
  function version(job,input){if(!Number.isInteger(input?.expectedVersion)||input.expectedVersion!==job.version)fail('任务已更新，请刷新后重试。',409,'CODE_REPAIR_CONFLICT');}
  function evidence(job,result){assertCodeRepairReport(result?.report);const checked=files.validateProposal(job.snapshot,job.proposal),artifact=result?.artifact;if(artifact?.validated!==true||artifact.proposalDigest!==checked.digest||artifact.baselineDigest!==job.snapshot.digest||!Array.isArray(artifact.distManifest))fail('缺少与补丁匹配的真实构建产物。');const actual=files.inspectDist({jobDir:job.jobDir,distDir:artifact.distDir});if(JSON.stringify(actual)!==JSON.stringify(artifact.distManifest))fail('构建产物的实际内容与验证记录不一致。',409);return checked;}
  async function generate(id,input,value){const owner=actor(value),job=load(id),request=field(input?.requestId,'请求标识',1,100);
    if(db.prepare('SELECT 1 FROM code_repair_requests WHERE job_id=? AND request_id=?').get(id,request))return{job:view(job)};version(job,input);
    if(!['new','failed','blocked'].includes(job.state))fail('当前任务不能重新生成。',409);if(running.size)fail('已有程序修复正在运行，请完成后再试。',409,'CODE_REPAIR_BUSY');
    const capabilities=await caps();actor(value);version(load(id),input);if(running.size)fail('已有程序修复正在运行，请完成后再试。',409,'CODE_REPAIR_BUSY');
    if(!capabilities.canGenerate||!capabilities.canRunSandbox){job.state='blocked';job.lastError=capabilities.reasons.join('；')||'模型或隔离测试环境尚未准备好。';save(job);return{job:view(job)};}
    db.prepare('INSERT INTO code_repair_requests VALUES(?,?)').run(id,request);job.state='generating';job.lastError='';job.changes=[];job.testReport=null;job.patchHash='';job.jobDir=path.join(jobsDir,id+'-'+randomUUID());save(job);
    const controller=new AbortController(),expectedVersion=job.version;const context={controller,promise:null};running.set(id,context);
    const checkpoint=()=>{if(closed||controller.signal.aborted)throw Error('cancelled');actor(owner);const latest=load(id);if(!['generating','testing'].includes(latest.state)||latest.version!==job.version)throw Error('changed');};
    context.promise=(async()=>{let phase='snapshot';try{
      checkpoint();job.snapshot=files.snapshot({jobDir:job.jobDir,selectedPaths:job.files});const selected=files.readSelected(job.snapshot);phase='model';
      const proposal=await waitAbort(propose({description:job.description,expected:job.expected,files:selected,signal:controller.signal}),controller.signal);checkpoint();
      job.proposal=files.validateProposal(job.snapshot,proposal);job.summary=String(proposal.summary||'已生成业务代码修复，等待隔离验证。').slice(0,1500);job.patchHash=job.proposal.digest;job.changes=job.proposal.files.map(file=>({path:file.path,before:selected.find(row=>row.path===file.path)?.content||'',after:file.content}));
      const materialized=files.materialize(job.snapshot,job.proposal,{jobDir:job.jobDir});job.state='testing';save(job);phase='validation';
      const result=await waitAbort(validate({snapshot:job.snapshot,proposal:job.proposal,materialized,signal:controller.signal}),controller.signal);checkpoint();files.verifySnapshot(job.snapshot);evidence(job,result);
      job.testReport=result.report;job.artifact=result.artifact;job.state='ready';job.lastError='';save(job);
    }catch(error){if(!closed){const latest=load(id);if(['generating','testing'].includes(latest.state)&&latest.version>=expectedVersion){job.state='failed';job.lastError=phase==='model'?'模型未能生成有效修复。原程序未替换，可以检查模型连接后重试。':phase==='validation'?'隔离验证未通过。原程序未替换，请核对故障描述和测试结果。':'修复副本准备失败。原程序未替换，请刷新任务后重试。';if(phase==='validation'&&error.validationReport?.passed===false)job.testReport=error.validationReport;if(error.status===401||error.status===403){job.state='blocked';job.lastError='管理员权限已变化，本次修复已停止。';}save(job);}}}finally{running.delete(id);}})();
    return{job:view(job)};
  }
  async function apply(id,input,value){actor(value);const job=load(id);version(job,input);if(input?.confirm!==true||input.patchHash!==job.patchHash||job.state!=='ready')fail('请核对本次补丁并确认应用。',409);const capabilities=await caps();actor(value);version(load(id),input);if(!capabilities.canApply)fail('当前环境不能应用程序修复。',409);if(running.size)fail('请等待正在运行的修复完成。',409);
    evidence(job,{report:job.testReport,artifact:job.artifact});job.state='applying';save(job);
    try{files.apply(job.snapshot,job.proposal,job.artifact,{jobDir:job.jobDir});job.state='applied-pending-restart';job.appliedAt=stamp();job.lastError='';save(job);return{job:view(job)};}
    catch(error){let journal=null;try{journal=files.checkActivation({jobDir:job.jobDir});}catch{}job.state=journal?.state==='rolled-back'?'rolled-back':journal?'applied-pending-restart':'ready';job.lastError='程序应用未完成，请刷新后核对记录与备份。';save(job);throw error;}
  }
  async function rollback(id,input,value){actor(value);const job=load(id);version(job,input);if(input?.confirm!==true||!['applied-pending-restart','applied'].includes(job.state))fail('请确认恢复已应用的程序。',409);const capabilities=await caps();actor(value);version(load(id),input);if(!capabilities.canRollback||running.size)fail('当前不能恢复程序。',409);job.state='rolling-back';save(job);try{files.rollback({jobDir:job.jobDir});job.state='rolled-back';job.rolledBackAt=stamp();job.lastError='';save(job);return{job:view(job)};}catch(error){job.state='applied-pending-restart';job.lastError='恢复未完成，备份已保留，请刷新后重试或使用独立恢复工具。';save(job);throw error;}}
  async function close(){closed=true;for(const context of running.values())context.controller.abort();await Promise.allSettled([...running.values()].map(context=>context.promise));running.clear();}
  return{list,get,create,generate,apply,rollback,close};
}
