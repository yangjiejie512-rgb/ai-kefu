import {createHash,randomUUID} from 'node:crypto';
import {AppError} from './assistant.mjs';

// Official API, verified 2026-11-26:
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-order/api_changemerchantnotes.html
// The documentation specifies no text length. These are workspace limits,
// counted in Unicode code points, rather than an asserted WeChat limit.
const limits=Object.freeze({internal:2000,platform:500});
const fail=(message,status=400)=>{const error=new AppError(message,status);if([401,403].includes(status)){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const orderId=value=>{if(typeof value==='number'&&!Number.isSafeInteger(value))fail('订单编号精度无效，请使用完整编号。');const text=String(value??'');if(!/^\d{1,32}$/.test(text))fail('订单编号须为完整数字。');return text;};
function noteText(value,kind){if(typeof value!=='string'||!value.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))fail('备注须为有效文字，不含控制字符。');const text=value.trim();if([...text].length>limits[kind])fail(`工作台${kind==='internal'?'内部':'微信'}备注最多${limits[kind]}字。`);return text;}

export function readWechatMerchantNote(order){
  const ext=order?.order_detail?.ext_info;
  if(!ext||typeof ext!=='object'||Array.isArray(ext))return {available:false,message:'微信未返回可核实的订单备注信息，请到微信后台核对。'};
  if(!Object.hasOwn(ext,'merchant_notes'))return {available:false,message:'微信未返回商家备注字段，不能把缺失内容认定为空备注，请到微信后台核对。'};
  if(typeof ext.merchant_notes!=='string')return {available:false,message:'微信返回的订单备注格式无效，请到微信后台核对。'};
  return {available:true,text:ext.merchant_notes};
}

export function createOrderNotes({db,platformCall,getBuyer,clock=()=>Date.now(),assertAssignee=()=>{},isMember=()=>true}){
  db.exec(`CREATE TABLE IF NOT EXISTS order_notes(
    account_id TEXT NOT NULL,order_id TEXT NOT NULL,text TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT,updated_at TEXT,PRIMARY KEY(account_id,order_id));
    CREATE TABLE IF NOT EXISTS order_note_links(
    account_id TEXT NOT NULL,order_id TEXT NOT NULL,buyer_open_id TEXT NOT NULL,conversation_id TEXT NOT NULL,
    verified_at TEXT NOT NULL,PRIMARY KEY(account_id,order_id,buyer_open_id,conversation_id));
    CREATE TABLE IF NOT EXISTS order_note_plans(
    id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,account_id TEXT NOT NULL,buyer_open_id TEXT NOT NULL,
    order_id TEXT NOT NULL,prepared_by TEXT NOT NULL,prepared_name TEXT NOT NULL,text TEXT NOT NULL,previous_text TEXT NOT NULL,
    source_hash TEXT NOT NULL,tag_color INTEGER,state TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '{}');
    CREATE INDEX IF NOT EXISTS order_note_plan_order ON order_note_plans(account_id,order_id,state);
    CREATE UNIQUE INDEX IF NOT EXISTS order_note_one_pending ON order_note_plans(account_id,order_id) WHERE state IN ('executing','unknown');
    CREATE TABLE IF NOT EXISTS order_note_history(
    id TEXT PRIMARY KEY,account_id TEXT NOT NULL,order_id TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,
    version INTEGER,state TEXT NOT NULL,actor_id TEXT NOT NULL,actor_name TEXT NOT NULL,created_at TEXT NOT NULL,plan_id TEXT);
    CREATE INDEX IF NOT EXISTS order_note_history_order ON order_note_history(account_id,order_id);`);
  // A process that stops after transmitting cannot safely replay its request.
  const interrupted={message:'上次同步请求中断，结果尚不确定，请到微信后台核对，勿重复提交。'};
  db.prepare("UPDATE order_note_history SET state='unknown' WHERE plan_id IN (SELECT id FROM order_note_plans WHERE state='executing')").run();
  db.prepare("UPDATE order_note_plans SET state='unknown',result=? WHERE state='executing'").run(JSON.stringify(interrupted));
  const timestamp=()=>new Date(clock()).toISOString();
  function transaction(fn){const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');try{const result=fn();if(own)db.exec('COMMIT');return result;}catch(error){if(own)db.exec('ROLLBACK');throw error;}}
  function actor(value){const row=typeof value?.id==='string'?db.prepare('SELECT id,role,display_name,disabled FROM access_users WHERE id=?').get(value.id):null;if(!row||row.disabled||!['owner','support'].includes(row.role)||!isMember(row.id))fail('请先登录有店铺权限的客服账号。',401);return row;}
  function context(cid){if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');const row=db.prepare('SELECT id,mode FROM conversations WHERE id=?').get(cid);if(!row)fail('会话不存在。',404);const buyer=getBuyer(cid);if(!buyer||typeof buyer.account_id!=='string'||!buyer.account_id||typeof buyer.open_id!=='string'||!buyer.open_id)fail('此会话没有可核对的微信买家订单。',409);return {...buyer,mode:row.mode};}
  function check(cid,value,previous=null,write=false){const by=actor(value),c=context(cid);if(previous&&(previous.account_id!==c.account_id||previous.open_id!==c.open_id))fail('会话买家或店铺已变化，请重新查询。',409);if(write){if(c.mode!=='human')fail('请先人工接管，再保存订单备注。',409);assertAssignee(cid,by);}return {by,c};}
  function writable(cid,by,c){if(c.mode!=='human')return false;try{assertAssignee(cid,by);return true;}catch(error){if([403,409].includes(error.status))return false;throw error;}}
  function platformView(c,o,strict=false){const unavailable=message=>{if(strict)fail(message,502);return {available:false,text:'',tagColor:null,snapshotHash:null,verifiedAt:null,message};};const note=readWechatMerchantNote(o);if(!note.available)return unavailable(note.message);const {text}=note,tagColor=o.order_detail.ext_info.merchant_notes_tag_color??null;if(tagColor!==null&&(!Number.isSafeInteger(tagColor)||tagColor<0||tagColor>4))return unavailable('微信返回的订单备注颜色无效，请到微信后台核对。');return {available:true,text,tagColor,snapshotHash:hash({accountId:c.account_id,orderId:orderId(o.order_id),text,tagColor}),verifiedAt:timestamp()};}
  async function read(c,oid){const r=await platformCall(c.account_id,'order/get',{order_id:oid});if(r?.errcode!==0)fail('微信未返回成功的订单查询结果。',502);const o=r.order;if(!o||orderId(o.order_id)!==oid)fail('微信未返回对应订单。',502);if(o.openid!==c.open_id&&o.present_giver_openid!==c.open_id)fail('该订单不属于当前会话买家，已阻止处理。',403);return o;}
  function link(cid,c,oid){db.prepare('INSERT INTO order_note_links VALUES (?,?,?,?,?) ON CONFLICT(account_id,order_id,buyer_open_id,conversation_id) DO UPDATE SET verified_at=excluded.verified_at').run(c.account_id,oid,c.open_id,cid,timestamp());}
  const internal=(c,oid)=>{const row=db.prepare('SELECT n.*,u.display_name FROM order_notes n LEFT JOIN access_users u ON u.id=n.updated_by WHERE n.account_id=? AND n.order_id=?').get(c.account_id,oid);return row?{text:row.text,version:row.version,updatedAt:row.updated_at,updatedBy:row.display_name||'历史客服'}:{text:'',version:0,updatedAt:null,updatedBy:null};};
  const previewHash=p=>hash({id:p.id,conversationId:p.conversation_id,accountId:p.account_id,buyer:p.buyer_open_id,orderId:p.order_id,preparedBy:p.prepared_by,text:p.text,previousText:p.previous_text,sourceHash:p.source_hash,tagColor:p.tag_color,expiresAt:p.expires_at});
  const unverifiedLegacy=p=>p.state==='saved'&&JSON.parse(p.result).verification!=='matched';
  const planView=p=>{const legacy=unverifiedLegacy(p),result=JSON.parse(p.result);return {id:p.id,orderId:p.order_id,text:p.text,previousText:p.previous_text,state:legacy?'submitted':p.state,previewHash:previewHash(p),expiresAt:new Date(p.expires_at).toISOString(),result:legacy?{...result,submission:'accepted',verification:'unavailable',message:'历史同步请求已提交，但没有微信回查核验记录；请重新查询核对，勿重复提交。不代表仓库已读取。'}:result};};
  const plans=(c,oid)=>db.prepare(`SELECT * FROM order_note_plans WHERE account_id=? AND buyer_open_id=? ${oid?'AND order_id=?':''} ORDER BY rowid DESC LIMIT 50`).all(...(oid?[c.account_id,c.open_id,oid]:[c.account_id,c.open_id])).map(planView);
  function reconcile(c,oid,platform){if(!platform.available)return;const rows=db.prepare("SELECT * FROM order_note_plans WHERE account_id=? AND order_id=? AND state IN ('unknown','submitted','saved')").all(c.account_id,oid);for(const p of rows){if(p.state==='saved'&&!unverifiedLegacy(p)||p.text!==platform.text)continue;const old=JSON.parse(p.result),result={...(old.submission?{submission:old.submission}:unverifiedLegacy(p)?{submission:'accepted'}:{submission:'unknown'}),verification:'matched',verifiedAt:platform.verifiedAt,message:'已重新查询微信小店，当前商家备注与提交内容一致；不代表仓库已读取。'};db.prepare("UPDATE order_note_plans SET state='reconciled',result=? WHERE id=? AND state IN ('unknown','submitted','saved')").run(JSON.stringify(result),p.id);db.prepare("UPDATE order_note_history SET state='reconciled' WHERE plan_id=?").run(p.id);}}
  function detail(cid,c,o,by,platform=platformView(c,o)){const oid=orderId(o.order_id),products=o.order_detail?.product_infos;if(!Array.isArray(products))fail('微信订单商品数据无效。',502);return {order:{id:oid,status:Number.isSafeInteger(o.status)?o.status:null,paidCents:Number.isSafeInteger(o.order_detail?.price_info?.order_price)&&o.order_detail.price_info.order_price>=0?o.order_detail.price_info.order_price:null,products:products.map(p=>({title:String(p.title||'商品').slice(0,200),count:Number.isSafeInteger(p.sku_cnt)&&p.sku_cnt>0?p.sku_cnt:null}))},internal:internal(c,oid),platform,history:db.prepare("SELECT h.id,h.kind,h.text,h.version,CASE WHEN h.kind='platform' AND h.state='saved' AND COALESCE(json_extract(p.result,'$.verification'),'')!='matched' THEN 'submitted' ELSE h.state END AS state,h.actor_name AS actorName,h.created_at AS createdAt FROM order_note_history h LEFT JOIN order_note_plans p ON p.id=h.plan_id WHERE h.account_id=? AND h.order_id=? ORDER BY h.rowid DESC LIMIT 100").all(c.account_id,oid),plans:plans(c,oid),canWrite:writable(cid,by,c),limits};}
  function list(cid,value){const {by,c}=check(cid,value),verified=new Set(db.prepare('SELECT DISTINCT order_id FROM order_note_links WHERE account_id=? AND buyer_open_id=?').all(c.account_id,c.open_id).map(r=>r.order_id)),ids=new Set(verified);for(const row of db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='buyer' AND json_type(meta,'$.orderCard')='object' ORDER BY rowid DESC").all(cid)){try{ids.add(orderId(JSON.parse(row.meta).orderCard.id));}catch{ /* A malformed callback card is never an authorization source. */ }}return {orders:[...ids].map(id=>({id,verified:verified.has(id)})),canWrite:writable(cid,by,c),limits,plans:plans(c)};}
  async function lookup(cid,input,value){const {c}=check(cid,value),oid=orderId(input.orderId),o=await read(c,oid);return transaction(()=>{const {by}=check(cid,value,c),platform=platformView(c,o);link(cid,c,oid);reconcile(c,oid,platform);return detail(cid,c,o,by,platform);});}
  async function save(cid,input,value){const {c}=check(cid,value,null,true),oid=orderId(input.orderId),text=noteText(input.text,'internal');if(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0)fail('请先查询订单，取得有效的内部备注版本。');const o=await read(c,oid);return transaction(()=>{const {by}=check(cid,value,c,true),current=internal(c,oid);if(current.version!==input.expectedVersion)fail('内部备注已被其他客服更新，请重新查询后核对，草稿尚未保存。',409);const platform=platformView(c,o);link(cid,c,oid);if(current.text!==text){const version=current.version+1,time=timestamp();db.prepare('INSERT INTO order_notes VALUES (?,?,?,?,?,?) ON CONFLICT(account_id,order_id) DO UPDATE SET text=excluded.text,version=excluded.version,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(c.account_id,oid,text,version,by.id,time);db.prepare('INSERT INTO order_note_history VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),c.account_id,oid,'internal',text,version,'saved',by.id,by.display_name,time,null);}return detail(cid,c,o,by,platform);});}
  function noPending(c,oid){if(db.prepare("SELECT 1 FROM order_note_plans WHERE account_id=? AND order_id=? AND (state IN ('executing','unknown','submitted') OR (state='saved' AND COALESCE(json_extract(result,'$.verification'),'')!='matched'))").get(c.account_id,oid))fail('此订单有同步结果待核对，请重新查询或到微信后台核实，勿重复提交。',409);}
  async function prepare(cid,input,value){const {c}=check(cid,value,null,true),oid=orderId(input.orderId),text=noteText(input.text,'platform');if(typeof input.expectedPlatformHash!=='string'||!/^\w{64}$/.test(input.expectedPlatformHash))fail('请先查询订单，核对微信当前备注。');const o=await read(c,oid);return transaction(()=>{const {by}=check(cid,value,c,true),platform=platformView(c,o,true);noPending(c,oid);if(platform.snapshotHash!==input.expectedPlatformHash)fail('微信订单备注已变化，请重新查询后核对，尚未同步。',409);if(platform.text===text)fail('微信当前备注已与填写内容一致，无需重复同步。',409);link(cid,c,oid);const prior=db.prepare("SELECT * FROM order_note_plans WHERE conversation_id=? AND account_id=? AND buyer_open_id=? AND order_id=? AND source_hash=? AND text=? AND prepared_by=? AND state='prepared' AND expires_at>? ORDER BY rowid DESC LIMIT 1").get(cid,c.account_id,c.open_id,oid,platform.snapshotHash,text,by.id,clock());if(prior)return planView(prior);const pid=randomUUID();db.prepare('INSERT INTO order_note_plans VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(pid,cid,c.account_id,c.open_id,oid,by.id,by.display_name,text,platform.text,platform.snapshotHash,platform.tagColor,'prepared',clock()+300_000,timestamp(),'{}');return planView(db.prepare('SELECT * FROM order_note_plans WHERE id=?').get(pid));});}
  async function execute(cid,input,value){
    let {c,by}=check(cid,value,null,true);if(input.confirm!==true)fail('请先核对并确认同步微信小店备注。');
    const plan=typeof input.planId==='string'?db.prepare('SELECT * FROM order_note_plans WHERE id=? AND conversation_id=?').get(input.planId,cid):null;
    if(!plan)fail('待确认备注不存在，请重新查询。',404);if(plan.account_id!==c.account_id||plan.buyer_open_id!==c.open_id)fail('待确认备注不属于当前店铺买家。',403);
    if(typeof input.previewHash!=='string'||input.previewHash!==previewHash(plan))fail('备注预览已变化，请重新核对。',409);if(plan.state!=='prepared')return planView(plan);if(plan.expires_at<=clock())fail('备注预览已过期，请重新查询并核对。',409);
    const o=await read(c,plan.order_id),platform=platformView(c,o,true);if(platform.snapshotHash!==plan.source_hash)fail('微信订单备注已变化，请重新查询后核对，尚未同步。',409);
    const started=transaction(()=>{({by}=check(cid,value,c,true));const current=db.prepare('SELECT * FROM order_note_plans WHERE id=?').get(plan.id);if(!current||previewHash(current)!==input.previewHash)fail('备注预览已变化，请重新核对。',409);if(current.state!=='prepared')return false;if(current.expires_at<=clock())fail('备注预览已过期，请重新查询并核对。',409);noPending(c,plan.order_id);db.prepare("UPDATE order_note_plans SET state='executing' WHERE id=? AND state='prepared'").run(plan.id);db.prepare('INSERT INTO order_note_history VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),c.account_id,plan.order_id,'platform',plan.text,null,'executing',by.id,by.display_name,timestamp(),plan.id);return true;});
    if(!started)return planView(db.prepare('SELECT * FROM order_note_plans WHERE id=?').get(plan.id));
    const payload={order_id:plan.order_id,merchant_notes:plan.text,...(plan.tag_color===null?{}:{merchant_notes_tag_color:plan.tag_color})};let accepted=false,state='unknown',result;
    try{const response=await platformCall(c.account_id,'order/merchantnotes/update',payload);if(response?.errcode!==0){const error=new Error('Unconfirmed platform response');if(Number.isSafeInteger(response?.errcode)){error.platformRejected=true;error.wechatCode=response.errcode;}throw error;}accepted=true;state='submitted';result={submission:'accepted',verification:'pending',message:'微信接口已受理请求，正在回查商家备注；尚未核实同步，不代表仓库已读取。'};}
    catch(error){const code=error.wechatCode;state=error.platformRejected&&Number.isSafeInteger(code)&&code!==0&&code!==-1?'failed':'unknown';result={...(Number.isSafeInteger(code)?{code}:{}),submission:state==='failed'?'rejected':'unknown',verification:'unavailable',message:state==='unknown'?'同步结果尚不确定，请重新查询或到微信后台核对，勿重复提交。不代表仓库已读取。':'微信未受理本次备注修改，请核对权限或订单状态后重新查询。'};}
    const finish=(nextState,nextResult,expected)=>transaction(()=>{const updated=db.prepare('UPDATE order_note_plans SET state=?,result=? WHERE id=? AND state=?').run(nextState,JSON.stringify(nextResult),plan.id,expected);if(updated.changes)db.prepare('UPDATE order_note_history SET state=? WHERE plan_id=?').run(nextState,plan.id);});
    // Persist acceptance before the additional await. A crash or later read
    // failure must remain pending verification, never become a replayable plan.
    finish(state,result,'executing');
    if(accepted){
      try{
        check(cid,value,c,true);const fresh=await read(c,plan.order_id);check(cid,value,c,true);
        const verified=platformView(c,fresh);
        if(!verified.available)result={submission:'accepted',verification:'unavailable',message:'微信接口已受理，但回查未取得可核实的商家备注；请重新查询核对，勿重复提交。不代表仓库已读取。'};
        else if(verified.text!==plan.text)result={submission:'accepted',verification:'mismatch',checkedAt:verified.verifiedAt,message:'微信接口已受理，但回查的当前商家备注与本次提交内容不一致；尚未核实同步，请重新查询或到微信后台核对，勿重复提交。不代表仓库已读取。'};
        else{state='saved';result={submission:'accepted',verification:'matched',verifiedAt:verified.verifiedAt,message:'已从微信小店回查核实，当前商家备注与提交内容一致；不代表仓库已读取。'};}
      }catch{result={submission:'accepted',verification:'unavailable',message:'微信接口已受理，但回查未完成；尚未核实同步，请重新查询或到微信后台核对，勿重复提交。不代表仓库已读取。'};}
      // A concurrent read-only lookup may already have recovered this plan.
      // Do not overwrite that reconciliation with a later stale read/failure.
      finish(state,result,'submitted');
    }
    check(cid,value,c,true);return planView(db.prepare('SELECT * FROM order_note_plans WHERE id=?').get(plan.id));
  }
  return {list,lookup,save,prepare,execute};
}
