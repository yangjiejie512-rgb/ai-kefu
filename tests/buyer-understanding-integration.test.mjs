import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAIAAAAC64paAAAAGklEQVR4nGPomLmKbMQwqnlU86jmUc0DqxkAICfNT14/eRYAAAAASUVORK5CYII=';
const nativeProductId = '10001827983826';
const officialMedia = id => 'https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic-' + id;
const envelope = (id, value) => ({
  ToUserName: 'gh_synthetic_shop', FromUserName: 'synthetic_picture_buyer', CreateTime: Math.floor(Date.now() / 1000),
  MsgType: 'event', Event: 'commkf_send_msg_to_kf', msg_event: 'EVENT_TYPE_SEND_MSG', msg_id: id, ...value,
});
const imageEvent = id => envelope(id, { msg_type: 'image', image: { cos_url: officialMedia(id) } });
const textEvent = (id, content) => envelope(id, { msg_type: 'text', text: { content } });
const cardEvent = id => envelope(id, { msg_type: 'product_share', product_share: { product_id: nativeProductId } });
const description = overrides => ({ summary: '商品标签截图，显示款号DEMO-001。', text: '款号：DEMO-001', buyerRequest: '咨询这款商品的面料。', productRefs: ['款号：DEMO-001'], warnings: [], ...overrides });

async function fixture(t, options = {}) {
  const sent = [], contexts = [], visions = [], downloads = [], productReads = [], unexpected = [];
  let secrets = {};
  const app = createApp({ dbPath: ':memory:', seed: false, apiKey: options.apiKey ?? 'synthetic-buyer-understanding-key', wechatDebounceMs: 1_000_000,
    channelSecretStore: { available: true, load: () => secrets, save: value => { secrets = structuredClone(value); } },
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/cgi-bin/stable_token') return Response.json({ access_token: 'synthetic-token', expires_in: 7200 });
      if (parsed.pathname === '/relay/pull') return Response.json({ items: [], verifiedAt: new Date().toISOString() });
      if (parsed.hostname === 'channels.weixin.qq.com' && parsed.pathname === '/shop/commkf/downloadmedia') {
        downloads.push(parsed.href);
        if (options.onDownload) await options.onDownload();
        return new Response(options.mediaStatus ? 'expired' : Buffer.from(png, 'base64'), { status: options.mediaStatus || 200, headers: { 'Content-Type': options.mediaStatus ? 'text/html' : 'image/png' } });
      }
      if (parsed.pathname === '/channels/ec/product/get') {
        productReads.push(JSON.parse(init.body));
        return Response.json({ errcode: 0, product: options.onlineProduct||{ product_id: nativeProductId, status: 5, title: '本店核实商品', spu_code: 'DEMO-001', head_imgs: [] } });
      }
      if (parsed.pathname === '/channels/ec/product/h5url/get') return Response.json({ errcode: 0, product_h5url: 'https://store.weixin.qq.com/shop/a/synthetic-product' });
      if (parsed.pathname === '/channels/ec/commkf/sendmsg') {
        sent.push(JSON.parse(init.body));
        return Response.json({ errcode: 0, msg_id: 'sent-' + sent.length });
      }
      if (parsed.hostname === 'dashscope.aliyuncs.com') {
        const input = JSON.parse(init.body);
        if (input.model === 'qwen3-vl-plus') {
          visions.push(input);
          if (options.onVision) await options.onVision();
          if (options.visionFailure) return Response.json({ error: { message: 'synthetic upstream failure' } }, { status: 503 });
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(description(options.vision)) } }] });
        }
        const context = JSON.parse(input.messages[1].content);
        contexts.push(context);
        if(options.onModel)return options.onModel(context);
        const ids = context.knowledge.filter(row => row.title === '本店已审核商品事实').map(row => row.id);
        const reply = /洗/.test(context.question) ? '这款建议轻柔手洗，具体按洗标操作。' : '这款为棉混纺面料，具体以已核实资料为准。';
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action: 'answer', answerScope: 'knowledge', knowledgeCoverage: 'complete', fixedReplyId: null, actionSourceId: null, reply, sourceIds: ids }) } }] });
      }
      unexpected.push(parsed.origin + parsed.pathname);
      assert.fail('Unexpected integration request: ' + parsed.hostname + parsed.pathname);
    },
  });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const request = async (path, method = 'GET', value) => {
    const response = await fetch(base + '/api' + path, { method, headers: { 'X-Local-Token': app.token, 'Content-Type': 'application/json' }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
    return { status: response.status, data: await response.json() };
  };
  const account = async (name = '图片测试店') => {
    const result = await request('/accounts', 'POST', { name, platform: 'wechat' }); assert.equal(result.status, 201); return result.data.id;
  };
  const aid = await account();
  const created = await request('/products', 'POST', { title: '本地商品档案', category: '外套', sku: 'DEMO-001' });
  assert.equal(created.status, 201); const productId = created.data.id;
  const knowledge = async (overrides = {}) => {
    const result = await request('/knowledge', 'POST', { productId, title: '本店已审核商品事实', body: '此款为棉混纺面料。建议轻柔手洗，以商品洗标为准。', kind: '面料洗护', status: 'approved', scopeType: 'account', accountId: aid, ...overrides });
    assert.equal(result.status, 201, result.data.error); return result.data.id;
  };
  const knowledgeId = await knowledge();
  await request('/wechat/' + aid + '/setup', 'POST');
  assert.equal((await request('/wechat/' + aid + '/config', 'PUT', { appId: 'wx0123456789abcdef', appSecret: 'syntheticSecret0123456789012345', relayUrl: 'https://relay.example.com' })).status, 200);
  assert.equal((await request('/wechat/' + aid + '/check', 'POST')).status, 200);
  assert.equal((await request('/wechat/' + aid + '/enabled', 'POST', { enabled: true })).status, 200);
  const ingest = event => {
    app.wechat.ingest(aid, event);
    return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  };
  const lastReply = cid => {
    const row = app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);
    return row ? { ...row, meta: JSON.parse(row.meta) } : null;
  };
  const lastBuyer = cid => app.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(cid).id;
  return { ...app, aid, productId, knowledgeId, request, knowledge, account, ingest, lastReply, lastBuyer, sent, contexts, visions, downloads, productReads, unexpected };
}

test('asking which product then receiving an unmapped native card resumes sizing using its official SKU facts',async t=>{
  const f=await fixture(t,{onlineProduct:{product_id:nativeProductId,status:5,title:'04325测试裤子',spu_code:'04325',head_imgs:[],
    attrs:[{attr_key:'版型',attr_value:'宽松型'}],size_chart:{enable:false},skus:[{sku_attrs:[{attr_key:'尺码',attr_value:'XL(130-150斤)'}]}]},
    onModel:context=>{
      const source=context.knowledge.find(s=>s.source==='wechat-official-online-product');
      assert.ok(source);assert.match(context.question,/170.*136/);assert.doesNotMatch(context.question,/\[商品卡片\]/);
      assert.match(source.body,/XL\(130-150斤\)/);assert.equal(context.knowledge.some(s=>s.title==='本店已审核商品事实'),false);
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'clarify',answerScope:'knowledge',knowledgeCoverage:'needs-buyer-info',reply:'按这款规格标注，136斤可先参考XL（130-150斤）。您说有肚子，方便说一下腰围、平时喜欢合身还是宽松吗？',sourceIds:[source.id]})}}]});
    }});
  const cid=f.ingest(textEvent('missing-product-size','请问有肚子的中年妇女，高170重136穿多大？'));
  await f.wechat.generate(cid);await f.wechat.sync();
  assert.equal(f.lastReply(cid).meta.action,'clarify');assert.equal(f.lastReply(cid).meta.clarification.kind,'product');assert.match(f.sent[0].text.content,/哪一款|哪一?款/);
  f.ingest(cardEvent('provided-product-card'));
  await f.wechat.generate(cid);await f.wechat.sync();
  assert.equal(f.lastReply(cid).meta.action,'clarify');assert.match(f.sent.at(-1).text.content,/XL/);assert.doesNotMatch(f.sent.at(-1).text.content,/人工|稍等/);
  assert.equal(f.db.prepare('SELECT product_id FROM conversations WHERE id=?').get(cid).product_id,null);
  assert.equal(f.contexts.length,1);assert.equal(f.productReads.length,1);
});

test('the full sleep-quality article follows the live WeChat path without a manual handoff even when the model omits intent',async t=>{
  const article='[睡/吃]说完了该吃的，再说说该躲的。光吃对还不够，吃的时间同样关键。咱们的消化系统是有生物钟的，白天它火力全开，到了晚上它就想下班。如果你在临睡前搞了一顿丰盛的夜宵，相当于强迫肠胃连夜加班。这时候会发生两件事:1血糖飙升一-身体忙着处理糖分，没法安心休息;2核心体温升高一一咱们想要进入深度睡眠，身体的核心温度得\n先降下来。\n10:41:15\n所以记住:吃饭时间越晚，睡眠质量越差;越靠近入睡时间吃，半夜越容易醒。如果实在饿得睡不着。别碰烧烤、泡面，可以选择低糖酸奶加一点坚果或麦片，或者一个青菜包，垫垫肚子。至于下面这些”饮食刺客"，下午以后能避则避。';
  const f=await fixture(t,{onModel:context=>{
    const chat=context.question.includes('睡眠质量');
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(chat
      ?{action:'clarify',answerScope:'general',knowledgeCoverage:'missing',reply:'您想咨询什么呢？',sourceIds:[]}
      :{action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply:'这款为棉混纺面料。',sourceIds:context.knowledge.map(s=>s.id)})}}]});
  }});
  const cid=f.ingest(textEvent('earlier-business','款号DEMO-001是什么面料？'));
  await f.wechat.generate(cid);await f.wechat.sync();
  f.ingest(textEvent('full-sleep-article',article));
  await f.wechat.generate(cid);await f.wechat.sync();
  assert.equal(f.lastReply(cid).meta.action,'clarify');assert.equal(f.lastReply(cid).meta.conversationIntent,'off-topic');
  assert.doesNotMatch(f.sent.at(-1).text.content,/人工|稍等|需要核实/);assert.match(f.sent.at(-1).text.content,/咨询|购物/);
  assert.equal(f.lastReply(cid).meta.delivery,'sent');assert.equal(f.db.prepare("SELECT count(*) n FROM wechat_outbox WHERE conversation_id=? AND kind='wait'").get(cid).n,0);
});

test('buyer screenshot bytes are visually interpreted, then matched to approved product knowledge before a grounded reply', async t => {
  const f = await fixture(t), otherAid = await f.account('另一家店');
  const foreign = await f.knowledge({ accountId: otherAid, title: '其他店铺不应引用', body: '此款为真丝面料。' });
  const draft = await f.knowledge({ title: '未审核不应引用', status: 'draft', body: '不可引用的草稿。' });
  const cid = f.ingest(imageEvent('screenshot-1'));
  f.ingest(textEvent('question-1', '这款是什么面料？'));
  assert.equal(f.lastReply(cid), null, 'images should enter normal debounced reception rather than immediate handoff');
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 1); assert.equal(f.contexts.length, 1);
  const visualInput = f.visions[0].messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
  const image = visualInput.find(part => part.type === 'image_url');
  assert.equal(image.image_url.url, 'data:image/png;base64,' + png);
  assert.doesNotMatch(JSON.stringify(f.visions[0]), /encrypted_param=/, 'authenticated platform URLs cannot go to the model');
  const context = f.contexts[0];
  assert.equal(context.buyerMediaEvidence.length, 1);
  assert.match(context.buyerMediaEvidence[0].summary, /DEMO-001/);
  assert.match(context.buyerMediaEvidence[0].text, /DEMO-001/);
  assert.doesNotMatch(JSON.stringify(context), /data:image|encrypted_param=/);
  assert.ok(context.knowledge.some(row => row.id === f.knowledgeId));
  assert.equal(context.knowledge.some(row => row.id === foreign || row.id === draft), false);
  assert.equal(f.db.prepare('SELECT product_id FROM conversations WHERE id=?').get(cid).product_id, f.productId);
  assert.equal(f.lastReply(cid).meta.action, 'answer');
  assert.ok(f.lastReply(cid).meta.sources.some(row => row.id === f.knowledgeId));
  assert.equal(f.sent.length, 1); assert.match(f.sent[0].text.content, /棉混纺/);
});

test('multiple pictures and a following text message are combined without losing any current image evidence', async t => {
  const f = await fixture(t), cid = f.ingest(imageEvent('multi-image-1'));
  f.ingest(imageEvent('multi-image-2')); f.ingest(textEvent('multi-question', '这两张是同一款，是什么面料？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 2); assert.equal(f.downloads.length, 2);
  assert.equal(f.contexts[0].buyerMediaEvidence.length, 2);
  assert.equal(new Set(f.contexts[0].buyerMediaEvidence.map(row => row.messageId)).size, 2);
  assert.equal(f.lastReply(cid).meta.action, 'answer'); assert.equal(f.sent.length, 1);
});

test('a later follow-up remembers the buyer picture and reuses its interpretation without another visual model charge', async t => {
  const f = await fixture(t), cid = f.ingest(imageEvent('remember-image'));
  f.ingest(textEvent('remember-question', '这款是什么面料？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  f.ingest(textEvent('followup-question', '那应该怎么洗？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.contexts.length, 2); assert.equal(f.visions.length, 1); assert.equal(f.downloads.length, 1);
  assert.ok(f.contexts[1].buyerMediaEvidence.some(row => /DEMO-001/.test(row.text)));
  assert.ok(f.contexts[1].knowledge.some(row => row.id === f.knowledgeId));
  assert.equal(f.sent.length, 2); assert.match(f.sent[1].text.content, /轻柔手洗/);
});

test('a buyer product card is read through its own shop official product API and associated by returned SKU', async t => {
  const f = await fixture(t), cid = f.ingest(cardEvent('native-product-card'));
  f.ingest(textEvent('native-product-question', '这款是什么面料？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.productReads.length, 1); assert.equal(f.productReads[0].product_id, nativeProductId);
  assert.equal(f.visions.length, 0);
  assert.ok(f.contexts[0].buyerLinkEvidence.length);
  assert.ok(f.contexts[0].knowledge.some(row => row.id === f.knowledgeId));
  assert.equal(f.db.prepare('SELECT product_id FROM conversations WHERE id=?').get(cid).product_id, f.productId);
  assert.equal(f.lastReply(cid).meta.action, 'answer'); assert.match(f.sent[0].text.content, /棉混纺/);
});

test('an unreadable new product link clears old-product assumptions and does not fetch an arbitrary website', async t => {
  const f = await fixture(t), cid = f.ingest(textEvent('known-product', '款号DEMO-001是什么面料？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.lastReply(cid).meta.action, 'answer');
  f.ingest(textEvent('unknown-new-link', '这个呢 https://untrusted.example.com/product?id=9999999999999999999'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.lastReply(cid).meta.action, 'clarify');
  assert.equal(f.lastReply(cid).meta.sources?.length || 0, 0);
  assert.equal(f.db.prepare('SELECT product_id FROM conversations WHERE id=?').get(cid).product_id, null);
  assert.equal(f.unexpected.length, 0); assert.match(f.sent.at(-1).text.content, /商品卡片|款号/);
});

test('unavailable buyer image download produces a waiting message and human handoff without fabricated visual facts', async t => {
  const f = await fixture(t, { mediaStatus: 403 }), cid = f.ingest(imageEvent('expired-image'));
  f.ingest(textEvent('expired-image-question', '帮我看看这个是什么面料？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 0); assert.equal(f.contexts.length, 0);
  assert.equal(f.lastReply(cid).meta.action, 'handoff'); assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text.content, /稍等|稍候|人工/);
});

test('an absent Qwen image key gives a waiting handoff instead of using the image filename as facts', async t => {
  const f = await fixture(t, { apiKey: '' }), cid = f.ingest(imageEvent('unconfigured-image'));
  f.ingest(textEvent('unconfigured-question', '这张图里是什么款？'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 0); assert.equal(f.contexts.length, 0);
  assert.equal(f.lastReply(cid).meta.action, 'handoff'); assert.equal(f.sent.length, 1);
});

test('invoice and ordered-size-change requests visible in a screenshot still require human reception', async t => {
  for (const [label, buyerRequest, category] of [['invoice', '我要开发票', 'invoice'], ['ordered-size', '我刚下单，帮我把订单M码改成L码', 'after-sales']]) await t.test(label, async t => {
    const f = await fixture(t, { vision: { summary: '买家发送的需求截图。', text: buyerRequest, buyerRequest } });
    const cid = f.ingest(imageEvent('operation-' + label));
    await f.wechat.generate(cid); await f.wechat.sync();
    assert.equal(f.visions.length, 1); assert.equal(f.contexts.length, 0);
    assert.equal(f.lastReply(cid).meta.action, 'handoff'); assert.equal(f.lastReply(cid).meta.handoffCategory, category);
    assert.equal(f.sent.length, 1); assert.match(f.sent[0].text.content, /稍等|稍候|人工/);
  });
});

test('a new buyer message arriving during visual interpretation cancels the stale answer and replies only to the latest batch', async t => {
  let signalVision, finishVision;
  const visualStarted = new Promise(resolve => { signalVision = resolve; });
  const releaseVision = new Promise(resolve => { finishVision = resolve; });
  const f = await fixture(t, { onVision: async () => { signalVision(); await releaseVision; } });
  const cid = f.ingest(imageEvent('in-flight-image'));
  const generating = f.wechat.generate(cid);
  await Promise.race([visualStarted, generating.then(() => { throw new Error('Visual interpretation did not start'); })]);
  try { f.ingest(textEvent('arrived-while-looking', '我问的是怎么洗？')); } finally { finishVision(); }
  await generating;
  assert.equal(f.lastReply(cid), null, 'outdated generation must not enqueue a reply');
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 1); assert.equal(f.sent.length, 1);
  assert.equal(f.lastReply(cid).meta.replyTo, f.lastBuyer(cid)); assert.match(f.sent[0].text.content, /轻柔手洗/);
});

test('an invoice request read from a screenshot is not overwritten by a same-batch profanity-only message', async t => {
  const f = await fixture(t, { vision: { text: '我要开发票', buyerRequest: '我要开发票' } });
  const cid = f.ingest(imageEvent('invoice-and-profanity'));
  f.ingest(textEvent('invoice-profanity-message', '你个傻逼'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 1); assert.equal(f.contexts.length, 0);
  assert.equal(f.lastReply(cid).meta.action, 'handoff'); assert.equal(f.lastReply(cid).meta.handoffCategory, 'invoice');
  assert.equal(f.sent.length, 1); assert.match(f.sent[0].text.content, /稍等|稍候|人工/);
});

test('failed screenshot recognition keeps its human handoff when the accompanying text is profanity', async t => {
  const f = await fixture(t, { mediaStatus: 403 }), cid = f.ingest(imageEvent('failed-image-and-profanity'));
  f.ingest(textEvent('failed-image-profanity-message', '你个傻逼'));
  await f.wechat.generate(cid); await f.wechat.sync();
  assert.equal(f.visions.length, 0); assert.equal(f.contexts.length, 0);
  assert.equal(f.lastReply(cid).meta.action, 'handoff'); assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text.content, /稍等|稍候|人工/);
});
