import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGN89uEXAwMDEwMYQCkANbAC1jAV+VQAAAAASUVORK5CYII=';
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD26iiitjI//9k=';
const webp = 'UklGRi4AAABXRUJQVlA4ICIAAABwAQCdASoCAAMAAUAmJZQCdAFAAAD++/fNxvNNAjDOsAAA';
const incoming = (body, id = 'size-chart-question') => ({
  ToUserName: 'gh_shop', FromUserName: 'size_chart_buyer', CreateTime: Math.floor(Date.now() / 1000),
  MsgType: 'event', Event: 'commkf_send_msg_to_kf', msg_event: 'EVENT_TYPE_SEND_MSG', msg_type: 'text', msg_id: id, text: { content: body },
});

async function fixture(t, options = {}) {
  const sent = [], uploaded = [], contexts = [];
  let secrets = {};
  const app = createApp({ dbPath: ':memory:', apiKey: 'synthetic-model-key', wechatDebounceMs: 1_000_000,
    channelSecretStore: { available: true, load: () => secrets, save: value => { secrets = structuredClone(value); } },
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/cgi-bin/stable_token') return Response.json({ access_token: 'synthetic-token', expires_in: 7200 });
      if (parsed.pathname === '/relay/pull') return Response.json({ items: [], verifiedAt: new Date().toISOString() });
      if (parsed.pathname === '/channels/ec/commkf/cosupload') {
        uploaded.push(init.body);
        if (options.onUpload) await options.onUpload(init.body);
        return Response.json({ errcode: 0, cos_url: 'https://channels.weixin.qq.com/shop/commkf/downloadmedia?fixture=chart' });
      }
      if (parsed.pathname === '/channels/ec/commkf/sendmsg') {
        const body = JSON.parse(init.body);
        sent.push(body);
        return Response.json({ errcode: 0, msg_id: String(sent.length) });
      }
      if (parsed.hostname === 'dashscope.aliyuncs.com') {
        const context = JSON.parse(JSON.parse(init.body).messages[1].content);
        contexts.push(context);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'answer', answerScope: 'knowledge', knowledgeCoverage: 'complete', reply: 'M码胸围为94厘米。', sourceIds: context.knowledge.filter(row => row.title === '已核实尺码表').map(row => row.id) }) } }] });
      }
      assert.fail('Unexpected external request: ' + parsed.hostname + parsed.pathname);
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const request = async (path, method = 'GET', value) => {
    const response = await fetch(base + '/api' + path, { method, headers: { 'X-Local-Token': app.token, 'Content-Type': 'application/json' }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
    return { status: response.status, data: await response.json() };
  };
  const account = async (platform = 'wechat') => {
    const response = await request('/accounts', 'POST', { name: '尺码表测试店', platform });
    assert.equal(response.status, 201);
    return response.data.id;
  };
  const aid = await account();
  await request('/wechat/' + aid + '/setup', 'POST');
  assert.equal((await request('/wechat/' + aid + '/config', 'PUT', { appId: 'wx0123456789abcdef', appSecret: 'syntheticSecret0123456789012345', relayUrl: 'https://relay.example.com' })).status, 200);
  assert.equal((await request('/wechat/' + aid + '/check', 'POST')).status, 200);
  assert.equal((await request('/wechat/' + aid + '/enabled', 'POST', { enabled: true })).status, 200);
  const entry = (overrides = {}) => ({ productId: 'sample-cardigan', title: '已核实尺码表', text: 'M码胸围94厘米，衣长57厘米；平铺测量。', scopeType: 'account', accountId: aid, status: 'approved', confirmed: true, image: { data: png, mimeType: 'image/png', name: '尺码表.png' }, ...overrides });
  const chart = async (overrides = {}) => {
    const input=entry(overrides);
    let result = await request('/size-charts', 'POST', input);
    // Scope exclusion deliberately reuses the same chart in several stores.
    if(result.data.code==='DUPLICATE_CONTENT')result=await request('/size-charts','POST',{...input,duplicationConfirmation:result.data.details.confirmationToken});
    assert.equal(result.status, 201, result.data.error);
    return result.data;
  };
  const ask = async () => {
    app.wechat.ingest(aid, incoming('款号DEMO-001的M码胸围多少？'));
    const cid = app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
    await app.wechat.generate(cid);
    return cid;
  };
  const revise = (created, overrides = {}) => request('/knowledge/' + created.id, 'PUT', { productId: 'sample-cardigan', title: '已核实尺码表', body: entry().text, kind: '尺码版型', status: 'draft', scopeType: 'account', accountId: aid, ...overrides });
  return { ...app, request, account, aid, chart, ask, revise, uploaded, sent, contexts };
}

test('approved PNG, JPEG and WebP charts reach the WeChat multipart upload with their actual bytes and MIME', async t => {
  for (const [data, mimeType, extension] of [[png, 'image/png', 'png'], [jpeg, 'image/jpeg', 'jpg'], [webp, 'image/webp', 'webp']]) await t.test(mimeType, async t => {
    const f = await fixture(t);
    const created = await f.chart({ image: { data, mimeType, name: 'xfile107尺码表.' + extension } });
    const cid = await f.ask();
    await f.wechat.sync();
    assert.equal(f.contexts[0].knowledge[0].id, created.id);
    assert.equal(f.uploaded.length, 1);
    assert.equal(f.uploaded[0].get('msg_type'), 'image');
    const file = f.uploaded[0].get('file');
    assert.equal(file.type, mimeType);
    assert.equal(file.name, 'xfile107尺码表.' + extension);
    assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), data);
    assert.deepEqual(f.sent.map(row => row.msg_type), ['text', 'image']);
    assert.notEqual(f.sent[0].request_id, f.sent[1].request_id);
    assert.equal(f.db.prepare("SELECT status FROM wechat_outbox WHERE conversation_id=? AND kind='ai'").get(cid).status, 'sent');
  });
});

test('chart source selection excludes another product, channel, shop and unreviewed chart before uploading', async t => {
  const f = await fixture(t), otherShop = await f.account(), otherChannel = await f.account('douyin');
  const created = await f.chart();
  const other = (await f.request('/products', 'POST', { title: '另一款商品', sku: 'OTHER-002' })).data.id;
  await f.chart({ productId: other, title: '另一款尺码表' });
  await f.chart({ accountId: otherShop, title: '另一店铺尺码表' });
  await f.chart({ scopeType: 'platform', accountId: '', platformId: 'douyin', title: '另一渠道尺码表' });
  await f.chart({ accountId: otherChannel, title: '另一渠道账号尺码表' });
  await f.chart({ status: 'draft', confirmed: false, title: '未审核尺码表' });
  await f.ask();
  assert.deepEqual(f.contexts[0].knowledge.map(row => row.id), [created.id]);
  await f.wechat.sync();
  assert.equal(f.uploaded.length, 1);
  assert.equal(f.sent.filter(row => row.msg_type === 'image').length, 1);
});

test('removing chart approval during an in-flight upload cancels the pending AI reply before send', async t => {
  let beginUpload, finishUpload;
  const uploading = new Promise(resolve => { beginUpload = resolve; });
  const release = new Promise(resolve => { finishUpload = resolve; });
  const f = await fixture(t, { onUpload: async () => { beginUpload(); await release; } });
  const created = await f.chart(), cid = await f.ask();
  const work = f.wechat.sync();
  await uploading;
  try {
    assert.equal((await f.revise(created)).status, 200);
  } finally { finishUpload(); }
  await work;
  assert.equal(f.sent.length, 0);
  assert.equal(f.db.prepare("SELECT status FROM wechat_outbox WHERE conversation_id=? AND kind='ai'").get(cid).status, 'cancelled');
});

test('a cached upload URL must still recheck the current chart review state before sending', async t => {
  const f = await fixture(t), created = await f.chart(), cid = await f.ask();
  const outbox = f.db.prepare("SELECT id,payload FROM wechat_outbox WHERE conversation_id=? AND kind='ai'").get(cid);
  const payload = JSON.parse(outbox.payload);
  payload.mediaUrls = { ['knowledge:' + created.imageId + ':image']: 'https://channels.weixin.qq.com/shop/commkf/downloadmedia?fixture=cached' };
  f.db.prepare('UPDATE wechat_outbox SET payload=? WHERE id=?').run(JSON.stringify(payload), outbox.id);
  // Internal imports and store helpers can change review state without the
  // HTTP app's epoch. The delivery boundary must still reject unreviewed media.
  f.db.prepare("UPDATE knowledge SET status='draft' WHERE id=?").run(created.id);
  await f.wechat.sync();
  assert.equal(f.uploaded.length, 0);
  assert.equal(f.sent.some(row => row.msg_type === 'image'), false, 'cached COS URLs cannot make a draft chart sendable');
});
