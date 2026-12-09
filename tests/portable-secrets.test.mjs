import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createKeyStore} from '../server/key-store.mjs';
import {createChannelSecretStore} from '../server/wechat/secrets.mjs';
import {createProtectedSecretFile} from '../server/secret-protection.mjs';

const modelKey='synthetic-model-api-key-for-tests-only';
const channels={shopA:{appSecret:'synthetic-shop-secret-for-tests-only',callbackToken:'synthetic-callback-token',aesKey:'synthetic-aes-key'}};
const statWith=(value,mode=0o100600)=>({...value,mode,isFile:()=>value.isFile(),isSymbolicLink:()=>value.isSymbolicLink()});
// Windows does not expose POSIX private mode bits. Exercise the Linux branch
// with a descriptor/stat facade, retaining real file reads, writes and crypto.
function privateFs(overrides={}){
  return {...fs,lstatSync:path=>statWith(fs.lstatSync(path)),fstatSync:fd=>statWith(fs.fstatSync(fd)),...overrides};
}
function fixture(t){
  const directory=fs.mkdtempSync(join(tmpdir(),'ai-kefu-portable-secrets-'));
  const masterKeyFile=join(directory,'master.key'),modelPath=join(directory,'model-key.dpapi.json'),channelPath=join(directory,'channel-secrets.dpapi.json');
  fs.writeFileSync(masterKeyFile,randomBytes(32).toString('base64')+'\n',{mode:0o600});
  const options={platform:'linux',masterKeyFile,fsImpl:privateFs()};
  t.after(()=>{for(const name of fs.readdirSync(directory))fs.unlinkSync(join(directory,name));fs.rmdirSync(directory);});
  return {directory,masterKeyFile,modelPath,channelPath,options};
}
const safeThrow=(fn,pattern)=>assert.throws(fn,error=>{
  assert.equal(String(error.message).includes(modelKey),false);
  for(const secret of Object.values(channels.shopA))assert.equal(String(error.message).includes(secret),false);
  return pattern.test(error.message);
});

test('portable model and per-shop keys survive recreation with authenticated ciphertext and fresh nonces',t=>{
  const f=fixture(t),model=createKeyStore(f.modelPath,f.options),channel=createChannelSecretStore(f.channelPath,f.options);
  assert.equal(model.available,true);assert.equal(channel.available,true);assert.equal(model.mode,'aes-256-gcm');
  assert.equal(model.load(),null);assert.deepEqual(channel.load(),{});
  model.save(modelKey);channel.save(channels);
  const first=JSON.parse(fs.readFileSync(f.modelPath,'utf8'));
  assert.equal(first.version,2);assert.equal(first.algorithm,'aes-256-gcm');assert.equal(first.purpose,'model-api-key');
  assert.equal(Buffer.from(first.iv,'base64').length,12);assert.equal(Buffer.from(first.tag,'base64').length,16);
  assert.deepEqual(createKeyStore(f.modelPath,f.options).load(),{apiKey:modelKey});
  assert.deepEqual(createChannelSecretStore(f.channelPath,f.options).load(),channels);
  model.save(modelKey);const second=JSON.parse(fs.readFileSync(f.modelPath,'utf8'));
  assert.notEqual(first.iv,second.iv);assert.notEqual(first.encrypted,second.encrypted);
  for(const path of [f.modelPath,f.channelPath]){
    const raw=fs.readFileSync(path,'utf8');assert.equal(raw.includes(modelKey),false);
    assert.equal(raw.includes(fs.readFileSync(f.masterKeyFile,'utf8').trim()),false);
    for(const secret of Object.values(channels.shopA))assert.equal(raw.includes(secret),false);
  }
});

test('portable disconnect persists an authenticated disabled marker without restoring an old key',t=>{
  const f=fixture(t),store=createKeyStore(f.modelPath,f.options);store.save(modelKey);store.clear();
  const entry=JSON.parse(fs.readFileSync(f.modelPath,'utf8'));assert.equal(entry.version,2);assert.equal('disabled'in entry,false);
  assert.deepEqual(createKeyStore(f.modelPath,f.options).load(),{disabled:true});
  store.save(modelKey+'-replacement');assert.deepEqual(createKeyStore(f.modelPath,f.options).load(),{apiKey:modelKey+'-replacement'});
});

test('tampered IV, tag, ciphertext, algorithm and purpose fail closed and cannot overwrite the old secret file',t=>{
  const f=fixture(t);createKeyStore(f.modelPath,f.options).save(modelKey);
  const original=JSON.parse(fs.readFileSync(f.modelPath,'utf8'));
  for(const name of ['iv','tag','encrypted','purpose','algorithm']){
    const entry={...original};
    if(['iv','tag','encrypted'].includes(name)){const bytes=Buffer.from(entry[name],'base64');bytes[0]^=1;entry[name]=bytes.toString('base64');}
    else entry[name]='wrong-'+name;
    const damaged=JSON.stringify(entry);fs.writeFileSync(f.modelPath,damaged);
    const store=createKeyStore(f.modelPath,f.options);
    safeThrow(()=>store.load(),/cannot be decrypted/);
    safeThrow(()=>store.save(modelKey+'-new'),/cannot be saved/);
    safeThrow(()=>store.clear(),/cannot be saved/);
    assert.equal(fs.readFileSync(f.modelPath,'utf8'),damaged);
  }
  fs.writeFileSync(f.modelPath,JSON.stringify(original));assert.equal(createKeyStore(f.modelPath,f.options).load().apiKey,modelKey);
});

test('a wrong configured master key cannot decrypt, replace or clear existing model or channel secrets',t=>{
  const f=fixture(t);createKeyStore(f.modelPath,f.options).save(modelKey);createChannelSecretStore(f.channelPath,f.options).save(channels);
  const keyBefore=fs.readFileSync(f.masterKeyFile,'utf8'),modelBefore=fs.readFileSync(f.modelPath,'utf8'),channelBefore=fs.readFileSync(f.channelPath,'utf8');
  fs.writeFileSync(f.masterKeyFile,randomBytes(32).toString('base64')+'\n');
  const wrongModel=createKeyStore(f.modelPath,f.options),wrongChannel=createChannelSecretStore(f.channelPath,f.options);
  safeThrow(()=>wrongModel.load(),/cannot be decrypted/);safeThrow(()=>wrongModel.save(modelKey+'-new'),/cannot be saved/);safeThrow(()=>wrongModel.clear(),/cannot be saved/);
  safeThrow(()=>wrongChannel.load(),/无法解密/);safeThrow(()=>wrongChannel.save({}),/未保存/);
  assert.equal(fs.readFileSync(f.modelPath,'utf8'),modelBefore);assert.equal(fs.readFileSync(f.channelPath,'utf8'),channelBefore);
  fs.writeFileSync(f.masterKeyFile,keyBefore);assert.equal(createKeyStore(f.modelPath,f.options).load().apiKey,modelKey);
});

test('model and channel envelopes cannot be exchanged even with the same server master key',t=>{
  const f=fixture(t);createKeyStore(f.modelPath,f.options).save(modelKey);createChannelSecretStore(f.channelPath,f.options).save(channels);
  const model=fs.readFileSync(f.modelPath),channel=fs.readFileSync(f.channelPath);
  fs.writeFileSync(f.modelPath,channel);fs.writeFileSync(f.channelPath,model);
  safeThrow(()=>createKeyStore(f.modelPath,f.options).load(),/cannot be decrypted/);
  safeThrow(()=>createChannelSecretStore(f.channelPath,f.options).load(),/无法解密/);
  safeThrow(()=>createChannelSecretStore(f.channelPath,f.options).save(channels),/未保存/);
  assert.deepEqual(fs.readFileSync(f.channelPath),model);
});

test('Linux without a master key cannot persist secrets, and invalid key files never fall back to DPAPI',t=>{
  const f=fixture(t),absent={...f.options,masterKeyFile:''};
  assert.equal(createKeyStore(f.modelPath,absent).available,false);assert.equal(createKeyStore(f.modelPath,absent).load(),null);
  assert.deepEqual(createChannelSecretStore(f.channelPath,absent).load(),{});
  safeThrow(()=>createKeyStore(f.modelPath,absent).save(modelKey),/unavailable/);
  safeThrow(()=>createChannelSecretStore(f.channelPath,absent).save(channels),/加密存储不可用/);
  for(const raw of [modelKey,Buffer.alloc(31).toString('base64'),Buffer.alloc(33).toString('base64'),randomBytes(32).toString('base64')+' ',randomBytes(32).toString('base64')+'\r','x'.repeat(129)]){
    fs.writeFileSync(f.masterKeyFile,raw);const options={...f.options,platform:'win32'};
    const store=createKeyStore(f.modelPath,options);assert.equal(store.available,false);
    safeThrow(()=>store.load(),/cannot be decrypted/);safeThrow(()=>store.save(modelKey),/unavailable/);safeThrow(()=>store.clear(),/cannot be saved/);
  }
  assert.equal(fs.existsSync(f.modelPath),false);assert.equal(fs.existsSync(f.channelPath),false);
});

test('master key path must be absolute, nonsymlink, private, bounded and a stable regular descriptor',t=>{
  const f=fixture(t);
  for(const options of [
    {...f.options,masterKeyFile:'relative/master.key'},
    {...f.options,masterKeyFile:f.directory},
    {...f.options,masterKeyFile:join(f.directory,'missing.key')},
    {...f.options,fsImpl:privateFs({lstatSync:path=>({...statWith(fs.lstatSync(path)),isSymbolicLink:()=>true})})},
    {...f.options,fsImpl:privateFs({fstatSync:fd=>statWith(fs.fstatSync(fd),0o100640)})},
    {...f.options,fsImpl:privateFs({fstatSync:fd=>({...statWith(fs.fstatSync(fd)),ino:-1})})},
  ]){
    const store=createKeyStore(f.modelPath,options);assert.equal(store.available,false);safeThrow(()=>store.load(),/cannot be decrypted/);
  }
});

test('portable writes preserve copied v1 DPAPI files and cannot downgrade a v2 file',t=>{
  const f=fixture(t);
  for(const entry of [{version:1,encrypted:Buffer.from('not-real-dpapi').toString('base64')},{version:1,disabled:true}]){
    const original=JSON.stringify(entry);fs.writeFileSync(f.modelPath,original);
    for(const platform of ['linux','win32']){
      const store=createKeyStore(f.modelPath,{...f.options,platform});safeThrow(()=>store.load(),/cannot be decrypted/);safeThrow(()=>store.save(modelKey),/cannot be saved/);safeThrow(()=>store.clear(),/cannot be saved/);
      assert.equal(fs.readFileSync(f.modelPath,'utf8'),original);
    }
  }
  fs.unlinkSync(f.modelPath);createKeyStore(f.modelPath,f.options).save(modelKey);const portable=fs.readFileSync(f.modelPath,'utf8');
  const legacy=createKeyStore(f.modelPath,{...f.options,platform:'win32',masterKeyFile:''});
  safeThrow(()=>legacy.load(),/cannot be decrypted/);safeThrow(()=>legacy.save(modelKey),/cannot be saved/);safeThrow(()=>legacy.clear(),/cannot be saved/);
  assert.equal(fs.readFileSync(f.modelPath,'utf8'),portable);
});

test('failed atomic rename keeps previous ciphertext and removes temporary secret files',t=>{
  const f=fixture(t);createKeyStore(f.modelPath,f.options).save(modelKey);const original=fs.readFileSync(f.modelPath,'utf8'),modes=[];
  const fsImpl=privateFs({openSync:(path,flags,mode)=>{if(flags==='wx')modes.push(mode);return fs.openSync(path,flags,mode);},renameSync:()=>{throw Error('synthetic rename error');}});
  safeThrow(()=>createKeyStore(f.modelPath,{...f.options,fsImpl}).save(modelKey+'-replacement'),/cannot be saved/);
  assert.equal(fs.readFileSync(f.modelPath,'utf8'),original);assert.deepEqual(modes,[0o600]);assert.equal(fs.readdirSync(f.directory).some(name=>name.endsWith('.tmp')),false);
});

test('portable encrypted files themselves cannot be symlinks or group readable',t=>{
  const f=fixture(t);createKeyStore(f.modelPath,f.options).save(modelKey);const original=fs.readFileSync(f.modelPath,'utf8');
  for(const fsImpl of [
    privateFs({lstatSync:path=>({...statWith(fs.lstatSync(path)),isSymbolicLink:()=>path===f.modelPath})}),
    privateFs({fstatSync:fd=>statWith(fs.fstatSync(fd),fs.fstatSync(fd).size>128?0o100644:0o100600)}),
  ]){
    const store=createKeyStore(f.modelPath,{...f.options,fsImpl});safeThrow(()=>store.load(),/cannot be decrypted/);safeThrow(()=>store.save(modelKey),/cannot be saved/);
    assert.equal(fs.readFileSync(f.modelPath,'utf8'),original);
  }
});

test('null and scalar saved envelopes are corruption rather than an absent secret',t=>{
  const f=fixture(t);
  for(const raw of ['null','false','0','""','[]']){
    fs.writeFileSync(f.modelPath,raw);const store=createKeyStore(f.modelPath,f.options);
    safeThrow(()=>store.load(),/cannot be decrypted/);safeThrow(()=>store.save(modelKey),/cannot be saved/);safeThrow(()=>store.clear(),/cannot be saved/);
    assert.equal(fs.readFileSync(f.modelPath,'utf8'),raw);
  }
});

test('Windows v1 from another DPAPI identity cannot be overwritten or cleared, while empty tombstones remain writable',t=>{
  const f=fixture(t),path=f.modelPath,purpose='model-api-key';
  let identity='synthetic-user-a',encryptions=0;
  const protectWithWindows=(bytes,decrypt=false)=>{
    if(!decrypt){encryptions++;return Buffer.from(JSON.stringify({identity,value:Buffer.from(bytes).toString('base64')}));}
    const entry=JSON.parse(Buffer.from(bytes).toString('utf8'));
    if(entry.identity!==identity)throw Error('Synthetic different DPAPI identity');
    return Buffer.from(entry.value,'base64');
  };
  const options={platform:'win32',masterKeyFile:'',purpose,protectWithWindows};
  const first=createProtectedSecretFile(path,options);first.save(Buffer.from(modelKey));
  const original=fs.readFileSync(path,'utf8');identity='synthetic-user-b';
  const foreign=createProtectedSecretFile(path,options);assert.throws(()=>foreign.load());
  for(const clear of [false,true]){
    assert.throws(()=>foreign.save(Buffer.from(clear?'disabled':modelKey+'-new'),{legacyDisabled:clear}));
    assert.equal(fs.readFileSync(path,'utf8'),original);assert.equal(encryptions,1);
  }
  identity='synthetic-user-a';assert.equal(first.load().bytes.toString('utf8'),modelKey);
  fs.writeFileSync(path,JSON.stringify({version:1,disabled:true}));identity='synthetic-user-b';
  foreign.save(Buffer.from(modelKey));assert.equal(foreign.load().bytes.toString('utf8'),modelKey);
  foreign.save(Buffer.from('disabled'),{legacyDisabled:true});assert.deepEqual(foreign.load(),{legacyDisabled:true});
});

test('unreadable legacy channel DPAPI data is preserved when a replacement is requested',t=>{
  const f=fixture(t),original=JSON.stringify({version:1,encrypted:Buffer.from('synthetic-corrupted-dpapi').toString('base64')});
  fs.writeFileSync(f.channelPath,original);
  const store=createChannelSecretStore(f.channelPath,{platform:'win32',masterKeyFile:''});
  safeThrow(()=>store.load(),/无法解密/);safeThrow(()=>store.save(channels),/未保存/);
  assert.equal(fs.readFileSync(f.channelPath,'utf8'),original);
});
