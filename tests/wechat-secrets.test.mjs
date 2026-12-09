import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChannelSecretStore } from '../server/wechat/secrets.mjs';

test('Windows encrypts per-shop callback keys and AppSecret and restores them across store recreation', {skip:process.platform!=='win32'}, t=>{
  const directory=mkdtempSync(join(tmpdir(),'wechat-secrets-')),path=join(directory,'channels.dpapi.json');
  t.after(()=>{for(const name of readdirSync(directory))unlinkSync(join(directory,name));rmdirSync(directory);});
  const data={shopA:{appSecret:'fake-secret-for-channel-storage-test',aesKey:'fake-aes-for-channel-storage-test',callbackToken:'fake-callback-token'}};
  createChannelSecretStore(path).save(data);
  const raw=readFileSync(path,'utf8');
  for(const value of Object.values(data.shopA))assert.equal(raw.includes(value),false);
  assert.deepEqual(createChannelSecretStore(path).load(),data);
});
