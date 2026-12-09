import{spawn}from'node:child_process';
import*as fs from'node:fs';
import path from'node:path';
import{createHash,createHmac}from'node:crypto';

// This file is copied into the trusted image, outside the untrusted workspace.
// Its parent stays root only to attest results; tested code always runs as
// nobody, without network, host data, credentials, Docker socket or privileges.
let raw='';for await(const chunk of process.stdin){raw+=chunk;if(raw.length>4096)throw Error('Invalid runner input');}
const input=JSON.parse(raw);
if(!/^[a-f0-9]{64}$/.test(input.nonce||'')||!['baseline','candidate'].includes(input.phase)
  ||!/^tests\/code-repair-regression-[a-f0-9]{12,64}\.test\.mjs$/.test(input.regressionPath||''))throw Error('Invalid runner contract');
const report={version:1,phase:input.phase,isolation:{network:'none',productionDataMounted:false,testUid:65534},passed:false};
const sha=value=>createHash('sha256').update(value).digest('hex');
function files(root){const rows=[];const walk=folder=>{for(const entry of fs.readdirSync(folder,{withFileTypes:true})){const name=path.join(folder,entry.name),st=fs.lstatSync(name);if(st.isSymbolicLink()||!st.isDirectory()&&!st.isFile())throw Error('Unexpected input object');if(st.isDirectory())walk(name);else rows.push({path:path.relative(root,name).split(path.sep).join('/'),sha256:sha(fs.readFileSync(name))});}};walk(root);return rows;}
const baseline=files('/input');if(!baseline.some(row=>row.path===input.regressionPath))throw Error('Missing regression test');
const environment={PATH:'/usr/local/bin:/usr/bin:/bin',HOME:'/tmp',TMPDIR:'/tmp',NODE_ENV:'test',CI:'1'};
function run(command,args,timeoutMs=120000){return new Promise(resolve=>{let output='',overflow=false,timedOut=false;const child=spawn(command,args,{cwd:'/work',env:environment,uid:65534,gid:65534,stdio:['ignore','pipe','pipe']});const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},timeoutMs);const collect=chunk=>{if(output.length+chunk.length>8000000){overflow=true;child.kill('SIGKILL');}else output+=chunk.toString('utf8');};child.stdout.on('data',collect);child.stderr.on('data',collect);child.once('error',()=>{clearTimeout(timer);resolve({exitCode:null,signal:null,timedOut:false,overflow:false,passed:false,log:'Command could not start'});});child.once('close',(exitCode,signal)=>{clearTimeout(timer);resolve({exitCode,signal,timedOut,overflow,passed:exitCode===0&&!signal&&!timedOut&&!overflow,output,log:output.slice(-3000)});});});}
function tap(result){const number=name=>{const matches=[...String(result.output||'').matchAll(new RegExp('^# '+name+' (\\d+)\\s*$','gm'))];return matches.length?Number(matches.at(-1)[1]):null;};const tests=number('tests'),pass=number('pass'),fail=number('fail'),skipped=number('skipped'),cancelled=number('cancelled'),lines=String(result.output||'').split('\n'),failures=[];for(let i=0;i<lines.length&&failures.length<10;i++)if(/^\s*not ok \d/.test(lines[i]))failures.push(lines.slice(i,i+45).join('\n').slice(0,2500));return{exitCode:result.exitCode,signal:result.signal,timedOut:result.timedOut,overflow:result.overflow,tests,pass,fail,skipped,cancelled,assertionFailure:/ERR_ASSERTION/.test(result.output||''),passed:result.passed&&tests>0&&pass>0&&fail===0&&cancelled===0&&skipped!==null,log:result.log,failures};}
try{
  fs.chmodSync('/out',0o700);
  fs.cpSync('/input','/work',{recursive:true,dereference:false});
  for(const row of files('/work')){fs.chownSync('/work/'+row.path,0,0);fs.chmodSync('/work/'+row.path,0o444);}
  const ownDirs=folder=>{fs.chownSync(folder,0,0);fs.chmodSync(folder,0o555);for(const entry of fs.readdirSync(folder,{withFileTypes:true}))if(entry.isDirectory())ownDirs(path.join(folder,entry.name));};ownDirs('/work');
  fs.chmodSync('/work',0o755);
  for(const name of['dist','data','logs']){const folder='/work/'+name;if(fs.existsSync(folder))throw Error('Unexpected mutable directory');fs.mkdirSync(folder);fs.chmodSync(folder,0o700);fs.chownSync(folder,65534,65534);}fs.chmodSync('/work',0o555);
  fs.symlinkSync('/opt/deps/node_modules','/work/node_modules','dir');
  report.regression=tap(await run(process.execPath,['--test','--test-concurrency=1','--test-reporter=tap',input.regressionPath],45000));
  const regressionValid=input.phase==='baseline'
    ?report.regression.exitCode!==0&&report.regression.tests>0&&report.regression.fail>0&&report.regression.assertionFailure&&!report.regression.signal&&!report.regression.timedOut&&!report.regression.overflow
    :report.regression.passed&&report.regression.skipped===0;
  if(!regressionValid)throw Error(input.phase==='baseline'?'The regression did not reproduce an assertion failure':'The candidate regression did not pass');
  const tests=fs.readdirSync('/work/tests').filter(name=>name.endsWith('.test.mjs')&&'tests/'+name!==input.regressionPath).sort().map(name=>'tests/'+name);
  if(!tests.length)throw Error('No trusted tests');
  report.suite=tap(await run(process.execPath,['--test','--test-concurrency=4','--test-reporter=tap',...tests],240000));
  if(!report.suite.passed)throw Error('The fixed regression suite did not pass');
  if(input.phase==='candidate'){
    const built=await run(process.execPath,['/opt/deps/node_modules/vite/bin/vite.js','build','--configLoader','native'],120000);report.build={exitCode:built.exitCode,signal:built.signal,timedOut:built.timedOut,passed:built.passed,log:built.log};
    if(!built.passed||!fs.existsSync('/work/dist/index.html'))throw Error('The candidate build did not pass');
  }
  report.sourceUnchanged=baseline.every(row=>fs.existsSync('/work/'+row.path)&&fs.lstatSync('/work/'+row.path).isFile()&&sha(fs.readFileSync('/work/'+row.path))===row.sha256);
  if(!report.sourceUnchanged)throw Error('Tests changed pinned source or regression files');
  if(input.phase==='candidate'){
    const output=files('/work/dist');if(!output.length||output.length>1000||output.some(row=>row.path.startsWith('../'))||output.reduce((total,row)=>total+fs.statSync('/work/dist/'+row.path).size,0)>32*1024*1024)throw Error('Invalid build output');
    fs.cpSync('/work/dist','/out/dist',{recursive:true,dereference:false});report.distFiles=output.length;
  }
  report.passed=true;
}catch(error){report.error=String(error.message).slice(0,200);}
const serialized=JSON.stringify(report),signature=createHmac('sha256',input.nonce).update(serialized).digest('hex');
console.log('CODE_REPAIR_ATTESTATION:'+JSON.stringify({report,signature}));
if(!report.passed)process.exitCode=1;
