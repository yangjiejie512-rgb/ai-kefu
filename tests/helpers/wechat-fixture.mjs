import { createCipheriv, randomBytes } from 'node:crypto';
export function encrypt(event, appId, aesKey) {
  const bytes = Buffer.from(JSON.stringify(event)), length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
  const plain = Buffer.concat([randomBytes(16), length, bytes, Buffer.from(appId)]);
  const padding = 32 - plain.length % 32, key = Buffer.from(aesKey + '=', 'base64');
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16)); cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(padding, padding)])), cipher.final()]).toString('base64');
}
