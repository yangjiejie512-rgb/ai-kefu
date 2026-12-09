import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { crc32 } from 'node:zlib';
import { createApp } from '../server/app.mjs';
import { retrieve } from '../server/assistant.mjs';
import { MAX_SIZE_CHART_BYTES, EMPTY_SIZE_CHART_TEXT } from '../server/size-charts.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGN89uEXAwMDEwMYQCkANbAC1jAV+VQAAAAASUVORK5CYII=';
const webp = 'UklGRi4AAABXRUJQVlA4ICIAAABwAQCdASoCAAMAAUAmJZQCdAFAAAD++/fNxvNNAjDOsAAA';
const chartText = '[尺码表识别文本]\n尺码 | 胸围(cm) | 建议体重(斤)\nM | 96 | 100–110\nL | 100 | 110–120\n手工测量存在误差。';
const image = (data = png, mimeType = 'image/png') => ({ name: '核对尺码表.' + (mimeType === 'image/webp' ? 'webp' : 'png'), data, mimeType });
const entry = (overrides = {}) => ({ productId: 'sample-cardigan', title: '本款实测尺码表', text: chartText, image: image(), ...overrides });
const update = (overrides = {}) => ({ productId: 'sample-cardigan', title: '已核对的本款尺码表', body: chartText, kind: '尺码版型', status: 'approved', confirmed: true, ...overrides });
const completion = value => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { prompt_tokens: 100, completion_tokens: 25 } });

async function fixture(t, options = {}) {
  const app = createApp({
    dbPath: ':memory:', apiKey: '', providerApiKeys: { kimi: '', doubao: '' },
    fetchImpl: () => assert.fail('Size chart HTTP tests must never call a real model or platform'), ...options,
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const request = async (path, method = 'GET', value, headers = {}) => {
    const response = await fetch(base + '/api' + path, {
      method, headers: { 'X-Local-Token': app.token, 'Content-Type': 'application/json', ...headers },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    const data=await response.json();
    // Deliberate cross-format/cross-store chart reuse is explicitly confirmed.
    if(data.code==='DUPLICATE_CONTENT'&&value&&!value.duplicationConfirmation)return request(path,method,{...value,duplicationConfirmation:data.details.confirmationToken},headers);
    return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const account = async (platform, name) => {
    const created = await request('/accounts', 'POST', { platform, name });
    assert.equal(created.status, 201);
    return created.data.id;
  };
  return { ...app, request, account };
}

test('image extraction uses Qwen vision, returns review-required text, and never publishes knowledge', async t => {
  const calls = [];
  const f = await fixture(t, { apiKey: 'synthetic-size-chart-vision-key', fetchImpl: async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return completion({ text: chartText, warnings: ['请核对L码体重区间。'] });
  } });
  const before = f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n;
  const result = await f.request('/size-charts/extract', 'POST', { image: image() });
  assert.equal(result.status, 200);
  assert.equal(result.data.text, chartText);
  assert.deepEqual(result.data.warnings, ['请核对L码体重区间。']);
  assert.equal(result.data.model, 'qwen3-vl-plus');
  assert.equal(result.data.reviewRequired, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(calls[0].body.model, 'qwen3-vl-plus');
  assert.equal(calls[0].body.messages[1].content[0].image_url.url, 'data:image/png;base64,' + png);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n, before);
  assert.equal((await f.request('/bootstrap')).data.knowledgeImages.length, 0);
  assert.equal(JSON.stringify(result.data).includes('synthetic-size-chart-vision-key'), false);
  const invalid = await f.request('/size-charts/extract', 'POST', { image: image(Buffer.from('not an image').toString('base64')) });
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 1);
});

test('missing Qwen credentials leave manual size-chart entry available', async t => {
  const f = await fixture(t);
  const extraction = await f.request('/size-charts/extract', 'POST', { image: image() });
  assert.equal(extraction.status, 409);
  assert.match(extraction.data.error, /千问|API Key/);
  const manual = await f.request('/size-charts', 'POST', entry());
  assert.equal(manual.status, 201);
  assert.equal(manual.data.status, 'draft');
});

test('only the owner can extract or create size charts after account setup', async t => {
  let calls = 0;
  const f = await fixture(t, { apiKey: 'synthetic-size-chart-owner-key', fetchImpl: async () => { calls++; return completion({ text: chartText, warnings: [] }); } });
  const initial = await f.request('/access/status');
  const owner = await f.request('/access/setup', 'POST', { username: 'chart_owner', password: 'synthetic-chart-owner-password', setupToken: initial.data.setupToken });
  assert.equal(owner.status, 201);
  const staff = await f.request('/access/users', 'POST', { username: 'chart_staff', password: 'synthetic-chart-staff-password' }, { Cookie: owner.cookie });
  assert.equal(staff.status, 201);
  const login = await f.request('/access/login', 'POST', { username: 'chart_staff', password: 'synthetic-chart-staff-password' });
  assert.equal(login.status, 200);
  const before = f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n;
  for (const [path, input] of [['/size-charts/extract', { image: image() }], ['/size-charts', entry()]]) {
    assert.equal((await f.request(path, 'POST', input)).status, 401);
    assert.equal((await f.request(path, 'POST', input, { Cookie: login.cookie })).status, 403);
    assert.equal((await f.request(path, 'POST', input, { Cookie: owner.cookie, 'X-Local-Token': '' })).status, 403);
  }
  assert.equal(calls, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n, before);
  assert.equal((await f.request('/size-charts/extract', 'POST', { image: image() }, { Cookie: owner.cookie })).status, 200);
  assert.equal((await f.request('/size-charts', 'POST', entry(), { Cookie: owner.cookie })).status, 201);
  assert.equal(calls, 1);
});

test('draft images remain available for review, then approved text and original MIME enter preview evidence', async t => {
  const f = await fixture(t);
  const created = await f.request('/size-charts', 'POST', entry({ image: image(webp, 'image/webp') }));
  assert.equal(created.status, 201);
  const { id, imageId } = created.data;
  assert.equal(created.data.status, 'draft');
  assert.equal(retrieve(f.db, '尺码表', 'sample-cardigan').some(row => row.id === id), false);
  const draftPreview = await f.request('/preview', 'POST', { question: '这款尺码表', productId: 'sample-cardigan' });
  assert.equal(draftPreview.status, 200);
  assert.deepEqual(draftPreview.data.attachments, []);
  const read = await f.request('/knowledge-images/' + imageId);
  assert.equal(read.status, 200);
  assert.equal(read.data.mimeType, 'image/webp');
  assert.equal(read.data.data, webp);
  assert.equal(read.data.width, 2);
  assert.equal(read.data.height, 3);
  assert.equal((await f.request('/knowledge-images/' + imageId, 'GET', undefined, { 'X-Local-Token': '' })).status, 403);
  assert.equal((await f.request('/knowledge-images/missing')).status, 404);
  const oldImageAttempt = await f.request('/knowledge/' + id + '/images', 'POST', { caption: '绕过核对的替换图片', data: png });
  assert.equal(oldImageAttempt.status, 409);
  assert.equal((await f.request('/knowledge/' + id, 'PUT', update())).status, 200);
  assert.equal(retrieve(f.db, '尺码表', 'sample-cardigan').find(row => row.id === id).body, chartText);
  const approvedPreview = await f.request('/preview', 'POST', { question: '这款尺码表', productId: 'sample-cardigan' });
  assert.equal(approvedPreview.status, 200);
  assert.equal(approvedPreview.data.sources.some(row => row.id === id), true);
  assert.deepEqual(approvedPreview.data.attachments.map(row => row.id), [imageId]);
  const legacy = await f.request('/knowledge', 'POST', update({ title: '旧版尺码资料' }));
  assert.equal(legacy.status, 201);
  const legacyImage = await f.request('/knowledge/' + legacy.data.id + '/images', 'POST', { caption: '旧版图', data: png });
  assert.equal(legacyImage.status, 201);
  const state = (await f.request('/bootstrap')).data;
  const metadata = state.knowledgeImages.find(row => row.id === imageId);
  assert.equal(metadata.knowledge_id, id);
  assert.equal(metadata.mimeType, 'image/webp');
  assert.equal('data' in metadata, false);
  assert.equal('image' in metadata, false);
  assert.ok(state.knowledgeImages.some(row => row.id === legacyImage.data.id));
  assert.equal((await f.request('/knowledge/' + id, 'DELETE')).status, 200);
  assert.equal(retrieve(f.db, '尺码表', 'sample-cardigan').some(row => row.id === id), false);
  const archivedPreview = await f.request('/preview', 'POST', { question: '这款尺码表', productId: 'sample-cardigan' });
  assert.equal(archivedPreview.data.attachments.some(row => row.id === imageId), false);
});

test('approval and PUT reject empty charts and a general product without changing saved evidence', async t => {
  const f = await fixture(t);
  const before = f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n;
  for (const invalid of [
    { status: 'approved' }, { status: 'approved', confirmed: 'true' },
    { status: 'approved', confirmed: true, text: '' }, { status: 'approved', confirmed: true, text: EMPTY_SIZE_CHART_TEXT },
    { productId: '' }, { productId: null }, { productId: 'missing' },
  ]) assert.equal((await f.request('/size-charts', 'POST', entry(invalid))).status, 400);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n, before);
  const created = await f.request('/size-charts', 'POST', entry({ status: 'approved', confirmed: true }));
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'approved');
  const id = created.data.id;
  const original = f.db.prepare('SELECT product_id,body,status FROM knowledge WHERE id=?').get(id);
  for (const invalid of [{ body: '' }, { body: EMPTY_SIZE_CHART_TEXT }, { productId: '' }, { productId: null }, { productId: 'missing' }, { kind: '常见问答' }]) {
    assert.equal((await f.request('/knowledge/' + id, 'PUT', update(invalid))).status, 400);
    assert.deepEqual(f.db.prepare('SELECT product_id,body,status FROM knowledge WHERE id=?').get(id), original);
  }
  const preview = await f.request('/preview', 'POST', { question: '尺码表', productId: 'sample-cardigan' });
  assert.deepEqual(preview.data.attachments.map(row => row.id), [created.data.imageId]);
});

test('approved company, channel and account charts retain exact product and shop scope in HTTP previews', async t => {
  const f = await fixture(t);
  const wxA = await f.account('wechat', '尺码图账号A'), wxB = await f.account('wechat', '尺码图账号B'), dyA = await f.account('douyin', '抖音尺码图账号');
  const create = async scope => {
    const result = await f.request('/size-charts', 'POST', entry({ status: 'approved', confirmed: true, ...scope }));
    assert.equal(result.status, 201);
    return result.data;
  };
  const company = await create({ scopeType: 'global' });
  const channel = await create({ scopeType: 'platform', platformId: 'wechat' });
  const shop = await create({ scopeType: 'account', accountId: wxA });
  const all = [company, channel, shop];
  for (const [accountId, expected] of [[wxA, all], [wxB, [company, channel]], [dyA, [company]], [undefined, [company]]]) {
    const preview = await f.request('/preview', 'POST', { question: '这款尺码表', productId: 'sample-cardigan', accountId });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.data.sources.map(row => row.id).sort(), expected.map(row => row.id).sort());
    assert.deepEqual(preview.data.attachments.map(row => row.id).sort(), expected.map(row => row.imageId).sort());
  }
  const unselected = await f.request('/preview', 'POST', { question: '尺码表', accountId: wxA });
  assert.equal(unselected.data.sources.some(row => all.some(chart => chart.id === row.id)), false);
  assert.deepEqual(unselected.data.attachments, []);
  const state = (await f.request('/bootstrap')).data;
  assert.equal(state.knowledge.find(row => row.id === channel.id).platform_id, 'wechat');
  assert.equal(state.knowledge.find(row => row.id === shop.id).account_id, wxA);
  const before = f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n;
  const invalidScope = await f.request('/size-charts', 'POST', entry({ scopeType: 'account', platformId: 'douyin', accountId: wxA }));
  assert.equal(invalidScope.status, 400);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n, before);
});

function fullSizePng() {
  const bytes = Buffer.from(png, 'base64'), paddingLength = MAX_SIZE_CHART_BYTES - bytes.length - 12;
  const chunk = Buffer.alloc(paddingLength + 12, 65);
  chunk.writeUInt32BE(paddingLength, 0);
  chunk.write('tEXt', 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([bytes.subarray(0, -12), chunk, bytes.subarray(-12)]).toString('base64');
}

test('both HTTP routes accept an entire 5MB image and reject uploads above the image budget', async t => {
  let extractedData;
  const f = await fixture(t, { apiKey: 'synthetic-size-chart-large-body-key', fetchImpl: async (_url, init) => {
    extractedData = JSON.parse(init.body).messages[1].content[0].image_url.url;
    return completion({ text: chartText, warnings: [] });
  } });
  const data = fullSizePng();
  assert.equal(Buffer.from(data, 'base64').length, MAX_SIZE_CHART_BYTES);
  const extraction = await f.request('/size-charts/extract', 'POST', { image: image(data) });
  assert.equal(extraction.status, 200);
  assert.equal(extractedData, 'data:image/png;base64,' + data);
  const created = await f.request('/size-charts', 'POST', entry({ image: image(data) }));
  assert.equal(created.status, 201);
  assert.equal(created.data.image.bytes, MAX_SIZE_CHART_BYTES);
  assert.equal((await f.request('/knowledge-images/' + created.data.imageId)).data.data, data);
  const tooLarge = image(Buffer.alloc(MAX_SIZE_CHART_BYTES + 1).toString('base64'));
  for (const [path, body] of [['/size-charts/extract', { image: tooLarge }], ['/size-charts', entry({ image: tooLarge })]]) {
    assert.equal((await f.request(path, 'POST', body)).status, 413);
  }
});

test('archiving a chart while model preview is running discards all stale text and image evidence', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let sourceId;
  const f = await fixture(t, { apiKey: 'synthetic-size-chart-inflight-key', fetchImpl: async () => {
    entered.resolve();
    await release.promise;
    return completion({ action: 'answer', answerScope: 'knowledge', knowledgeCoverage: 'complete', reply: '本款M码胸围96厘米，手工测量存在误差。', sourceIds: [sourceId] });
  } });
  const created = await f.request('/size-charts', 'POST', entry({ status: 'approved', confirmed: true }));
  assert.equal(created.status, 201);
  sourceId = created.data.id;
  const pending = f.request('/conversations/demo-conversation/preview', 'POST', {});
  try {
    await entered.promise;
    assert.equal((await f.request('/knowledge/' + sourceId, 'DELETE')).status, 200);
  } finally { release.resolve(); }
  const stale = await pending;
  assert.equal(stale.status, 409);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM messages WHERE role='assistant'").get().n, 0);
  assert.equal(retrieve(f.db, '尺码表', 'sample-cardigan').some(row => row.id === sourceId), false);
});
