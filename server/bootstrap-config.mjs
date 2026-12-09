import{openSync,closeSync,fstatSync,lstatSync,readFileSync,constants}from'node:fs';

// A server-generated bootstrap secret is an explicit opt-in for the first
// administrator. It is never served by the unauthenticated status endpoint.
export function readBootstrapToken(file,{platform=process.platform}={}){
  if(file===undefined||file==='')return undefined;
  if(typeof file!=='string'||file.length>4096)throw new Error('初始化口令文件路径无效。');
  let fd;
  try{
    const before=lstatSync(file);
    if(!before.isFile()||before.isSymbolicLink()||before.size<43||before.size>128)throw Error();
    fd=openSync(file,constants.O_RDONLY|(platform==='win32'?0:constants.O_NOFOLLOW||0));
    const info=fstatSync(fd);
    if(!info.isFile()||info.ino!==before.ino||info.dev!==before.dev||info.size<43||info.size>128||(platform!=='win32'&&(info.mode&0o077)!==0))throw Error();
    const value=readFileSync(fd,'utf8').trim();
    if(!/^[-_A-Za-z0-9]{43}$/.test(value))throw Error();
    return value;
  }catch{throw new Error('无法读取受保护的初始化口令文件，请检查路径、内容和600权限。');}
  finally{if(fd!==undefined)closeSync(fd);}
}

export function verifyServerSecretStorage({platform=process.platform,masterKeyFile=process.env.SUPPORT_MASTER_KEY_FILE||'',keyStore,channelSecretStore}={}){
  // Existing Windows installations keep their current DPAPI recovery UI. A new
  // portable/cloud runtime must stop before listening if its keys cannot unlock.
  if(platform==='win32'&&!masterKeyFile)return;
  try{
    if(!keyStore?.available||!channelSecretStore?.available)throw Error();
    keyStore.load();channelSecretStore.load();
  }catch{throw new Error('服务器加密存储未就绪。请核对主密钥、文件权限及原加密文件；服务未启动，原文件未覆盖。');}
}
