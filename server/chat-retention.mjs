import {createHash} from 'node:crypto';
import {isPurchasedOrderStockQuestion} from '../shared/product-stock-context.mjs';

// The caller must stop writers and hold the maintenance operation lock. This
// module never opens files, invokes a platform API, vacuums or removes a shop,
// buyer, order, aftersale, knowledge entry or reviewed rule.
const MAX_CONVERSATIONS=100,MAX_MESSAGES=10000,MAX_SCAN_CONVERSATIONS=1000;
const knownTables=new Set(`products knowledge knowledge_images seats conversations messages settings fixed_replies fixed_replies_trash events channel_accounts knowledge_accounts knowledge_platforms conversation_accounts training_batches training_samples training_sample_actions wechat_products access_users access_memberships access_sessions access_releases access_audit access_user_deletions agent_profiles agent_presence conversation_assignments conversation_assignment_log conversation_profiles conversation_operations conversation_read_states wechat_verified_product_links buyer_image_descriptions chat_images chat_transcripts code_repair_jobs code_repair_requests kuaimai_inventory_binding human_learning_config human_learning_sources human_learning_entries human_learning_entry_sources official_chart_images order_notes order_note_links order_note_plans order_note_history size_chart_images training_coach_sessions training_coach_messages training_coach_rules training_coach_attachments training_coach_attachment_messages training_repairs training_repair_requests aftersales_plans aftersales_action_log aftersales_evidence wechat_catalog_state wechat_catalog_members wechat_catalog_pages wechat_catalog_events wechat_product_thumbs wechat_connections wechat_buyers wechat_received wechat_outbox wechat_callbacks wechat_sent`.split(' '));
const removableMessageChildren=new Set(['buyer_image_descriptions','wechat_buyer_media','wechat_outbox']);
knownTables.add('wechat_buyer_media');
const protectedConversationTables=['aftersales_plans','aftersales_evidence','order_note_links','order_note_plans','training_repairs','human_learning_sources'];
const protectedMetadata=['orderCard','orderCards','logistics','orderPrice','orderDispatch','orderAddress','shippingAddress','aftersale','afterSale','aftersaleId','afterSaleId','refund','trainingRuleId','requiredTrainingRuleId'];
const business=/订单|訂單|售后|售後|退款|退货|退貨|退钱|退錢|换货|換貨|赔偿|賠償|补发|補發|发票|發票|运单|運單|物流|快递单号|快遞單號|已经下单|已經下單|已付款|我买的|我買的|\b(?:order|refund|return|exchange|invoice|tracking|waybill)\b/iu;
const purchasedProse=/(?:我|刚刚?|剛剛?|昨天|前天|之前|上周|上週|上个月|上個月).{0,4}(?:拍|订|訂)(?:下)?(?:了|的|过|過)|(?:已经|已經)(?:拍|订|訂)|\b(?:ordered|bought|paid)\b/iu;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=code=>{const error=new Error(code);error.code=code;throw error;};
const quote=name=>'"'+String(name).replaceAll('"','""')+'"';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function parsed(value){try{const result=JSON.parse(value);return object(result)?result:null;}catch{return null;}}
function time(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value))return null;
  const timestamp=Date.parse(value);return Number.isFinite(timestamp)&&new Date(timestamp).toISOString()===value?timestamp:null;
}
function options({clock=()=>Date.now(),config}={}){
  if(typeof clock!=='function'||!object(config)||config.enabled!==true||config.keepMonths!==2||config.permanentDeletionAcknowledged!==true)fail('RETENTION_NOT_AUTHORIZED');
  const now=clock();if(!Number.isSafeInteger(now)||now<0||now>8640000000000000)fail('RETENTION_CLOCK_INVALID');
  return {now,cutoff:retentionCutoff(now)};
}

/** Two calendar months in China time, clamping end-of-month days. */
export function retentionCutoff(now,months=2){
  if(!Number.isSafeInteger(now)||months!==2)fail('RETENTION_CLOCK_INVALID');
  const local=new Date(now+8*3600000);
  if(!Number.isFinite(local.getTime()))fail('RETENTION_CLOCK_INVALID');
  const month=new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()-months,1));
  const last=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)).getUTCDate();
  return new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth(),Math.min(local.getUTCDate(),last),local.getUTCHours(),local.getUTCMinutes(),local.getUTCSeconds(),local.getUTCMilliseconds())-8*3600000).toISOString();
}

function schema(db){
  const rows=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const tables=new Map(rows.map(({name})=>[name,db.prepare('PRAGMA table_info('+quote(name)+')').all()]));
  for(const [table,required]of [['messages',['id','conversation_id','role','body','meta','created_at']],['conversations',['id','mode','version','created_at']]]){
    if(!tables.has(table)||required.some(column=>!tables.get(table).some(value=>value.name===column)))fail('RETENTION_SCHEMA_UNSUPPORTED');
  }
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('messages','chat_images','chat_transcripts','wechat_outbox','wechat_buyer_media','buyer_image_descriptions') LIMIT 1").get())fail('RETENTION_SCHEMA_UNSUPPORTED');
  return {tables,has:name=>tables.has(name),hasColumn:(table,column)=>tables.get(table)?.some(row=>row.name===column)===true,
    foreignKeys:rows.flatMap(({name})=>db.prepare('PRAGMA foreign_key_list('+quote(name)+')').all().map(row=>({...row,child:name}))),
    unknown:rows.filter(({name})=>!knownTables.has(name)).map(row=>row.name)};
}
function closeReply(row,meta){
  if(!['assistant','human'].includes(row.role)||meta.action==='clarify'||meta.action==='handoff'||meta.handoffBlocking||meta.pendingCategory)return false;
  if(meta.delivery&&meta.delivery!=='sent'||meta.remote===true&&meta.delivery!=='sent')return false;
  return meta.action==='answer'||row.role==='human'&&meta.delivery==='sent'||['thanks','closing','fulfilment-ack'].includes(meta.ordinaryConversation?.kind);
}
function hasRow(db,s,table,column,value){return s.hasColumn(table,column)&&!!db.prepare('SELECT 1 FROM '+quote(table)+' WHERE '+quote(column)+'=? LIMIT 1').get(value);}
function blockForMessageChildren(db,s,rows,accountId,cid,cutoff){
  for(const row of rows){
    for(const reference of s.foreignKeys.filter(ref=>ref.table==='messages')){
      if(!removableMessageChildren.has(reference.child)){
        if(hasRow(db,s,reference.child,reference.from,row.id))return 'protected-reference';
      }
    }
    for(const table of ['buyer_image_descriptions','wechat_buyer_media']){
      if(!s.has(table))continue;
      const child=db.prepare('SELECT '+['conversation_id','account_id','created_at',...(s.hasColumn(table,'accessed_at')?['accessed_at']:[])].filter(name=>s.hasColumn(table,name)).map(quote).join(',')+' FROM '+quote(table)+' WHERE message_id=?').get(row.id);
      if(child&&(child.conversation_id!==cid||child.account_id!=null&&child.account_id!==accountId||time(child.created_at)===null||time(child.created_at)>=cutoff||child.accessed_at!=null&&(time(child.accessed_at)===null||time(child.accessed_at)>=cutoff)))return 'cache-scope-or-recent-access';
    }
  }
  return null;
}
function assetsIn(meta){
  if(!Array.isArray(meta.images))return [];
  return meta.images.map(value=>typeof value==='string'?value:value?.id).filter(id=>typeof id==='string'&&uuid.test(id));
}
function regexFor(ids){return new RegExp([...ids].map(id=>id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'gu');}
const textFields=fields=>fields.map(name=>'CASE WHEN typeof('+quote(name)+")='text' THEN "+quote(name)+' ELSE NULL END AS '+quote(name)).join(',');
function preserveReferencedMessages(db,s,rows){
  const selected=new Set(rows.map(row=>row.id));if(!selected.size)return rows;
  const expression=regexFor(selected),references=new Map(),roots=new Set();
  const extract=values=>{
    const result=new Set();for(const value of values)if(typeof value==='string'){
      expression.lastIndex=0;for(const match of value.matchAll(expression))result.add(match[0]);
    }return result;
  };
  // Retained quotes, read markers, learning evidence and future JSON-shaped
  // references must not become dangling just because they are not SQL FKs.
  for(const [table,columns]of s.tables){
    if(['buyer_image_descriptions','wechat_buyer_media'].includes(table))continue;
    const fields=columns.filter(column=>!/(?:BLOB)/iu.test(column.type)).map(column=>column.name);if(!fields.length)continue;
    for(const row of db.prepare('SELECT '+textFields(fields)+' FROM '+quote(table)).iterate()){
      if(table==='messages'){
        const targets=extract([row.body,row.meta]);references.set(row.id,targets);
        if(!selected.has(row.id))for(const id of targets)roots.add(id);
      }else if(table!=='wechat_outbox'||!selected.has(row.message_id)){
        for(const id of extract(Object.values(row)))roots.add(id);
      }
    }
  }
  const queue=[...roots];for(let index=0;index<queue.length;index++)for(const id of references.get(queue[index])||[])if(!roots.has(id)){roots.add(id);queue.push(id);}
  return rows.filter(row=>!roots.has(row.id));
}
function assetPlan(db,s,selected,rows,cutoff){
  const assetIds=new Set(rows.flatMap(row=>assetsIn(parsed(row.meta)||{})));
  if(!assetIds.size||!s.has('chat_images'))return {ids:[],bytes:0,blockedUnknownSchema:s.unknown.length>0};
  // New tables might contain JSON references to a shared asset. No attachment
  // reclamation is attempted until that schema is explicitly reviewed.
  if(s.unknown.length)return {ids:[],bytes:0,blockedUnknownSchema:true};
  const candidates=new Map();
  for(const id of assetIds){
    const columns=['id','created_at',...(s.hasColumn('chat_images','is_sticker')?['is_sticker']:[])];
    const row=db.prepare('SELECT '+columns.map(quote).join(',')+',length(image) AS bytes FROM chat_images WHERE id=?').get(id);
    if(row&&!row.is_sticker&&time(row.created_at)!==null&&time(row.created_at)<cutoff)candidates.set(id,row);
  }
  if(!candidates.size)return {ids:[],bytes:0,blockedUnknownSchema:false};
  const expression=regexFor(candidates.keys());
  const protectedIds=new Set();
  for(const [table,columns]of s.tables){
    if(['chat_images','chat_transcripts','buyer_image_descriptions','wechat_buyer_media'].includes(table))continue;
    const fields=columns.filter(column=>!/(?:BLOB)/iu.test(column.type)).map(column=>column.name);
    if(!fields.length)continue;
    for(const row of db.prepare('SELECT '+textFields(fields)+' FROM '+quote(table)).iterate()){
      if(table==='messages'&&selected.has(row.id)||table==='wechat_outbox'&&selected.has(row.message_id))continue;
      for(const value of Object.values(row))if(typeof value==='string'){
        expression.lastIndex=0;for(const match of value.matchAll(expression))protectedIds.add(match[0].toLowerCase());
      }
    }
  }
  // A future foreign-key child is another preservation boundary even if it
  // lacks a text-shaped column in the generic reference scan.
  for(const reference of s.foreignKeys.filter(ref=>ref.table==='chat_images'&&ref.child!=='chat_transcripts')){
    for(const id of candidates.keys())if(hasRow(db,s,reference.child,reference.from,id))protectedIds.add(id.toLowerCase());
  }
  const result=[...candidates.values()].filter(row=>!protectedIds.has(row.id.toLowerCase()));
  return {ids:result.map(row=>row.id).sort(),bytes:result.reduce((total,row)=>total+row.bytes,0),blockedUnknownSchema:false};
}

function buildPlan(db,args){
  const {now,cutoff}=options(args),cutoffMs=time(cutoff),s=schema(db);
  if(db.prepare('PRAGMA foreign_key_check').get())fail('RETENTION_INTEGRITY_FAILED');
  const counts={conversations:0,messages:0,buyerMediaBytes:0,chatAssets:0,chatAssetBytes:0,outboxRows:0,callbacks:0};
  const blockedCounts={},chosen=[];let selectedRows=[];
  const blocked=reason=>{blockedCounts[reason]=(blockedCounts[reason]||0)+1;};
  const highest=db.prepare('SELECT MAX(rowid) AS id FROM messages').get().id;
  // SQL eliminates recent conversations without materializing bodies/BLOBs.
  // Content/date checks below independently fail closed before selecting IDs.
  const query=`SELECT c.id,c.mode,c.version,c.created_at,MAX(m.created_at) AS latest,COUNT(m.id) AS count
    FROM conversations c JOIN messages m ON m.conversation_id=c.id GROUP BY c.id
    HAVING MAX(m.created_at)<? AND COUNT(m.id)>1`;
  const total=db.prepare('SELECT COUNT(*) AS n FROM ('+query+')').get(cutoff).n;
  // A fixed first page would starve later chats behind preserved order cases.
  // Rotate the bounded window by China calendar day, with wraparound. Plan and
  // apply use the same frozen clock, so both select an identical window.
  const start=total?(Math.floor((now+8*3600000)/86400000)*MAX_SCAN_CONVERSATIONS)%total:0;
  const wanted=Math.min(total,MAX_SCAN_CONVERSATIONS);
  const candidates=wanted?db.prepare(query+' ORDER BY latest,c.id LIMIT ? OFFSET ?').all(cutoff,wanted,start):[];
  if(candidates.length<wanted)candidates.push(...db.prepare(query+' ORDER BY latest,c.id LIMIT ? OFFSET 0').all(cutoff,wanted-candidates.length));
  let batchLimited=total>MAX_SCAN_CONVERSATIONS,scanned=0;
  for(const c of candidates){
    scanned++;
    if(chosen.length>=MAX_CONVERSATIONS){batchLimited=true;break;}
    if(c.mode!=='ai'){blocked('human-or-unknown-mode');continue;}
    if(time(c.created_at)===null){blocked('invalid-conversation-time');continue;}
    if(c.count>MAX_MESSAGES||selectedRows.length+c.count-1>MAX_MESSAGES){blocked('batch-limit');batchLimited=true;continue;}
    if(protectedConversationTables.some(table=>hasRow(db,s,table,'conversation_id',c.id))){blocked('order-aftersale-or-learning');continue;}
    if(s.has('conversation_assignments')){
      const assignment=db.prepare('SELECT state FROM conversation_assignments WHERE conversation_id=?').get(c.id);
      if(assignment&&assignment.state!=='resolved'){blocked('pending-assignment');continue;}
    }
    if(s.has('conversation_read_states')&&db.prepare("SELECT 1 FROM conversation_read_states WHERE conversation_id=? AND mark_kind='unread'").get(c.id)){blocked('explicitly-unread');continue;}
    if(s.has('wechat_outbox')&&db.prepare("SELECT 1 FROM wechat_outbox WHERE conversation_id=? AND status NOT IN ('sent','cancelled') LIMIT 1").get(c.id)){blocked('pending-delivery');continue;}
    const rows=db.prepare('SELECT rowid AS messageRowid,id,conversation_id,role,body,meta,created_at FROM messages WHERE conversation_id=? ORDER BY rowid LIMIT ?').all(c.id,MAX_MESSAGES+1);
    if(rows.length!==c.count||rows.some(row=>time(row.created_at)===null||time(row.created_at)>=cutoffMs||!['buyer','assistant','human','system'].includes(row.role)||!parsed(row.meta))){blocked('invalid-or-recent-message');continue;}
    if(rows.some(row=>business.test(row.body)||purchasedProse.test(row.body)||isPurchasedOrderStockQuestion(row.body)||protectedMetadata.some(key=>parsed(row.meta)[key]!=null)||parsed(row.meta).msgType==='order_share')){blocked('order-or-aftersale-message');continue;}
    if(rows.some(row=>{const meta=parsed(row.meta);return meta.handoffBlocking||meta.pendingCategory||meta.pendingRequiredCategory;})){blocked('pending-human-task');continue;}
    const last=rows.findLast(row=>row.role!=='system'),lastBuyer=rows.findLast(row=>row.role==='buyer');
    if(!last||!lastBuyer||last.messageRowid<=lastBuyer.messageRowid||!closeReply(last,parsed(last.meta))
      ||parsed(last.meta).replyTo!=null&&parsed(last.meta).replyTo!==lastBuyer.id){blocked('unfinished-conversation');continue;}
    const binding=s.has('conversation_accounts')?db.prepare('SELECT account_id FROM conversation_accounts WHERE conversation_id=?').get(c.id):null;
    const accountId=binding?.account_id;
    if(s.has('wechat_outbox')){
      const boxes=db.prepare('SELECT account_id,created_at,message_id,payload,reply_to FROM wechat_outbox WHERE conversation_id=?').all(c.id);
      if(boxes.some(row=>row.account_id!==accountId||time(row.created_at)===null||time(row.created_at)>=cutoffMs||!parsed(row.payload))){blocked('invalid-delivery-scope');continue;}
    }
    const childBlock=blockForMessageChildren(db,s,rows,accountId,c.id,cutoffMs);if(childBlock){blocked(childBlock);continue;}
    // Keep a small final message and the global rowid high-water row. The
    // application uses hidden rowids for unread/learning cursors; reusing them
    // after deleting every last row could hide newly arriving buyer messages.
    const remove=rows.filter(row=>row.id!==rows.at(-1).id&&row.messageRowid!==highest);
    if(!remove.length){blocked('only-high-water-marker');continue;}
    selectedRows.push(...remove);chosen.push({id:c.id,version:c.version,lastId:rows.at(-1).id});
  }
  selectedRows=preserveReferencedMessages(db,s,selectedRows);
  const selected=new Set(selectedRows.map(row=>row.id));
  const assets=assetPlan(db,s,selected,selectedRows,cutoffMs);
  for(const row of selectedRows){
    if(s.has('wechat_buyer_media'))counts.buyerMediaBytes+=db.prepare('SELECT COALESCE(length(media),0) AS bytes FROM wechat_buyer_media WHERE message_id=?').get(row.id)?.bytes||0;
    if(s.has('wechat_outbox'))counts.outboxRows+=db.prepare('SELECT COUNT(*) AS n FROM wechat_outbox WHERE message_id=?').get(row.id).n;
  }
  counts.conversations=new Set(selectedRows.map(row=>row.conversation_id)).size;counts.messages=selectedRows.length;counts.chatAssets=assets.ids.length;counts.chatAssetBytes=assets.bytes;
  const planHash=digest({version:1,cutoff,conversations:chosen,messages:selectedRows.map(row=>[row.id,row.messageRowid,digest([row.role,row.body,row.meta,row.created_at])]),assets:assets.ids,counts,blockedCounts});
  return {public:{version:1,mode:'plan',cutoff,keepMonths:2,planHash,counts,blockedCounts,scannedConversations:scanned,batchLimited,assetCleanupSkippedUnknownSchema:assets.blockedUnknownSchema,
      preserves:{orders:true,aftersales:true,buyerIdentity:true,knowledgeAndRules:true,unfinishedConversations:true,rowidHighWater:true},untouchedStores:['callback-audit','gateway-inbox','aftersale-evidence','training-knowledge'],physicalSpaceReclaimed:false},
    rows:selectedRows,assetIds:assets.ids,schema:s,now};
}

/** Read-only plan. IDs and customer text never leave the module. */
export function planChatRetention(db,args={}){return buildPlan(db,args).public;}

/** Atomic logical deletion. Disk compaction is a separate verified operation. */
export function applyChatRetention(db,args={}){
  if(db.isTransaction)fail('RETENTION_TRANSACTION_BUSY');
  if(typeof args.expectedPlanHash!=='string'||!/^[a-f0-9]{64}$/u.test(args.expectedPlanHash))fail('RETENTION_PLAN_REQUIRED');
  options(args);db.exec('BEGIN IMMEDIATE');
  try{
    const plan=buildPlan(db,args);if(plan.public.planHash!==args.expectedPlanHash)fail('RETENTION_PLAN_CHANGED');
    const before=db.prepare('PRAGMA freelist_count').get().freelist_count;
    for(const row of plan.rows){
      for(const table of ['buyer_image_descriptions','wechat_buyer_media','wechat_outbox'])if(plan.schema.has(table))db.prepare('DELETE FROM '+quote(table)+' WHERE message_id=?').run(row.id);
      const result=db.prepare('DELETE FROM messages WHERE id=? AND rowid=?').run(row.id,row.messageRowid);if(result.changes!==1)fail('RETENTION_PLAN_CHANGED');
    }
    for(const id of plan.assetIds){
      if(plan.schema.has('chat_transcripts'))db.prepare('DELETE FROM chat_transcripts WHERE asset_id=?').run(id);
      if(db.prepare('DELETE FROM chat_images WHERE id=?').run(id).changes!==1)fail('RETENTION_PLAN_CHANGED');
    }
    if(db.prepare('PRAGMA foreign_key_check').get())fail('RETENTION_INTEGRITY_FAILED');
    const after=db.prepare('PRAGMA freelist_count').get().freelist_count,pageSize=db.prepare('PRAGMA page_size').get().page_size;
    db.exec('COMMIT');
    return {...plan.public,mode:'apply',complete:true,completedAt:new Date(plan.now).toISOString(),reusableBytesIncrease:Math.max(0,after-before)*pageSize,physicalSpaceReclaimed:false};
  }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
}
