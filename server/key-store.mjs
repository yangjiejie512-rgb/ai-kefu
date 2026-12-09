import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {createProtectedSecretFile} from './secret-protection.mjs';

// Send secrets through stdin, never command-line arguments or shell interpolation.
export function protectWithWindows(value, decrypt = false) {
  const operation = decrypt ? 'Unprotect' : 'Protect';
  const script = `$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  $outputBytes = [System.Security.Cryptography.ProtectedData]::${operation}($inputBytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($outputBytes))
} catch { exit 1 }`;
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    input: Buffer.from(value).toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 65536,
  });
  if (result.error || result.status !== 0 || !/^[A-Za-z0-9+/]+=*$/.test(result.stdout.trim())) throw new Error('Windows key protection unavailable');
  return Buffer.from(result.stdout.trim(), 'base64');
}

export function createKeyStore(path,options={}) {
  const storage=createProtectedSecretFile(path,{...options,purpose:'model-api-key',protectWithWindows});
  const available=storage.available;
  return {
    available,mode:storage.mode,
    load() {
      try {
        const saved=storage.load();if(!saved)return null;
        if(saved.legacyDisabled)return {disabled:true};
        const decoded=storage.mode==='aes-256-gcm'?JSON.parse(saved.bytes.toString('utf8')):{apiKey:saved.bytes.toString('utf8')};
        if(decoded.disabled===true&&Object.keys(decoded).length===1)return {disabled:true};
        const apiKey=decoded.apiKey;
        if(typeof apiKey!=='string')throw new Error();
        if (apiKey.length < 20 || apiKey.length > 300) throw new Error();
        return { apiKey };
      } catch { throw new Error('Saved key cannot be decrypted'); }
    },
    save(apiKey) {
      if (!available) throw new Error('Encrypted storage unavailable');
      if (typeof apiKey !== 'string' || apiKey.length < 20 || apiKey.length > 300) throw new Error('Invalid key');
      try{storage.save(Buffer.from(storage.mode==='aes-256-gcm'?JSON.stringify({apiKey}):apiKey,'utf8'));}
      catch{throw new Error('Encrypted key configuration cannot be saved');}
    },
    clear() {
      if(!available&&storage.mode==='aes-256-gcm')throw new Error('Encrypted key configuration cannot be saved');
      if(available){try{storage.save(Buffer.from(JSON.stringify({disabled:true})),{legacyDisabled:true});}catch{throw new Error('Encrypted key configuration cannot be saved');}}
    },
  };
}
