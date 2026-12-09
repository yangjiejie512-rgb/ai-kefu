import {protectWithWindows}from'../key-store.mjs';
import {createProtectedSecretFile}from'../secret-protection.mjs';
import {normalizeKuaimaiErpUrl,normalizeKuaimaiEmployeeIdentity,validKuaimaiEmployeeToken}from'./kuaimai-employee-client.mjs';

function normalizedRecord(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!validKuaimaiEmployeeToken(value.accessToken)||typeof value.verifiedAt!=='string'||!Number.isFinite(Date.parse(value.verifiedAt)))throw Error();
  return {accessToken:value.accessToken,erpUrl:normalizeKuaimaiErpUrl(value.erpUrl),identity:normalizeKuaimaiEmployeeIdentity(value.identity,value.accessToken),verifiedAt:new Date(Date.parse(value.verifiedAt)).toISOString()};
}
export function createKuaimaiEmployeeSecretStore(path,options={}){
  const storage=createProtectedSecretFile(path,{...options,purpose:'kuaimai-employee-authorization',protectWithWindows:options.protectWithWindows||protectWithWindows});
  return {available:storage.available,mode:storage.mode,
    load(){
      try{const saved=storage.load();if(!saved)return null;if(!saved.bytes)throw Error();return normalizedRecord(JSON.parse(saved.bytes.toString('utf8')));}
      catch{throw new Error('无法解密快麦员工授权；请核对原 Windows 用户或服务器主密钥。原文件未被覆盖。');}
    },
    save(value){
      if(!storage.available)throw new Error('快麦授权加密存储不可用，请使用原 Windows 用户或配置服务器主密钥。');
      let bytes;try{bytes=Buffer.from(JSON.stringify(normalizedRecord(value)),'utf8');if(bytes.length>65536)throw Error();}catch{throw new Error('快麦员工授权资料格式无效，未保存。');}
      try{storage.save(bytes);}catch{throw new Error('快麦员工授权未保存，请核对加密配置与文件权限。');}
    },
  };
}
