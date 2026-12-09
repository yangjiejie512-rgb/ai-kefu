import * as nativeFs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID}from'node:crypto';

const serverFiles=['assistant','buyer-input','buyer-context','buyer-links','buyer-vision','conversation-routing','fixed-replies','knowledge-retrieval','product-accessories','product-details-view','product-dispatch-policy','product-recommendations','product-reference','product-sale-claims','product-stock','product-warmth','approved-product-accessories','merchant-accessory-policy','official-accessory-scan','official-size-reference','official-size-chart-scan','official-product-measurements','official-chart-images','size-reference-guard','size-chart-extraction','styling-recommendations','styling-ranker','stock-shopping-recommendations','reply-format','screenshot-product-match','screenshot-product-compare'];
const sharedFiles=['after-sales-intent','buyer-emotion','fixed-query-promise','fulfilment-ack','logistics-intent','ordinary-conversation','order-card-conversation','order-note-drafts','order-note-status','order-price-intent','product-recommendation-context','product-shopping-intent','product-stock-context','recommendation-limits','reply-language','styling-intent','stock-shopping-intent'];
const srcFiles=['AssignmentBar.jsx','BuyerMedia.jsx','ChatMedia.jsx','ConversationActivity.jsx','ConversationDetails.jsx','ConversationReadState.jsx','ConversationSearch.jsx','FixedReplies.jsx','HandoffAlerts.jsx','ImageViewer.jsx','InboxNavigation.jsx','KnowledgeDirectory.jsx','ManualCopyText.jsx','MessageProductCards.jsx','ProductDetails.jsx','ReceivedCard.jsx','SizeChartEditor.jsx','TrainingCenter.jsx','TrainingCoach.jsx','TrainingRepair.jsx','VoiceComposer.jsx','aftersales-view.mjs','browser-compat.mjs','chat-links.mjs','composer-drafts.mjs','duplicate-confirmation.mjs','handoff-state.mjs','image-viewer-geometry.mjs','inbox-scope.mjs','message-actions.mjs','outside-dismiss.mjs','product-match-display.mjs','product-picker.mjs','received-product-card.css','reply-action-editor.css','size-chart-upload.mjs','use-composer-draft.jsx','use-outside-dismiss.mjs','voice-utils.mjs','wechat-emojis.mjs','workspace-sync.mjs'];
export const CODE_REPAIR_EDITABLE_FILES=Object.freeze([...serverFiles.map(name=>'server/'+name+'.mjs'),...sharedFiles.map(name=>'shared/'+name+'.mjs'),...srcFiles.map(name=>'src/'+name)]);
const editable=new Set(CODE_REPAIR_EDITABLE_FILES);
const roots=['server','shared','src','tests','scripts','deploy','maintenance'];
const required=['package.json','package-lock.json','vite.config.js','index.html'];
const optional=['start.ps1','stop.ps1','restart.ps1','启动客服.cmd','停止客服.cmd','重启客服.cmd','更新客服.cmd','恢复上次程序.cmd','准备程序修复.cmd'];
const digest=value=>createHash('sha256').update(value).digest('hex');
const manifestDigest=manifest=>digest(JSON.stringify(manifest.map(({path,sha256,bytes})=>({path,sha256,bytes}))));
const hashPattern=/^[a-f0-9]{64}$/;
const limits={files:3000,bytes:64*1024*1024,file:8*1024*1024,distBytes:32*1024*1024};
const fail=(message,code='CODE_REPAIR_FILES_INVALID',status=400)=>{const error=new Error(message);error.code=code;error.status=status;throw error;};
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const fold=value=>process.platform==='win32'?value.toLowerCase():value;
const inside=(parent,child)=>{const rel=path.relative(parent,child);return !rel||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
function relative(value){
  if(typeof value!=='string'||!value||value.length>240||value.includes('\\')||/[:\x00-\x1f\x7f<>"|?*]/.test(value)||value.startsWith('/')||value.endsWith('/'))fail('文件路径无效。');
  const parts=value.split('/');
  if(parts.some(part=>!part||part==='.'||part==='..'||/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))fail('文件路径无效。');
  return value;
}
const forbidden=value=>/(?:^|\/)(?:\.git|node_modules|__pycache__|logs)(?:\/|$)|(?:^|\/)(?:\.env(?:\.|$)|cookies?$)|\.dpapi(?:\.|$)|\.sqlite(?:-|\.|$)|\.(?:pfx|p12|key|pem)$|(?:^|\/)(?:master\.key|bootstrap\.token)$/i.test(value);
const sourceFile=value=>!forbidden(value)&&(!value.endsWith('.zip')||/^(?:tests|scripts)\/fixtures\//.test(value))&&!value.endsWith('.pyc');

/** No model code, shell command, customer database or credential is executed. */
export function createCodeRepairFiles({rootDir,jobsRoot,clock=()=>Date.now(),fsImpl=nativeFs}={}){
  if(typeof rootDir!=='string'||!path.isAbsolute(rootDir))fail('程序根目录必须显式指定。');
  const fs=fsImpl,root=path.resolve(rootDir||'.'),jobs=path.resolve(jobsRoot||path.join(root,'data','code-repairs'));
  if(jobs===root||roots.some(name=>inside(path.join(root,name),jobs)))fail('任务目录不能放在源码或测试目录内。');
  let applying=false;
  function noLinks(absolute,{missing=false}={}){
    const resolved=path.resolve(absolute),parsed=path.parse(resolved),parts=resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
    let current=parsed.root;
    for(const part of parts){current=path.join(current,part);let stat;try{stat=fs.lstatSync(current);}catch(error){if(missing&&error.code==='ENOENT')return;throw error;}if(stat.isSymbolicLink())fail('文件链接或目录联接不能参与程序修复。');}
  }
  noLinks(root);
  const realRoot=fs.realpathSync(root);
  if(fold(realRoot)!==fold(root))fail('程序根目录不是直接目录。');
  function absolute(base,rel,{missing=false}={}){relative(rel);const dest=path.resolve(base,...rel.split('/'));if(!inside(base,dest))fail('文件路径越界。');noLinks(dest,{missing});return dest;}
  function mkdir(directory){noLinks(directory,{missing:true});fs.mkdirSync(directory,{recursive:true,mode:0o700});noLinks(directory);}
  function read(file,max=limits.file){
    noLinks(file);const before=fs.lstatSync(file);
    if(!before.isFile()||before.nlink>1||before.size>max)fail('文件不是允许的独立普通文件，或内容过大。');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    let bytes;try{const stat=fs.fstatSync(fd);if(stat.dev!==before.dev||stat.ino!==before.ino||!stat.isFile())fail('读取期间文件已变化。','CODE_REPAIR_CONFLICT',409);bytes=fs.readFileSync(fd);}finally{fs.closeSync(fd);}
    const after=fs.lstatSync(file);if(before.dev!==after.dev||before.ino!==after.ino||after.isSymbolicLink()||bytes.length!==after.size)fail('读取期间文件已变化。','CODE_REPAIR_CONFLICT',409);
    return bytes;
  }
  function atomic(file,bytes){
    mkdir(path.dirname(file));noLinks(file,{missing:true});
    const temp=path.join(path.dirname(file),'.code-repair-'+randomUUID()+'.tmp');
    const fd=fs.openSync(temp,'wx',0o600);
    try{try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}noLinks(file,{missing:true});fs.renameSync(temp,file);}catch(error){try{fs.unlinkSync(temp);}catch{}throw error;}
  }
  function json(file,value){atomic(file,Buffer.from(JSON.stringify(value,null,2)+'\n'));}
  function parse(file,max=2*1024*1024){try{return JSON.parse(read(file,max).toString('utf8'));}catch(error){if(error.code?.startsWith('CODE_REPAIR_'))throw error;fail('修复任务文件损坏。');}}
  function tree(base,{source=false,dist=false,scope=''}={}){
    if(!fs.existsSync(base))return [];
    noLinks(base);const rows=[],seen=new Set();let size=0;
    function walk(directory,prefix=''){
      for(const entry of fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
        const rel=relative(prefix+entry.name);
        if(source&&!sourceFile(scope+rel))continue;
        const target=absolute(base,rel),stat=fs.lstatSync(target);
        if(stat.isDirectory()){walk(target,rel+'/');continue;}
        if(!stat.isFile())fail('快照含有非普通文件。');
        if(dist&&!/\.(?:html|js|css|json|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|map)$/i.test(rel))fail('构建产物包含不允许的文件。');
        const bytes=read(target),key=rel.toLowerCase();
        if(seen.has(key))fail('文件路径存在大小写冲突。');seen.add(key);size+=bytes.length;
        if(rows.length>=limits.files||size>(dist?limits.distBytes:limits.bytes))fail('文件快照超过大小限制。');
        rows.push({path:rel,sha256:digest(bytes),bytes:bytes.length});
      }
    }
    walk(base);return rows.sort((a,b)=>a.path.localeCompare(b.path));
  }
  function sourceManifest(){
    const rows=[];
    for(const name of roots){const folder=absolute(root,name,{missing:true});if(!fs.existsSync(folder))continue;for(const row of tree(folder,{source:true,scope:name+'/'}))rows.push({...row,path:name+'/'+row.path});}
    for(const name of [...required,...optional]){const file=absolute(root,name,{missing:true});if(!fs.existsSync(file)){if(required.includes(name))fail('缺少可信构建文件。');continue;}const bytes=read(file);rows.push({path:name,sha256:digest(bytes),bytes:bytes.length});}
    const all=rows.sort((a,b)=>a.path.localeCompare(b.path));
    if(all.length>limits.files||all.reduce((sum,row)=>sum+row.bytes,0)>limits.bytes)fail('源码快照超过大小限制。');
    const unique=new Set();for(const row of all){const key=row.path.toLowerCase();if(unique.has(key))fail('源码路径大小写冲突。');unique.add(key);}
    return all;
  }
  function jobPath(value,{create=false}={}){
    const target=path.resolve(value||'');
    if(path.dirname(target)!==jobs||!/^[A-Za-z0-9_-]{1,100}$/.test(path.basename(target)))fail('修复任务目录无效。');
    noLinks(jobs,{missing:true});noLinks(target,{missing:true});if(create)mkdir(target);return target;
  }
  function acquireApplyLock(){
    mkdir(jobs);const file=path.join(jobs,'.code-repair-apply.lock'),token=randomUUID();
    for(let attempt=0;attempt<2;attempt++){
      try{const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,token}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return ()=>{try{const holder=JSON.parse(read(file,2000));if(holder.token===token&&holder.pid===process.pid)fs.unlinkSync(file);}catch{}};}
      catch(error){
        if(error.code!=='EEXIST')throw error;
        let holder;try{holder=JSON.parse(read(file,2000));}catch{fail('程序应用锁需要核实，已停止修改。','CODE_REPAIR_BUSY',409);}
        if(!Number.isSafeInteger(holder.pid)||holder.pid<1)fail('程序应用锁需要核实，已停止修改。','CODE_REPAIR_BUSY',409);
        let alive=true;try{process.kill(holder.pid,0);}catch(check){if(check.code==='ESRCH')alive=false;}
        if(alive)fail('另一个程序应用或恢复任务正在运行。','CODE_REPAIR_BUSY',409);
        try{if(JSON.parse(read(file,2000)).token===holder.token)fs.unlinkSync(file);}catch{}
      }
    }
    fail('程序应用锁正在变化，请稍后再试。','CODE_REPAIR_BUSY',409);
  }
  function copy(manifest,from,to){mkdir(to);for(const row of manifest){const bytes=read(absolute(from,row.path));if(digest(bytes)!==row.sha256)fail('复制时基线文件已变化。','CODE_REPAIR_CONFLICT',409);const dest=absolute(to,row.path,{missing:true});mkdir(path.dirname(dest));fs.writeFileSync(dest,bytes,{flag:'wx',mode:0o600});}}
  function loadSnapshot(value){
    if(!object(value))fail('缺少代码基线。');const jobDir=jobPath(value.jobDir),stored=parse(path.join(jobDir,'snapshot.json'));
    if(stored.version!==1||stored.jobDir!==jobDir||stored.digest!==value.digest||!Array.isArray(stored.manifest)||manifestDigest(stored.manifest)!==stored.digest||!Array.isArray(stored.selectedPaths))fail('代码基线不匹配。','CODE_REPAIR_CONFLICT',409);
    stored.baselineDir=path.join(jobDir,'baseline');return stored;
  }
  const labels={'server/assistant.mjs':'AI 回答与事实保护','server/buyer-input.mjs':'买家问题、商品与截图识别','server/product-stock.mjs':'现货及发货咨询','server/product-recommendations.mjs':'商品推荐筛选','server/product-warmth.mjs':'商品保暖资料核实','server/product-accessories.mjs':'配件赠送核实','server/stock-shopping-recommendations.mjs':'现货商品推荐','server/styling-recommendations.mjs':'穿搭商品推荐','shared/product-shopping-intent.mjs':'买家购物偏好与换款识别','shared/product-stock-context.mjs':'库存及规格对话记忆','src/TrainingCenter.jsx':'AI 训练入口界面','src/MessageProductCards.jsx':'推荐商品卡片界面'};
  function catalog(){return CODE_REPAIR_EDITABLE_FILES.filter(name=>fs.existsSync(absolute(root,name,{missing:true}))).map(name=>{const bytes=read(absolute(root,name));return {path:name,label:labels[name]||path.basename(name).replace(/\.(?:mjs|jsx|css)$/,''),group:name.split('/')[0],bytes:bytes.length,sha256:digest(bytes)};});}
  function snapshot({jobDir,selectedPaths}={}){
    if(!Array.isArray(selectedPaths)||!selectedPaths.length||selectedPaths.length>6||new Set(selectedPaths).size!==selectedPaths.length||selectedPaths.some(name=>!editable.has(relative(name))))fail('请选择一至六个允许修复的业务文件。');
    const target=jobPath(jobDir,{create:true});if(fs.readdirSync(target).length)fail('修复任务目录必须为空。');
    const manifest=sourceManifest();if(selectedPaths.some(name=>!manifest.some(row=>row.path===name)))fail('选定业务文件不存在。');
    const baselineDir=path.join(target,'baseline');copy(manifest,root,baselineDir);
    const distManifest=tree(path.join(root,'dist'),{dist:true});
    const result={version:1,jobDir:target,baselineDir,manifest,digest:manifestDigest(manifest),selectedPaths:[...selectedPaths],distPresent:fs.existsSync(path.join(root,'dist')),distManifest,distDigest:manifestDigest(distManifest),createdAt:new Date(clock()).toISOString()};
    json(path.join(target,'snapshot.json'),result);return result;
  }
  function readSelected(value){const base=loadSnapshot(value);return base.selectedPaths.map(name=>{const row=base.manifest.find(item=>item.path===name),bytes=read(absolute(base.baselineDir,name));if(digest(bytes)!==row.sha256)fail('基线内容已变化。','CODE_REPAIR_CONFLICT',409);const content=bytes.toString('utf8');if(!Buffer.from(content).equals(bytes))fail('业务文件必须为 UTF-8 文本。');return {path:name,sha256:row.sha256,content};});}
  function validateProposal(value,input){
    const base=loadSnapshot(value);
    if(!object(input)||!Array.isArray(input.files)||!input.files.length||input.files.length>6||!object(input.regressionTest))fail('修复补丁格式无效。');
    let total=0;const selected=new Map(readSelected(base).map(row=>[row.path,row])),seen=new Set(),files=[];
    for(const item of input.files){
      if(!object(item)||!selected.has(relative(item.path))||seen.has(item.path)||!hashPattern.test(item.baseSha256||'')||!Array.isArray(item.edits)||!item.edits.length||item.edits.length>6)fail('补丁超出所选文件或编辑范围。');
      seen.add(item.path);const original=selected.get(item.path);if(original.sha256!==item.baseSha256)fail('补丁原始文件版本不匹配。','CODE_REPAIR_CONFLICT',409);
      const edits=[];
      for(const edit of item.edits){
        if(!object(edit)||typeof edit.old!=='string'||!edit.old||typeof edit.new!=='string'||!edit.old.isWellFormed()||!edit.new.isWellFormed()||edit.old===edit.new)fail('补丁替换文字无效。');
        total+=[...edit.new].length;if(total>64000)fail('补丁新增内容超过限制。');
        const start=original.content.indexOf(edit.old);if(start<0||start!==original.content.lastIndexOf(edit.old))fail('原始替换文字必须精确且只出现一次。');
        const end=start+edit.old.length;if(edits.some(other=>start<other.end&&end>other.start))fail('补丁编辑范围不能重叠。');edits.push({old:edit.old,new:edit.new,start,end});
      }
      let content=original.content;for(const edit of [...edits].sort((a,b)=>b.start-a.start))content=content.slice(0,edit.start)+edit.new+content.slice(edit.end);
      if(Buffer.byteLength(content)>512000)fail('修复后的业务文件过大。');
      files.push({path:item.path,baseSha256:item.baseSha256,edits:edits.map(({old,new:replacement})=>({old,new:replacement})),newSha256:digest(content),content});
    }
    const test=input.regressionTest;
    if(typeof test.name!=='string'||!test.name.trim()||test.name.length>120||typeof test.content!=='string'||!test.content.trim()||!test.content.isWellFormed()||[...test.content].length>20000)fail('新增回归测试格式无效。');
    const body={files:files.map(({path,baseSha256,edits,newSha256})=>({path,baseSha256,edits,newSha256})),regressionTest:{name:test.name.trim(),content:test.content}};
    const proposalDigest=digest(JSON.stringify(body));
    return {...body,digest:proposalDigest,files,regressionTestPath:'tests/code-repair-regression-'+proposalDigest.slice(0,20)+'.test.mjs'};
  }
  function materialize(value,input,{jobDir=value?.jobDir}={}){
    const base=loadSnapshot(value),proposal=validateProposal(base,input);if(jobPath(jobDir)!==base.jobDir)fail('任务目录不一致。');
    const candidateDir=path.join(base.jobDir,'candidate');if(fs.existsSync(candidateDir))fail('候选目录已存在。');copy(base.manifest,base.baselineDir,candidateDir);
    for(const file of proposal.files)atomic(absolute(candidateDir,file.path),Buffer.from(file.content));
    const regressionTestPath='tests/code-repair-regression-'+proposal.digest.slice(0,20)+'.test.mjs';
    const testFile=absolute(candidateDir,regressionTestPath,{missing:true});if(fs.existsSync(testFile))fail('新增测试路径冲突。');fs.writeFileSync(testFile,proposal.regressionTest.content,{flag:'wx',mode:0o600});
    return {candidateDir,proposalDigest:proposal.digest,baselineDigest:base.digest,regressionTestPath};
  }
  function currentMatches(base){if(manifestDigest(sourceManifest())!==base.digest||manifestDigest(tree(path.join(root,'dist'),{dist:true}))!==base.distDigest||fs.existsSync(path.join(root,'dist'))!==base.distPresent)fail('程序已被其他操作修改，请重新生成并验证修复。','CODE_REPAIR_CONFLICT',409);}
  const verifySnapshot=value=>{currentMatches(loadSnapshot(value));return true;};
  function inspectDist({jobDir,distDir}={}){const job=jobPath(jobDir),directory=path.resolve(distDir||'');if(!inside(job,directory)||directory===job)fail('构建产物不在任务目录内。');const manifest=tree(directory,{dist:true});if(!manifest.some(row=>row.path==='index.html'))fail('构建产物缺少入口。');return manifest;}
  function loadJournal(jobDir){const dir=jobPath(jobDir),journal=parse(path.join(dir,'apply.json'));if(journal.version!==1||!Array.isArray(journal.files)||!hashPattern.test(journal.proposalDigest||''))fail('恢复记录无效。');return {dir,journal};}
  function restore(dir,journal,{mixed=false}={}){
    for(const row of journal.files){
      relative(row.path);if(!editable.has(row.path)&&row.path!=='tests/code-repair-regression-'+journal.proposalDigest.slice(0,20)+'.test.mjs')fail('恢复文件不在允许范围。');
      const file=absolute(root,row.path,{missing:true}),current=fs.existsSync(file)?digest(read(file)):null;
      if(current!==row.afterSha256&&!(mixed&&current===row.beforeSha256))fail('应用后文件又被修改，已拒绝覆盖。','CODE_REPAIR_ROLLBACK_CONFLICT',409);
      if(row.beforeSha256!==null){const original=read(absolute(path.join(dir,'backup','source'),row.path));if(digest(original)!==row.beforeSha256)fail('源文件备份损坏。');}
    }
    const currentDist=manifestDigest(tree(path.join(root,'dist'),{dist:true}));
    if(currentDist!==journal.afterDistDigest&&!(mixed&&(currentDist===journal.beforeDistDigest||!fs.existsSync(path.join(root,'dist')))))fail('应用后页面产物又被修改，已拒绝覆盖。','CODE_REPAIR_ROLLBACK_CONFLICT',409);
    const backup=path.join(dir,'backup','dist'),live=path.join(root,'dist');
    if(journal.beforeDistPresent&&(!fs.existsSync(backup)||manifestDigest(tree(backup,{dist:true}))!==journal.beforeDistDigest))fail('页面备份损坏。');
    // Persist the recovery phase before changing even the first live file.
    // A restarted recovery can then accept only its own expected before/after
    // bytes, rather than mistaking an already-restored file for a new edit.
    journal.state='rolling-back';journal.rollbackStartedAt||=new Date(clock()).toISOString();json(path.join(dir,'apply.json'),journal);
    const staged=path.join(dir,'restore-dist-'+randomUUID());if(journal.beforeDistPresent)copy(journal.beforeDistManifest,backup,staged);
    for(const row of journal.files){const file=absolute(root,row.path,{missing:true});if(row.beforeSha256===null){if(fs.existsSync(file))fs.unlinkSync(file);}else atomic(file,read(absolute(path.join(dir,'backup','source'),row.path)));}
    if(fs.existsSync(live)){noLinks(live);fs.renameSync(live,path.join(dir,'removed-dist-'+randomUUID()));}
    if(journal.beforeDistPresent)fs.renameSync(staged,live);
    journal.state='rolled-back';journal.rolledBackAt=new Date(clock()).toISOString();json(path.join(dir,'apply.json'),journal);
    return {ok:true,state:'rolled-back',jobDir:dir};
  }
  function apply(value,input,artifact,{jobDir=value?.jobDir}={}){
    if(applying)fail('另一个代码应用正在进行。','CODE_REPAIR_BUSY',409);applying=true;
    let base,proposal,journal,releaseLock;
    try{
      releaseLock=acquireApplyLock();
      base=loadSnapshot(value);proposal=validateProposal(base,input);if(jobPath(jobDir)!==base.jobDir)fail('任务目录不一致。');
      if(fs.existsSync(path.join(base.jobDir,'apply.json')))fail('本任务已进入过应用，请检查应用或恢复状态。','CODE_REPAIR_CONFLICT',409);
      if(!object(artifact)||artifact.validated!==true||artifact.proposalDigest!==proposal.digest||artifact.baselineDigest!==base.digest||typeof artifact.distDir!=='string'||!Array.isArray(artifact.distManifest))fail('缺少与补丁匹配的隔离验证产物。');
      const distDir=path.resolve(artifact.distDir);if(!inside(base.jobDir,distDir)||distDir===base.jobDir)fail('构建产物不在任务目录内。');
      const distManifest=inspectDist({jobDir:base.jobDir,distDir});
      const supplied=artifact.distManifest.map(row=>({path:row.path,sha256:row.sha256,bytes:row.bytes})).sort((a,b)=>a.path.localeCompare(b.path));
      if(JSON.stringify(distManifest)!==JSON.stringify(supplied))fail('隔离构建产物已变化。','CODE_REPAIR_CONFLICT',409);
      currentMatches(base);
      const testPath='tests/code-repair-regression-'+proposal.digest.slice(0,20)+'.test.mjs';if(fs.existsSync(absolute(root,testPath,{missing:true})))fail('新增测试文件已存在。','CODE_REPAIR_CONFLICT',409);
      const backup=path.join(base.jobDir,'backup');mkdir(backup);
      const files=proposal.files.map(file=>({path:file.path,beforeSha256:file.baseSha256,afterSha256:file.newSha256}));files.push({path:testPath,beforeSha256:null,afterSha256:digest(proposal.regressionTest.content)});
      copy(base.manifest.filter(row=>proposal.files.some(file=>file.path===row.path)),root,path.join(backup,'source'));
      if(base.distPresent)copy(base.distManifest,path.join(root,'dist'),path.join(backup,'dist'));
      const stagedDist=path.join(base.jobDir,'staged-dist');copy(distManifest,distDir,stagedDist);
      const expectedSource=base.manifest.map(row=>{const changed=files.find(file=>file.path===row.path);return changed?{path:row.path,sha256:changed.afterSha256,bytes:Buffer.byteLength(proposal.files.find(file=>file.path===row.path).content)}:row;});expectedSource.push({path:testPath,sha256:digest(proposal.regressionTest.content),bytes:Buffer.byteLength(proposal.regressionTest.content)});expectedSource.sort((a,b)=>a.path.localeCompare(b.path));
      journal={version:1,state:'applying',proposalDigest:proposal.digest,baselineDigest:base.digest,files,afterSourceDigest:manifestDigest(expectedSource),beforeDistPresent:base.distPresent,beforeDistManifest:base.distManifest,beforeDistDigest:base.distDigest,afterDistManifest:distManifest,afterDistDigest:manifestDigest(distManifest),createdAt:new Date(clock()).toISOString()};
      json(path.join(base.jobDir,'apply.json'),journal);
      currentMatches(base);
      for(const file of proposal.files){const current=absolute(root,file.path);if(digest(read(current))!==file.baseSha256)fail('应用期间业务文件已变化。','CODE_REPAIR_CONFLICT',409);atomic(current,Buffer.from(file.content));}
      const liveTest=absolute(root,testPath,{missing:true});if(fs.existsSync(liveTest))fail('应用期间新增测试路径已变化。','CODE_REPAIR_CONFLICT',409);atomic(liveTest,Buffer.from(proposal.regressionTest.content));
      const liveDist=path.join(root,'dist');if(fs.existsSync(liveDist)){noLinks(liveDist);fs.renameSync(liveDist,path.join(base.jobDir,'previous-live-dist'));}fs.renameSync(stagedDist,liveDist);
      journal.state='applied-pending-restart';journal.appliedAt=new Date(clock()).toISOString();json(path.join(base.jobDir,'apply.json'),journal);
      return {ok:true,state:journal.state,proposalDigest:proposal.digest,files,distManifest};
    }catch(error){
      if(journal){try{restore(base.jobDir,journal,{mixed:true});}catch{fail('应用未完成且自动恢复受阻；原文件备份已保留，请使用恢复工具核实。','CODE_REPAIR_RECOVERY_REQUIRED',500);}}
      throw error;
    }finally{releaseLock?.();applying=false;}
  }
  function rollback({jobDir}={}){if(applying)fail('另一个代码应用正在进行。','CODE_REPAIR_BUSY',409);applying=true;let releaseLock;try{releaseLock=acquireApplyLock();const {dir,journal}=loadJournal(jobDir);if(journal.state==='rolled-back')return {ok:true,state:'rolled-back',jobDir:dir};return restore(dir,journal,{mixed:['applying','rolling-back'].includes(journal.state)});}finally{releaseLock?.();applying=false;}}
  function checkApplied({jobDir}={}){const {journal}=loadJournal(jobDir);const matches=journal.state==='applied-pending-restart'&&journal.files.every(row=>{const file=absolute(root,row.path,{missing:true});return fs.existsSync(file)&&digest(read(file))===row.afterSha256;})&&manifestDigest(sourceManifest())===journal.afterSourceDigest&&manifestDigest(tree(path.join(root,'dist'),{dist:true}))===journal.afterDistDigest;return {matches,state:journal.state,proposalDigest:journal.proposalDigest};}
  const checkActivation=options=>{const result=checkApplied(options);return {...result,sameAppliedHashes:result.matches};};
  return {catalog,snapshot,readSelected,validateProposal,materialize,inspectDist,verifySnapshot,apply,rollback,checkApplied,checkActivation};
}
