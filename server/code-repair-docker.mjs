import{spawn}from'node:child_process';
import*as fs from'node:fs';
import path from'node:path';
import{createHash,createHmac,randomBytes,randomUUID,timingSafeEqual}from'node:crypto';
import{createCodeRepairFiles}from'./code-repair-files.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=message=>{throw new Error(message);};
const safeStage=s=>s&&s.exitCode===0&&s.passed===true&&!s.signal&&!s.timedOut&&!s.overflow;
export function assertCodeRepairReport(report){
  const b=report?.beforeRegression,a=report?.afterRegression,base=report?.baselineTests,all=report?.fullTests;
  if(report?.passed!==true||!b||b.exitCode===0||!Number.isInteger(b.exitCode)||b.tests<1||b.fail<1||b.assertionFailure!==true||b.signal||b.timedOut||b.overflow)fail('新增测试未在原程序上重现断言错误。');
  for(const stage of[a,base,all])if(!safeStage(stage)||!Number.isInteger(stage.tests)||stage.tests<1||!Number.isInteger(stage.pass)||stage.pass<1||stage.fail!==0||stage.cancelled!==0||!Number.isInteger(stage.skipped)||stage.skipped<0||stage.tests!==stage.pass+stage.skipped)fail('隔离测试结果不完整或未通过。');
  if(a.skipped!==0||a.tests!==b.tests||all.tests!==base.tests||all.skipped!==base.skipped||all.pass!==base.pass||!safeStage(report.build))fail('修复前后测试数量不一致，或构建未通过。');
  if(report.isolation?.network!=='none'||report.isolation?.productionDataMounted!==false||report.isolation?.testUid!==65534)fail('缺少有效的隔离环境证明。');
  return true;
}
function command(args,{input='',signal,timeoutMs=20000,maxBytes=12000000}={}){return new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(new Error('程序修复已取消。'));
  const child=spawn('docker',args,{windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});let output='',errorOutput='',done=false,bytes=0;
  const stop=()=>child.kill(),timer=setTimeout(stop,timeoutMs);signal?.addEventListener('abort',stop,{once:true});
  const collect=type=>chunk=>{bytes+=chunk.length;if(bytes>maxBytes){stop();return;}if(type==='out')output+=chunk;else errorOutput+=chunk;};child.stdout.on('data',collect('out'));child.stderr.on('data',collect('err'));
  const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);error?reject(error):resolve(result);};
  child.once('error',()=>finish(new Error('无法启动 Docker，请启动 Docker Desktop 后重试。')));
  child.once('close',(code,termination)=>finish(null,{code,termination,output,errorOutput,aborted:signal?.aborted===true,overflow:bytes>maxBytes}));
  child.stdin.on('error',()=>{});child.stdin.end(input);
});}
export function createCodeRepairDockerRunner({rootDir,jobsDir,files=createCodeRepairFiles({rootDir,jobsRoot:jobsDir})}={}){
  const source=path.join(rootDir,'maintenance','code-repair'),activeNames=new Set();let cached=null,cachedAt=0;
  function fingerprint(){return sha(['Dockerfile','runner.mjs','dependency-overrides.json'].map(name=>fs.readFileSync(path.join(source,name))).concat(['package.json','package-lock.json'].map(name=>fs.readFileSync(path.join(rootDir,name)))).reduce((a,b)=>Buffer.concat([a,b]),Buffer.alloc(0)));}
  async function status({fresh=false}={}){
    if(!fresh&&cached&&Date.now()-cachedAt<15000)return cached;
    const hash=fingerprint(),tag='shop-ai-support-repair:'+hash.slice(0,20);let state;
    try{const result=await command(['image','inspect',tag,'--format','{{json .}}']);if(result.code!==0)throw Error();const info=JSON.parse(result.output);if(info.Config?.Labels?.['support.repair.fingerprint']!==hash||!/^sha256:[a-f0-9]{64}$/.test(info.Id))throw Error();state={available:true,imageId:info.Id,fingerprint:hash,reason:''};}catch{state={available:false,fingerprint:hash,reason:'请启动 Docker Desktop，并准备与当前程序匹配的隔离测试镜像。'};}
    cached=state;cachedAt=Date.now();return state;
  }
  async function prepare(){
    const hash=fingerprint(),tag='shop-ai-support-repair:'+hash.slice(0,20),context=path.join(jobsDir,'image-context-'+randomUUID());fs.mkdirSync(context,{recursive:true});
    for(const name of['Dockerfile','runner.mjs'])fs.copyFileSync(path.join(source,name),path.join(context,name));for(const name of['package.json','package-lock.json'])fs.copyFileSync(path.join(rootDir,name),path.join(context,name));
    const overrides=JSON.parse(fs.readFileSync(path.join(source,'dependency-overrides.json'),'utf8')),lock=JSON.parse(fs.readFileSync(path.join(context,'package-lock.json'),'utf8')),pkg=JSON.parse(fs.readFileSync(path.join(context,'package.json'),'utf8'));
    for(const[name,override]of Object.entries(overrides)){const entry=lock.packages?.['node_modules/'+name];if(entry?.version!==override.recordedVersion||entry.integrity!==override.integrity)fail('当前依赖锁已变化，请重新核对隔离依赖。');entry.version=override.installedVersion;entry.resolved=override.resolved;pkg.overrides={...pkg.overrides,[name]:override.installedVersion};for(const entry of Object.values(lock.packages))if(entry.dependencies?.[name])entry.dependencies[name]=override.installedVersion;}
    fs.writeFileSync(path.join(context,'package.json'),JSON.stringify(pkg,null,2));fs.writeFileSync(path.join(context,'package-lock.json'),JSON.stringify(lock,null,2));
    const result=await command(['build','--label','support.repair.fingerprint='+hash,'--tag',tag,context],{timeoutMs:300000});if(result.code!==0||result.overflow)fail('隔离镜像准备失败：'+result.errorOutput.slice(-1000));cached=null;return status({fresh:true});
  }
  async function container(inputDir,outDir,phase,regressionPath,imageId,signal){
    const name='support-repair-'+randomUUID(),nonce=randomBytes(32).toString('hex');fs.mkdirSync(outDir,{recursive:true});
    activeNames.add(name);
    try{
      const created=await command(['create','--name',name,'--label','support.repair.job=true','-i','--network','none','--read-only','--cap-drop','ALL','--cap-add','SETUID','--cap-add','SETGID','--cap-add','CHOWN','--cap-add','DAC_OVERRIDE','--security-opt','no-new-privileges:true','--memory','2g','--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--tmpfs','/work:rw,nosuid,nodev,size=512m,mode=0755','--mount','type=bind,source='+inputDir+',target=/input,readonly','--mount','type=volume,target=/out',imageId],{signal});
      if(created.code!==0)fail('无法建立隔离测试容器。');
      const result=await command(['start','--attach','--interactive',name],{input:JSON.stringify({nonce,phase,regressionPath}),signal,timeoutMs:440000});
      if(result.aborted||result.termination||result.overflow)fail('隔离测试已中止或超出限制。');
      const lines=result.output.split(/\r?\n/).filter(line=>line.startsWith('CODE_REPAIR_ATTESTATION:'));if(lines.length!==1)fail('隔离测试未返回有效证明。');
      const attestation=JSON.parse(lines[0].slice('CODE_REPAIR_ATTESTATION:'.length)),serialized=JSON.stringify(attestation.report),expected=createHmac('sha256',nonce).update(serialized).digest();
      if(!/^[a-f0-9]{64}$/.test(attestation.signature||'')||!timingSafeEqual(expected,Buffer.from(attestation.signature,'hex'))||attestation.report.phase!==phase||attestation.report.version!==1)fail('隔离测试证明无效。');
      fs.writeFileSync(path.join(outDir,'runner-report.json'),JSON.stringify(attestation.report,null,2));
      if(!attestation.report.passed||result.code!==0){const error=new Error('隔离验证未通过：'+(attestation.report.error||'测试失败')+'\n'+(attestation.report.suite?.failures?.join('\n')||attestation.report.regression?.failures?.join('\n')||attestation.report.regression?.log||'').slice(0,20000));error.runnerReport=attestation.report;throw error;}
      if(phase==='candidate'){const exported=await command(['cp',name+':/out/dist',outDir],{signal,timeoutMs:30000});if(exported.code!==0)fail('隔离构建产物导出失败。');}
      return attestation.report;
    }finally{await command(['rm','--force','--volumes',name],{timeoutMs:15000}).catch(()=>{});activeNames.delete(name);}
  }
  async function validate({snapshot,proposal,materialized,signal}){
    const state=await status({fresh:true});if(!state.available)fail(state.reason);
    const beforeDir=path.join(snapshot.jobDir,'baseline-test');fs.cpSync(snapshot.baselineDir,beforeDir,{recursive:true,errorOnExist:true,force:false});fs.writeFileSync(path.join(beforeDir,materialized.regressionTestPath),proposal.regressionTest.content,{flag:'wx'});
    let before,after;try{before=await container(beforeDir,path.join(snapshot.jobDir,'baseline-output'),'baseline',materialized.regressionTestPath,state.imageId,signal);after=await container(materialized.candidateDir,path.join(snapshot.jobDir,'candidate-output'),'candidate',materialized.regressionTestPath,state.imageId,signal);}catch(error){const failed=error.runnerReport;error.validationReport={passed:false,beforeRegression:before?.regression||failed?.phase==='baseline'&&failed.regression||null,afterRegression:failed?.phase==='candidate'?failed.regression:null,baselineTests:before?.suite||failed?.phase==='baseline'&&failed.suite||null,fullTests:failed?.phase==='candidate'?failed.suite:null,build:failed?.build||null,isolation:failed?.isolation||null,limitations:['隔离验证未全部通过，程序未应用。']};throw error;}
    const report={passed:true,beforeRegression:before.regression,afterRegression:after.regression,baselineTests:before.suite,fullTests:after.suite,build:after.build,isolation:after.isolation,imageId:state.imageId,limitations:['Linux 隔离测试通过；Windows 实机仍需重启核对。','隔离依赖 tinyglobby 使用与本机一致的 0.2.17；原始依赖锁的版本标记不一致。']};assertCodeRepairReport(report);
    const distDir=path.join(snapshot.jobDir,'candidate-output','dist'),distManifest=files.inspectDist({jobDir:snapshot.jobDir,distDir});
    return{report,artifact:{validated:true,proposalDigest:materialized.proposalDigest,baselineDigest:materialized.baselineDigest,distDir,distManifest}};
  }
  const close=async()=>{await Promise.allSettled([...activeNames].map(name=>command(['rm','--force','--volumes',name],{timeoutMs:15000})));};
  return{status,prepare,validate,close};
}
