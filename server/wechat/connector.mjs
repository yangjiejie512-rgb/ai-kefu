import { randomBytes, createHash } from 'node:crypto';
import { id, now, event } from '../store.mjs';
import { AppError, requiredHandoffResult } from '../assistant.mjs';
import { requiredHandoffCategory, immediateHandoffCategory, isBlockingHandoff, isEmotionOnlyMessage } from '../../shared/reception-policy.mjs';
import{receptionTopicHistory}from'../../shared/reception-topic.mjs';
import { matchProductReference } from '../product-reference.mjs';
import { checkSignature, decryptEvent, publicRelayUrl, publicCallbackUrl,parseWeChatJson } from './protocol.mjs';
import { nativeProductId, messageQuote, outgoingText } from '../reply-format.mjs';
import { createProductCatalog, safeProductThumb } from './catalog.mjs';
import { readApprovedKnowledgeImage } from '../knowledge-scope.mjs';
import { replyLanguage,localizedWait } from '../../shared/reply-language.mjs';
import {buyerEventContext} from '../buyer-context.mjs';
import {wechatMessageError} from './message-errors.mjs';
import {WECHAT_MEDIA_BYTES} from '../../shared/media-limits.mjs';
import {conversationHints,offTopicFallback} from '../conversation-routing.mjs';
import {formatOfficialProductEvidence} from './product-evidence.mjs';
import {projectProductDetails}from'./product-details.mjs';
import {verifiedProductRecommendation} from '../product-recommendations.mjs';
import {stylingProductSignature}from'../styling-recommendations.mjs';
import {verifyStockShoppingCard}from'../stock-shopping-recommendations.mjs';
import {MAX_RECOMMENDATION_LIMIT}from'../../shared/recommendation-limits.mjs';
import {cancelUnsubmittedHumanMessage} from '../message-send-control.mjs';

const fail = message => { throw new AppError(message); };
const metadata = row => row ? JSON.parse(row.meta) : {};
const safeError = error => error instanceof AppError ? error.message : '连接失败，请核对网络、域名与回调配置。';
const calmReply = () => ({mode:'rule',action:'answer',answerScope:'general',reply:'我理解您的心情。请您说一下具体遇到的问题，我帮您了解一下。',reason:'单纯情绪表达由 AI 平静回应。',sources:[]});
const managedRelayUrl = 'http://127.0.0.1:4318';
const managedReceiverUnavailable = '本服务器尚未启用新版多店接收服务，请联系管理员启用后再试；当前连接配置未更改。';

export function createWeChatConnector({ db, secretStore, fetchImpl, publicOrigin='', preview, conversation, message, touch, pendingRequiredCategory, canReadOnlyAddressGuidance=()=>false, getEpoch,onHandoff=()=>{},canDeliverHuman=()=>true,canUnderstandImages=()=>false,readKnowledgeImage=(imageId,accountId)=>readApprovedKnowledgeImage(db,imageId,accountId),validateImagesForDelivery=async()=>true,canDeliverImage=()=>true, debounceMs = 3000, clock = ()=>Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS wechat_connections (
    account_id TEXT PRIMARY KEY REFERENCES channel_accounts(id), app_id TEXT NOT NULL DEFAULT '', relay_url TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0,
    credential_ok INTEGER NOT NULL DEFAULT 0, relay_ok INTEGER NOT NULL DEFAULT 0, verified_at TEXT, received_at TEXT, sent_at TEXT, last_error TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS wechat_buyers (account_id TEXT NOT NULL REFERENCES channel_accounts(id), open_id TEXT NOT NULL, conversation_id TEXT UNIQUE NOT NULL REFERENCES conversations(id), last_buyer_time INTEGER NOT NULL, sent_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account_id,open_id));
    CREATE TABLE IF NOT EXISTS wechat_received (account_id TEXT NOT NULL, msg_id TEXT NOT NULL, received_at TEXT NOT NULL, PRIMARY KEY(account_id,msg_id));
    CREATE TABLE IF NOT EXISTS wechat_outbox (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, conversation_id TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES messages(id), open_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, reply_to TEXT, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`);
  db.exec(`CREATE TABLE IF NOT EXISTS wechat_callbacks(account_id TEXT NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, received_at TEXT NOT NULL, PRIMARY KEY(account_id,fingerprint));
    CREATE TABLE IF NOT EXISTS wechat_sent(account_id TEXT NOT NULL, msg_id TEXT NOT NULL, PRIMARY KEY(account_id,msg_id));`);
  for(const column of ['callback_url','verify_after'])if(!db.prepare("SELECT 1 FROM pragma_table_info('wechat_connections') WHERE name=?").get(column))db.exec(`ALTER TABLE wechat_connections ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  let secrets = {}, storageError = '', stopped = false, timer, running, revision = 0;
  const tokens = new Map(), deferred = new Map(), generating = new Set(), deliveryWorkers=new Map(), productReads=new Map(), productSettled=new Map(), catalogRefreshTimers=new Map();
  try { secrets = secretStore.load(); } catch (error) { storageError = error.message; }
  const get = aid => db.prepare('SELECT * FROM wechat_connections WHERE account_id=?').get(aid);
  const verified=(aid,value)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&value>=(get(aid)?.verify_after||'')?value:null;
  const account = aid => {
    if (!db.prepare("SELECT id FROM channel_accounts WHERE id=? AND platform='wechat'").get(aid)) fail('请选择已登记的微信小店。');
    return aid;
  };
  const ensure = aid => { account(aid); db.prepare('INSERT OR IGNORE INTO wechat_connections(account_id) VALUES (?)').run(aid); return get(aid); };
  function store(aid, value) {
    if (storageError) fail(storageError);
    const next = { ...secrets, [aid]: value }; secretStore.save(next); secrets = next;
  }
  function setup(aid) {
    const config = ensure(aid);
    if (!secrets[aid]) store(aid, { callbackToken: randomBytes(16).toString('hex'), aesKey: randomBytes(48).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 43), relayToken: randomBytes(32).toString('hex'), appSecret: '' });
    const secret = secrets[aid];
    return { ...describe(aid), callbackToken: secret.callbackToken, aesKey: secret.aesKey, relayToken: secret.relayToken,
      gatewayEnv: `WECHAT_CALLBACK_TOKEN=${secret.callbackToken}\nWECHAT_RELAY_TOKEN=${secret.relayToken}\nWECHAT_GATEWAY_PORT=4318\nWECHAT_GATEWAY_DB=/var/lib/zhiyu-wechat/queue.sqlite\n` };
  }
  function describe(aid) {
    account(aid);
    const config = get(aid);
    return { accountId: aid, appId: config?.app_id || '', relayUrl: config?.relay_url || '', callbackUrl:config?.callback_url||(config?.relay_url&&!new URL(config.relay_url).port?config.relay_url+'/wechat/callback':''), enabled: !!config?.enabled, credentialOk: !!config?.credential_ok, relayOk: !!config?.relay_ok,
      callbackVerifiedAt: config?.verified_at || null, receivedAt: config?.received_at || null, sentAt: config?.sent_at || null,
      hasSecret: !!secrets[aid]?.appSecret, secretStorageAvailable: secretStore.available, error: storageError || config?.last_error || '',
      queued: db.prepare("SELECT COUNT(*) AS n FROM wechat_outbox WHERE account_id=? AND status='queued'").get(aid).n,
      failed: db.prepare("SELECT COUNT(*) AS n FROM wechat_outbox WHERE account_id=? AND status='failed'").get(aid).n };
  }
  function assertManagedIdentity(aid, {appId,callbackToken,relayToken}) {
    for(const other of db.prepare("SELECT a.id AS account_id,COALESCE(NULLIF(c.app_id,''),a.external_id) AS app_id,c.relay_url FROM channel_accounts a LEFT JOIN wechat_connections c ON c.account_id=a.id WHERE a.id<>? AND a.platform='wechat'").all(aid)){
      if(appId&&String(appId).toLowerCase()===String(other.app_id||'').toLowerCase())fail('本店 AppID 已被另一家微信小店占用，请核对店铺资料。');
      if(other.relay_url!==managedRelayUrl)continue;
      const otherSecret=secrets[other.account_id];
      if(callbackToken&&callbackToken===otherSecret?.callbackToken)fail('本店回调 Token 与另一家使用本服务器接入的店铺重复，请为本店使用独立令牌。');
      if(relayToken&&relayToken===otherSecret?.relayToken)fail('本店中继访问令牌与另一家使用本服务器接入的店铺重复，请为本店使用独立令牌。');
    }
  }
  async function managedOptions(aid) {
    account(aid);
    const assertAvailable=()=>{
      const config=get(aid);
      if(config?.enabled)fail('请先暂停这家店铺的真实接待，再选择本服务器接入。');
      assertManagedIdentity(aid,{...secrets[aid],appId:config?.app_id});
    };
    assertAvailable();
    let callbackUrl;
    try {
      const origin=new URL(publicOrigin);
      if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error();
      callbackUrl=publicCallbackUrl(new URL('/wechat/callback',origin).href);
    } catch { throw new AppError('管理员尚未配置可用的 SUPPORT_PUBLIC_ORIGIN 公网 HTTPS 站点地址，请联系管理员完成服务器配置。',503); }
    let capability;
    try {
      const response=await fetchImpl(managedRelayUrl+'/capabilities',{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error();
      capability=await response.json();
    } catch { throw new AppError(managedReceiverUnavailable,503); }
    if(capability?.format!==1||capability?.multiStore!==true)throw new AppError(managedReceiverUnavailable,503);
    assertAvailable();
    return {relayUrl:managedRelayUrl,callbackUrl};
  }
  function save(aid, body) {
    const config = ensure(aid); setup(aid);
    if (config.enabled) fail('请先暂停这家店铺的真实接待，再修改连接配置。');
    if (!/^wx[a-fA-F0-9]{16}$/.test(body.appId || '')) fail('AppID 应为 wx 开头的 18 位字符。');
    let relayUrl,callbackUrl; try { relayUrl = publicRelayUrl(body.relayUrl); callbackUrl=publicCallbackUrl(body.callbackUrl||config.callback_url||relayUrl+'/wechat/callback'); } catch (error) { fail(error.message); }
    const old = secrets[aid], appSecret = body.appSecret || old.appSecret;
    if (appSecret && !/^[A-Za-z0-9]{20,128}$/.test(appSecret)) fail('请直接在此填写有效的 AppSecret。');
    if(relayUrl===managedRelayUrl)assertManagedIdentity(aid,{...old,appId:body.appId});
    const changed = body.appId !== config.app_id || appSecret !== old.appSecret, relayChanged = config.relay_url !== relayUrl;
    store(aid, { ...old, appSecret }); tokens.delete(aid); revision++;
    const callbackChanged=relayChanged||callbackUrl!==config.callback_url;
    db.prepare(`UPDATE wechat_connections SET app_id=?,relay_url=?,callback_url=?,credential_ok=CASE WHEN ? THEN 0 ELSE credential_ok END,
      relay_ok=CASE WHEN ? THEN 0 ELSE relay_ok END,verified_at=CASE WHEN ? THEN NULL ELSE verified_at END,verify_after=CASE WHEN ? THEN ? ELSE verify_after END,last_error='' WHERE account_id=?`).run(body.appId, relayUrl, callbackUrl, +changed, +relayChanged, +callbackChanged,+callbackChanged,now(), aid);
    event(db, 'channel', '加密保存微信小店连接配置，尚未启用真实接待');
    return describe(aid);
  }
  function setServerTokens(aid,body){
    const config=ensure(aid);if(config.enabled)fail('请先暂停这家店铺接待，再导入服务器令牌。');
    if(!/^[A-Za-z0-9]{3,32}$/.test(body.callbackToken||'')||!/^[A-Za-z0-9_-]{32,128}$/.test(body.relayToken||''))fail('服务器令牌格式不正确。');
    if(config.relay_url===managedRelayUrl)assertManagedIdentity(aid,{appId:config.app_id,callbackToken:body.callbackToken,relayToken:body.relayToken});
    setup(aid);store(aid,{...secrets[aid],callbackToken:body.callbackToken,relayToken:body.relayToken});revision++;
    db.prepare("UPDATE wechat_connections SET relay_ok=0,verified_at=NULL,verify_after=?,last_error='' WHERE account_id=?").run(now(),aid);
    return setup(aid);
  }
  async function request(url, options,exactIdentifiers=false) {
    let response;
    try { response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(options.body instanceof FormData?180000:20000) }); }
    catch { throw new AppError('网络请求失败；消息将保留，请核对服务器或微信接口连通性。', 502); }
    if (!response.ok) { const error=new AppError(`连接端返回 HTTP ${response.status}，请核对域名和访问令牌。`,502);error.httpStatus=response.status;throw error; }
    try { return exactIdentifiers&&typeof response.text==='function'?parseWeChatJson(await response.text()):await response.json(); } catch { throw new AppError('连接端返回了无效数据。', 502); }
  }
  async function token(aid) {
    const cached = tokens.get(aid); if (cached && cached.until > Date.now()) return cached.value;
    const config = get(aid), secret = secrets[aid];
    if (!config?.app_id || !secret?.appSecret) fail('请先保存 AppID 和 AppSecret。');
    const result = await request('https://api.weixin.qq.com/cgi-bin/stable_token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'client_credential', appid: config.app_id, secret: secret.appSecret, force_refresh: false }) });
    if (!result.access_token || result.errcode) fail(`微信凭据验证失败（${Number(result.errcode) || '未知错误'}）。${result.errcode === 40164 ? '请将本机实际出口 IP 加入店铺 IP 白名单。' : '请核对小店 AppID、AppSecret 及权限。'}`);
    tokens.set(aid, { value: result.access_token, until: Date.now() + Math.max(1, Number(result.expires_in || 0) - 60) * 1000 });
    return result.access_token;
  }
  async function relay(aid, path, body = {}) {
    const config = get(aid), secret = secrets[aid];
    if (!config?.relay_url || !secret?.relayToken) fail('请先保存公网回调服务地址。');
    try { return await request(config.relay_url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret.relayToken }, body: JSON.stringify(body) }); }
    catch(error){
      if(config.relay_url===managedRelayUrl&&error.httpStatus===401)throw new AppError('本服务器中继未识别本店访问令牌（HTTP 401）。请联系管理员确认已启用新版多店接收服务，并已加载本店连接配置；无需重置 AppSecret。',502);
      throw error;
    }
  }
  const shopPaths=new Set(['order/get','order/list/get','order/sensitiveinfo/decode','order/deliverycompanylist/new/get','logistics/ewaybill/biz/order/get','order/merchantnotes/update','aftersale/getaftersaleorder','aftersale/getcomplaintorder','aftersale/reason/get','aftersale/acceptapply','aftersale/acceptexchangereship','aftersale/refundpricediff','aftersale/genaftersaleorder','aftersale/getexchangeableskulist','merchant/address/list','merchant/address/get','product/h5url/get','product/get']);
  async function platformCall(aid,path,body){
    account(aid);if(!shopPaths.has(path))fail('不支持的平台操作。');const access=await token(aid);
    const result=await request('https://api.weixin.qq.com/channels/ec/'+path+'?access_token='+encodeURIComponent(access),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},true);
    if(result.errcode!==0){if([40001,40014,42001].includes(result.errcode))tokens.delete(aid);const error=new AppError(`微信订单/售后接口未受理（${Number(result.errcode)||'未知错误'}）。请核对店铺权限、单据状态或在微信官方后台处理。`,502);error.platformRejected=true;error.wechatCode=Number(result.errcode);throw error;}
    return result;
  }
  async function receivedCard(cid,mid){
    const source=()=>{
      const buyer=remote(cid),c=conversation(cid);
      if(!buyer||c.account_id!==buyer.account_id)throw new AppError('此会话尚未关联有效的微信买家店铺。',409);
      const m=db.prepare("SELECT meta FROM messages WHERE id=? AND conversation_id=? AND role='buyer'").get(mid,cid);
      if(!m)throw new AppError('当前买家消息不存在。',404);
      let meta;try{meta=JSON.parse(m.meta);}catch{throw new AppError('买家卡片记录无效。',404);}
      if(meta?.remote!==true)throw new AppError('只能查看平台已接收的买家卡片。',404);
      return {buyer,meta};
    };
    const {buyer,meta}=source();
    if(meta.msgType==='product_share'&&meta.productCard?.id){
      // Received historical cards may be inspected even after taking a product
      // off sale. Outgoing cards retain verifyProduct's fresh on-sale check.
      const card=await readProduct(buyer.account_id,meta.productCard.id);
      let url=null;
      try{
        const result=await platformCall(buyer.account_id,'product/h5url/get',{product_id:card.id}),link=new URL(result.product_h5url);
        if(link.protocol==='https:'&&link.hostname==='store.weixin.qq.com'&&!link.port&&!link.username&&!link.password)url=link.href;
      }catch{/* A missing purchase link must not hide a verified image/title. */}
      const latest=source();
      if(latest.buyer.account_id!==buyer.account_id||latest.buyer.open_id!==buyer.open_id||latest.meta.msgType!=='product_share'||latest.meta.productCard?.id!==meta.productCard.id)throw new AppError('会话或商品卡片已更新，请重新查看。',409);
      return {type:'product',id:card.id,title:card.title,sku:card.sku,status:card.status,statusText:card.status===5?'在售':'当前非在售',checkedAt:card.checkedAt,accountId:buyer.account_id,hasThumbnail:!!card.thumb,url,linkUnavailable:!url,...(card.officialProduct?{officialProduct:card.officialProduct,officialProductEvidence:card.officialProductEvidence}:{})};
    }
    if(meta.msgType==='order_share'&&meta.orderCard?.id){const result=await platformCall(buyer.account_id,'order/get',{order_id:meta.orderCard.id}),o=result.order;if(!o||String(o.order_id)!==meta.orderCard.id||![o.openid,o.present_giver_openid].includes(buyer.open_id))fail('订单不属于当前买家，已阻止展示。');return {type:'order',id:meta.orderCard.id,title:'买家订单',status:o.status,url:null};}
    fail('该卡片缺少平台编号，请让买家重新发送。');
  }
  function retryMessage(cid,mid,sender={}){
    const row=db.prepare("SELECT * FROM wechat_outbox WHERE id=? AND conversation_id=? AND kind='human' AND status='failed'").get(mid,cid);if(!row)fail('只有发送失败的人工回复可以重试。');if(conversation(cid).mode!=='human'||!get(row.account_id)?.enabled)fail('请先人工接管并确认店铺接待已开启。');
    db.prepare("UPDATE wechat_outbox SET status='queued',attempts=0,retry_at=0 WHERE id=?").run(mid);updateMeta(mid,{...sender,delivery:'queued',reason:'人工已确认重试发送；需以平台回执为准。',deliveryBlock:null,wechatCode:null,wechatStage:null,wechatErrorCode:null,wechatSendStage:null,lastBuyerTime:null,lastBuyerTimeSource:null,remainingSlots:null,requiredMessages:null,checkedAt:null});return {queued:true,id:mid};
  }
  async function productApi(aid,path,body){
    account(aid);const access=await token(aid);
    const result=await request('https://api.weixin.qq.com/channels/ec/product/'+path+'?access_token='+encodeURIComponent(access),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},true);
    if(result.errcode!==0){
      if([40001,40014,42001].includes(result.errcode))tokens.delete(aid);
      const error=new AppError('微信商品核验失败（'+Number(result.errcode)+'），请核对本店权限与商品状态。',502);
      error.permanent=![-1,40001,40014,42001].includes(result.errcode);error.wechatCode=Number(result.errcode);throw error;
    }
    return result;
  }
  async function readProduct(aid,input,{onSaleOnly=false,persist=true,inventory=false,includeDetails=false}={}){
    const pid=nativeProductId(input),key=aid+':'+pid,revision=(productReads.get(key)||0)+1;
    productReads.set(key,revision);
    const isCurrent=()=>revision>=(productSettled.get(key)||0);
    const assertCurrent=()=>{if(!isCurrent())throw new AppError('商品状态已更新，请重新核验。',409);};
    let result;
    try{result=await productApi(aid,'get',{product_id:pid,data_type:1});}
    catch(error){assertCurrent();if([10020052,10020065].includes(error.wechatCode)){productSettled.set(key,revision);if(persist)db.prepare('UPDATE wechat_products SET status=0,updated_at=? WHERE account_id=? AND product_id=?').run(now(),aid,pid);}throw error;}
    assertCurrent();
    const p=result.product;
    if(p&&String(p.product_id)===pid&&Number.isInteger(p.status))productSettled.set(key,revision);
    if(!p||String(p.product_id)!==pid||!Number.isInteger(p.status)||typeof p.title!=='string'||!p.title.trim()||onSaleOnly&&p.status!==5){
      if(persist&&p&&String(p.product_id)===pid&&Number.isInteger(p.status))db.prepare('UPDATE wechat_products SET status=?,updated_at=? WHERE account_id=? AND product_id=?').run(p.status,now(),aid,pid);
      const error=new AppError(onSaleOnly?'该商品不是本店可售商品，不能发送卡片。':'微信未返回可核实的本店商品资料。');error.permanent=true;if(p&&String(p.product_id)===pid&&Number.isInteger(p.status)&&p.status!==5)error.productStatus=p.status;throw error;
    }
    const value={id:pid,title:p.title.trim().slice(0,300),sku:String(p.spu_code||'').slice(0,100),thumb:safeProductThumb(p.head_imgs?.[0]),status:p.status,accountId:aid};
    let stockResponse,stockError;
    if(inventory&&p.status===5){
      try{stockResponse=await productApi(aid,'stock/batchget',{product_id:[pid],stock_type:0});}
      catch{stockError=true;}
      assertCurrent();
    }
    const fetchedAt=now(),officialProductEvidence=formatOfficialProductEvidence({accountId:aid,verifiedAccountId:aid,nativeProductId:pid,product:p,dataType:1,fetchedAt,...(inventory?{stockResponse,stockError}: {})});
    value.checkedAt=fetchedAt;
    if(includeDetails)value.details=projectProductDetails({accountId:aid,nativeProductId:pid,product:p,fetchedAt});
    if(officialProductEvidence){value.officialProduct={accountId:aid,nativeProductId:pid,title:value.title,sku:value.sku,status:5,dataType:1,fetchedAt};value.officialProductEvidence=officialProductEvidence;}
    if(persist)db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?) ON CONFLICT(account_id,product_id) DO UPDATE SET title=excluded.title,sku=excluded.sku,thumb=excluded.thumb,status=excluded.status,updated_at=excluded.updated_at').run(aid,pid,value.title,value.sku,value.thumb,value.status,now());
    // A scan persists in its own fenced transaction. It must still reject a
    // result superseded by a newer interactive read or listing notification.
    Object.defineProperty(value,'isCurrent',{value:isCurrent});
    return value;
  }
  const verifyProduct=(aid,input)=>readProduct(aid,input,{onSaleOnly:true});
  async function listProducts(aid,nextKey=''){
    if(typeof nextKey!=='string'||nextKey.length>3000)fail('商品分页参数无效。');
    const result=await productApi(aid,'list/get',{status:5,page_size:10,...(nextKey?{next_key:nextKey}:{})});
    if(!Array.isArray(result.product_ids))fail('微信商品列表格式无效。');
    const items=[];
    for(let i=0;i<Math.min(result.product_ids.length,10);i+=3){
      const rows=await Promise.allSettled(result.product_ids.slice(i,i+3).map(pid=>verifyProduct(aid,pid)));
      for(const row of rows)if(row.status==='fulfilled')items.push(row.value);
    }
    if(result.product_ids.length&&!items.length)fail('商品详情读取失败，请检查微信商品权限或稍后重试。');
    return {items,nextKey:result.next_key||'',total:result.total_num||0};
  }
  const catalog=createProductCatalog({db,fetchImpl,fetchPage:(aid,next)=>productApi(aid,'list/get',{status:5,page_size:30,...(next?{next_key:next}:{})}),fetchProduct:(aid,pid)=>readProduct(aid,pid,{onSaleOnly:true,persist:false})});
  async function checkRelay(aid) {
    ensure(aid);
    try {
      db.prepare('UPDATE wechat_connections SET relay_ok=0 WHERE account_id=?').run(aid);
      const pulled = await relay(aid, '/relay/pull');
      if (!Array.isArray(pulled.items)) fail('公网中继服务返回格式不正确。');
      if(pulled.capacity?.accepting===false)fail('公网回调服务的磁盘空间或队列容量不足，请先恢复接收能力。');
      db.prepare("UPDATE wechat_connections SET relay_ok=1,verified_at=?,last_error='' WHERE account_id=?").run(verified(aid,pulled.verifiedAt), aid);
      return describe(aid);
    } catch (error) { db.prepare('UPDATE wechat_connections SET last_error=? WHERE account_id=?').run(safeError(error), aid); throw error; }
  }
  async function check(aid) {
    ensure(aid);db.prepare('UPDATE wechat_connections SET credential_ok=0 WHERE account_id=?').run(aid);
    try {await token(aid);db.prepare('UPDATE wechat_connections SET credential_ok=1 WHERE account_id=?').run(aid);return await checkRelay(aid);}
    catch(error){db.prepare('UPDATE wechat_connections SET last_error=? WHERE account_id=?').run(safeError(error),aid);throw error;}
  }
  function enable(aid, enabled) {
    const config = ensure(aid);
    if (typeof enabled !== 'boolean') fail('请提供有效的接待开关。');
    if (enabled && (!config.credential_ok || !config.relay_ok || !config.verified_at)) fail('请先完成凭据验证、公网回调连通检查及微信后台的消息推送验证。');
    db.prepare('UPDATE wechat_connections SET enabled=? WHERE account_id=?').run(+enabled, aid); revision++;
    if (!enabled) cancelQueued(aid);
    event(db, 'channel', enabled ? '启用微信小店真实接待；需保持本机服务及人工工作台在线' : '暂停微信小店自动接待，保留已接收消息');
    return describe(aid);
  }
  function remote(cid) { return db.prepare('SELECT * FROM wechat_buyers WHERE conversation_id=?').get(cid); }
  function updateMeta(mid, changes) {
    const row = db.prepare('SELECT meta FROM messages WHERE id=?').get(mid);
    db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({ ...metadata(row), ...changes }), mid);
  }
  function cancelQueued(aid, cid) {
    const rows = db.prepare("SELECT id,message_id FROM wechat_outbox WHERE account_id=? AND status='queued'" + (cid ? ' AND conversation_id=?' : '')).all(...(cid ? [aid, cid] : [aid]));
    for (const row of rows) { db.prepare("UPDATE wechat_outbox SET status='cancelled' WHERE id=?").run(row.id); updateMeta(row.message_id, { delivery: 'cancelled' }); }
  }
  function enqueue(cid, role, text, meta = {}) {
    const buyer = remote(cid); if (!buyer || !get(buyer.account_id)?.enabled) fail('这家微信小店的真实接待尚未启用。');
    const ownTransaction = !db.isTransaction;
    if (ownTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      const mid = message(cid, role, text, { ...meta, remote: true, delivery: 'queued',...(role==='human'?{sendCancellationVersion:1}:{}) });
      const payload = { content: outgoingText(text,meta.quote), attachments: (meta.attachments || []).slice(0, 1), images: (meta.images || []).map(image => image.id), productCard:meta.productCard||null,...(Object.hasOwn(meta,'productCards')?{productCards:meta.productCards}:{}),...(role==='human'?{sendCancellationVersion:1}:{}) };
      db.prepare("INSERT INTO wechat_outbox(id,account_id,conversation_id,message_id,open_id,kind,payload,reply_to,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(mid, buyer.account_id, cid, mid, buyer.open_id, role === 'human' ? 'human' : meta.action === 'handoff' ? 'wait' : 'ai', JSON.stringify(payload), meta.replyTo || null, 'queued', now());
      touch(cid); if (ownTransaction) db.exec('COMMIT'); return mid;
    } catch (error) { if (ownTransaction) db.exec('ROLLBACK'); throw error; }
  }
  function takeover(cid) { const buyer = remote(cid); if (buyer) { cancelQueued(buyer.account_id, cid); clearTimeout(deferred.get(cid)); deferred.delete(cid); } }
  function cancelMessage(cid,mid,actor){const result=cancelUnsubmittedHumanMessage({db,cid,mid,actor,buyer:remote(cid),isDeliveryActive:deliveryWorkers.has(cid),clock});if(!result.alreadyCancelled)touch(cid);return result;}
  function cancelSoftWaits(cid, history) {
    const rows=db.prepare("SELECT o.id,o.message_id,o.reply_to,m.meta FROM wechat_outbox o JOIN messages m ON m.id=o.message_id WHERE o.conversation_id=? AND o.kind='wait' AND o.status='queued'").all(cid);
    for(const row of rows){
      const index=history.findIndex(m=>m.id===row.reply_to);
      const handled=history.findLastIndex(m=>m.role==='human'||m.role==='system');
      if(!isBlockingHandoff(metadata(row),history[index]?.body||'',history.slice(handled+1,Math.max(handled+1,index)))){
        cancelDelivery(row);
        updateMeta(row.message_id,{handoffBlocking:false});
      }
    }
  }
  function waitForHuman(cid, replyTo, result) {
    const buyerText=db.prepare("SELECT body FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(cid)?.body||'';
    const language=replyLanguage(buyerText);
    if(!String(result.mode||'').startsWith('fixed')&&!result.fixedReplyId)result={...result,language,reply:localizedWait(result.handoffCategory||'manual',language,clock())};
    const prior = db.prepare("SELECT meta,created_at FROM messages WHERE conversation_id=? AND role IN ('assistant','human','system') ORDER BY rowid DESC LIMIT 1").get(cid);
    const previous = metadata(prior);
    if (previous.action === 'handoff' && ['queued', 'sent'].includes(previous.delivery) && previous.handoffCategory === result.handoffCategory && isBlockingHandoff(previous)===isBlockingHandoff(result)) {
      const sentAt = Date.parse(previous.sentAt || prior.created_at);
      if (previous.delivery === 'queued' || !Number.isFinite(sentAt) || Date.now() - sentAt < 60_000) return;
    }
    enqueue(cid, 'assistant', result.reply, { ...result, replyTo });
  }
  function ingest(aid, value) {
    const config = get(aid);
    if(value.Event==='product_spu_listing'){
      if(value.MsgType!=='event')return;
      account(aid);
      const data=value.ProductSpuListing||{},eventTime=Number(value.CreateTime);
      const productId=typeof data.product_id==='string'&&/^[0-9]{1,32}$/.test(data.product_id)?data.product_id:null;
      const result=catalog.invalidate(aid,{productId,status:data.status,eventTime:Number.isSafeInteger(eventTime)&&eventTime>0&&eventTime<=Date.now()/1000+300?eventTime:null});
      if(result.accepted){
        if(productId){const key=aid+':'+productId,next=(productReads.get(key)||0)+1;productReads.set(key,next);productSettled.set(key,next);}
        else for(const [key,revision] of productReads)if(key.startsWith(aid+':')){productReads.set(key,revision+1);productSettled.set(key,revision+1);}
        clearTimeout(catalogRefreshTimers.get(aid));
        const refreshTimer=setTimeout(()=>{catalogRefreshTimers.delete(aid);if(!stopped)catalog.start(aid);},500);refreshTimer.unref();catalogRefreshTimers.set(aid,refreshTimer);
      }
      return;
    }
    if (value.Event !== 'commkf_send_msg_to_kf') return;
    if (value.msg_event === 'EVENT_TYPE_EVALUATE_RESULT') return;
    if (value.msg_event !== 'EVENT_TYPE_SEND_MSG') fail('收到尚未识别的客服事件，原始加密消息仍保留在中继；请先核实真实回调格式。');
    if (typeof value.FromUserName !== 'string' || !value.FromUserName || value.FromUserName.length > 128 || value.FromUserName === value.ToUserName) return;
    if (typeof value.msg_id !== 'string' || !value.msg_id || value.msg_id.length > 100) fail('客服消息缺少字符串格式的 msg_id；为防精度丢失，请检查平台回调。');
    if (db.prepare('SELECT 1 FROM wechat_received WHERE account_id=? AND msg_id=?').get(aid, value.msg_id)) return;
    if (db.prepare('SELECT 1 FROM wechat_sent WHERE account_id=? AND msg_id=?').get(aid, value.msg_id)) return;
    let buyer = db.prepare('SELECT * FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid, value.FromUserName);
    const created = Number(value.CreateTime);
    if (!Number.isSafeInteger(created) || created <= 0 || created > Date.now() / 1000 + 300) fail('客服消息时间格式无效。');
    const translated = value.msg_type === 'voice' && value.voice?.translation_succ === true;
    const text = value.msg_type === 'text' ? value.text?.content : value.msg_type === 'reference' ? value.reference?.content : translated ? value.voice?.translated_msg : null;
    const knownText = typeof text === 'string' && !!text.trim() && text.length <= 6000;
    const body = knownText ? text : value.msg_type === 'product_share' ? `[商品卡片] ${String(value.product_share?.product_id || '').slice(0, 100)}` : value.msg_type === 'order_share' ? '[买家发送了订单卡片]' : `[买家发送了${({ image: '图片', voice: '语音', video: '视频', file: '文件' })[value.msg_type] || '待人工查看的消息'}]`;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO wechat_received VALUES (?,?,?)').run(aid, value.msg_id, now());
      if (!buyer) {
        const cid = id();
        db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid, '微信买家 · ' + value.FromUserName.slice(-6), null, 'seat-presale', config.enabled ? 'ai' : 'human', 0, now());
        db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid, aid);
        db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?,?,?)').run(aid, value.FromUserName, cid, created, 0);
        buyer = remote(cid);
      } else if (created >= buyer.last_buyer_time) db.prepare('UPDATE wechat_buyers SET last_buyer_time=?,sent_count=0 WHERE account_id=? AND open_id=?').run(created, aid, value.FromUserName);
      const history = db.prepare('SELECT id,role,body,meta FROM messages WHERE conversation_id=? ORDER BY rowid').all(buyer.conversation_id);
      cancelSoftWaits(buyer.conversation_id,history);
      const media = value.image?.cos_url || value.video?.cos_url || value.file?.cos_url;
      let mediaUrl;
      try { const url = new URL(media); if (url.protocol === 'https:' && url.hostname === 'channels.weixin.qq.com' && url.pathname === '/shop/commkf/downloadmedia' && !url.username && !url.password) mediaUrl = url.href; } catch {}
      let productMatch = knownText ? matchProductReference(db, text) : null;
      if(value.msg_type==='product_share'){
        const mapped=db.prepare("SELECT DISTINCT s.product_id FROM training_samples s JOIN training_sample_actions a ON a.sample_id=s.id JOIN products p ON p.id=s.product_id, json_each(a.actions) j WHERE s.status='approved' AND s.route IS NULL AND s.account_id=? AND p.status='active' AND json_extract(j.value,'$.type')='product' AND json_extract(j.value,'$.id')=?").all(aid,String(value.product_share?.product_id||''));
        if(mapped.length===1)productMatch={status:'matched',productId:mapped[0].product_id,reason:'已审核的本店商品卡片关联'};
      }
      const mid = message(buyer.conversation_id, 'buyer', body, { remote: true, wechatMsgId: value.msg_id, wechatBuyerTime:created, msgType: value.msg_type,...buyerEventContext(value),...(value.msg_type==='voice'?{voice:{transcribed:!!translated,transcript:translated?text:'',durationSeconds:Math.max(0,Number(value.voice?.play_length)||0)/1000}}:{}), ...(productMatch ? { productMatch } : {}), ...(mediaUrl ? { mediaUrl } : {}) });
      if (productMatch) db.prepare('UPDATE conversations SET product_id=? WHERE id=?').run(productMatch.productId ?? null, buyer.conversation_id);
      touch(buyer.conversation_id);
      db.prepare('UPDATE wechat_connections SET received_at=? WHERE account_id=?').run(now(), aid);
      const c = conversation(buyer.conversation_id);
      if (config.enabled && c.mode === 'ai') {
        const currentMessages=[db.prepare('SELECT id,role,body,meta FROM messages WHERE id=?').get(mid)],topicOptions={question:body,currentMessages,accountId:aid,mode:c.mode};
        const pendingCategory=pendingRequiredCategory(c.id,topicOptions);
        const addressGuidance=!pendingCategory&&canReadOnlyAddressGuidance({...topicOptions,history,conversationId:c.id,fallbackProductId:c.product_id});
        const category = (!addressGuidance&&immediateHandoffCategory(body, receptionTopicHistory(body,history,topicOptions))) || pendingCategory;
        if (category) waitForHuman(c.id, mid, { ...requiredHandoffResult(category),handoffBlocking:true });
        else if(knownText||value.msg_type==='product_share'&&buyerEventContext(value).productCard?.id||value.msg_type==='order_share'&&buyerEventContext(value).orderCard?.id||value.msg_type==='image'&&mediaUrl&&canUnderstandImages())schedule(c.id);
        else waitForHuman(c.id, mid, { ...requiredHandoffResult('manual'), reason: '商品关联或消息附件需要人工核实。' });
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function schedule(cid) {
    clearTimeout(deferred.get(cid));
    const timer = setTimeout(() => { deferred.delete(cid); generate(cid).catch(() => {}); }, debounceMs); timer.unref(); deferred.set(cid, timer);
  }
  async function generate(cid) {
    if (stopped || generating.has(cid)) return;
    const c = conversation(cid), buyer = remote(cid), config = get(buyer.account_id);
    if (!config.enabled || c.mode !== 'ai' || !c.enabled) return;
    const history = db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid').all(cid).filter(m => {
      const meta=metadata(m);
      // A superseded soft wait still marks the end of its question; it must not
      // make the old question part of a new fixed-reply lookup.
      return meta.delivery!=='cancelled'||meta.action==='handoff'&&meta.handoffBlocking===false;
    });
    const last = history.filter(m => m.role === 'buyer').at(-1); if (!last) return;
    const previous = history.findLast(m => ['assistant', 'human', 'system'].includes(m.role));
    if (metadata(previous).replyTo === last.id) return;
    const boundary = history.findLastIndex(m => ['assistant', 'human', 'system'].includes(m.role));
    const question = history.slice(boundary + 1).filter(m => m.role === 'buyer').map(m => m.body).join('\n').slice(-6000);
    if (!question.trim()) return;
    const allowCalmFallback=isEmotionOnlyMessage(question)&&!history.slice(boundary+1).some(m=>m.role==='buyer'&&['image','product_share','order_share','video','file'].includes(metadata(m).msgType))&&!/(?:https?:\/\/|www\.)/i.test(question);
    const allowDialogueFallback=conversationHints(question).canHandleOffTopic&&!history.slice(boundary+1).some(m=>m.role==='buyer'&&['image','product_share','order_share','video','file'].includes(metadata(m).msgType));
    const topicOptions={question,currentMessages:history.slice(boundary+1),accountId:buyer.account_id,mode:c.mode};
    const topicHistory=receptionTopicHistory(question,history.slice(0,boundary+1),topicOptions);
    const requiredCategory=pendingRequiredCategory(cid,topicOptions);
    if (requiredCategory) {
      waitForHuman(cid, last.id, {...requiredHandoffResult(requiredCategory),handoffBlocking:true});
      return;
    }
    const fallbackCategory=requiredHandoffCategory(question,topicHistory)||'manual';
    const startEpoch = getEpoch(), startRevision = revision; generating.add(cid);
    try {
      let result = await preview({ question, fallbackProductId: c.product_id, history: history.slice(0,boundary+1),currentMessages:history.slice(boundary+1),conversationId:cid,voiceInput:metadata(last).msgType==='voice', requiredCategory, accountId: buyer.account_id });
      const current = conversation(cid);
      if (stopped || !get(buyer.account_id)?.enabled || current.mode !== 'ai' || !current.enabled) return;
      if (current.version !== c.version || getEpoch() !== startEpoch || revision !== startRevision) { schedule(cid); return; }
      if(result.productMatch)db.prepare('UPDATE conversations SET product_id=? WHERE id=?').run(result.productMatch.status==='matched'?result.productMatch.productId:null,cid);
      if (result.action === 'review') result = { ...requiredHandoffResult(fallbackCategory), reason: '当前回答仍需人工审核。' };
      if (allowCalmFallback && result.action === 'handoff'&&!result.handoffBlocking&&!['invoice','after-sales'].includes(result.handoffCategory)) result = calmReply();
      if (result.action === 'handoff') waitForHuman(cid, last.id, result);
      else enqueue(cid, 'assistant', result.reply, { ...result, ...(result.quoteLatest?{quote:messageQuote(db,cid,last.id)}:{}), replyTo: last.id, sourceEpoch: startEpoch });
    } catch(error) {
      if (!stopped && get(buyer.account_id)?.enabled && conversation(cid).mode === 'ai') {
        if (conversation(cid).version !== c.version) { schedule(cid); return; }
        if (allowCalmFallback) enqueue(cid,'assistant',calmReply().reply,{...calmReply(),replyTo:last.id,sourceEpoch:startEpoch});
        else if(allowDialogueFallback&&!immediateHandoffCategory(question,topicHistory)){const reply=offTopicFallback(replyLanguage(question,topicHistory));enqueue(cid,'assistant',reply.reply,{...reply,mode:'rule',replyTo:last.id,sourceEpoch:startEpoch});}
        else waitForHuman(cid, last.id, { ...requiredHandoffResult(fallbackCategory), reason: error instanceof AppError?error.message:'自动回复暂时失败，请人工处理。' });
      }
    } finally {
      generating.delete(cid);
      if (!stopped && conversation(cid).version !== c.version && !db.prepare("SELECT 1 FROM wechat_outbox WHERE conversation_id=? AND reply_to=?").get(cid, last.id)) schedule(cid);
    }
  }
  async function sendApi(aid, payload, form = false, guard = () => true, beforeSend = () => {}) {
    const access = await token(aid);
    if (!guard()) { const error = new AppError('会话状态已变更，已停止本次发送。',409); error.cancelled = true; throw error; }
    beforeSend();
    const result = await request(`https://api.weixin.qq.com/channels/ec/commkf/${form ? 'cosupload' : 'sendmsg'}?access_token=${encodeURIComponent(access)}`, { method: 'POST', ...(form ? { body: payload } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) });
    if (result.errcode !== 0) {
      if ([40001, 40014, 42001].includes(result.errcode)) tokens.delete(aid);
      throw wechatMessageError(result.errcode,{stage:form?'upload':'send'});
    }
    return result;
  }
  async function deliver(row) {
    const c = conversation(row.conversation_id), payload = JSON.parse(row.payload);
    let blockingWait=false;
    const waitMeta=row.kind==='wait'?metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id)):null;
    if(waitMeta){
      const history=db.prepare('SELECT id,role,body FROM messages WHERE conversation_id=? ORDER BY rowid').all(c.id);
      const triggerIndex=history.findIndex(m=>m.id===row.reply_to),handled=history.findLastIndex(m=>m.role==='human'||m.role==='system');
      blockingWait=isBlockingHandoff(waitMeta,history[triggerIndex]?.body||'',history.slice(handled+1,Math.max(handled+1,triggerIndex)));
    }
    const supersededSoftWait=()=>row.kind==='wait'&&!blockingWait&&(
      db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(row.id)?.status==='cancelled'||
      db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(c.id)?.id!==row.reply_to
    );
    const last = db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(c.id);
    if (!get(row.account_id)?.enabled || (row.kind === 'ai' && (c.mode !== 'ai' || !c.enabled || last?.id !== row.reply_to))) {
      cancelDelivery(row); return;
    }
    const parts = payload.content ? [{ request_id: row.id, open_id: row.open_id, msg_type: 'text', text: { content: payload.content } }] : [];
    const images = [...(payload.attachments || []).map(image => ({ id: image.id, source: 'knowledge' })), ...(payload.images || []).map(id => ({ id, source: 'chat' }))];
    const multiCards=Object.hasOwn(payload,'productCards');
    const productCards=multiCards?(Array.isArray(payload.productCards)?payload.productCards:[]):payload.productCard?[payload.productCard]:[];
    const outboundMeta=metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id));
    const invalidCards=multiCards&&(!Array.isArray(payload.productCards)||productCards.length>MAX_RECOMMENDATION_LIMIT||!!payload.productCard)
      ||outboundMeta.mode==='stock-shopping'&&outboundMeta.action==='answer'&&(!multiCards||!productCards.length)
      ||productCards.some(card=>typeof card?.id!=='string'||!/^\d{1,32}$/.test(card.id)||(multiCards?card.accountId!==row.account_id:card.accountId&&card.accountId!==row.account_id))
      ||new Set(productCards.map(card=>card.id)).size!==productCards.length;
    const cardPartOffset=parts.length+images.length;
    const imageChangedReason='官方尺码表图片或商品资料已变更，本次回复未发送，请刷新商品资料后重试。';
    let imageGuardBlocked=false;
    // Send-window and reply-count eligibility are decided by the platform.
    // Local buyer timestamps/counters are bookkeeping, not send permissions.
    const guard = () => {
      if (stopped || !get(row.account_id)?.enabled || db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(row.id)?.status !== 'queued') return false;
      if(invalidCards||productCards.some((card,index)=>cardPartOffset+index>=(payload.deliveredParts||0)&&db.prepare('SELECT status FROM wechat_products WHERE account_id=? AND product_id=?').get(row.account_id,card.id)?.status!==5))return false;
      // A cached platform URL is not approval. Revalidate knowledge before
      // upload and each send, including retries and token-refresh awaits.
      if(images.some(item=>item.source==='knowledge'&&!readKnowledgeImage(item.id,row.account_id)))return false;
      if((payload.images||[]).some(id=>!canDeliverImage(id,row.account_id))){imageGuardBlocked=true;return false;}
      if(row.kind==='human'&&!canDeliverHuman(c.id,metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id)).senderUserId))return false;
      if (row.kind !== 'ai') return true;
      const current = conversation(c.id), latestBuyer = db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(c.id);
      const meta = metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id));
      return current.mode === 'ai' && current.enabled && latestBuyer?.id === row.reply_to && meta.sourceEpoch === getEpoch();
    };
    try {
      if(invalidCards){failed(row,'推荐商品卡的店铺、编号或数量无效，本次未发送。');return;}
      let validImages=false;
      try{validImages=await validateImagesForDelivery(payload.images||[],row.account_id);}catch{}
      if(!validImages){cancelDelivery(row,imageChangedReason);return;}
      if(!guard()){cancelDelivery(row,imageGuardBlocked?imageChangedReason:undefined);return;}
      for (const [index, attachment] of images.entries()) {
        const assetKind=attachment.source==='chat'?(db.prepare('SELECT kind FROM chat_images WHERE id=?').get(attachment.id)?.kind||'image'):'image',kind=['audio','video'].includes(assetKind)?'file':assetKind;
        const legacyKey = attachment.source + ':' + attachment.id, key=legacyKey+':'+kind;
        // Old video uploads belong to msg_type=video. A file message needs a
        // fresh file upload, including when retrying a failed pre-upgrade send.
        let cosUrl = payload.mediaUrls?.[key] || (assetKind!=='video'?payload.mediaUrls?.[legacyKey]:null) || (attachment.source === 'knowledge' ? payload.cosUrl : null);
        if (!cosUrl) {
          const image = attachment.source === 'chat'
            ? db.prepare('SELECT image,mime_type,kind,name FROM chat_images WHERE id=?').get(attachment.id)
            : readKnowledgeImage(attachment.id,row.account_id);
          if (!image) { failed(row, '商品图片资料已变更，请人工核实后回复。'); return; }
          if(image.image.length>WECHAT_MEDIA_BYTES){failed(row,'微信平台每个附件最大30MB，请压缩后重新选择。');return;}
          const extension = ({ 'image/png':'png', 'image/jpeg':'jpg', 'image/gif':'gif', 'image/webp':'webp' })[image.mime_type] || 'png';
          // The merchant integration guide does not support sending native
          // video/voice messages. Keep MP4 preview locally and send the real
          // bytes through its supported file message instead.
          const form = new FormData(); form.append('open_id', row.open_id); form.append('msg_type', ['audio','video'].includes(image.kind)?'file':image.kind||'image'); form.append('file', new Blob([image.image], { type: image.mime_type }), image.name||'reply-image.' + extension);
          const upload = await sendApi(row.account_id, form, true, guard);
          if (typeof upload.cos_url !== 'string' || !upload.cos_url.startsWith('https://')) fail('微信未返回有效的图片地址。');
          cosUrl = upload.cos_url; payload.mediaUrls = { ...payload.mediaUrls, [key]: cosUrl };
          db.prepare('UPDATE wechat_outbox SET payload=? WHERE id=?').run(JSON.stringify(payload), row.id);
        }
        parts.push({ request_id: row.id + '-image' + (index ? '-' + index : ''), open_id: row.open_id, msg_type: kind, [kind]: { cos_url: cosUrl } });
      }
      for(const [productIndex,requestedCard]of productCards.entries()){
        const partIndex=parts.length,alreadySent=partIndex<(payload.deliveredParts||0);
        const meta=metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id));
        if(alreadySent&&meta.mode==='stock-shopping'){
          parts.push({request_id:row.id+'-product-'+productIndex,open_id:row.open_id,msg_type:'product_share',product_share:{product_id:requestedCard.id}});continue;
        }
        const startedAt=clock(),card=meta.mode==='stock-shopping'?await readProduct(row.account_id,requestedCard.id,{onSaleOnly:true,inventory:true}):await verifyProduct(row.account_id,requestedCard.id);
        if(meta.mode==='stock-shopping'){
          const stock=meta.stockRecommendation,expected=stock?.items?.[productIndex];
          const verified=verifyStockShoppingCard({card,accountId:row.account_id,nativeProductId:requestedCard.id,intent:stock?.intent,startedAt,clock});
          const skuLabel=sku=>JSON.stringify((Array.isArray(sku?.attrs)?sku.attrs:[]).map(attr=>[attr.name,attr.value]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
          if(stock?.verified!==true||stock.items?.length!==productCards.length||expected?.nativeProductId!==requestedCard.id||card.title!==requestedCard.title||!verified.valid
            ||!Array.isArray(expected.matchingSkuIds)||!expected.matchingSkuIds.length||expected.matchingSkuIds.some(id=>!verified.matchingSkuIds.includes(id))
            ||!Array.isArray(expected.matchingSkus)||expected.matchingSkus.some(sku=>!verified.matchingSkus.some(current=>current.id===sku.id&&skuLabel(current)===skuLabel(sku)))){
            cancelDelivery(row,'推荐商品的库存、现货规格或资料已变化，已停止发送旧推荐，将重新查询。');return;
          }
        }
        if(meta.mode==='screenshot-product-match'){
          const candidate=meta.imageProductCandidate;
          if(!candidate||candidate.accountId!==row.account_id||candidate.nativeProductId!==card.id||candidate.title!==card.title
            ||!safeProductThumb(candidate.thumb)||safeProductThumb(candidate.thumb)!==safeProductThumb(card.thumb)){
            cancelDelivery(row,'商品图片或名称已变化，已停止发送旧候选，将重新识别截图。');return;
          }
        }
        if(meta.mode==='product-recommendation'&&meta.officialRecommendation===true){
          const verified=verifiedProductRecommendation(card,row.account_id,requestedCard.id,startedAt,clock(),meta.recommendation);
          if(!verified.facts){
            const down=['羽绒服','羽絨服'].includes(meta.recommendation?.category);
            const error=new AppError(down?'推荐商品的填充资料或在售状态已变化，需人工重新核实。':'推荐商品的分类、长度或在售状态已变化，需人工重新核实。',409);error.permanent=true;throw error;
          }
          const styling=meta.recommendation?.styling;
          if(styling?.selectedSignature&&stylingProductSignature(card)!==styling.selectedSignature){
            const error=new AppError('搭配商品的图片或款式资料已变化，需要重新比较后再发送。',409);error.permanent=true;throw error;
          }
        }
        parts.push({request_id:row.id+'-product'+(multiCards?'-'+productIndex:''),open_id:row.open_id,msg_type:'product_share',product_share:{product_id:requestedCard.id}});
      }
      // Recheck after upload/token awaits; a new buyer message or takeover invalidates an unsent AI answer.
      const latest = db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(c.id);
      if (row.kind === 'ai' && (conversation(c.id).mode !== 'ai' || latest?.id !== row.reply_to || !get(row.account_id)?.enabled)) { cancelDelivery(row); return; }
      for (let index = payload.deliveredParts || 0; index < parts.length; index++) {
        const refreshWait=()=>{
          if(index!==0||row.kind!=='wait'||String(waitMeta.mode||'').startsWith('fixed')||waitMeta.fixedReplyId||parts[index].msg_type!=='text'||payload.waitRequestStarted||row.attempts>0)return;
          // Render after token/upload awaits so a queued wait cannot retain
          // yesterday's night notice when it finally leaves after 08:00.
          const reply=localizedWait(waitMeta.handoffCategory||'manual',waitMeta.language||'zh',clock());
          const content=outgoingText(reply,waitMeta.quote);
          // Once a request may have left, retries must retain its exact body
          // and request_id, even if the clock crosses an office-hours boundary.
          payload.waitRequestStarted=true;
          payload.content=content;parts[index].text.content=content;
          db.prepare('UPDATE messages SET body=? WHERE id=?').run(reply,row.message_id);
          updateMeta(row.message_id,{reply});
          db.prepare('UPDATE wechat_outbox SET payload=? WHERE id=?').run(JSON.stringify(payload),row.id);
        };
        const beforeSend=()=>{
          refreshWait();
          // Persist before the HTTP request. A crash or timeout cannot turn
          // a possibly submitted message back into a cancellable queue item.
          payload.sendAttemptStarted=true;
          db.prepare('UPDATE wechat_outbox SET payload=? WHERE id=?').run(JSON.stringify(payload),row.id);
          const currentMeta=metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id));
          if(!currentMeta.sendAttemptStartedAt)updateMeta(row.message_id,{sendAttemptStartedAt:new Date(clock()).toISOString()});
        };
        const sent = await sendApi(row.account_id, parts[index], false, guard,beforeSend);
        if (typeof sent.msg_id === 'string'&&sent.msg_id&&sent.msg_id.length<=100){
          db.prepare('INSERT OR IGNORE INTO wechat_sent VALUES (?,?)').run(row.account_id, sent.msg_id);
          const currentMeta=metadata(db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id));
          const receipt={msgId:sent.msg_id,kind:parts[index].msg_type};
          const attachment=images[index-(payload.content?1:0)];
          if(attachment&&index>=(payload.content?1:0)&&index<cardPartOffset){receipt.assetId=attachment.id;receipt.assetSource=attachment.source;}
          const receipts=Array.isArray(currentMeta.wechatSentParts)?currentMeta.wechatSentParts.filter(part=>part&&typeof part.msgId==='string'&&part.msgId!==sent.msg_id):[];
          updateMeta(row.message_id,{wechatSentParts:[...receipts,receipt].slice(-16)});
        }
        payload.deliveredParts = index + 1;
        db.prepare('UPDATE wechat_outbox SET payload=? WHERE id=?').run(JSON.stringify(payload), row.id);
        db.prepare('UPDATE wechat_buyers SET sent_count=sent_count+1 WHERE conversation_id=?').run(c.id);
      }
      const superseded=supersededSoftWait();
      db.prepare("UPDATE wechat_outbox SET status='sent' WHERE id=?").run(row.id); updateMeta(row.message_id, { delivery: 'sent', sentAt: now(),...(superseded?{action:'superseded',originalAction:waitMeta.action,handoffBlocking:false}:{}) });
      db.prepare("UPDATE wechat_connections SET sent_at=?,last_error='' WHERE account_id=?").run(now(), row.account_id);
      if (row.kind === 'wait'&&!superseded) {event(db, 'handoff', '微信等候提示已发出，请人工接管');onHandoff(c.id);}
    } catch (error) {
      if (error.cancelled) { cancelDelivery(row,imageGuardBlocked?imageChangedReason:undefined); return; }
      if (supersededSoftWait()) { cancelDelivery(row); return; }
      if (error.permanent || row.attempts >= 4) failed(row, safeError(error),error);
      else db.prepare('UPDATE wechat_outbox SET attempts=attempts+1,retry_at=? WHERE id=?').run(Date.now() + 2000 * 2 ** row.attempts, row.id);
    }
  }
  function failed(row, reason,error={}) {
    db.prepare("UPDATE wechat_outbox SET status='failed' WHERE id=?").run(row.id);
    updateMeta(row.message_id, { delivery: 'failed', action: 'handoff', reason: '发送失败：' + reason,...(error.wechatCode?{wechatCode:error.wechatCode}:{}),...(error.wechatStage?{wechatStage:error.wechatStage}:{}),...(error.deliveryBlock?{deliveryBlock:error.deliveryBlock}:{}) });
    db.prepare('UPDATE wechat_connections SET last_error=? WHERE account_id=?').run(reason, row.account_id);
    event(db, 'handoff', '微信回复发送失败，请人工核对');
    onHandoff(row.conversation_id);
  }
  function cancelDelivery(row,reason) {
    db.prepare("UPDATE wechat_outbox SET status='cancelled' WHERE id=?").run(row.id);
    updateMeta(row.message_id, { delivery: 'cancelled',...(reason?{reason}:{}) });
    if (row.kind === 'ai' && conversation(row.conversation_id).mode === 'ai' && get(row.account_id)?.enabled) schedule(row.conversation_id);
  }
  async function sync() {
    if (running || stopped) return running;
    running = (async () => {
      for (const config of db.prepare("SELECT * FROM wechat_connections WHERE relay_url!=''").all()) {
        if (!secrets[config.account_id]) continue;
        try {
          const pulled = await relay(config.account_id, '/relay/pull');
          if (!Array.isArray(pulled.items) || pulled.items.length > 20) fail('公网中继返回格式无效。');
          if(pulled.capacity?.accepting===false)db.prepare('UPDATE wechat_connections SET last_error=? WHERE account_id=?').run('回调服务器空间或队列容量不足，暂时无法接收新推送。',config.account_id);
          else if(config.last_error==='回调服务器空间或队列容量不足，暂时无法接收新推送。')db.prepare("UPDATE wechat_connections SET last_error='' WHERE account_id=?").run(config.account_id);
          db.prepare('UPDATE wechat_connections SET relay_ok=1,verified_at=? WHERE account_id=?').run(verified(config.account_id,pulled.verifiedAt), config.account_id);
          for (const item of pulled.items) {
            if (stopped) return;
            try {
              if (!checkSignature(new URLSearchParams(item.query), secrets[config.account_id].callbackToken, item.envelope?.Encrypt)) fail('消息签名校验失败，未确认删除远端消息。');
              const value = decryptEvent(item.envelope.Encrypt, secrets[config.account_id].aesKey, config.app_id);
              const raw = JSON.stringify(value), fingerprint = createHash('sha256').update(raw).digest('hex');
              db.prepare("INSERT OR IGNORE INTO wechat_callbacks VALUES (?,?,?,'received',?)").run(config.account_id, fingerprint, raw, now());
              ingest(config.account_id, value);
              db.prepare("UPDATE wechat_callbacks SET status='processed' WHERE account_id=? AND fingerprint=?").run(config.account_id, fingerprint);
              await relay(config.account_id, '/relay/ack', { ids: [item.id] });
            } catch (error) { if (!stopped) db.prepare('UPDATE wechat_connections SET last_error=? WHERE account_id=?').run(safeError(error), config.account_id); }
          }
        } catch (error) { if (!stopped) db.prepare('UPDATE wechat_connections SET relay_ok=0,last_error=? WHERE account_id=?').run(safeError(error), config.account_id); }
      }
    })();
    try { await running; } finally { running = null; }
    for(const {conversation_id:cid} of db.prepare("SELECT DISTINCT conversation_id FROM wechat_outbox WHERE status='queued' ORDER BY rowid LIMIT 20").all()){
      if(stopped||deliveryWorkers.size>=4)break;
      if(deliveryWorkers.has(cid))continue;
      const work=(async()=>{
        for(let n=0;n<20&&!stopped;n++){
          const row=db.prepare("SELECT * FROM wechat_outbox WHERE conversation_id=? AND status='queued' ORDER BY rowid LIMIT 1").get(cid);
          if(!row||row.retry_at>Date.now())break;
          await deliver(row);
        }
      })().finally(()=>deliveryWorkers.delete(cid));
      deliveryWorkers.set(cid,work);
    }
    await Promise.allSettled([...deliveryWorkers.values()]);
  }
  // An unsent AI answer must be regenerated against current facts after a process restart.
  for (const row of db.prepare("SELECT id,message_id FROM wechat_outbox WHERE status='queued' AND kind='ai'").all()) {
    db.prepare("UPDATE wechat_outbox SET status='cancelled' WHERE id=?").run(row.id); updateMeta(row.message_id, { delivery: 'cancelled' });
  }
  return { setup, describe, managedOptions, save, setServerTokens, check, checkRelay, enable, remote, enqueue, takeover,cancelMessage, sync, ingest, generate, readProduct, verifyProduct, listProducts,catalog,platformCall,receivedCard,retryMessage,
    list: () => db.prepare('SELECT account_id FROM wechat_connections').all().map(row => describe(row.account_id)),
    start() {
      for(const {account_id:aid} of db.prepare('SELECT account_id FROM wechat_connections WHERE credential_ok=1 AND enabled=1').all())catalog.start(aid);
      for (const buyer of db.prepare('SELECT conversation_id FROM wechat_buyers').all()) schedule(buyer.conversation_id);
      timer = setInterval(() => sync().catch(() => {}), 3000); timer.unref();
    },
    async close() { stopped = true; clearInterval(timer); for (const timer of deferred.values()) clearTimeout(timer);for(const refreshTimer of catalogRefreshTimers.values())clearTimeout(refreshTimer); await catalog.close();await running; await Promise.allSettled([...deliveryWorkers.values()]); while (generating.size) await new Promise(resolve => setTimeout(resolve, 20)); },
  };
}
