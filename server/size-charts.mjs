import { randomUUID } from 'node:crypto';
import { AppError } from './assistant.mjs';
import { createChatMediaStore } from './chat-media.mjs';
import { ensureKnowledgeScopes, validateKnowledgeScope, saveKnowledgeScope } from './knowledge-scope.mjs';

export const MAX_SIZE_CHART_BYTES = 5 * 1024 * 1024;
export const MAX_SIZE_CHART_PIXELS = 40_000_000;
export const EMPTY_SIZE_CHART_TEXT = '尺码表图片待核对：请先核实图片中的尺码、单位及测量方式，再审核启用。';
const MAX_DIMENSION = 20_000;
const IMAGE_ERROR = '请上传有效的静态PNG、JPG或WebP尺码表图片，文件内容须与格式一致。';
const fail = (message, status = 400) => { throw new AppError(message, status); };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function dimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_SIZE_CHART_PIXELS) {
    fail('尺码表单边不能超过20000像素，总像素不能超过4000万。');
  }
  return { width, height };
}

// Inspect the actual image container, rather than trusting a MIME label or
// extension. Compressed pixels are never expanded while handling uploads.
function pngDimensions(bytes) {
  let offset = 8, size = null, sawData = false, sawEnd = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) fail(IMAGE_ERROR);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) fail(IMAGE_ERROR);
    if (!size) {
      if (type !== 'IHDR' || length !== 13) fail(IMAGE_ERROR);
      size = dimensions(bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12));
      const depth = bytes[offset + 16], color = bytes[offset + 17];
      const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!depths[color]?.includes(depth) || bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || bytes[offset + 20] > 1) fail(IMAGE_ERROR);
    } else if (type === 'IHDR') fail(IMAGE_ERROR);
    if (['acTL', 'fcTL', 'fdAT'].includes(type)) fail(IMAGE_ERROR);
    if (type === 'IDAT' && length) sawData = true;
    if (type === 'IEND') {
      if (length || !sawData || end !== bytes.length) fail(IMAGE_ERROR);
      sawEnd = true;
      break;
    }
    offset = end;
  }
  if (!size || !sawData || !sawEnd) fail(IMAGE_ERROR);
  return size;
}

function jpegDimensions(bytes) {
  let offset = 2, size = null, sawScan = false;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) fail(IMAGE_ERROR);
    while (bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) fail(IMAGE_ERROR);
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (!size || !sawScan || offset !== bytes.length) fail(IMAGE_ERROR);
      return size;
    }
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || offset + 2 > bytes.length) fail(IMAGE_ERROR);
    const length = bytes.readUInt16BE(offset), end = offset + length;
    if (length < 2 || end > bytes.length) fail(IMAGE_ERROR);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (size || length < 8 || ![8, 12].includes(bytes[offset + 2])) fail(IMAGE_ERROR);
      const components = bytes[offset + 7];
      if (![1, 3, 4].includes(components) || length !== 8 + components * 3) fail(IMAGE_ERROR);
      size = dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) fail(IMAGE_ERROR);
    offset = end;
    if (marker === 0xda) {
      if (!size || length < 6) fail(IMAGE_ERROR);
      sawScan = true;
      let found = false;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset++; continue; }
        const start = offset++;
        while (bytes[offset] === 0xff) offset++;
        if (offset >= bytes.length) fail(IMAGE_ERROR);
        if (bytes[offset] === 0x00 || (bytes[offset] >= 0xd0 && bytes[offset] <= 0xd7)) { offset++; continue; }
        offset = start;
        found = true;
        break;
      }
      if (!found) fail(IMAGE_ERROR);
    }
  }
  fail(IMAGE_ERROR);
}

function webpDimensions(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) fail(IMAGE_ERROR);
  let offset = 12, canvas = null, image = null;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('ascii', offset, offset + 4), length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + length, paddedEnd = end + (length & 1);
    if (paddedEnd > bytes.length || ((length & 1) && bytes[end] !== 0)) fail(IMAGE_ERROR);
    if (type === 'ANIM' || type === 'ANMF') fail(IMAGE_ERROR);
    if (type === 'VP8X') {
      if (offset !== 12 || canvas || length !== 10 || (bytes[start] & 0x02)) fail(IMAGE_ERROR);
      canvas = dimensions(1 + bytes.readUIntLE(start + 4, 3), 1 + bytes.readUIntLE(start + 7, 3));
    } else if (type === 'VP8 ') {
      if (image || length < 10 || (bytes[start] & 1) || !bytes.subarray(start + 3, start + 6).equals(Buffer.from([0x9d, 0x01, 0x2a]))) fail(IMAGE_ERROR);
      image = dimensions(bytes.readUInt16LE(start + 6) & 0x3fff, bytes.readUInt16LE(start + 8) & 0x3fff);
    } else if (type === 'VP8L') {
      if (image || length < 5 || bytes[start] !== 0x2f) fail(IMAGE_ERROR);
      const bits = bytes.readUInt32LE(start + 1);
      if (bits >>> 29) fail(IMAGE_ERROR);
      image = dimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    }
    offset = paddedEnd;
  }
  if (!image || offset !== bytes.length || (canvas && (canvas.width !== image.width || canvas.height !== image.height))) fail(IMAGE_ERROR);
  return image;
}

export function validateSizeChartImage(image,{maxBytes=MAX_SIZE_CHART_BYTES}={}) {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>64*1024*1024)fail('图片大小限制无效。');
  if (!isObject(image) || typeof image.data !== 'string' || !image.data.length) fail(IMAGE_ERROR);
  if (image.data.length > Math.ceil(maxBytes / 3) * 4) fail(`图片最大${maxBytes/1024/1024}MB。`, 413);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) fail(IMAGE_ERROR);
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.length > maxBytes) fail(`图片最大${maxBytes/1024/1024}MB。`, 413);
  if (!bytes.length || bytes.toString('base64') !== image.data) fail(IMAGE_ERROR);
  let mimeType, size;
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    mimeType = 'image/png'; size = pngDimensions(bytes);
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    mimeType = 'image/jpeg'; size = jpegDimensions(bytes);
  } else if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    mimeType = 'image/webp'; size = webpDimensions(bytes);
  } else fail(IMAGE_ERROR);
  if (image.mimeType !== undefined && image.mimeType !== mimeType) fail(IMAGE_ERROR);
  if (image.name !== undefined && typeof image.name !== 'string') fail('尺码表图片名称无效。');
  const name = image.name?.trim().replace(/[\x00-\x1f\x7f\\/]/g, '').slice(0, 120) || `尺码表.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1]}`;
  return { bytes, mimeType, ...size, name };
}

function chartText(input) {
  const value = input.text ?? input.body ?? '';
  if (typeof value !== 'string' || value.length > 6000) fail('尺码表文字不能超过6000字。');
  if (input.text !== undefined && input.body !== undefined && input.text !== input.body) fail('尺码表文字不一致，请重新核对。');
  return value.trim();
}

function usableText(text) {
  return !!text && text !== EMPTY_SIZE_CHART_TEXT;
}

export function createSizeCharts({ db, chatMedia = createChatMediaStore(db),beforeCreate=()=>{} }) {
  ensureKnowledgeScopes(db);
  db.exec(`CREATE TABLE IF NOT EXISTS size_chart_images(
    id TEXT PRIMARY KEY,
    knowledge_id TEXT NOT NULL UNIQUE REFERENCES knowledge(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL UNIQUE REFERENCES chat_images(id),
    caption TEXT NOT NULL,
    width INTEGER NOT NULL CHECK(width>0),
    height INTEGER NOT NULL CHECK(height>0),
    created_at TEXT NOT NULL
  );`);
  const isSizeChart = knowledgeId => !!db.prepare('SELECT 1 FROM size_chart_images WHERE knowledge_id=?').get(knowledgeId);
  function product(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 100) fail('请为尺码表选择具体商品，不能作为通用商品尺码。');
    const row = db.prepare("SELECT id,title FROM products WHERE id=? AND status='active'").get(value.trim());
    if (!row) fail('尺码表对应商品不存在或已归档。');
    return row;
  }
  const describe = row => row ? ({ id: row.id, knowledge_id: row.knowledge_id, caption: row.caption, created_at: row.created_at, mimeType: row.mime_type, name: row.name, bytes: row.bytes, width: row.width, height: row.height }) : undefined;
  const metadata = id => db.prepare(`SELECT i.*,a.name,a.mime_type,length(a.image) AS bytes FROM size_chart_images i JOIN chat_images a ON a.id=i.asset_id WHERE i.id=?`).get(id);
  return {
    isSizeChart,
    create(input) {
      if (!isObject(input)) fail('尺码表内容格式不正确。');
      if (input.knowledgeId || input.knowledge_id) fail('请为上传的尺码表创建新知识并重新审核。');
      const selected = product(input.productId), scope = validateKnowledgeScope(db, input);
      const image = validateSizeChartImage(input.image), text = chartText(input);
      const status = input.status ?? 'draft';
      if (!['draft', 'approved'].includes(status)) fail('请选择待审核或已审核。');
      if (status === 'approved' && (input.confirmed !== true || !usableText(text))) fail('请核对原图和尺码文字并确认后，再审核启用。');
      if (input.title !== undefined && (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 100)) fail('尺码表标题请填写1至100字。');
      const title = input.title?.trim() || `${selected.title} · 尺码表`.slice(0, 100);
      // An empty transcription uses a storage placeholder, not reusable facts.
      // Duplicate review compares the actual text and still binds the image.
      beforeCreate({...input,title,body:text,kind:'尺码版型',productId:selected.id});
      const knowledgeId = randomUUID(), imageId = randomUUID(), time = new Date().toISOString();
      // A savepoint also keeps asset and knowledge writes atomic when called
      // within a request's existing SQLite transaction.
      db.exec('SAVEPOINT create_size_chart');
      try {
        const asset = chatMedia.saveAsset({ kind: 'image', name: image.name, mimeType: image.mimeType, data: input.image.data });
        db.prepare('INSERT INTO knowledge(id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(knowledgeId, selected.id, title, text || EMPTY_SIZE_CHART_TEXT, '尺码版型', status, time, time);
        saveKnowledgeScope(db, knowledgeId, scope);
        db.prepare('INSERT INTO size_chart_images(id,knowledge_id,asset_id,caption,width,height,created_at) VALUES (?,?,?,?,?,?,?)')
          .run(imageId, knowledgeId, asset.id, title, image.width, image.height, time);
        db.exec('RELEASE SAVEPOINT create_size_chart');
      } catch (error) {
        db.exec('ROLLBACK TO SAVEPOINT create_size_chart');
        db.exec('RELEASE SAVEPOINT create_size_chart');
        throw error;
      }
      return { id: knowledgeId, knowledgeId, imageId, status, image: describe(metadata(imageId)) };
    },
    validateKnowledgeUpdate(knowledgeId, input) {
      if (!isSizeChart(knowledgeId)) return;
      if (!isObject(input)) fail('尺码表内容格式不正确。');
      product(input.productId);
      if (input.kind !== undefined && input.kind !== '尺码版型') fail('尺码表知识类型必须为尺码版型。');
      const text = chartText(input);
      if (input.status === 'approved' && !usableText(text)) fail('请先核对并填写尺码文字，再审核启用。');
    },
    images() {
      return db.prepare(`SELECT i.*,a.name,a.mime_type,length(a.image) AS bytes FROM size_chart_images i JOIN chat_images a ON a.id=i.asset_id ORDER BY i.rowid`).all().map(describe);
    },
    readImage(imageId) {
      const row = db.prepare(`SELECT i.*,a.name,a.mime_type,a.image FROM size_chart_images i JOIN chat_images a ON a.id=i.asset_id WHERE i.id=?`).get(imageId);
      return row ? { id: row.id, caption: row.caption, name: row.name, mimeType: row.mime_type, data: Buffer.from(row.image).toString('base64'), width: row.width, height: row.height } : undefined;
    },
    readApprovedImage(imageId, accountId = null) {
      const row = db.prepare(`SELECT a.image,a.mime_type,'image' AS kind,a.name FROM size_chart_images i
        JOIN chat_images a ON a.id=i.asset_id JOIN knowledge k ON k.id=i.knowledge_id JOIN products p ON p.id=k.product_id
        LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id
        WHERE i.id=? AND k.status='approved' AND k.kind='尺码版型' AND p.status='active' AND a.kind='image'
        AND (ka.account_id IS NULL OR ka.account_id=?)
        AND (kp.platform_id IS NULL OR kp.platform_id=(SELECT platform FROM channel_accounts WHERE id=?))`).get(imageId, accountId ?? null, accountId ?? null);
      return row ? { ...row, image: Buffer.from(row.image) } : undefined;
    },
    attachmentForKnowledge(knowledgeId) {
      const row = db.prepare(`SELECT i.*,a.name,a.mime_type,length(a.image) AS bytes FROM size_chart_images i
        JOIN chat_images a ON a.id=i.asset_id JOIN knowledge k ON k.id=i.knowledge_id JOIN products p ON p.id=k.product_id
        WHERE k.id=? AND k.status='approved' AND k.kind='尺码版型' AND p.status='active' AND a.kind='image' ORDER BY i.rowid DESC LIMIT 1`).get(knowledgeId);
      return describe(row);
    },
  };
}
