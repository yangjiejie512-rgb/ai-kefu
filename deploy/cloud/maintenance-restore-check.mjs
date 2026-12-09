import {lstatSync,readdirSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createKeyStore} from '../../server/key-store.mjs';
import {createChannelSecretStore} from '../../server/wechat/secrets.mjs';
import {createKuaimaiEmployeeSecretStore} from '../../server/erp/kuaimai-employee-secrets.mjs';

const stores=new Map([
  ['model-key.dpapi.json',createKeyStore],['kimi-model-key.dpapi.json',createKeyStore],
  ['doubao-model-key.dpapi.json',createKeyStore],['channel-secrets.dpapi.json',createChannelSecretStore],
  ['kuaimai-employee.dpapi.json',createKuaimaiEmployeeSecretStore],
]);
const fail=()=>{throw Error('CREDENTIAL_CHECK_FAILED');};

// This helper reads an isolated restored copy. It never starts the application,
// opens a network connection, rewrites ciphertext or prints decrypted values.
export function verifyMaintenanceRestore(root){
  root=resolve(root);
  const data=join(root,'data'),masterKeyFile=join(root,'recovery/master.key');
  for(const path of [root,data,join(root,'recovery')]){
    const info=lstatSync(path);if(!info.isDirectory()||info.isSymbolicLink()||(process.platform!=='win32'&&(info.mode&0o077)))fail();
  }
  const master=lstatSync(masterKeyFile);
  if(!master.isFile()||master.isSymbolicLink()||master.nlink!==1||(process.platform!=='win32'&&(master.mode&0o077))||master.size>128)fail();
  if(!/^[A-Za-z0-9+/]{43}=(?:\r?\n)?$/u.test(readFileSync(masterKeyFile,'utf8')))fail();
  let checked=0;
  const pending=[data];
  while(pending.length){
    const folder=pending.pop();
    for(const entry of readdirSync(folder,{withFileTypes:true})){
      if(entry.isSymbolicLink())fail();
      if(entry.isDirectory()){pending.push(join(folder,entry.name));continue;}
      if(!entry.name.endsWith('.dpapi.json'))continue;
      if(folder!==data||!entry.isFile()||!stores.has(entry.name))fail();
      const storage=stores.get(entry.name)(join(data,entry.name),{masterKeyFile});
      if(!storage.available||storage.mode!=='aes-256-gcm'||storage.load()===null)fail();
      checked++;
    }
  }
  return {ok:true,credentialsDecrypted:true,encryptedStoresChecked:checked,scope:'data-and-master-key'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    if(process.argv.length!==3)fail();
    console.log(JSON.stringify(verifyMaintenanceRestore(process.argv[2])));
  }catch{
    console.error('CREDENTIAL_CHECK_FAILED');process.exitCode=1;
  }
}
