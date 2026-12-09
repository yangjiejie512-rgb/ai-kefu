import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';
import { now } from '../server/store.mjs';
import { pendingHandoffs } from '../src/handoff-state.mjs';
import { signature } from '../server/wechat/protocol.mjs';
import { encrypt } from './helpers/wechat-fixture.mjs';
import { localizedWait } from '../shared/reply-language.mjs';

const appId = 'wx0123456789abcdef', appSecret = 'testShopSecret'.repeat(3);
const json = value => new Response(JSON.stringify(value));
function incoming(body, msgId = '9223372036854775807', overrides = {}) {
  return { ToUserName: 'gh_shop', FromUserName: 'buyer_openid_A', CreateTime: Math.floor(Date.now() / 1000), MsgType: 'event', Event: 'commkf_send_msg_to_kf', msg_event: 'EVENT_TYPE_SEND_MSG', msg_type: 'text', msg_id: msgId, text: { content: body }, ...overrides };
}
async function fixture(t, options = {}) {
  let secrets = {}, items = [], modelContext;
  const sent = [], uploaded = [], saved = [];
  const secretStore = { available: true, load: () => secrets, save: value => { secrets = structuredClone(value); saved.push(value); } };
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/cgi-bin/stable_token') {
      const body = JSON.parse(init.body); assert.equal(body.secret, appSecret); assert.equal(body.force_refresh, false);
      return json({ access_token: 'test-access-never-to-browser', expires_in: 7200 });
    }
    if (parsed.pathname === '/relay/pull') return json({ items, capacity:options.capacity, verifiedAt: options.verifiedAt || now() });
    if (parsed.pathname === '/relay/ack') { const ids = JSON.parse(init.body).ids; items = items.filter(item => !ids.includes(item.id)); return json({ ok: true }); }
    if(parsed.pathname==='/channels/ec/product/get'){
      const body=JSON.parse(init.body);if(options.onProduct)return options.onProduct(body);
      return body.product_id==='10001827983826'?json({errcode:0,product:{product_id:'10001827983826',title:'本店测试商品',status:5,spu_code:'49763'}}):json({errcode:10020052});
    }
    if(parsed.pathname==='/channels/ec/product/list/get')return json({errcode:0,product_ids:['10001827983826'],next_key:'',total_num:1});
    if (parsed.pathname === '/channels/ec/commkf/sendmsg') {
      const body = JSON.parse(init.body); sent.push(body);
      return options.onSend ? options.onSend(body) : json({ errcode: 0, msg_id: String(sent.length) });
    }
    if (parsed.pathname === '/channels/ec/commkf/cosupload') {
      uploaded.push(init.body); return options.onUpload ? options.onUpload(init.body) : json({ errcode: 0, cos_url: 'https://channels.weixin.qq.com/shop/commkf/downloadmedia?test=image' });
    }
    if(parsed.pathname==='/api/v1/services/aigc/multimodal-generation/generation'&&options.onSpeech)return options.onSpeech(JSON.parse(init.body));
    if (parsed.hostname === 'dashscope.aliyuncs.com') {
      modelContext = JSON.parse(JSON.parse(init.body).messages[1].content);
      if (options.onModel) return options.onModel(modelContext);
      return json({ choices: [{ message: { content: JSON.stringify({ action: 'answer', reply: '测试款衣长为60厘米。', sourceIds: ['sizing'] }) } }] });
    }
    assert.fail('Unexpected external request ' + parsed.hostname + parsed.pathname);
  };
  const app = createApp({ dbPath: ':memory:', channelSecretStore: secretStore, fetchImpl, apiKey: 'test-model', wechatDebounceMs: 100000 });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function request(path, method = 'GET', body) {
    const res = await fetch(base + '/api' + path, { method, headers: { 'X-Local-Token': app.token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() };
  }
  async function configure(name = '测试微信小店') {
    const aid = (await request('/accounts', 'POST', { name, platform: 'wechat' })).data.id;
    const setup = (await request('/wechat/' + aid + '/setup', 'POST')).data;
    assert.equal((await request('/wechat/' + aid + '/config', 'PUT', { appId, relayUrl: 'https://kf.example.com', appSecret })).status, 200);
    return { aid, setup };
  }
  const configured = await configure();
  async function activate(aid = configured.aid) { assert.equal((await request('/wechat/' + aid + '/check', 'POST')).status, 200); assert.equal((await request('/wechat/' + aid + '/enabled', 'POST', { enabled: true })).status, 200); }
  const state = async () => (await request('/bootstrap')).data;
  const currentCid = () => app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(configured.aid)?.conversation_id;
  function sizing(image = false) {
    app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('sizing', null, '测试尺码衣长', '测试款衣长60厘米。', '尺码版型', 'approved', now(), now());
    if (image) app.db.prepare('INSERT INTO knowledge_images VALUES (?,?,?,?,?)').run('chart', 'sizing', '测试尺码表', Buffer.from('89504e470d0a1a0a', 'hex'), now());
  }
  function push(value) {
    const encrypted = encrypt(value, appId, configured.setup.aesKey), timestamp = String(Math.floor(Date.now() / 1000)), nonce = 'fixture';
    items.push({ id: String(items.length) + '-' + value.msg_id, envelope: { Encrypt: encrypted }, query: { timestamp, nonce, msg_signature: signature(configured.setup.callbackToken, timestamp, nonce, encrypted) } });
  }
  return { ...app, ...configured, request, state, activate, currentCid, sizing, push, sent, uploaded, saved, configure, context: () => modelContext, queue: () => items };
}

test('configuration gates activation and never returns AppSecret or access tokens in bootstrap', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/wechat/' + f.aid + '/enabled', 'POST', { enabled: true })).status, 400);
  await f.activate();
  const state = JSON.stringify(await f.state());
  for (const secret of [appSecret, 'test-access-never-to-browser', f.setup.callbackToken, f.setup.aesKey, f.setup.relayToken]) assert.equal(state.includes(secret), false);
  assert.equal((await f.request('/wechat/' + f.aid + '/config', 'PUT', { appId, relayUrl: 'https://other.example.com' })).status, 400);
  assert.equal(f.saved.length >= 2, true);
});

test('encrypted callback is acknowledged after durable save, retries do not duplicate buyer messages', async t => {
  const f = await fixture(t); await f.activate();
  f.push(incoming('你好')); await f.wechat.sync();
  f.push(incoming('你好')); await f.wechat.sync();
  const state = await f.state(), buyers = state.messages.filter(m => m.meta?.remote && m.role === 'buyer');
  assert.equal(buyers.length, 1); assert.equal(buyers[0].meta.wechatMsgId, '9223372036854775807'); assert.equal(f.queue().length, 0);
  assert.equal(state.conversations.find(c => c.id === f.currentCid()).remotePlatform, 'wechat');
});

test('after-sales wait is sent before the handoff alert and subsequent buyer fragments keep the handoff locked', async t => {
  const f = await fixture(t); await f.activate();
  f.wechat.ingest(f.aid, incoming('我刚下单', '1'));
  f.wechat.ingest(f.aid, incoming('我要改地址', '2'));
  assert.equal(pendingHandoffs(await f.state()).some(c => c.id === f.currentCid()), false);
  await f.wechat.sync();
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].text.content, localizedWait('after-sales','zh'));
  assert.equal(pendingHandoffs(await f.state()).find(c => c.id === f.currentCid()).handoffCategory, 'after-sales');
  f.wechat.ingest(f.aid, incoming('在吗', '3')); await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.equal(f.sent.length, 1);
  assert.equal(pendingHandoffs(await f.state()).some(c => c.id === f.currentCid()), true);
});

for (const [question, category] of [['我要退货', 'after-sales'], ['我要开发票', 'invoice']]) {
  test(`a prior general handoff does not suppress a new ${category} waiting message`, async t => {
    const f = await fixture(t); await f.activate();
    f.wechat.ingest(f.aid, incoming('', 'general', { msg_type: 'product_share', product_share: { product_id: 'unmapped-product' } }));
    await f.wechat.sync();
    assert.equal(f.sent.length, 1);
    assert.equal(pendingHandoffs(await f.state()).find(c => c.id === f.currentCid()).handoffCategory, 'manual');
    f.wechat.ingest(f.aid, incoming(question, 'required'));
    await f.wechat.generate(f.currentCid());
    await f.wechat.sync();
    assert.equal(f.sent.length, 2);
    assert.equal(f.sent[1].text.content, localizedWait(category,'zh'));
    assert.equal(pendingHandoffs(await f.state()).find(c => c.id === f.currentCid()).handoffCategory, category);
    f.wechat.ingest(f.aid, incoming('有人吗', 'followup'));
    await f.wechat.generate(f.currentCid()); await f.wechat.sync();
    assert.equal(f.sent.length, 2);
    assert.equal(pendingHandoffs(await f.state()).find(c => c.id === f.currentCid()).handoffCategory, category);
  });
}

test('waiting reminders are paced and an unanswered followup can recover after restart without answering the business question', async t => {
  let modelCalls = 0;
  const f = await fixture(t, { onModel: () => { modelCalls++; return json({}); } }); await f.activate();
  f.wechat.ingest(f.aid, incoming('我要退货', 'wait-1')); await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  f.wechat.ingest(f.aid, incoming('有人吗', 'wait-2')); await f.wechat.sync();
  assert.equal(f.sent.length, 1);
  const ageLastWait = () => f.db.prepare("UPDATE messages SET meta=json_set(meta,'$.sentAt',?) WHERE id=(SELECT id FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1)").run(new Date(Date.now() - 61_000).toISOString(), f.currentCid());
  ageLastWait();
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].text.content, localizedWait('after-sales','zh'));
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  f.wechat.ingest(f.aid, incoming('还在吗', 'wait-3')); await f.wechat.sync();
  assert.equal(f.sent.length, 2);
  ageLastWait();
  f.wechat.ingest(f.aid, incoming('我要退货', 'wait-4')); await f.wechat.sync();
  assert.equal(f.sent.length, 3);
  assert.equal(modelCalls, 0);
  assert.equal(pendingHandoffs(await f.state()).find(c => c.id === f.currentCid()).handoffCategory, 'after-sales');
});

test('consecutive buyer messages are combined in the model context', async t => {
  const f = await fixture(t); await f.activate(); f.sizing();
  f.wechat.ingest(f.aid, incoming('想问衣长', '1')); f.wechat.ingest(f.aid, incoming('具体多少厘米', '2'));
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.match(f.context().question, /想问衣长\n具体多少厘米/);
  assert.equal(f.context().history.some(m=>/想问衣长|具体多少厘米/.test(m.content)),false);
  assert.equal(f.sent.length, 1); assert.match(f.sent[0].text.content, /60/);
});

test('a soft handoff permits a later fixed policy answer and cancels an unsent old wait',async t=>{
  for(const deliverFirst of [false,true]){
    const f=await fixture(t,{onModel:context=>json({choices:[{message:{content:JSON.stringify({action:'answer',fixedReplyId:context.fixedReplies[0].id,reply:'',sourceIds:[]})}}]})});await f.activate();
    f.wechat.ingest(f.aid,incoming('这款有没有紫色','soft'));
    await f.wechat.generate(f.currentCid());
    const wait=f.db.prepare("SELECT id,meta FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(f.currentCid());
    assert.equal(JSON.parse(wait.meta).handoffCategory,'manual');
    if(deliverFirst)await f.wechat.sync();
    const reply='支持七天无理由退货，具体以商品页面及平台规则为准。';
    await f.request('/fixed-replies','POST',{keywords:['有七天无理由退货吗'],reply,matchMode:'exact',enabled:true});
    f.wechat.ingest(f.aid,incoming('有七天无理由退货吗','known'));
    if(!deliverFirst){
      assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(wait.id).status,'cancelled');
    }
    await f.wechat.generate(f.currentCid());await f.wechat.sync();
    assert.equal(f.sent.length,deliverFirst?2:1);assert.equal(f.sent.at(-1).text.content,reply);
    assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),false);
    f.wechat.ingest(f.aid,incoming('你好','greeting'));await f.wechat.generate(f.currentCid());await f.wechat.sync();
    assert.doesNotMatch(f.sent.at(-1).text.content,/人工|稍等/);
  }
});

test('a superseded soft wait cannot raise a new handoff when its in-flight send succeeds or fails',async t=>{
  for(const outcome of ['sent','rejected','timeout']){
    const entered=Promise.withResolvers(),release=Promise.withResolvers();let sends=0;
    const f=await fixture(t,{onSend:()=>{
      if(sends++===0){entered.resolve();return release.promise;}
      return json({errcode:0,msg_id:'fixed-sent'});
    }});await f.activate();
    f.wechat.ingest(f.aid,incoming('这款有没有紫色','soft-race'));await f.wechat.generate(f.currentCid());
    const wait=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(f.currentCid());
    const sending=f.wechat.sync();await entered.promise;
    try{
      await f.request('/fixed-replies','POST',{keywords:['运费险'],reply:'有运费险。',matchMode:'exact',enabled:true});
      f.wechat.ingest(f.aid,incoming('运费险','known-race'));await f.wechat.generate(f.currentCid());
      assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(wait.id).status,'cancelled');
    }finally{
      if(outcome==='timeout')release.reject(new Error('request timed out'));
      else release.resolve(json(outcome==='sent'?{errcode:0,msg_id:'old-wait-sent'}:{errcode:45015}));
    }
    await sending;
    const row=f.db.prepare('SELECT meta FROM messages WHERE id=?').get(wait.id),meta=JSON.parse(row.meta);
    assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(wait.id).status,outcome==='sent'?'sent':'cancelled');
    assert.equal(meta.delivery,outcome==='sent'?'sent':'cancelled');
    if(outcome==='sent'){
      assert.equal(meta.action,'superseded');assert.equal(meta.originalAction,'handoff');assert.ok(meta.sentAt);
      assert.ok(f.db.prepare('SELECT 1 FROM wechat_sent WHERE account_id=? AND msg_id=?').get(f.aid,'old-wait-sent'));
    }
    assert.equal(f.db.prepare("SELECT count(*) AS count FROM events WHERE kind='handoff'").get().count,0,outcome);
    assert.equal(f.db.prepare('SELECT count(*) AS count FROM conversation_assignments WHERE conversation_id=?').get(f.currentCid()).count,0,outcome);
    assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),false,outcome);
    assert.equal(f.sent.at(-1).text.content,'有运费险。');assert.equal(sends,2,outcome);
  }
});

test('invoice, explicit human and unmatched actual after-sales keep waiting despite a later fixed match',async t=>{
  for(const [question,category] of [['我要开发票','invoice'],['找人工','manual'],['我要退货','after-sales']]){
    const f=await fixture(t);await f.activate();
    await f.request('/fixed-replies','POST',{keywords:['运费险'],reply:'有运费险。',matchMode:'exact',enabled:true});
    f.wechat.ingest(f.aid,incoming(question,'blocking'));
    await f.wechat.generate(f.currentCid());await f.wechat.sync();
    assert.equal(f.sent.length,1,question);
    assert.equal(pendingHandoffs(await f.state()).find(c=>c.id===f.currentCid())?.handoffCategory,category,question);
    f.wechat.ingest(f.aid,incoming('运费险','followup'));
    await f.wechat.generate(f.currentCid());await f.wechat.sync();
    assert.equal(f.sent.length,1,question);assert.doesNotMatch(f.sent[0].text.content,/有运费险/);
    assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),true,question);
  }
});

test('an explicit human request upgrades a recent soft manual wait to a persistent handoff',async t=>{
  const f=await fixture(t);await f.activate();
  f.wechat.ingest(f.aid,incoming('这款有没有紫色','soft'));await f.wechat.generate(f.currentCid());await f.wechat.sync();
  assert.equal(f.sent.length,1);
  f.wechat.ingest(f.aid,incoming('找人工','explicit'));await f.wechat.sync();
  assert.equal(f.sent.length,2);
  const wait=f.db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(f.currentCid());
  assert.equal(JSON.parse(wait.meta).handoffBlocking,true);
  await f.request('/fixed-replies','POST',{keywords:['运费险'],reply:'有运费险。',matchMode:'exact',enabled:true});
  f.wechat.ingest(f.aid,incoming('运费险','known'));await f.wechat.generate(f.currentCid());await f.wechat.sync();
  assert.equal(f.sent.length,2);assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),true);
});

test('WeChat product questions use approved facts and follow-ups retain the selected product', async t => {
  let modelCalls = 0;
  const f = await fixture(t, { onModel: context => {
    modelCalls++;
    return json({ choices: [{ message: { content: JSON.stringify({ action: 'answer', answerScope: 'knowledge', knowledgeCoverage: 'complete', reply: context.knowledge[0].body, sourceIds: context.knowledge.map(k => k.id) }) } }] });
  } });
  await f.activate();
  const product = (await f.request('/products', 'POST', { title: '49763 测试棉服', sku: '49763' })).data;
  f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('coat-facts', product.id, '版型和面料', '这款是宽松版型，面料为锦纶。', '商品属性', 'approved', now(), now());
  f.wechat.ingest(f.aid, incoming('49763这款是什么版型？', 'sku-1'));
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.equal(f.context().product, '49763 测试棉服');
  assert.deepEqual(f.context().knowledge.map(k => k.id), ['coat-facts']);
  assert.match(f.sent[0].text.content, /宽松/);
  f.wechat.ingest(f.aid, incoming('那面料呢？', 'sku-2'));
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.equal(f.context().product, '49763 测试棉服');
  assert.match(f.sent[1].text.content, /锦纶/);
  f.wechat.ingest(f.aid, incoming('款号99999这款呢？', 'sku-3'));
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.equal(modelCalls, 2);
  assert.match(f.sent[2].text.content, /哪一款|卡片|款号/);
  assert.doesNotMatch(f.sent[2].text.content, /宽松|锦纶/);
});

test('an invoice request arriving during generation discards the old answer', async t => {
  let release, entered; const started = new Promise(resolve => { entered = resolve; });
  const f = await fixture(t, { onModel: async () => { entered(); return new Promise(resolve => { release = resolve; }); } });
  await f.activate(); f.sizing(); f.wechat.ingest(f.aid, incoming('衣长多少', '1'));
  const work = f.wechat.generate(f.currentCid()); await started;
  f.wechat.ingest(f.aid, incoming('还需要开发票', '2'));
  release(json({ choices: [{ message: { content: JSON.stringify({ action: 'answer', reply: '衣长60厘米。', sourceIds: ['sizing'] }) } }] }));
  await work; await f.wechat.sync();
  assert.equal(f.sent.length, 1); assert.match(f.sent[0].text.content, /发票/);
  assert.equal(pendingHandoffs(await f.state()).find(c => c.id === f.currentCid()).handoffCategory, 'invoice');
});

test('human takeover cancels queued AI replies and real human replies use the WeChat send API', async t => {
  const f = await fixture(t); await f.activate(); f.sizing(); f.wechat.ingest(f.aid, incoming('衣长多少', '1'));
  const cid = f.currentCid(); await f.wechat.generate(cid);
  assert.equal((await f.request('/conversations/' + cid + '/takeover', 'POST', { mode: 'human' })).status, 200);
  assert.equal((await f.request('/conversations/' + cid + '/messages', 'POST', { role: 'buyer', body: '伪造买家' })).status, 409);
  assert.equal((await f.request('/conversations/' + cid + '/messages', 'POST', { role: 'human', body: '已经为您核实，请稍等。' })).data.queued, true);
  await f.wechat.sync(); assert.equal(f.sent.length, 1); assert.match(f.sent[0].text.content, /已经为您核实/);
  assert.equal((await f.state()).messages.find(m => m.role === 'human' && m.conversation_id === cid).meta.delivery, 'sent');
  assert.equal((await f.request('/conversations/' + cid + '/takeover', 'POST', { mode: 'ai' })).status, 200);
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.sent.length, 1, 'returning to AI must not answer a buyer message already handled by a person');
  f.wechat.ingest(f.aid, incoming('再问一下衣长多少', '2'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].text.content, /60/);
});

test('approved cited chart is uploaded as multipart media and sent with a distinct idempotency ID', async t => {
  const f = await fixture(t); await f.activate(); f.sizing(true); f.wechat.ingest(f.aid, incoming('衣长多少', '1'));
  await f.wechat.generate(f.currentCid()); await f.wechat.sync();
  assert.equal(f.uploaded.length, 1); assert.equal(f.uploaded[0].get('msg_type'), 'image'); assert.ok(f.uploaded[0].get('file') instanceof Blob);
  assert.deepEqual(f.sent.map(item => item.msg_type), ['text', 'image']); assert.notEqual(f.sent[0].request_id, f.sent[1].request_id);
});

const manualPng='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=';
const manualGif='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
async function uploadManual(f,data=manualPng,mimeType='image/png'){
  const result=await f.request('/chat-images','POST',{name:'测试图片',mimeType,data,isSticker:mimeType==='image/gif'});
  assert.equal(result.status,201);return result.data;
}
test('manual image-only replies require takeover, preserve GIF bytes and never send empty text',async t=>{
  const f=await fixture(t);await f.activate();f.wechat.ingest(f.aid,incoming('你好','1'));
  const image=await uploadManual(f,manualGif,'image/gif'),cid=f.currentCid();
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'',imageIds:[image.id]})).status,409);
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'',imageIds:[image.id]})).status,200);
  await f.wechat.sync();
  assert.deepEqual(f.sent.map(m=>m.msg_type),['image']);
  const file=f.uploaded[0].get('file');assert.equal(file.type,'image/gif');assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'),manualGif);
  const state=await f.state();assert.equal(state.messages.find(m=>m.role==='human').meta.delivery,'sent');
  assert.equal(JSON.stringify(state).includes(manualGif),false);
  assert.equal((await f.request('/chat-images/'+image.id)).data.data,manualGif);
});

test('mixed text and images retry only unconfirmed parts using stable IDs and existing uploads',async t=>{
  let imageAttempts=0;
  const f=await fixture(t,{onSend:body=>{if(body.msg_type==='image'&&!imageAttempts++)throw new Error('lost image acknowledgement');return json({errcode:0,msg_id:'ack-'+body.request_id});}});
  await f.activate();f.wechat.ingest(f.aid,incoming('你好','1'));const cid=f.currentCid();
  const first=await uploadManual(f),second=await uploadManual(f,manualGif,'image/gif');
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'参考这两张图😊 https://example.com',imageIds:[first.id,second.id]})).status,200);
  await f.wechat.sync();f.db.prepare('UPDATE wechat_outbox SET retry_at=0').run();await f.wechat.sync();
  assert.deepEqual(f.sent.map(m=>m.msg_type),['text','image','image','image']);
  assert.equal(f.sent[1].request_id,f.sent[2].request_id);assert.notEqual(f.sent[2].request_id,f.sent[3].request_id);
  assert.equal(f.uploaded.length,2);assert.equal(f.wechat.describe(f.aid).failed,0);
});

test('returning a conversation to AI during a manual image upload prevents the queued image from sending',async t=>{
  let entered,release;const started=new Promise(r=>{entered=r;});
  const f=await fixture(t,{onUpload:async()=>{entered();return new Promise(r=>{release=r;});}});await f.activate();
  f.wechat.ingest(f.aid,incoming('你好','1'));const cid=f.currentCid(),image=await uploadManual(f);
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'',imageIds:[image.id]});
  const sending=f.wechat.sync();await started;
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'ai'});
  release(json({errcode:0,cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?test=image'}));await sending;
  assert.equal(f.sent.length,0);assert.equal((await f.state()).messages.find(m=>m.role==='human').meta.delivery,'cancelled');
});

test('an official chart removed from the current product gallery is cancelled before uploading or sending text',async t=>{
  const native='10001827983826',sourceUrl='https://mmbiz.qpic.cn/test/official-chart/0';let reads=0;
  const f=await fixture(t,{onProduct:()=>{reads++;return json({errcode:0,product:{product_id:native,title:'本店测试商品',status:5,spu_code:'49763',desc_info:{imgs:[]}}});}});await f.activate();
  f.wechat.ingest(f.aid,incoming('你好','official-chart-buyer'));const cid=f.currentCid(),image=await uploadManual(f);
  assert.equal((await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,200);
  f.db.prepare('INSERT INTO official_chart_images VALUES (?,?,?,?,?,?)').run(image.id,f.aid,native,sourceUrl,'synthetic-official-chart',now());
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'衣长60厘米。',imageIds:[image.id]})).status,200);await f.wechat.sync();
  assert.equal(reads,1);assert.equal(f.uploaded.length,0);assert.equal(f.sent.length,0);
  const row=f.db.prepare("SELECT status,message_id FROM wechat_outbox WHERE kind='human'").get(),meta=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id).meta);
  assert.equal(row.status,'cancelled');assert.equal(meta.delivery,'cancelled');assert.match(meta.reason,/商品资料已变更/);
});

test('an unlisting received during official chart upload stops every message part',async t=>{
  const native='10001827983826',sourceUrl='https://mmbiz.qpic.cn/test/official-chart/0';let f;
  f=await fixture(t,{onProduct:()=>json({errcode:0,product:{product_id:native,title:'本店测试商品',status:5,spu_code:'49763',desc_info:{imgs:[sourceUrl]}}}),onUpload:()=>{f.db.prepare('UPDATE wechat_products SET status=0 WHERE account_id=? AND product_id=?').run(f.aid,native);return json({errcode:0,cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?test=image'});}});await f.activate();
  f.wechat.ingest(f.aid,incoming('你好','official-upload-buyer'));const cid=f.currentCid(),image=await uploadManual(f);
  assert.equal((await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,200);f.db.prepare('INSERT INTO official_chart_images VALUES (?,?,?,?,?,?)').run(image.id,f.aid,native,sourceUrl,'synthetic-official-chart',now());
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'衣长60厘米。',imageIds:[image.id]})).status,200);await f.wechat.sync();
  assert.equal(f.uploaded.length,1);assert.equal(f.sent.length,0);const row=f.db.prepare("SELECT status,message_id FROM wechat_outbox WHERE kind='human'").get();assert.equal(row.status,'cancelled');assert.match(JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id).meta).reason,/商品资料已变更/);
});

test('AI text and chart replies reach WeChat despite aged buyer timing and five previously recorded sends',async t=>{
  const f=await fixture(t);await f.activate();f.sizing(true);f.wechat.ingest(f.aid,incoming('衣长多少','unrestricted-ai'));
  const cid=f.currentCid();await f.wechat.generate(cid);
  f.db.prepare('UPDATE wechat_buyers SET last_buyer_time=?,sent_count=5 WHERE conversation_id=?').run(Math.floor(Date.now()/1000)-63*3600,cid);
  await f.wechat.sync();assert.deepEqual(f.sent.map(m=>m.msg_type),['text','image']);assert.equal(f.uploaded.length,1);
  assert.equal((await f.state()).messages.find(m=>m.role==='assistant'&&m.conversation_id===cid).meta.delivery,'sent');
  assert.equal(f.db.prepare('SELECT sent_count FROM wechat_buyers WHERE conversation_id=?').get(cid).sent_count,7);
  assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===cid),false);
});

test('human replies reach WeChat with missing buyer timing and high send counts',async t=>{
  const f=await fixture(t);await f.activate();f.wechat.ingest(f.aid,incoming('你好','unrestricted-human'));const cid=f.currentCid();
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const reply=await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'已经为您核实。'});assert.equal(reply.status,200);
  f.db.prepare('UPDATE wechat_buyers SET last_buyer_time=0,sent_count=42 WHERE conversation_id=?').run(cid);
  await f.wechat.sync();assert.equal(f.sent.length,1);assert.equal(f.sent[0].text.content,'已经为您核实。');
  assert.equal((await f.state()).messages.find(m=>m.id===reply.data.id).meta.delivery,'sent');assert.equal(f.wechat.describe(f.aid).failed,0);
});

test('actual platform window and quota rejections retain their received codes after a send request',async t=>{
  for(const [code,block,reason] of [[10190009,'reply-window',/48小时/],[10190008,'reply-quota',/5条/]]){
    const f=await fixture(t,{onSend:()=>json({errcode:code})});await f.activate();f.wechat.ingest(f.aid,incoming('我要开发票','platform-limit-'+code));const cid=f.currentCid();
    f.db.prepare('UPDATE wechat_buyers SET last_buyer_time=?,sent_count=5 WHERE conversation_id=?').run(Math.floor(Date.now()/1000)-63*3600,cid);
    await f.wechat.sync();assert.equal(f.sent.length,1,'the platform must receive the request before a platform rejection is reported');
    const failed=(await f.state()).messages.find(m=>m.conversation_id===cid&&m.meta?.delivery==='failed');assert.ok(failed);
    assert.equal(failed.meta.wechatCode,code);assert.equal(failed.meta.wechatStage,'send');assert.equal(failed.meta.deliveryBlock,block);assert.match(failed.meta.reason,reason);
    assert.equal(failed.meta.remainingSlots,undefined);assert.equal(failed.meta.lastBuyerTime,undefined);assert.equal(f.wechat.describe(f.aid).failed,1);
    assert.match(pendingHandoffs(await f.state()).find(c=>c.id===cid).reason,/发送失败/);
  }
});

test('same buyer IDs in different shop accounts stay in separate conversations', async t => {
  const f = await fixture(t); await f.activate(); const other = await f.configure('另一家测试店'); await f.activate(other.aid);
  f.wechat.ingest(f.aid, incoming('你好', '1')); f.wechat.ingest(other.aid, incoming('你好', '1'));
  const buyers = f.db.prepare('SELECT * FROM wechat_buyers').all(); assert.equal(buyers.length, 2); assert.notEqual(buyers[0].conversation_id, buyers[1].conversation_id);
});

test('uncertain delivery retries the identical request ID and does not produce a second draft', async t => {
  let attempts = 0;
  const f = await fixture(t,{onSend:()=>{if(!attempts++)throw new Error('simulated lost acknowledgement');return json({errcode:0,msg_id:'outgoing-ack'});}});
  await f.activate(); f.wechat.ingest(f.aid,incoming('我要开发票','1')); await f.wechat.sync();
  assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),false);
  f.db.prepare('UPDATE wechat_outbox SET retry_at=0').run(); await f.wechat.sync();
  assert.equal(f.sent.length,2); assert.equal(f.sent[0].request_id,f.sent[1].request_id);
  assert.equal((await f.state()).messages.filter(m=>m.meta?.remote&&m.role==='assistant').length,1);
  assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),true);
});

test('an unrecognized callback remains queued while later valid callbacks are still saved', async t => {
  const f=await fixture(t);await f.activate();
  f.push(incoming('unknown','1',{msg_event:'UNVERIFIED_EVENT_TYPE'}));f.push(incoming('你好','2'));await f.wechat.sync();
  assert.equal(f.queue().length,1); assert.equal((await f.state()).messages.filter(m=>m.meta?.remote&&m.role==='buyer').length,1);
  assert.match(f.wechat.describe(f.aid).error,/尚未识别/);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM wechat_callbacks WHERE status='received'").get().n,1);
});

test('pure threats receive a calm answer without a handoff when the model is unavailable', async t => {
  const f=await fixture(t,{onModel:()=>{throw new Error('simulated model outage');}});await f.activate();
  f.wechat.ingest(f.aid,incoming('我让你全网都卖不了货','1'));await f.wechat.generate(f.currentCid());await f.wechat.sync();
  assert.equal(f.sent.length,1);assert.match(f.sent[0].text.content,/具体/);
  assert.equal(pendingHandoffs(await f.state()).some(c=>c.id===f.currentCid()),false);
});

test('IP deployment can store HTTP callback and a separate HTTPS 8443 relay without weakening TLS',async t=>{
  const f=await fixture(t);
  const result=await f.request('/wechat/'+f.aid+'/config','PUT',{appId,appSecret,relayUrl:'https://203.0.113.10:8443',callbackUrl:'http://203.0.113.10/wechat/callback'});
  assert.equal(result.status,200);assert.equal(result.data.callbackUrl,'http://203.0.113.10/wechat/callback');assert.equal(result.data.relayUrl,'https://203.0.113.10:8443');
  assert.equal((await f.request('/wechat/'+f.aid+'/config','PUT',{appId,relayUrl:'http://203.0.113.10',callbackUrl:'http://203.0.113.10/wechat/callback'})).status,400);
});

test('server token pairing preserves the local decryption key and stays private and inactive',async t=>{
  const f=await fixture(t);const keys={callbackToken:'serverGeneratedToken',relayToken:'R'.repeat(64)};
  assert.equal((await f.request('/wechat/'+f.aid+'/keys','PUT',{callbackToken:'bad!',relayToken:'short'})).status,400);
  const paired=await f.request('/wechat/'+f.aid+'/keys','PUT',keys);assert.equal(paired.status,200);assert.equal(paired.data.aesKey,f.setup.aesKey);assert.equal(paired.data.hasSecret,true);assert.equal(paired.data.enabled,false);
  const state=JSON.stringify(await f.state());assert.equal(state.includes(keys.callbackToken),false);assert.equal(state.includes(keys.relayToken),false);
  await f.activate();assert.equal((await f.request('/wechat/'+f.aid+'/keys','PUT',keys)).status,400);
});

test('a callback proof predating saved configuration cannot enable live reception',async t=>{
  const f=await fixture(t,{verifiedAt:'2020-01-01T00:00:00.000Z'});
  const checked=await f.request('/wechat/'+f.aid+'/check','POST');assert.equal(checked.status,200);assert.equal(checked.data.callbackVerifiedAt,null);
  assert.equal((await f.request('/wechat/'+f.aid+'/enabled','POST',{enabled:true})).status,400);
});

test('a relay without queue capacity cannot pass the live connection check',async t=>{
  const f=await fixture(t,{capacity:{queued:10000,accepting:false}});
  const checked=await f.request('/wechat/'+f.aid+'/check','POST');assert.equal(checked.status,400);assert.match(checked.data.error,/容量不足/);
  assert.equal((await f.request('/wechat/'+f.aid+'/enabled','POST',{enabled:true})).status,400);
});

test('transport can be verified before a shop secret exists without allowing live reception',async t=>{
  const f=await fixture(t);const aid=(await f.request('/accounts','POST',{platform:'wechat',name:'连接地址草稿测试'})).data.id;
  await f.request('/wechat/'+aid+'/setup','POST');
  const draft=await f.request('/wechat/'+aid+'/config','PUT',{appId,relayUrl:'https://203.0.113.10:8443',callbackUrl:'http://203.0.113.10/wechat/callback'});
  assert.equal(draft.status,200);assert.equal(draft.data.hasSecret,false);assert.equal(draft.data.credentialOk,false);
  const relay=await f.request('/wechat/'+aid+'/relay-check','POST');assert.equal(relay.status,200);assert.equal(relay.data.relayOk,true);assert.equal(relay.data.credentialOk,false);
  assert.equal((await f.request('/wechat/'+aid+'/check','POST')).status,400);
  assert.equal((await f.request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,400);
});


test('a failed legacy video is uploaded again as a file and typed upload URLs are reused on retry',async t=>{
  let sends=0;
  const fileUrl='https://channels.weixin.qq.com/shop/commkf/downloadmedia?test=new-file';
  const f=await fixture(t,{onUpload:()=>json({errcode:0,cos_url:fileUrl}),onSend:()=>++sends===1?json({errcode:10190003}):json({errcode:0,msg_id:'file-retry-ack'})});
  await f.activate();f.wechat.ingest(f.aid,incoming('请给我看视频','legacy-video-1'));const cid=f.currentCid();
  const video=(await f.request('/chat-assets','POST',{kind:'video',name:'实物.mp4',data:Buffer.from('000000186674797069736f6d00000000','hex').toString('base64')})).data;
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const message=await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'',assetIds:[video.id]});
  assert.equal(message.status,200);
  const mid=message.data.id,payload=JSON.parse(f.db.prepare('SELECT payload FROM wechat_outbox WHERE id=?').get(mid).payload);
  payload.mediaUrls={['chat:'+video.id]:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?test=legacy-native-video'};
  f.db.prepare("UPDATE wechat_outbox SET status='failed',payload=? WHERE id=?").run(JSON.stringify(payload),mid);
  const oldMeta=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(mid).meta);
  Object.assign(oldMeta,{delivery:'failed',wechatStage:'local-preflight',deliveryBlock:'reply-window',wechatCode:10190009,wechatErrorCode:10190009,wechatSendStage:'send',lastBuyerTime:'2026-11-25T00:00:00Z',lastBuyerTimeSource:'history-platform-event',remainingSlots:0,requiredMessages:1,checkedAt:'2026-11-28T00:00:00Z'});
  f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(oldMeta),mid);
  f.db.prepare('UPDATE wechat_buyers SET last_buyer_time=?,sent_count=9 WHERE conversation_id=?').run(Math.floor(Date.now()/1000)-63*3600,cid);
  assert.equal((await f.request('/conversations/'+cid+'/messages/'+mid+'/retry','POST',{})).status,200);
  const queuedMeta=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(mid).meta);
  for(const key of ['wechatStage','deliveryBlock','wechatCode','wechatErrorCode','wechatSendStage','lastBuyerTime','lastBuyerTimeSource','remainingSlots','requiredMessages','checkedAt'])assert.equal(queuedMeta[key],null,key);
  assert.deepEqual(JSON.parse(f.db.prepare('SELECT payload FROM wechat_outbox WHERE id=?').get(mid).payload),payload);
  await f.wechat.sync();
  assert.equal(f.uploaded.length,1);assert.equal(f.uploaded[0].get('msg_type'),'file');
  assert.equal(f.sent[0].msg_type,'file');assert.equal(f.sent[0].file.cos_url,fileUrl);
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(mid).status,'failed');
  assert.equal((await f.request('/conversations/'+cid+'/messages/'+mid+'/retry','POST',{})).status,200);
  await f.wechat.sync();
  assert.equal(f.uploaded.length,1,'retry must reuse the typed file upload instead of uploading it again');
  assert.equal(f.sent[1].file.cos_url,fileUrl);assert.equal(f.sent[1].request_id,f.sent[0].request_id);
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(mid).status,'sent');
});

test('files, video, same-conversation quotes and native shop cards are sent as distinct verified parts',async t=>{
  const f=await fixture(t);await f.activate();f.wechat.ingest(f.aid,incoming('可以看看实物吗','media-1'));const cid=f.currentCid();
  const buyer=(await f.state()).messages.find(m=>m.conversation_id===cid&&m.role==='buyer');
  const file=(await f.request('/chat-assets','POST',{kind:'file',name:'说明.pdf',data:Buffer.from('%PDF-1.7 test').toString('base64')})).data;
  const video=(await f.request('/chat-assets','POST',{kind:'video',name:'实物.mp4',data:Buffer.from('000000186674797069736f6d00000000','hex').toString('base64')})).data;
  await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const sent=await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'给您参考😊',assetIds:[file.id,video.id],quoteId:buyer.id,productCardId:'10001827983826'});
  assert.equal(sent.status,200);await f.wechat.sync();
  assert.deepEqual(f.sent.map(m=>m.msg_type),['text','file','file','product_share']);
  assert.match(f.sent[0].text.content,/【引用买家：可以看看实物吗】/);
  assert.equal(f.sent.at(-1).product_share.product_id,'10001827983826');
  assert.deepEqual(f.uploaded.map(form=>form.get('msg_type')),['file','file']);
  assert.equal(f.uploaded[1].get('file').name,'实物.mp4');
  assert.equal(f.uploaded[1].get('file').type,'video/mp4');
  assert.equal(f.uploaded[0].get('file').name,'说明.pdf');
  assert.equal((await f.state()).messages.find(m=>m.id===sent.data.id).meta.delivery,'sent');
  const bad=await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'错误引用',quoteId:'another-conversation-message'});assert.equal(bad.status,400);
  assert.equal((await f.request('/wechat/'+f.aid+'/product-check','POST',{productId:'9999999999'})).status,502);
  assert.equal((await f.request('/wechat/'+f.aid+'/product-check','POST',{productId:'https://douyin.com/product?product_id=10001827983826'})).status,400);
});

test('native card is rechecked at delivery and an off-sale product cannot send text or card',async t=>{
  let online=true;
  const f=await fixture(t,{onProduct:body=>json({errcode:0,product:{product_id:body.product_id,title:'测试商品',status:online?5:11}})});await f.activate();
  f.wechat.ingest(f.aid,incoming('看下商品','card-1'));const cid=f.currentCid();await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const result=await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'给您商品',productCardId:'10001827983826'});assert.equal(result.status,200);
  online=false;await f.wechat.sync();assert.equal(f.sent.length,0);
  f.db.prepare('UPDATE wechat_outbox SET retry_at=0,attempts=4').run();await f.wechat.sync();
  assert.equal((await f.state()).messages.find(m=>m.id===result.data.id).meta.delivery,'failed');
});

test('approved AI action examples send exact saved wording, video and current quote; pausing and hard handoffs win',async t=>{
  const f=await fixture(t,{onModel:context=>{
    const source=context.knowledge.find(k=>k.replyActions?.length);
    return json({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply:'',sourceIds:source?[source.id]:[],actionSourceId:source?.id??'forged-id'})}}]});
  }});await f.activate();
  const video=(await f.request('/chat-assets','POST',{kind:'video',name:'已审核实物.mp4',data:Buffer.from('000000186674797069736f6d00000000','hex').toString('base64')})).data;
  const demo=await f.request('/training/samples','POST',{question:'可以看看实物视频吗',answer:'这是该款实物视频，请参考😊',accountId:f.aid,productId:'sample-cardigan',status:'approved',actions:[{type:'asset',id:video.id},{type:'quote'},{type:'link',url:'https://example.com/guide'}]});assert.equal(demo.status,201);
  f.wechat.ingest(f.aid,incoming('可以看看实物视频吗','ai-video-1'));const cid=f.currentCid();f.db.prepare('UPDATE conversations SET product_id=? WHERE id=?').run('sample-cardigan',cid);
  await f.wechat.generate(cid);await f.wechat.sync();
  assert.deepEqual(f.sent.map(m=>m.msg_type),['text','file']);assert.match(f.sent[0].text.content,/引用买家/);assert.match(f.sent[0].text.content,/这是该款实物视频，请参考😊/);assert.match(f.sent[0].text.content,/https:\/\/example.com\/guide/);assert.doesNotMatch(f.sent[0].text.content,/模型临时草稿/);
  await f.request('/training/samples/'+demo.data.id,'PUT',{status:'paused'});f.wechat.ingest(f.aid,incoming('再给我视频','ai-video-2'));await f.wechat.generate(cid);await f.wechat.sync();assert.equal(f.sent.at(-1).msg_type,'text');assert.match(f.sent.at(-1).text.content,/稍等/);
  f.wechat.ingest(f.aid,incoming('我要开发票','ai-video-3'));await f.wechat.sync();assert.match(f.sent.at(-1).text.content,/发票/);
});

test('approved native product mapping keeps the next buyer question on the correct local product',async t=>{
  const f=await fixture(t);await f.activate();await f.wechat.verifyProduct(f.aid,'10001827983826');
  const created=await f.request('/training/samples','POST',{question:'给我这款商品链接',answer:'这是这款商品。',accountId:f.aid,productId:'sample-cardigan',status:'approved',actions:[{type:'product',id:'10001827983826'}]});assert.equal(created.status,201);
  f.wechat.ingest(f.aid,incoming('','mapped-card',{msg_type:'product_share',product_share:{product_id:'10001827983826'}}));
  assert.equal((await f.state()).conversations.find(c=>c.id===f.currentCid()).product_id,'sample-cardigan');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_outbox').get().n,0);
});


test('a slow video upload does not block callback polling or another buyer waiting message',async t=>{
  let release,started;const uploading=new Promise(resolve=>started=resolve),uploadResult=new Promise(resolve=>release=resolve);
  const f=await fixture(t,{onUpload:()=>{started();return uploadResult;}});await f.activate();
  f.wechat.ingest(f.aid,incoming('看视频','slow-1'));const cid=f.currentCid();await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const asset=(await f.request('/chat-assets','POST',{kind:'video',name:'video.mp4',data:Buffer.from('000000186674797069736f6d00000000','hex').toString('base64')})).data;
  await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'',assetIds:[asset.id]});const first=f.wechat.sync();await uploading;
  f.push(incoming('我要改地址','other-buyer',{FromUserName:'buyer_openid_B'}));const second=f.wechat.sync();
  try{for(let i=0;i<20&&!f.sent.length;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(f.queue().length,0);assert.equal(f.sent.length,1);assert.equal(f.sent[0].text.content,localizedWait('after-sales','zh'));}finally{release(json({errcode:0,cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?video=1'}));await Promise.all([first,second]);}
  assert.equal(f.sent[1].msg_type,'file');
});

test('foreign-conversation quotes are rejected and the shared four-attachment resource limit is preserved',async t=>{
  const f=await fixture(t);await f.activate();f.wechat.ingest(f.aid,incoming('你好','quote-scope'));const cid=f.currentCid();await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const foreign=f.db.prepare("SELECT id FROM messages WHERE conversation_id!='"+cid+"' LIMIT 1").get();
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'答复',quoteId:foreign.id})).status,400);
  const assets=[];for(let i=0;i<4;i++)assets.push((await f.request('/chat-assets','POST',{kind:'file',name:i+'.txt',data:Buffer.from('file'+i).toString('base64')})).data.id);
  const oversized=await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'附件',assetIds:assets,productCardId:'10001827983826'});
  assert.equal(oversized.status,400);assert.match(oversized.data.error,/最多4个附件或商品卡片/);
});


test('returning to AI while a product lookup is pending prevents the old manual reply',async t=>{
  let release,started;const pending=new Promise(resolve=>release=resolve),lookup=new Promise(resolve=>started=resolve);
  const f=await fixture(t,{onProduct:()=>{started();return pending;}});await f.activate();f.wechat.ingest(f.aid,incoming('你好','card-race'));const cid=f.currentCid();await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'});
  const request=f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'给您商品',productCardId:'10001827983826'});await lookup;await f.request('/conversations/'+cid+'/takeover','POST',{mode:'ai'});
  release(json({errcode:0,product:{product_id:'10001827983826',title:'本店商品',status:5}}));assert.equal((await request).status,409);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM wechat_outbox WHERE kind='human'").get().n,0);
});


test('WeChat voice transcripts keep profanity, greet automatically and preserve mandatory invoice handoff',async t=>{
  const f=await fixture(t);await f.activate();f.wechat.ingest(f.aid,incoming('','voice-hi',{msg_type:'voice',voice:{translation_succ:true,translated_msg:'你好',play_length:2200}}));const cid=f.currentCid();await f.wechat.generate(cid);await f.wechat.sync();assert.match(f.sent[0].text.content,/您好/);
  const received=(await f.state()).messages.find(m=>m.meta.wechatMsgId==='voice-hi');assert.equal(received.meta.voice.durationSeconds,2.2);assert.equal(received.body,'你好');
  f.wechat.ingest(f.aid,incoming('','voice-invoice',{msg_type:'voice',voice:{translation_succ:true,translated_msg:'我要开发票',play_length:1800}}));await f.wechat.sync();assert.match(f.sent.at(-1).text.content,/发票/);
  f.wechat.ingest(f.aid,incoming('你个傻逼','raw-insult'));assert.equal((await f.state()).messages.find(m=>m.meta.wechatMsgId==='raw-insult').body,'你个傻逼');
});

test('optional AI voice replies attach a real audio file and never use an unsupported native voice message type',async t=>{
  const bytes=Buffer.alloc(48);bytes.write('RIFF');bytes.write('WAVE',8);bytes.write('data',36);
  const f=await fixture(t,{onSpeech:()=>json({output:{audio:{data:bytes.toString('base64')}}})});await f.activate();await f.request('/settings','PATCH',{voiceReplies:true});
  f.wechat.ingest(f.aid,incoming('','voice-ai',{msg_type:'voice',voice:{translation_succ:true,translated_msg:'Hello',play_length:1000}}));await f.wechat.generate(f.currentCid());await f.wechat.sync();
  assert.deepEqual(f.sent.map(m=>m.msg_type),['text','file']);assert.equal(f.uploaded[0].get('msg_type'),'file');assert.equal(f.uploaded[0].get('file').type,'audio/wav');assert.match(f.sent[0].text.content,/Hello/);
});
