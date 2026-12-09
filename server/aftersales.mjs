import {randomUUID,createHash} from 'node:crypto';
import {isReturnAddress} from './aftersales-addresses.mjs';
import {AppError} from './assistant.mjs';
import {readWechatMerchantNote} from './order-notes.mjs';
const fail=(message,status=400)=>{const error=new AppError(message,status);if([401,403].includes(status)){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id=value=>{if(typeof value==='number'&&!Number.isSafeInteger(value))fail('平台编号精度无效，请使用完整编号。');const s=String(value??'');if(!/^\d{1,32}$/.test(s))fail('订单、售后或商品编号须为完整数字。');return s;};
const yuan=value=>{if(typeof value!=='string'||!/^\d{1,9}(?:\.\d{1,2})?$/.test(value))fail('金额请填写到分，例如5.00。');const [a,b='']=value.split('.');const n=Number(a)*100+Number(b.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n<=0)fail('退款金额必须大于0。');return n;};
const cents=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const quantity=value=>{const n=typeof value==='string'&&/^[1-9]\d{0,8}$/.test(value)?Number(value):value;if(!Number.isSafeInteger(n)||n<1)fail('售后数量须为正整数。');return n;};
const operations=new Set(['refund-difference','request-refund','request-return','request-exchange','accept-refund','accept-return','exchange-ship']);
const labels={'refund-difference':'代买家发起退差价','request-refund':'代买家申请仅退款','request-return':'代买家申请退货退款','request-exchange':'代买家申请换货','accept-refund':'同意退款','accept-return':'同意退货/换货申请','exchange-ship':'登记换货发货'};
const cleanText=value=>typeof value==='string'?value.trim().slice(0,500):'';
const checkedDescription=value=>{if(value==null)return '';if(typeof value!=='string'||value.trim().length>500)fail('核实原因和处理说明合计最多500字。');return value.trim();};
const withoutRequestId=payload=>{const {request_id,...rest}=payload;return rest;};
const optionText=(value,max=160)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,max):'';
const platformId=value=>{if(typeof value==='number'&&!Number.isSafeInteger(value))return null;const result=typeof value==='string'||typeof value==='number'?String(value):'';return /^\d{1,32}$/.test(result)?result:null;};
function skuLabel(attrs){
  if(!Array.isArray(attrs)||!attrs.length||attrs.length>30)return '';
  const values=[];
  for(const attr of attrs){const name=optionText(attr?.attr_key,80),value=optionText(attr?.attr_value,160);if(!name||!value)return '';values.push(name+'：'+value);}
  return values.join('；').slice(0,600);
}
export function createAftersales({db,platformCall,getBuyer,clock=()=>Date.now(),assertAssignee=()=>{},isMember=()=>true}){
  db.exec(`CREATE TABLE IF NOT EXISTS aftersales_plans(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),account_id TEXT NOT NULL,prepared_by TEXT NOT NULL,operation TEXT NOT NULL,payload TEXT NOT NULL,source_hash TEXT NOT NULL,summary TEXT NOT NULL,amount_cents INTEGER,state TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT NOT NULL,result TEXT NOT NULL DEFAULT '{}',order_ref TEXT NOT NULL DEFAULT '',description TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS aftersales_action_log(id TEXT PRIMARY KEY,plan_id TEXT NOT NULL REFERENCES aftersales_plans(id),actor_id TEXT NOT NULL,action TEXT NOT NULL,created_at TEXT NOT NULL);`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('aftersales_plans') WHERE name='order_ref'").get())db.exec("ALTER TABLE aftersales_plans ADD COLUMN order_ref TEXT NOT NULL DEFAULT ''");
  if(!db.prepare("SELECT 1 FROM pragma_table_info('aftersales_plans') WHERE name='description'").get())db.exec("ALTER TABLE aftersales_plans ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS aftersales_order_state ON aftersales_plans(account_id,order_ref,state)');
  function transaction(fn){const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');try{const result=fn();if(own)db.exec('COMMIT');return result;}catch(error){if(own)db.exec('ROLLBACK');throw error;}}
  function activeActor(value,owner=false){
    const row=typeof value?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;
    if(!row||row.disabled||!['owner','support'].includes(row.role)||!isMember(row.id))fail('请先登录有店铺权限的客服账号。',401);
    if(owner&&row.role!=='owner')fail('退款或换货的最终提交须由店主确认。',403);
    return row;
  }
  const context=cid=>{if(typeof cid!=='string')fail('会话编号无效。');const c=db.prepare('SELECT id,mode FROM conversations WHERE id=?').get(cid),buyer=getBuyer(cid);if(!c||!buyer||typeof buyer.account_id!=='string'||!buyer.account_id||typeof buyer.open_id!=='string'||!buyer.open_id)fail('此会话没有可核对的微信买家订单。',409);return {...buyer,mode:c.mode};};
  function assertMerchantNoteShop(cid,buyer){
    const binding=db.prepare("SELECT ca.account_id FROM conversation_accounts ca JOIN channel_accounts a ON a.id=ca.account_id WHERE ca.conversation_id=? AND a.platform='wechat'").get(cid);
    if(binding?.account_id!==buyer.account_id)fail('会话与微信店铺的绑定不一致，请重新查询。',409);
  }
  const manual=cid=>{const c=context(cid);if(c.mode!=='human')fail('请先人工接管，再处理退款或换货。',409);return c;};
  const sameContext=(cid,previous)=>{const current=manual(cid);if(current.account_id!==previous.account_id||current.open_id!==previous.open_id)fail('会话买家或店铺已变化，请重新查询。',409);return current;};
  const belongs=(o,c)=>{if(o?.openid!==c.open_id&&o?.present_giver_openid!==c.open_id)fail('该单据不属于当前会话买家，已阻止处理。',403);};
  const rawOrder=async(c,oid)=>{const r=await platformCall(c.account_id,'order/get',{order_id:id(oid)}),o=r.order;if(!o||id(o.order_id)!==id(oid))fail('微信未返回对应订单。',502);belongs(o,c);return o;};
  const rawAfter=async(c,aid)=>{const r=await platformCall(c.account_id,'aftersale/getaftersaleorder',{after_sale_order_id:id(aid)}),o=r.after_sale_order;if(!o||id(o.after_sale_order_id)!==id(aid))fail('微信未返回对应售后单。',502);belongs(o,c);return o;};
  async function returnAddress(c,addressId){
    const address=id(addressId),list=await platformCall(c.account_id,'merchant/address/list',{offset:0,limit:100});
    if(!Array.isArray(list.address_id_list)||!list.address_id_list.map(id).includes(address))fail('请选择本店有效的退货地址编号。');
    const result=await platformCall(c.account_id,'merchant/address/get',{address_id:address}),detail=result.address_detail;
    if(!detail||id(detail.address_id)!==address||!isReturnAddress(detail))fail('所选地址不是本店当前可用的退货收件地址。',409);
    return detail;
  }
  async function returnReason(c,value){
    if(typeof value!=='string'||!/^\d{1,32}$/.test(value)||value==='10001358')fail('请选择微信提供的退货原因。');
    const result=await platformCall(c.account_id,'aftersale/reason/get',{});
    if(!Array.isArray(result.reason_list))fail('微信未返回可核实的售后原因，请稍后重试。',502);
    if(!result.reason_list.some(row=>platformId(row?.reason)===value))fail('所选退货原因不在微信当前允许的原因列表中。',409);
    return value;
  }
  function orderView(o){
    const products=o.order_detail?.product_infos||[];if(!Array.isArray(products))fail('微信订单商品数据无效。',502);
    return {id:id(o.order_id),status:o.status,paidCents:cents(o.order_detail?.price_info?.order_price),products:products.map(p=>{
      const count=Number.isSafeInteger(p.sku_cnt)&&p.sku_cnt>0?p.sku_cnt:null;
      const pending=p.on_aftersale_sku_cnt===undefined?0:cents(p.on_aftersale_sku_cnt),finished=p.finish_aftersale_sku_cnt===undefined?0:cents(p.finish_aftersale_sku_cnt);
      const alternatives=[cents(p.estimate_price),p.is_change_price===true?cents(p.change_price):null].filter(x=>x!==null);
      const paid=cents(p.real_price)??(alternatives.length?Math.min(...alternatives):null);
      const sku=skuLabel(p.sku_attrs);
      return {productId:id(p.product_id),skuId:id(p.sku_id),title:String(p.title||'商品').slice(0,200),count,availableCount:count!==null&&pending!==null&&finished!==null?Math.max(0,count-pending-finished):null,paidCents:paid,...(sku?{sku}:{})};
    }),aftersales:(o.aftersale_detail?.aftersale_order_list||[]).map(a=>({id:id(a.aftersale_order_id)}))};
  }
  const afterView=a=>({id:id(a.after_sale_order_id),orderId:id(a.order_id),type:a.type,status:a.status,amountCents:cents(a.refund_info?.amount),reason:cleanText(a.reason_text)});
  const previewHash=p=>hash({id:p.id,conversationId:p.conversation_id,accountId:p.account_id,operation:p.operation,payload:p.payload,sourceHash:p.source_hash,summary:p.summary,amount:p.amount_cents,expiresAt:p.expires_at,orderId:p.order_ref,description:p.description});
  const publicPlan=(p,actor)=>({id:p.id,operation:p.operation,summary:p.summary,description:p.description,amountCents:p.amount_cents,state:p.state,expiresAt:new Date(p.expires_at).toISOString(),previewHash:previewHash(p),canExecute:actor.role==='owner',result:JSON.parse(p.result)});
  function list(cid,value){const actor=activeActor(value);context(cid);const rows=db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='buyer' AND json_type(meta,'$.orderCard')='object' ORDER BY rowid DESC").all(cid);return {orders:[...new Set(rows.map(r=>JSON.parse(r.meta).orderCard.id))].map(id=>({id})),cases:[],plans:db.prepare('SELECT * FROM aftersales_plans WHERE conversation_id=? ORDER BY rowid DESC LIMIT 30').all(cid).map(p=>publicPlan(p,actor)),canExecute:actor.role==='owner'};}
  async function lookup(cid,input,staff){
    const includeMerchantNote=staff!==undefined;
    if(includeMerchantNote)activeActor(staff);
    const c=context(cid),aftersales=[];
    if(includeMerchantNote)assertMerchantNoteShop(cid,c);
    let o;
    if(input.aftersaleId){
      const a=await rawAfter(c,input.aftersaleId);
      o=await rawOrder(c,a.order_id);
      aftersales.push(afterView(a));
    }else{
      o=await rawOrder(c,input.orderId);
      for(const row of (o.aftersale_detail?.aftersale_order_list||[]).slice(0,10))aftersales.push(afterView(await rawAfter(c,row.aftersale_order_id)));
    }
    const current=context(cid);
    if(current.account_id!==c.account_id||current.open_id!==c.open_id)fail('会话买家或店铺已变化，请重新查询。',409);
    const order=orderView(o);
    // Only the staff aftersales lookup exposes internal merchant notes.
    // The existing chat-card lookup continues to receive the order summary.
    if(includeMerchantNote){
      activeActor(staff);
      assertMerchantNoteShop(cid,current);
      order.merchantNote=readWechatMerchantNote(o);
    }
    return {order,aftersales};
  }
  function optionsContext(cid,value,previous){
    activeActor(value);const c=context(cid);
    const binding=db.prepare('SELECT ca.account_id,a.platform FROM conversation_accounts ca JOIN channel_accounts a ON a.id=ca.account_id WHERE ca.conversation_id=?').get(cid);
    if(!binding||binding.platform!=='wechat'||binding.account_id!==c.account_id)fail('会话店铺与微信买家关联不一致，请重新核对。',409);
    if(previous&&(previous.account_id!==c.account_id||previous.open_id!==c.open_id))fail('会话买家或店铺已变化，请重新读取售后选项。',409);
    return c;
  }
  async function options(cid,input,value){
    const c=optionsContext(cid,value);
    if(!input||typeof input!=='object'||Array.isArray(input)||!['exchange','carriers'].includes(input.kind))fail('请选择有效的售后选项类型。');
    const orderId=id(input.orderId),guard=()=>optionsContext(cid,value,c);
    const read=async action=>{try{return await action();}finally{guard();}};
    let productId,skuId;
    if(input.kind==='carriers'&&input.aftersaleId){
      const afterSale=await read(()=>rawAfter(c,input.aftersaleId));
      if(id(afterSale.order_id)!==orderId)fail('所选售后单不属于当前订单。',403);
      productId=id(afterSale.product_info?.product_id);skuId=id(afterSale.product_info?.sku_id);
    }else if(input.kind==='exchange'||input.productId!==undefined||input.skuId!==undefined){productId=id(input.productId);skuId=id(input.skuId);}
    const order=orderView(await read(()=>rawOrder(c,orderId)));
    if(productId&&!order.products.some(product=>product.productId===productId&&product.skuId===skuId))fail('所选商品不在当前买家的订单中。',403);
    if(input.kind==='carriers'){
      const result=await read(()=>platformCall(c.account_id,'order/deliverycompanylist/new/get',{}));
      if(!Array.isArray(result.company_list)||result.company_list.length>2000)fail('微信未返回可核实的快递公司列表。',502);
      const carriers=new Map();
      for(const company of result.company_list){
        const carrierId=typeof company?.delivery_id==='string'?company.delivery_id:'',label=optionText(company?.delivery_name);
        if(!/^[A-Za-z0-9_-]{2,40}$/.test(carrierId)||!label)continue;
        if(carriers.has(carrierId)&&carriers.get(carrierId)!==label)fail('微信快递公司列表存在冲突，请刷新或在微信后台核对。',502);
        carriers.set(carrierId,label);
      }
      guard();return {carriers:[...carriers].map(([id,label])=>({id,label}))};
    }
    const result=await read(()=>platformCall(c.account_id,'aftersale/getexchangeableskulist',{order_id:orderId,product_id:productId,sku_id:skuId}));
    if(!Array.isArray(result.sku_id_list)||result.sku_id_list.length>2000)fail('微信未返回可核实的换货规格列表。',502);
    const allowed=[...new Set(result.sku_id_list.map(platformId))];if(allowed.includes(null))fail('微信返回的换货规格编号无效，请刷新核对。',502);
    if(!allowed.length)return {skus:[]};
    const response=await read(()=>platformCall(c.account_id,'product/get',{product_id:productId,data_type:1})),product=response.product;
    if(!product||platformId(product.product_id)!==productId)fail('微信返回的商品与当前订单不一致，已停止读取换货规格。',502);
    const allowedIds=new Set(allowed),labels=new Map();
    for(const sku of Array.isArray(product.skus)?product.skus:[]){
      const skuId=platformId(sku?.sku_id);if(!allowedIds.has(skuId))continue;const label=skuLabel(sku.sku_attrs);
      if(labels.has(skuId)&&labels.get(skuId)!==label)labels.set(skuId,'');else if(!labels.has(skuId))labels.set(skuId,label);
    }
    guard();return {skus:allowed.map(id=>({id,label:labels.get(id)||'规格编号 '+id}))};
  }
  async function source(c,input){if(['accept-refund','accept-return','exchange-ship'].includes(input.operation)){const afterSale=await rawAfter(c,input.aftersaleId);return {afterSale,order:await rawOrder(c,afterSale.order_id)};}return {order:await rawOrder(c,input.orderId)};}
  function assertNoConflicting(accountId,orderRef,sourceHash,skipId=''){
    const rows=db.prepare("SELECT p.id,p.state,p.source_hash,p.created_at,(SELECT MAX(l.created_at) FROM aftersales_action_log l WHERE l.plan_id=p.id AND l.action='confirmed-submit') AS submitted_at FROM aftersales_plans p WHERE p.account_id=? AND p.order_ref=? AND p.id!=? AND p.state IN ('executing','unknown','submitted')").all(accountId,orderRef,skipId);
    if(rows.some(p=>['executing','unknown'].includes(p.state)))fail('该订单有结果待核对的操作，请先核实平台结果，避免重复退款。',409);
    if(rows.some(p=>p.state==='submitted'&&p.source_hash===sourceHash))fail('该单据已有已受理操作，平台状态尚未更新，请先刷新核对，勿重复提交。',409);
    if(rows.some(p=>p.state==='submitted'&&Date.parse(p.submitted_at||p.created_at)>clock()-60_000))fail('同一订单刚提交过售后操作，请稍后刷新核对后再操作。',409);
  }
  async function prepare(cid,input,value){
    const preparingActor=activeActor(value);const c=manual(cid);assertAssignee(cid,preparingActor);if(!operations.has(input.operation))fail('请选择支持的退款或换货操作。');const description=checkedDescription(input.description);
    const original=await source(c,input),payload={};let amount=null,detail='';const o=orderView(original.order),orderRef=o.id;
    if(['refund-difference','request-refund','request-return','request-exchange'].includes(input.operation)){
      if(![20,21,30,100].includes(original.order.status))fail('订单当前状态不支持此售后操作。',409);
      const p=o.products.find(p=>p.productId===id(input.productId)&&p.skuId===id(input.skuId));if(!p)fail('所选商品不在当前订单中。');
      const count=quantity(input.count===undefined?1:input.count);if(p.count===null||p.availableCount===null||count>p.availableCount)fail('售后数量超过订单中尚可售后的商品数量。');
      Object.assign(payload,{request_id:randomUUID(),order_id:o.id,product_id:p.productId,sku_id:p.skuId});detail=`订单 ${o.id}；商品 ${p.title}；数量 ${count}`;
      if(input.operation==='request-exchange'){
        if(count!==1)fail('换货申请每次只支持1件。');
        const sku=id(input.newSkuId),choices=await platformCall(c.account_id,'aftersale/getexchangeableskulist',{order_id:o.id,product_id:p.productId,sku_id:p.skuId});
        if(!Array.isArray(choices.sku_id_list)||!choices.sku_id_list.map(id).includes(sku))fail('新SKU不在平台允许的可换货列表中。');
        Object.assign(payload,{type:'EXCHANGE',count:1,reason:'10001358',exchange_sku_info:{new_sku_id:sku}});detail+=`；换成SKU ${sku}`;
      }else{
        amount=yuan(input.amount);if(o.paidCents===null||p.paidCents===null||amount>o.paidCents||amount>p.paidCents)fail('金额超过已核实的订单或该商品实付金额。');
        Object.assign(payload,{amount,reason:input.operation==='refund-difference'?'10001336':'10000014'});if(input.operation==='request-refund')Object.assign(payload,{type:'REFUND',count});detail+=`；金额 ¥${(amount/100).toFixed(2)}`;
        if(input.operation==='request-return'){
          const address=await returnAddress(c,input.addressId),reason=await returnReason(c,input.reasonCode);
          Object.assign(payload,{type:'RETURN',count,address_id:id(address.address_id),reason,_returnAddressHash:hash(address)});
          detail+=`；退货地址ID ${payload.address_id}；微信原因 ${reason}`;
        }
      }
      if(description)payload.desc=description;
    }else{
      const a=original.afterSale;payload.after_sale_order_id=id(a.after_sale_order_id);detail=`订单 ${o.id}；售后单 ${payload.after_sale_order_id}；当前 ${a.status}`;
      if(input.operation==='accept-refund'){
        if(!((a.type==='REFUND'&&a.status==='MERCHANT_PROCESSING')||(a.type==='RETURN'&&a.status==='MERCHANT_WAIT_RECEIPT')))fail('当前售后状态不允许同意退款；请先核实退货收货状态。',409);
        amount=cents(a.refund_info?.amount);if(amount===null||amount<=0)fail('平台未返回可核实的退款金额。');const ap=a.product_info,product=ap&&o.products.find(p=>p.productId===id(ap.product_id)&&p.skuId===id(ap.sku_id));if(!product||product.paidCents===null||o.paidCents===null||amount>o.paidCents||amount>product.paidCents)fail('售后退款金额超过已核实的订单或商品实付金额；含运费等特殊情况请在微信后台核实。');payload.accept_type=2;detail+=`；退款 ¥${(amount/100).toFixed(2)}`;
      }else if(input.operation==='accept-return'){
        if(!['RETURN','EXCHANGE'].includes(a.type)||a.status!=='MERCHANT_PROCESSING')fail('当前售后单不在可同意退货/换货的状态。',409);
        const address=await returnAddress(c,input.addressId);payload.accept_type=1;payload.address_id=id(address.address_id);payload._returnAddressHash=hash(address);detail+=`；退货地址ID ${payload.address_id}`;
      }else{
        if(a.type!=='EXCHANGE'||a.status!=='MERCHANT_WAIT_RECEIPT')fail('当前换货单不在可确认收货并发货的状态。',409);
        if(!/^[A-Za-z0-9-]{5,80}$/.test(input.waybillId||'')||!/^[A-Za-z0-9_-]{2,40}$/.test(input.deliveryId||''))fail('请填写有效的换货快递公司ID和单号。');Object.assign(payload,{waybill_id:input.waybillId,delivery_id:input.deliveryId});detail+=`；快递 ${input.deliveryId} / ${input.waybillId}`;
      }
    }
    const sourceHash=hash(original),summary=labels[input.operation]+'：'+detail+'。提交后以微信处理结果为准。'+(description?'\n核实说明：'+description:'');
    return transaction(()=>{
      const actor=activeActor(value);sameContext(cid,c);assertAssignee(cid,actor);assertNoConflicting(c.account_id,orderRef,sourceHash);
      const identical=db.prepare("SELECT * FROM aftersales_plans WHERE conversation_id=? AND account_id=? AND order_ref=? AND operation=? AND source_hash=? AND state='prepared' AND expires_at>? ORDER BY rowid DESC").all(cid,c.account_id,orderRef,input.operation,sourceHash,clock()).find(p=>p.description===description&&hash(withoutRequestId(JSON.parse(p.payload)))===hash(withoutRequestId(payload)));
      if(identical)return publicPlan(identical,actor);
      const planId=randomUUID(),expires=clock()+5*60000;
      db.prepare('INSERT INTO aftersales_plans(id,conversation_id,account_id,prepared_by,operation,payload,source_hash,summary,amount_cents,state,expires_at,created_at,result,order_ref,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(planId,cid,c.account_id,actor.id,input.operation,JSON.stringify(payload),sourceHash,summary,amount,'prepared',expires,new Date(clock()).toISOString(),'{}',orderRef,description);
      return publicPlan(db.prepare('SELECT * FROM aftersales_plans WHERE id=?').get(planId),actor);
    });
  }
  async function execute(cid,input,value){
    let actor=activeActor(value,true);if(input.confirm!==true)fail('请先核对并勾选确认提交。');
    const c=manual(cid),plan=db.prepare('SELECT * FROM aftersales_plans WHERE id=? AND conversation_id=?').get(input.planId,cid);if(!plan)fail('待确认操作不存在。',404);
    if(plan.account_id!==c.account_id)fail('待确认操作不属于当前店铺。',403);
    if(typeof input.previewHash!=='string'||input.previewHash!==previewHash(plan))fail('操作预览已变化，请重新核对后确认。',409);
    if(plan.state!=='prepared')return publicPlan(plan,actor);if(plan.expires_at<=clock())fail('操作预览已过期，请重新查询并核对。',409);
    const payload=JSON.parse(plan.payload),fresh=await source(c,{operation:plan.operation,orderId:payload.order_id,aftersaleId:payload.after_sale_order_id});
    if(hash(fresh)!==plan.source_hash)fail('平台订单或售后状态已变化，请重新查询并生成操作预览。',409);
    if(['request-return','accept-return'].includes(plan.operation)){
      const address=await returnAddress(c,payload.address_id);
      if(hash(address)!==payload._returnAddressHash)fail('平台退货地址已变化，请重新查询并生成操作预览。',409);
      if(plan.operation==='request-return')await returnReason(c,payload.reason);
    }
    const started=transaction(()=>{
      actor=activeActor(value,true);sameContext(cid,c);const latest=db.prepare('SELECT * FROM aftersales_plans WHERE id=?').get(plan.id);
      if(!latest||previewHash(latest)!==input.previewHash)fail('操作预览已变化，请重新查询。',409);if(latest.state!=='prepared')return false;if(latest.expires_at<=clock())fail('操作预览已过期，请重新查询并核对。',409);
      assertNoConflicting(c.account_id,plan.order_ref,plan.source_hash,plan.id);const changed=db.prepare("UPDATE aftersales_plans SET state='executing' WHERE id=? AND state='prepared'").run(plan.id);if(!changed.changes)return false;
      db.prepare('INSERT INTO aftersales_action_log VALUES (?,?,?,?,?)').run(randomUUID(),plan.id,actor.id,'confirmed-submit',new Date(clock()).toISOString());return true;
    });
    if(!started)return publicPlan(db.prepare('SELECT * FROM aftersales_plans WHERE id=?').get(plan.id),actor);
    const path=plan.operation==='refund-difference'?'aftersale/refundpricediff':['request-refund','request-return','request-exchange'].includes(plan.operation)?'aftersale/genaftersaleorder':plan.operation==='exchange-ship'?'aftersale/acceptexchangereship':'aftersale/acceptapply';let state='submitted',result;
    const requestPayload={...payload};delete requestPayload._returnAddressHash;
    try{const r=await platformCall(c.account_id,path,requestPayload),providerId=r.after_sale_order_id??r.aftersale_id??'';result={providerId:typeof providerId==='number'&&!Number.isSafeInteger(providerId)?'':String(providerId),message:'微信已受理操作请求，请刷新核对实际处理状态。'};}
    catch(error){const code=Number(error.wechatCode),knownCode=Number.isSafeInteger(code),ambiguous=[-1,10021089,10021065,10021059,10021044].includes(code);state=error.platformRejected&&!ambiguous?'failed':'unknown';result={...(knownCode?{code}:{}),message:(state==='unknown'?'请求结果尚不确定，请到微信后台核对，勿重复提交。':'微信未受理本次操作，请重新查询单据、核对平台权限与状态。')+(knownCode?'微信错误码：'+code+'。':'')};}
    db.prepare('UPDATE aftersales_plans SET state=?,result=? WHERE id=?').run(state,JSON.stringify(result),plan.id);return publicPlan(db.prepare('SELECT * FROM aftersales_plans WHERE id=?').get(plan.id),actor);
  }
  return {list,lookup,options,prepare,execute,orderView};
}
