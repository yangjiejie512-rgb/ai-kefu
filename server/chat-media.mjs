import { randomUUID } from 'node:crypto';
import { AppError } from './assistant.mjs';
import {audioMime,MAX_AUDIO_BYTES} from './audio.mjs';

import {MAX_CHAT_IMAGE_BYTES,MAX_CHAT_IMAGES,MAX_CHAT_ASSET_BYTES,MAX_CHAT_TOTAL_BYTES,chatAssetLimit} from '../shared/media-limits.mjs';
export {MAX_CHAT_IMAGE_BYTES,MAX_CHAT_IMAGES,MAX_CHAT_ASSET_BYTES} from '../shared/media-limits.mjs';
const fail = text => { throw new AppError(text); };
export function createChatMediaStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS chat_images(id TEXT PRIMARY KEY,name TEXT NOT NULL,mime_type TEXT NOT NULL,image BLOB NOT NULL,is_sticker INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('chat_images') WHERE name='kind'").get())db.exec("ALTER TABLE chat_images ADD COLUMN kind TEXT NOT NULL DEFAULT 'image'");
  const describe = row => ({ id: row.id, name: row.name, mimeType: row.mime_type, bytes: row.bytes, isSticker: !!row.is_sticker, kind:row.kind||'image' });
  const find = id => db.prepare('SELECT id,name,mime_type,is_sticker,kind,length(image) AS bytes FROM chat_images WHERE id=?').get(id);
  return {
    save(body) {
      return this.saveBytes({...body,kind:'image'},decode(body.data,MAX_CHAT_IMAGE_BYTES));
    },
    saveBytes(body,image){
      const kind=body.kind||'image';
      if(!['image','video','file','audio'].includes(kind))fail('请选择图片、文件、音频或MP4视频。');
      const limit=chatAssetLimit(kind);
      if(!Buffer.isBuffer(image)||!image.length||image.length>limit)fail(`附件数据无效或超过${limit/1024/1024}MB。`);
      if(kind!=='image'){
        if(kind==='video'&&(image.length<12||image.subarray(4,8).toString()!=='ftyp'))fail('视频请使用MP4格式。');
        const name=typeof body.name==='string'?body.name.trim().replace(/[\x00-\x1f\\/]/g,'').slice(0,120):'';
        if(!name)fail('请提供文件名。');
        const detectedAudio=kind==='audio'?audioMime(image):null;
        if(kind==='audio'&&(!detectedAudio||image.length>MAX_AUDIO_BYTES))fail('音频支持WAV、MP3、OGG、WebM，最大10MB。');
        const mime=kind==='audio'?detectedAudio:kind==='video'?'video/mp4':'application/octet-stream',id=randomUUID();
        db.prepare('INSERT INTO chat_images(id,name,mime_type,image,is_sticker,created_at,kind) VALUES (?,?,?,?,?,?,?)').run(id,name,mime,image,0,new Date().toISOString(),kind);
        return describe(find(id));
      }
      const mime = image.length >= 24 && image.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'image/png'
        : image.length >= 4 && image.subarray(0,3).equals(Buffer.from('ffd8ff','hex')) ? 'image/jpeg'
        : image.length >= 13 && ['GIF87a','GIF89a'].includes(image.subarray(0,6).toString()) ? 'image/gif'
        : image.length >= 16 && image.subarray(0,4).toString() === 'RIFF' && image.subarray(8,12).toString() === 'WEBP' ? 'image/webp' : null;
      if (!mime || (body.mimeType && body.mimeType !== mime)) fail('支持JPG、PNG、GIF、WebP图片，文件内容须与格式一致。');
      if (body.isSticker !== undefined && typeof body.isSticker !== 'boolean') fail('表情包类型无效。');
      const name = typeof body.name === 'string' ? body.name.trim().replace(/[\x00-\x1f]/g,'').slice(0,120) : '';
      const id = randomUUID();
      db.prepare('INSERT INTO chat_images(id,name,mime_type,image,is_sticker,created_at) VALUES (?,?,?,?,?,?)').run(id,name || '图片',mime,image,+!!body.isSticker,new Date().toISOString());
      return describe(find(id));
    },
    saveAsset(body) {
      const kind=body.kind||'image';
      return this.saveBytes(body,decode(body.data,chatAssetLimit(kind)));
    },
    select(ids = [], {mixed=false}={}) {
      if (!Array.isArray(ids) || ids.length > MAX_CHAT_IMAGES || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) fail('每条消息最多添加4张不同图片。');
      const images = ids.map(id => { const row = find(id); if (!row) fail('待发送图片不存在，请重新上传。'); return describe(row); });
      if(!mixed&&images.some(image=>image.kind!=='image'))fail('图片入口仅接受图片，请使用文件或视频入口。');
      if (images.reduce((sum,image) => sum + image.bytes,0) > (mixed?MAX_CHAT_TOTAL_BYTES:MAX_CHAT_IMAGE_BYTES*MAX_CHAT_IMAGES)) fail('本次附件总大小超过限制。');
      return images;
    },
    read(id) {
      const row = db.prepare('SELECT name,mime_type,image,kind FROM chat_images WHERE id=?').get(id);
      if (!row) throw new AppError('图片不存在。',404);
      return { name: row.name, mimeType: row.mime_type, kind:row.kind, data: Buffer.from(row.image).toString('base64') };
    },
    readBytes(id){
      const row=db.prepare('SELECT name,mime_type,image,kind FROM chat_images WHERE id=?').get(id);
      if(!row)throw new AppError('附件不存在。',404);
      return {name:row.name,mimeType:row.mime_type,kind:row.kind,bytes:Buffer.from(row.image)};
    },
    stickers: () => db.prepare('SELECT id,name,mime_type,is_sticker,kind,length(image) AS bytes FROM chat_images WHERE is_sticker=1 ORDER BY rowid DESC LIMIT 40').all().map(describe),
    library: () => db.prepare('SELECT id,name,mime_type,is_sticker,kind,length(image) AS bytes FROM chat_images ORDER BY rowid DESC LIMIT 200').all().map(describe),
  };
}

function decode(data,limit){
  if(typeof data!=='string'||data.length>Math.ceil(limit/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))fail(`请上传${limit/1024/1024}MB以内的有效附件。`);
  const bytes=Buffer.from(data,'base64');
  if(!bytes.length||bytes.length>limit||bytes.toString('base64')!==data)fail(`附件数据无效或超过${limit/1024/1024}MB。`);
  return bytes;
}
