import { protectWithWindows } from '../key-store.mjs';
import {createProtectedSecretFile} from '../secret-protection.mjs';

export function createChannelSecretStore(path,options={}) {
  const storage=createProtectedSecretFile(path,{...options,purpose:'wechat-channel-secrets',protectWithWindows});
  const available=storage.available;
  return {
    available,mode:storage.mode,
    load() {
      try {
        const saved=storage.load();if(!saved)return {};
        const value=JSON.parse(saved.bytes.toString('utf8'));
        if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
        return value;
      } catch { throw new Error('无法解密渠道密钥；请核对原 Windows 用户或服务器主密钥。原文件未被覆盖。'); }
    },
    save(value) {
      if (!available) throw new Error('加密存储不可用；请在服务器配置主密钥，或使用原 Windows 用户。');
      if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('渠道密钥配置格式无效。');
      const raw = JSON.stringify(value);
      if (Buffer.byteLength(raw) > 32000) throw new Error('渠道配置过多。');
      try{storage.save(Buffer.from(raw,'utf8'));}
      catch{throw new Error('渠道密钥未保存；请核对服务器主密钥与文件权限，迁移时请使用独立数据目录。');}
    },
  };
}
