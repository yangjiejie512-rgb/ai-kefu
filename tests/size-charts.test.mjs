import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { openStore, now } from '../server/store.mjs';
import { applicableKnowledge, saveKnowledgeScope } from '../server/knowledge-scope.mjs';
import { createSizeCharts, validateSizeChartImage, MAX_SIZE_CHART_BYTES, EMPTY_SIZE_CHART_TEXT } from '../server/size-charts.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGN89uEXAwMDEwMYQCkANbAC1jAV+VQAAAAASUVORK5CYII=';
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD26iiitjI//9k=';
const webp = 'UklGRi4AAABXRUJQVlA4ICIAAABwAQCdASoCAAMAAUAmJZQCdAFAAAD++/fNxvNNAjDOsAAA';
const image = (data = png, mimeType = 'image/png') => ({ data, mimeType, name: '尺码表.png' });

function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  const charts = createSizeCharts({ db }), time = now();
  for (const [id, platform] of [['wx-a', 'wechat'], ['wx-b', 'wechat'], ['dy-a', 'douyin']]) {
    db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id, platform, id, '', '', time, time);
  }
  db.prepare('INSERT INTO products(id,title,created_at,updated_at) VALUES (?,?,?,?)').run('other-product', '另一款卫衣', time, time);
  const entry = (overrides = {}) => ({ productId: 'sample-cardigan', text: 'S码：胸围90cm、衣长55cm；M码：胸围94cm、衣长57cm。平铺测量。', image: image(), scopeType: 'global', ...overrides });
  return { db, charts, entry };
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function withChunk(type, data) {
  const bytes = Buffer.from(png, 'base64');
  return Buffer.concat([bytes.subarray(0, -12), pngChunk(type, data), bytes.subarray(-12)]);
}

test('size chart image validation reads PNG, JPEG and WebP dimensions and preserves original data', () => {
  for (const [data, mimeType] of [[png, 'image/png'], [jpeg, 'image/jpeg'], [webp, 'image/webp']]) {
    const checked = validateSizeChartImage(image(data, mimeType));
    assert.equal(checked.mimeType, mimeType);
    assert.equal(checked.width, 2);
    assert.equal(checked.height, 3);
    assert.equal(checked.bytes.toString('base64'), data);
  }
  assert.equal(validateSizeChartImage({ data: jpeg }).name, '尺码表.jpg');
});

test('size chart file names preserve ordinary letters and digits while removing control characters and separators', () => {
  assert.equal(validateSizeChartImage({ data: png, name: 'xfile107尺码表.png' }).name, 'xfile107尺码表.png');
  assert.equal(validateSizeChartImage({ data: png, name: 'x\u0000f/a\\b\u007f.png' }).name, 'xfab.png');
});

test('common progressive JPEG, lossless WebP and transparent extended WebP containers are accepted', () => {
  const progressiveJpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUAQEAAAAAAAAAAAAAAAAAAAAC/9oADAMBAAIQAxAAAAG3DH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAn//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AX//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AX//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/An//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IX//2gAMAwEAAgADAAAAEAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==';
  const losslessWebp = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAYAAEAdQ+JpXv1CBiOh/AAA=';
  const transparentWebp = 'UklGRlAAAABXRUJQVlA4WAoAAAAQAAAAAQAAAgAAQUxQSAcAAAAAUFBQUFBQAFZQOCAiAAAAcAEAnQEqAgADAAFAJiWUAnQBQAAA/vv3zcbzTQIwzrAAAA==';
  for (const [data, mimeType] of [[progressiveJpeg, 'image/jpeg'], [losslessWebp, 'image/webp'], [transparentWebp, 'image/webp']]) {
    const checked = validateSizeChartImage({ data, mimeType });
    assert.deepEqual([checked.width, checked.height], [2, 3]);
    assert.equal(checked.bytes.toString('base64'), data);
  }
});

test('size chart validation rejects forged, truncated, animated and excessively large containers', () => {
  const largeDimensions = Buffer.from(png, 'base64');
  largeDimensions.writeUInt32BE(10_000, 16);
  largeDimensions.writeUInt32BE(5_000, 20);
  const invalid = [
    image(Buffer.from('<svg onload="bad()"/>').toString('base64')),
    image(png, 'image/jpeg'),
    image('data:image/png;base64,' + png),
    image(png + '='),
    image(Buffer.from(png, 'base64').subarray(0, 33).toString('base64')),
    image(Buffer.from(jpeg, 'base64').subarray(0, -2).toString('base64'), 'image/jpeg'),
    image(Buffer.from(webp, 'base64').subarray(0, -2).toString('base64'), 'image/webp'),
    image(withChunk('acTL', Buffer.alloc(8)).toString('base64')),
    image('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'image/gif'),
  ];
  for (const input of invalid) assert.throws(() => validateSizeChartImage(input), error => error.status === 400);
  assert.throws(() => validateSizeChartImage(image(largeDimensions.toString('base64'))), /4000万/);
  assert.throws(() => validateSizeChartImage(image(Buffer.alloc(MAX_SIZE_CHART_BYTES + 1).toString('base64'))), error => error.status === 413);
});

test('a complete 5MB size chart can be saved without downscaling or truncation', t => {
  const { db, charts, entry } = fixture(t);
  const data = withChunk('tEXt', Buffer.alloc(MAX_SIZE_CHART_BYTES - Buffer.from(png, 'base64').length - 12, 65)).toString('base64');
  assert.equal(Buffer.from(data, 'base64').length, MAX_SIZE_CHART_BYTES);
  const created = charts.create(entry({ image: image(data) }));
  assert.equal(created.image.bytes, MAX_SIZE_CHART_BYTES);
  assert.equal(charts.readImage(created.imageId).data, data);
  assert.equal(db.prepare('SELECT length(a.image) AS n FROM chat_images a JOIN size_chart_images i ON i.asset_id=a.id WHERE i.id=?').get(created.imageId).n, MAX_SIZE_CHART_BYTES);
});

test('new size chart knowledge is an editable draft for a specific product and scope', t => {
  const { db, charts, entry } = fixture(t);
  const created = charts.create(entry({ scopeType: 'account', accountId: 'wx-a' }));
  const stored = db.prepare('SELECT * FROM knowledge WHERE id=?').get(created.id);
  assert.equal(created.status, 'draft');
  assert.equal(stored.product_id, 'sample-cardigan');
  assert.equal(stored.kind, '尺码版型');
  assert.equal(stored.body, entry().text);
  assert.equal(db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(created.id).account_id, 'wx-a');
  assert.equal(applicableKnowledge(db, { productId: 'sample-cardigan', accountId: 'wx-a' }).some(row => row.id === created.id), false);
  assert.equal(charts.readApprovedImage(created.imageId, 'wx-a'), undefined);
  assert.equal(charts.attachmentForKnowledge(created.id), undefined);
  const metadata = charts.images()[0];
  assert.equal(metadata.mimeType, 'image/png');
  assert.equal('data' in metadata, false);
  assert.equal('image' in metadata, false);
  assert.equal(charts.readImage(created.imageId).data, png);
  assert.equal(charts.readImage('missing'), undefined);
});

test('approval requires an explicit human confirmation and usable transcribed text', t => {
  const { db, charts, entry } = fixture(t);
  const before = db.prepare('SELECT COUNT(*) AS n FROM knowledge').get().n;
  for (const overrides of [{ status: 'approved' }, { status: 'approved', confirmed: 'true' }, { status: 'approved', confirmed: true, text: '' }, { status: 'approved', confirmed: true, text: EMPTY_SIZE_CHART_TEXT }]) {
    assert.throws(() => charts.create(entry(overrides)), error => error.status === 400);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge').get().n, before);
  const draft = charts.create(entry({ text: '' }));
  assert.equal(db.prepare('SELECT body FROM knowledge WHERE id=?').get(draft.id).body, EMPTY_SIZE_CHART_TEXT);
  assert.throws(() => charts.validateKnowledgeUpdate(draft.id, { productId: 'sample-cardigan', body: EMPTY_SIZE_CHART_TEXT, status: 'approved' }), /核对/);
  assert.doesNotThrow(() => charts.validateKnowledgeUpdate(draft.id, { productId: 'sample-cardigan', body: 'S码胸围90cm，单位为厘米。', status: 'approved', kind: '尺码版型' }));
  const approved = charts.create(entry({ status: 'approved', confirmed: true }));
  assert.equal(approved.status, 'approved');
  assert.equal(charts.readApprovedImage(approved.imageId).mime_type, 'image/png');
});

test('approved chart text and images share company, channel and account boundaries and exact product retrieval', t => {
  const { db, charts, entry } = fixture(t);
  const global = charts.create(entry({ status: 'approved', confirmed: true }));
  const channel = charts.create(entry({ status: 'approved', confirmed: true, scopeType: 'platform', platformId: 'wechat', image: image(jpeg, 'image/jpeg') }));
  const shop = charts.create(entry({ status: 'approved', confirmed: true, scopeType: 'account', accountId: 'wx-a', image: image(webp, 'image/webp') }));
  const ids = (accountId, productId = 'sample-cardigan') => applicableKnowledge(db, { accountId, productId }).filter(row => [global.id, channel.id, shop.id].includes(row.id)).map(row => row.id).sort();
  assert.deepEqual(ids('wx-a'), [global.id, channel.id, shop.id].sort());
  assert.deepEqual(ids('wx-b'), [global.id, channel.id].sort());
  assert.deepEqual(ids('dy-a'), [global.id]);
  assert.deepEqual(ids(null), [global.id]);
  assert.deepEqual(ids('wx-a', 'other-product'), []);
  assert.deepEqual(ids('wx-a', null), []);
  assert.equal(charts.readApprovedImage(channel.imageId, 'dy-a'), undefined);
  assert.equal(charts.readApprovedImage(channel.imageId), undefined);
  assert.equal(charts.readApprovedImage(shop.imageId, 'wx-b'), undefined);
  assert.equal(charts.readApprovedImage(channel.imageId, 'wx-b').mime_type, 'image/jpeg');
  assert.equal(charts.readApprovedImage(shop.imageId, 'wx-a').image.toString('base64'), webp);
  assert.equal(charts.attachmentForKnowledge(shop.id).mimeType, 'image/webp');
  // A contradictory stored scope must narrow access, even if introduced by a
  // legacy integration outside the current scope validator.
  db.prepare('INSERT INTO knowledge_platforms VALUES (?,?)').run(shop.id, 'douyin');
  assert.equal(charts.readApprovedImage(shop.imageId, 'wx-a'), undefined);
  db.prepare("UPDATE knowledge SET status='draft' WHERE id=?").run(channel.id);
  assert.equal(charts.readApprovedImage(channel.imageId, 'wx-a'), undefined);
  assert.equal(charts.attachmentForKnowledge(channel.id), undefined);
  db.prepare("UPDATE products SET status='archived' WHERE id='sample-cardigan'").run();
  assert.equal(charts.readApprovedImage(global.imageId), undefined);
  assert.equal(charts.attachmentForKnowledge(global.id), undefined);
});

test('invalid product and scope cannot persist a chart, and attached charts cannot become generic knowledge', t => {
  const { db, charts, entry } = fixture(t);
  for (const overrides of [{ productId: '' }, { productId: null }, { productId: 'missing' }, { scopeType: 'account', platformId: 'douyin', accountId: 'wx-a' }, { scopeType: 'global', accountId: 'wx-a' }]) {
    assert.throws(() => charts.create(entry(overrides)));
  }
  assert.equal(charts.images().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_images').get().n, 0);
  const created = charts.create(entry());
  assert.throws(() => charts.validateKnowledgeUpdate(created.id, { body: 'S码胸围90cm', status: 'approved' }), /具体商品/);
  assert.throws(() => charts.validateKnowledgeUpdate(created.id, { productId: '', body: 'S码胸围90cm', status: 'approved' }), /具体商品/);
  assert.throws(() => charts.validateKnowledgeUpdate(created.id, { productId: 'sample-cardigan', kind: '常见问答', body: 'S码胸围90cm' }), /尺码版型/);
  assert.doesNotThrow(() => charts.validateKnowledgeUpdate('sample-sizing', {}));
});

test('asset, knowledge and scope creation roll back together even inside an outer transaction', t => {
  const { db, charts, entry } = fixture(t);
  const knowledgeCount = db.prepare('SELECT COUNT(*) AS n FROM knowledge').get().n;
  db.exec("CREATE TRIGGER fail_size_chart BEFORE INSERT ON size_chart_images BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
  db.exec('BEGIN IMMEDIATE');
  db.prepare("INSERT INTO events(id,kind,detail,created_at) VALUES ('outer','test','preserve enclosing write',?)").run(now());
  assert.throws(() => charts.create(entry({ scopeType: 'account', accountId: 'wx-a' })), /test rollback/);
  assert.equal(db.isTransaction, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge').get().n, knowledgeCount);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_images').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge_accounts').get().n, 0);
  assert.equal(charts.images().length, 0);
  db.exec('COMMIT');
  assert.equal(db.prepare("SELECT detail FROM events WHERE id='outer'").get().detail, 'preserve enclosing write');
});

test('size charts preserve the legacy image schema and cannot attach a new image to approved old knowledge', t => {
  const { db, charts, entry } = fixture(t);
  const columns = db.prepare("SELECT name FROM pragma_table_info('knowledge_images')").all().map(row => row.name);
  assert.deepEqual(columns, ['id', 'knowledge_id', 'caption', 'image', 'created_at']);
  db.prepare('INSERT INTO knowledge_images VALUES (?,?,?,?,?)').run('legacy', 'sample-sizing', '旧PNG', Buffer.from(png, 'base64'), now());
  db.prepare("UPDATE knowledge SET status='approved' WHERE id='sample-sizing'").run();
  saveKnowledgeScope(db, 'sample-sizing', { scopeType: 'account', accountId: 'wx-a' });
  assert.throws(() => charts.create(entry({ knowledgeId: 'sample-sizing' })), /新知识/);
  assert.equal(db.prepare("SELECT status FROM knowledge WHERE id='sample-sizing'").get().status, 'approved');
  assert.equal(db.prepare("SELECT account_id FROM knowledge_accounts WHERE knowledge_id='sample-sizing'").get().account_id, 'wx-a');
  assert.equal(charts.images().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_images').get().n, 0);
});
