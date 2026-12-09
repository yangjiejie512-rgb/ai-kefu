import * as nativeFs from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
import {randomBytes,randomUUID,createCipheriv,createDecipheriv} from 'node:crypto';

const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const fail=()=>{throw new Error('Encrypted secret storage is unavailable or cannot be unlocked');};
function base64(value,maxBytes){
  if(typeof value!=='string'||!value||value.length>Math.ceil(maxBytes/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))fail();
  const bytes=Buffer.from(value,'base64');if(bytes.length>maxBytes||bytes.toString('base64')!==value)fail();return bytes;
}

// Read a bounded regular file by descriptor. O_NOFOLLOW prevents a final-path
// symlink race on Linux; descriptor identity also guards replacement races.
function readPrivateFile(path,{fsImpl,platform,maxBytes,privateMode=false}){
  let fd;
  try{
    const before=fsImpl.lstatSync(path);
    if(!before.isFile()||before.isSymbolicLink()||before.size>maxBytes||before.size<1)fail();
    const flags=nativeFs.constants.O_RDONLY|(platform==='win32'?0:(nativeFs.constants.O_NOFOLLOW||0));
    fd=fsImpl.openSync(path,flags);const after=fsImpl.fstatSync(fd);
    if(!after.isFile()||after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size)fail();
    if(privateMode&&platform!=='win32'&&(after.mode&0o077)!==0)fail();
    const buffer=Buffer.alloc(maxBytes+1),size=fsImpl.readSync(fd,buffer,0,buffer.length,0);
    if(size!==after.size||size>maxBytes)fail();return buffer.subarray(0,size);
  }finally{if(fd!==undefined)fsImpl.closeSync(fd);}
}

export function createSecretProtection({platform=process.platform,masterKeyFile=process.env.SUPPORT_MASTER_KEY_FILE||'',fsImpl=nativeFs,protectWithWindows}={}){
  const portable=masterKeyFile!=='';
  let masterKey=null,configurationError=false;
  if(portable){
    try{
      if(!isAbsolute(masterKeyFile))fail();
      const raw=readPrivateFile(masterKeyFile,{fsImpl,platform,maxBytes:128,privateMode:true}).toString('utf8');
      // Exactly 32 random bytes, canonical base64, with an optional final LF.
      if(!/^[A-Za-z0-9+/]{43}=(?:\r?\n)?$/.test(raw))fail();
      masterKey=base64(raw.replace(/\r?\n$/,''),32);if(masterKey.length!==32)fail();
    }catch{configurationError=true;}
  }
  const mode=portable?'aes-256-gcm':platform==='win32'?'windows-dpapi':'unavailable';
  const available=portable?!!masterKey:platform==='win32'&&typeof protectWithWindows==='function';
  const aad=purpose=>Buffer.from('ai-kefu:secret-store:v2:'+purpose,'utf8');
  function ready(){if(!available||configurationError)fail();}
  function seal(value,purpose){
    ready();const bytes=Buffer.from(value);if(!bytes.length||bytes.length>65536||typeof purpose!=='string'||!purpose)fail();
    if(!portable)return {version:1,encrypted:protectWithWindows(bytes).toString('base64')};
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',masterKey,iv,{authTagLength:16});cipher.setAAD(aad(purpose));
    const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()]);
    return {version:2,algorithm:'aes-256-gcm',purpose,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),encrypted:encrypted.toString('base64')};
  }
  function open(entry,purpose){
    ready();
    if(!entry||typeof entry!=='object'||Array.isArray(entry))fail();
    if(entry.version===1){
      // Portable mode must not silently convert or unlock old DPAPI material.
      if(portable||platform!=='win32')fail();
      return protectWithWindows(base64(entry.encrypted,65536),true);
    }
    if(!portable||entry.version!==2||entry.algorithm!=='aes-256-gcm'||entry.purpose!==purpose)fail();
    const names=['version','algorithm','purpose','iv','tag','encrypted'];if(Object.keys(entry).length!==names.length||names.some(name=>!own(entry,name)))fail();
    const iv=base64(entry.iv,12),tag=base64(entry.tag,16),encrypted=base64(entry.encrypted,65536);
    if(iv.length!==12||tag.length!==16)fail();
    try{
      const decipher=createDecipheriv('aes-256-gcm',masterKey,iv,{authTagLength:16});decipher.setAAD(aad(purpose));decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted),decipher.final()]);
    }catch{fail();}
  }
  return {available,mode,portable,configurationError,seal,open};
}

// The file layer never serializes plaintext. Portable writes require any old
// ciphertext to unlock first, so a wrong key or copied DPAPI file stays intact.
export function createProtectedSecretFile(path,{purpose,...options}={}){
  const fsImpl=options.fsImpl||nativeFs,platform=options.platform||process.platform;
  const protection=path?createSecretProtection({...options,fsImpl,platform}):null;
  const available=!!path&&!!protection?.available;
  function readEntry(){
    try{
      const entry=JSON.parse(readPrivateFile(path,{fsImpl,platform,maxBytes:100000,privateMode:protection.portable}).toString('utf8'));
      if(!entry||typeof entry!=='object'||Array.isArray(entry))fail();
      return entry;
    }catch(error){if(error.code==='ENOENT')return null;fail();}
  }
  function load(){
    if(!path)return null;
    if(protection.configurationError)fail();
    const entry=readEntry();if(!entry)return null;
    if(!available)fail();
    // Legacy disabled markers intentionally contain no secret. Preserve their
    // previous Windows behavior, including blocking an older environment key.
    if(!protection.portable&&entry.version===1&&entry.disabled===true)return {legacyDisabled:true};
    return {bytes:protection.open(entry,purpose)};
  }
  function save(value,{legacyDisabled=false}={}){
    if(!available)fail();
    const existing=readEntry();
    if(existing){
      if(protection.portable){if(existing.version!==2)fail();protection.open(existing,purpose);}
      else{
        if(existing.version!==1)fail();
        // Only the original no-secret tombstone can be replaced without an
        // unlock. A foreign-user or damaged DPAPI blob must remain recoverable.
        const disabled=existing.disabled===true&&Object.keys(existing).length===2;
        if(!disabled)protection.open(existing,purpose);
      }
    }
    const entry=legacyDisabled&&!protection.portable?{version:1,disabled:true}:protection.seal(value,purpose);
    const temporary=path+'.'+randomUUID()+'.tmp';let fd;
    try{
      fsImpl.mkdirSync(dirname(path),{recursive:true,mode:0o700});
      fd=fsImpl.openSync(temporary,'wx',0o600);fsImpl.writeFileSync(fd,JSON.stringify(entry),'utf8');fsImpl.fsyncSync(fd);fsImpl.closeSync(fd);fd=undefined;
      fsImpl.renameSync(temporary,path);
    }catch{fail();}
    finally{if(fd!==undefined)try{fsImpl.closeSync(fd);}catch{}try{fsImpl.unlinkSync(temporary);}catch{}}
  }
  return {available,mode:protection?.mode||'unavailable',load,save};
}
