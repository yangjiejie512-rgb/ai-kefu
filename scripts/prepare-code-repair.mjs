import path from 'node:path';
import * as fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createCodeRepairDockerRunner} from '../server/code-repair-docker.mjs';

export async function prepareCodeRepair({rootDir,createRunner=createCodeRepairDockerRunner}={}){
  if(typeof rootDir!=='string'||!path.isAbsolute(rootDir))throw new Error('必须从客服项目文件夹运行准备工具。');
  const root=path.resolve(rootDir),jobsDir=path.join(root,'data','code-repairs'),parsed=path.parse(jobsDir);let current=parsed.root;
  for(const part of jobsDir.slice(parsed.root.length).split(path.sep).filter(Boolean)){current=path.join(current,part);let stat;try{stat=fs.lstatSync(current);}catch(error){if(error.code==='ENOENT')break;throw new Error('准备目录暂时无法读取。');}if(stat.isSymbolicLink()||!stat.isDirectory())throw new Error('准备目录不是允许的直接目录，已停止准备。');}
  const runner=createRunner({rootDir:root,jobsDir});
  const result=await runner.prepare();
  if(result?.available!==true)throw new Error('隔离测试镜像尚未可用，请确认 Docker Desktop 已启动后重试。');
  return {ok:true,available:true};
}

async function main(){
  const rootDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  try{
    if(Number(process.versions.node.split('.')[0])<24)throw new Error('请安装 Node.js 24 或更新版本后重试。');
    console.log('正在准备程序修复的隔离测试镜像，请先启动 Docker Desktop。');
    console.log('首次准备需要下载依赖，请保持本窗口打开。不会修改运行中的客服程序。');
    await prepareCodeRepair({rootDir});
    console.log('准备完成：隔离测试镜像已可用。');
    console.log('请返回客服页面 → AI训练 → 程序修复，点击“刷新状态”。');
  }catch(caught){console.error('准备未完成：'+caught.message);console.error('没有生成或应用任何程序修复。请检查 Docker Desktop 和网络后重试。');process.exitCode=1;}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
