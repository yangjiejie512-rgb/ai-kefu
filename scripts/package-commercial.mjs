import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const projectRoot=path.resolve(import.meta.dirname,'..');
const codeFolders=['src','server','shared','tests'];
const rootFiles=['package.json','package-lock.json','index.html','vite.config.js','vite.config.mjs'];
const cloudDeploymentFiles=[
  'deploy/cloud/ai-kefu-wechat.service',
  'deploy/cloud/ai-kefu.env.example',
  'deploy/cloud/ai-kefu.service',
  'deploy/cloud/backup.mjs',
  'deploy/cloud/maintenance-runner.py',
  'deploy/cloud/maintenance-restore-check.mjs',
  'deploy/cloud/maintenance-capacity.service',
  'deploy/cloud/maintenance-capacity.timer',
  'deploy/cloud/maintenance-backup.service',
  'deploy/cloud/maintenance-backup.timer',
  'deploy/cloud/chat-retention-runner.py',
  'deploy/cloud/chat-retention.mjs',
  'deploy/cloud/chat-retention-compact.mjs',
  'deploy/cloud/enable-chat-retention.py',
  'deploy/cloud/chat-retention.service',
  'deploy/cloud/chat-retention.timer',
  'deploy/cloud/compose.yaml.example',
  'deploy/cloud/Dockerfile',
  'deploy/cloud/nginx-wechat-callback.conf.example',
  'deploy/cloud/nginx.conf.example',
  'deploy/cloud/preflight.mjs',
  'deploy/cloud/prepare-instance.mjs',
  'deploy/cloud/wechat-gateway.env.example',
  'deploy/cloud/wechat-gateway.mjs',
  'deploy/cloud/README.md',
];
const deploymentTemplates=['deploy/wechat-gateway/nginx.example.conf','deploy/wechat-gateway/cpolar-temporary.example.yml',...cloudDeploymentFiles];
const cloudDocumentation=['docs/cloud-rollout-plan.md','docs/portable-secret-storage.md'];
const sourceExtensions=new Set(['.js','.jsx','.mjs','.cjs','.json','.css','.html','.txt','.md','.png','.jpg','.jpeg','.gif','.webp','.svg','.woff','.woff2','.ttf']);
const forbidden=/(^|\/)(?:data|logs|node_modules|\.git|backups|uploads|imports|sessions)(\/|$)|(^|\/)\.env(?:$|\.)|\.sqlite(?:[-.]|$)|\.(?:db|pem|key|pfx|p12|log|zip|bak)$|\.dpapi\.json$|(^|\/)(?:Cookies|Login Data|cpolar\.yml)$/i;
const textExtensions=new Set(['.js','.jsx','.mjs','.cjs','.json','.css','.html','.txt','.md','.conf','.yml']);
const publicFixtureAppIds=new Set(['wx0123456789abcdef','wx1234567890abcdef','wxaaaaaaaaaaaaaaaa','wxba5fad812f8e6fb9']);
const slash=value=>value.replaceAll('\\','/');
const digest=value=>createHash('sha256').update(value).digest('hex');
const inside=(root,target)=>{const rel=path.relative(root,target);return rel!==''&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
const taipeiStamp=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(date).replace(/\D/g,'');

function sanitizeFixtureText(value){
  // Deployment addresses in historical test cases become documentation addresses.
  return value.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g,(ip,a,b,c,d)=>{
    const octets=[a,b,c,d].map(Number);if(octets.some(n=>n>255))return ip;
    if(octets[0]===0||octets[0]===127||octets[0]===10||octets[0]>=224||octets[0]===192&&octets[1]===168||octets[0]===172&&octets[1]>=16&&octets[1]<=31||octets[0]===169&&octets[1]===254)return ip;
    if(ip.startsWith('192.0.2.')||ip.startsWith('198.51.100.')||ip.startsWith('203.0.113.'))return ip;
    return '203.0.113.10';
  });
}
function assertPublicText(relative,bytes){
  if(!textExtensions.has(path.extname(relative))&&!deploymentTemplates.includes(slash(relative)))return;
  const value=bytes.toString('utf8');
  if([...value.matchAll(/\bwx[a-f0-9]{16}\b/gi)].some(match=>!publicFixtureAppIds.has(match[0].toLowerCase())))throw Error('包内检测到非公开示例的店铺AppID：'+relative);
  if(/(?:[A-Z]:[\\/](?:Users|API KEY)[\\/])|(?:https?:\/\/)[a-z0-9-]+\.[a-z0-9]+\.cpolar\.(?:cn|com)\b/i.test(value))throw Error('包内检测到本机路径或临时回调地址：'+relative);
}
function customerReadme(version){
  return `# AI客服 · 客户部署包

程序版本：${version}。这是含源码和已构建网页的Web服务部署包，不是Windows原生EXE安装程序。

## 首次使用

1. 将整个文件夹解压到新的空目录，不要覆盖其他客户正在使用的目录或data文件夹。包内没有预设用户名或密码，也没有已授权店铺。
2. 本机试用可在64位Windows 10/11安装官方Node.js 24 LTS后，双击“启动查看.cmd”并打开提示的本机地址。首次运行不需要重新构建页面。
3. 长期在线后台按deploy/cloud/README.md部署Linux、HTTPS、反向代理和受保护的首次初始化口令。填写服务器地址本身不会自动部署后台。
4. 超级管理员建立自己的账号。员工先注册唯一用户ID，再由超级管理员邀请，员工接受后才能共同管理店铺。
5. 管理员私下填写本店AppSecret和模型密钥，录入并审核商品知识，再逐店验证真实收发与人工接管。

## 同事共用

同一家公司部署同一套服务和数据库，同事通过浏览器进入该后台并用各自账号登录。后台配置更新后，员工刷新页面使用同一份配置；密钥不分发给员工电脑。其他客户使用独立的新实例、数据库和主密钥。

公网或局域网共享需配置固定地址、HTTPS、登录保护及备份；本包不会自动公开服务或修改防火墙。尚未实际部署云端，也未完成云端真人消息收发验收。只有服务器持续运行并完成真实切换验收后，原电脑关机才不影响接待。微信小店部署地域和各渠道授权以平台要求为准。

## Linux密钥与迁移

Linux通过SUPPORT_MASTER_KEY_FILE指定独立服务器主密钥，以AES-256-GCM保存模型与渠道凭据。主密钥由管理员安全保管和单独备份，不能放入发布包、静态目录或员工配置。

旧Windows DPAPI文件不能直接复制到Linux使用。迁移时备份原目录，使用新的服务器数据目录，由管理员私下重新填写已保存的模型和店铺凭据。当前没有自动迁移全部历史数据或自动转换DPAPI的工具。详见docs/portable-secret-storage.md和docs/cloud-rollout-plan.md。

## 电脑兼容

服务端以Node.js 24支持的Windows 10/11或Linux为目标；Windows 7不能作为本包Node.js 24服务端。客户端优先使用受维护的Chrome或Edge。Windows 7浏览器客户端、各地方言及多型号电脑尚未完成全面实机验收。

## 更新与销售边界

共享后台由超级管理员更新服务一次，员工刷新页面使用同一版本。“账号与版本”可登记发布包SHA256与MANIFEST.json清单；登记不会自动下载、安装或执行更新。原生桌面EXE、签名升级通道、短信验证码登录、商业授权计费和多租户SaaS托管尚未完成。

## 数据与核验

新客户数据为空。包内不含数据库、商品知识、买家聊天、用户账号记录、登录态、浏览器Cookie、真实平台授权、密钥或cpolar配置。启动脚本禁用示例数据，首次运行仅建立空数据库、基础席位和默认设置。MANIFEST.json记录逐文件SHA256；发布时应重新核对当前测试与构建记录，不以历史测试数量代替验收。真实退款、换货、视频送达及各渠道能力需按本店权限另行验证。详细分发边界见docs/commercial-package.md。
`;
}

function customerValidation(version){
  return `# AI客服部署包验证边界

程序版本：${version}。本包是Web服务部署包，包含显式白名单中的程序、已构建网页、Linux部署模板及说明；不是Windows原生EXE。MANIFEST.json用于核对文件大小和SHA256，不代表已完成服务器部署或真实平台验收。

新客户数据为空，启动脚本禁用示例数据。包内不含数据库、真实店铺资料、账号密码、登录态、模型密钥、渠道密钥或服务器主密钥。员工注册后须由超级管理员邀请并接受，才能加入共享店铺。

Linux凭据采用独立服务器主密钥和AES-256-GCM。旧Windows DPAPI文件不能直接复制使用，需在新的服务器实例由管理员私下重新填写凭据；数据迁移、主密钥备份和恢复须单独演练。

云端尚未实际部署，云端真人消息收发、关闭原电脑后持续接待及正式切换尚未验收。各渠道授权、真实退款换货、媒体送达、语音方言与电脑兼容仍须按实际部署逐项验证。离线或模拟测试不能替代这些验收。

本说明不固化历史测试数量或平台错误码。发布者应在每次发布时运行适用测试和生产构建，再按deploy/cloud/README.md与docs/cloud-rollout-plan.md完成部署及真实收发验收。当前不包含商业授权计费、多租户隔离或原生客户端自动升级。
`;
}
function windowsLauncher(){
  return `@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (echo Please install official Node.js 24 LTS for 64-bit Windows 10/11.& pause& exit /b 1)
node -e "const os=require('node:os');if(+process.versions.node.split('.')[0]<24||!['x64','arm64'].includes(process.arch)||+os.release().split('.')[0]<10)process.exit(1)"
if errorlevel 1 (echo This server requires Node.js 24 or later on 64-bit Windows 10/11.& pause& exit /b 1)
set SUPPORT_SEED_DEMO=0
if not defined PORT set PORT=4317
echo Open http://127.0.0.1:%PORT%/ in a browser.
echo Create your own owner account in Account and Version before sharing access.
node server/index.mjs
pause
`.replaceAll('\n','\r\n');
}

export function verifyCommercialPackage(directory){
  const absolute=path.resolve(directory),manifest=JSON.parse(fs.readFileSync(path.join(absolute,'MANIFEST.json'),'utf8'));
  if(manifest.kind!=='commercial-clean'||manifest.credentialsIncluded!==false||manifest.customerDataIncluded!==false)throw Error('销售包清单类型无效。');
  const listed=new Set();
  for(const row of manifest.files){
    const target=path.resolve(absolute,row.path);
    if(!inside(absolute,target)||listed.has(slash(row.path))||forbidden.test(slash(row.path))||fs.lstatSync(target).isSymbolicLink())throw Error('销售包包含不允许的文件。');
    const bytes=fs.readFileSync(target);if(bytes.length!==row.bytes||digest(bytes)!==row.sha256)throw Error('销售包文件校验失败：'+row.path);
    assertPublicText(row.path,bytes);listed.add(slash(row.path));
  }
  const walk=folder=>{for(const entry of fs.readdirSync(folder,{withFileTypes:true})){const file=path.join(folder,entry.name),relative=slash(path.relative(absolute,file));if(entry.isSymbolicLink()||forbidden.test(relative))throw Error('销售包包含未允许的文件。');if(entry.isDirectory())walk(file);else if(relative!=='MANIFEST.json'&&!listed.has(relative))throw Error('销售包存在清单外文件：'+relative);}};
  walk(absolute);return {verifiedFiles:listed.size,customerDataIncluded:false,credentialsIncluded:false};
}

export function buildCommercialPackage({sourceRoot=projectRoot,distRoot=path.resolve(sourceRoot,'dist'),outputParent=path.resolve(sourceRoot,'../交接导出'),date=new Date(),writeLatest=true}={}){
  sourceRoot=path.resolve(sourceRoot);distRoot=path.resolve(distRoot);outputParent=path.resolve(outputParent);
  if(outputParent===sourceRoot||inside(sourceRoot,outputParent))throw Error('销售包输出目录必须位于源码目录外。');
  if(outputParent===distRoot||inside(distRoot,outputParent))throw Error('销售包输出目录必须位于网页构建目录外。');
  if(forbidden.test(slash(distRoot)))throw Error('网页构建目录不能使用数据、凭据或日志路径。');
  const distInfo=fs.lstatSync(distRoot);if(distInfo.isSymbolicLink()||!distInfo.isDirectory())throw Error('网页构建目录必须是非符号链接的目录。');
  const dateValue=date instanceof Date?date:new Date(date);if(!Number.isFinite(dateValue.getTime()))throw Error('构建时间无效。');
  const manifestFiles=[],candidates=[];
  function include(relative,required=false,scanRoot=sourceRoot,scanRelative=relative){
    const file=path.resolve(scanRoot,scanRelative);if(file!==scanRoot&&!inside(scanRoot,file))throw Error('源文件路径越界。');
    if(!fs.existsSync(file)){if(required)throw Error('缺少销售包必需文件：'+relative);return;}
    const info=fs.lstatSync(file);if(info.isSymbolicLink())throw Error('不复制符号链接：'+relative);
    if(info.isDirectory()){for(const entry of fs.readdirSync(file,{withFileTypes:true}))include(slash(path.join(relative,entry.name)),false,scanRoot,slash(path.join(scanRelative,entry.name)));return;}
    if(!info.isFile()||forbidden.test(slash(relative)))return;
    if(!sourceExtensions.has(path.extname(file))&&!deploymentTemplates.includes(slash(relative)))return;
    let bytes=fs.readFileSync(file);if(slash(relative).startsWith('tests/')&&textExtensions.has(path.extname(file)))bytes=Buffer.from(sanitizeFixtureText(bytes.toString('utf8')));
    assertPublicText(relative,bytes);candidates.push({relative:slash(relative),bytes});
  }
  const pkg=JSON.parse(fs.readFileSync(path.join(sourceRoot,'package.json'),'utf8'));
  for(const folder of codeFolders)include(folder,true);
  include('dist',true,distRoot,'');
  for(const file of rootFiles)include(file,['package.json','package-lock.json','index.html'].includes(file));
  for(const file of ['scripts/package-commercial.mjs','docs/commercial-package.md','docs/customer-workspace-0.2.1.md','docs/shared-workspace-0.2.2.md','docs/order-notes-0.3.2.md','docs/fixed-replies-0.3.3.md','docs/night-and-models-0.3.4.md','docs/provider-catalog-20261126.md','docs/size-charts-0.3.5.md','docs/buyer-understanding-0.3.6.md','docs/overlays-and-duplicates-0.3.7.md','docs/order-logistics-0.3.8.md','docs/buyer-emojis-and-media-0.3.9.md','docs/order-copy-0.3.10.md','docs/training-coach-0.3.11.md','docs/training-repair-0.3.20.md','docs/training-attachments-0.3.21.md','docs/send-search-aftersales-0.3.22.md','docs/wechat-send-0.3.23.md'])include(file);
  for(const file of deploymentTemplates)include(file,cloudDeploymentFiles.includes(file));
  for(const file of cloudDocumentation)include(file,true);
  if(!candidates.some(file=>file.relative==='dist/index.html'))throw Error('请先完成npm run build，再生成销售包。');
  if(!candidates.some(file=>file.relative==='server/index.mjs'))throw Error('销售包缺少服务启动入口。');
  const directory=path.join(outputParent,'AI客服-销售安装包-'+taipeiStamp(dateValue));
  if(!inside(outputParent,directory)||fs.existsSync(directory))throw Error('销售包目标路径无效或已存在，不会覆盖。');
  fs.mkdirSync(outputParent,{recursive:true});fs.mkdirSync(directory);
  const write=(relative,bytes)=>{const target=path.resolve(directory,relative);if(!inside(directory,target))throw Error('销售包目标文件越界。');fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes,{flag:'wx'});manifestFiles.push({path:slash(relative),bytes:Buffer.byteLength(bytes),sha256:digest(bytes)});};
  for(const file of candidates)write(file.relative,file.bytes);
  write('README.md',customerReadme(pkg.version));
  write('VALIDATION.md',customerValidation(pkg.version));
  write('启动查看.cmd',windowsLauncher());
  write('启动服务.sh','#!/usr/bin/env sh\nset -eu\ncd -- "$(dirname -- "$0")"\nnode -e "if(+process.versions.node.split(\'.\')[0]<24)process.exit(1)"\nexport SUPPORT_SEED_DEMO=0\nexec node server/index.mjs\n');
  manifestFiles.sort((a,b)=>a.path.localeCompare(b.path));
  fs.writeFileSync(path.join(directory,'MANIFEST.json'),JSON.stringify({schemaVersion:1,kind:'commercial-clean',version:pkg.version,generatedAt:dateValue.toISOString(),credentialsIncluded:false,customerDataIncluded:false,liveReceptionEnabled:false,seedDemo:false,files:manifestFiles},null,2)+'\n',{flag:'wx'});
  const verification=verifyCommercialPackage(directory),result={directory,zip:directory+'.zip',kind:'commercial-clean',version:pkg.version,files:manifestFiles.length+1,...verification};
  if(writeLatest){fs.mkdirSync(path.join(sourceRoot,'docs'),{recursive:true});fs.writeFileSync(path.join(sourceRoot,'docs/latest-commercial-package.json'),JSON.stringify(result,null,2)+'\n');}
  return result;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--verify')console.log(JSON.stringify(verifyCommercialPackage(process.argv[3]||'')));
  else if(process.argv.length>2)throw Error('仅支持无参数构建，或--verify <包目录>。');
  else console.log(JSON.stringify(buildCommercialPackage()));
}
