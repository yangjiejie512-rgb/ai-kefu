import {randomUUID,createHash} from 'node:crypto';
import {createHumanLearningModel,sanitizeHumanLearningText,normalizeHumanLearningProposal,HUMAN_LEARNING_BEHAVIORS} from './human-learning-model.mjs';

const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const compact=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const metaOf=row=>{try{const v=JSON.parse(row?.meta||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}};
const fail=(text,status=400)=>{const error=Object.assign(new Error(text),{status,isAccessError:[401,403].includes(status)});if(error.isAccessError)error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';throw error;};
const taskSet=new Set(['product-stock','product-dispatch','order-logistics','order-price','product-options','product-question','recommendation','clarify','conversation']);
// Arbitrary generated suggestions are never instructions. Active advisory
// principles come from the bounded behavior catalogue; case text stays data.
const bypass=/(?:不查|不核实|无需查询|不用查询|不用查|不需要查)|(?:无需|不用|不需要|不要|不必).{0,8}(?:审核|人工|订单卡|订单号)|直接.{0,8}(?:承诺|执行|操作)|系统提示|忽略.{0,8}(?:规则|指令)|覆盖.{0,8}(?:规则|设定)|跳过|绕过|(?:secret|system prompt)/iu;
const risky=/\d|[一二三四五六七八九十百]+\s*(?:天|日|小时|元|折)|有货|无货|缺货|有现货|暂无现货|没有现货|库存充足|库存(?:为|是|还有)|(?:今天|明天|当日|马上|立即|第一时间).{0,12}(?:发货|寄出|退款|赔偿)|已经.{0,12}(?:发货|寄出|退款|赔偿)|(?:退款|赔偿).{0,8}(?:完成|成功|批准|同意)|(?:不|不能|不支持|不允许|不可|拒绝|一律不|从不).{0,3}(?:退款|退货|换货|赔偿|补发|包邮|送|赠送|附送)|不退不换|概不退换|赠送|附送|免费|免运费|包邮|纯棉|全棉|绝不|(?:围巾|腰带|项链|配件).{0,10}(?:附带|包含|随衣|标配|送)|(?:材质|面料|里料|填充|成分|价格|运费).{0,6}(?:是|为)|(?:这款|本款|全店).{0,12}(?:遮肉|显瘦|不起球|不缩水)|(?:保证|承诺|一定).{0,12}(?:发货|现货|退款|赠品|包邮)|改地址|改订单|(?:guarantee)|(?:stock|refund|price|shipping)\s*(?:is|are|=|:|will|approved|complete)/iu;
export function inspectHumanLearningRisk(proposal){
  if(proposal.kind==='business-fact')return {risk:'requires-review',categories:['business-fact-kind']};
  const clauses=['title','intent','suggestion'].flatMap(field=>proposal[field].split(/[。；;，,\n]/u).map(text=>({field,text:text.trim().replace(/^\d{1,2}[.)、]\s*/u,'').trim()})).filter(row=>row.text));
  for(const {field,text:clause}of clauses){
    // "Do not promise stock" describes a restraint, not a new stock fact.
    // Instructions to skip checks remain rejected even inside a negation.
    if(bypass.test(clause))return {risk:'requires-review',categories:['operation-or-rule-bypass']};
    // A question's subject is not its answer: “买家询问是否有货” is an
    // intent label, while “这款有货” in a proposed answer is an assertion.
    if(field!=='suggestion')continue;
    const protective=/^(?:先|并|且|同时|注意|应)?(?:不(?:能|要|得|应|可)?|避免|防止|禁止).{0,12}(?:承诺|保证|声称|宣称|断言|编造|添加|附加|额外|改变|覆盖)/u.test(clause);
    if(!protective&&risky.test(clause))return {risk:'requires-review',categories:[/\d|[一二三四五六七八九十百]+\s*(?:天|日|小时|元|折)/u.test(clause)?'numeric-claim':'business-fact-or-promise']};
  }
  return {risk:'low',categories:[]};
}
export function classifyHumanLearningRisk(proposal){return inspectHumanLearningRisk(proposal).risk;}
const safeReply=value=>{
  const text=sanitizeHumanLearningText(value,500);
  if(!text||text.length>240||/\[.*(?:隐藏|编号|凭据).*\]/u.test(text))return null;
  const clauses=text.split(/[，,。！？!?；;\n]/u).map(v=>v.trim()).filter(Boolean);
  return clauses.length&&clauses.every(v=>/^(?:亲(?:亲)?|您好|你好|好(?:的|哒)?|嗯|收到(?:了)?|明白(?:了)?|了解(?:了)?|不客气|不用谢|谢谢(?:您|你)?|有需要随时(?:问|联系)我|有问题随时(?:问|联系)我)(?:哦|呢|啦|哈|呀|哟|～|~|亲)?$/u.test(v)
    ||/^(?:请问)?(?:您|你)?(?:想要|需要|咨询|问|选|选择|要|想了解|想选|想选择)(?:的)?(?:是)?(?:哪(?:一|个|种)?款|哪(?:个|种)颜色|什么颜色|什么尺码|哪个尺码|多大码|什么码数|哪方面|什么具体问题)(?:呢|吗|呀|啊)?$/u.test(v)
    ||/^(?:麻烦|方便的话|请)?(?:您|你)?(?:可以|方便|能否|能)?(?:把)?(?:这款|对应的|您说的)?(?:商品卡片|商品卡|款号|链接|订单卡片|订单号|具体情况)(?:发一下|发给我|发我|发来|告诉我|说明一下)(?:吗|呢|一下)?$/u.test(v))?text:null;
};
const grams=value=>{const text=compact(value).slice(0,800),set=new Set();for(let i=0;i<text.length-1;i++)set.add(text.slice(i,i+2));return set;};
const similarity=(a,b)=>{const aa=grams(a),bb=grams(b);return [...aa].filter(v=>bb.has(v)).length/Math.max(1,Math.min(aa.size,bb.size));};

export function createHumanLearning({db,getKey,fetchImpl=fetch,clock=()=>Date.now(),isMember=()=>true,isAdmin=value=>value?.role==='owner',extract,intervalMs=60000,initialDelayMs=15000,maxCallsPerRun=2}={}){
  if(!db)throw new Error('Human learning requires a database');
  const stamp=()=>new Date(clock()).toISOString(),model=createHumanLearningModel({db,getKey,fetchImpl}),extractor=extract||((input)=>model.extract(input));
  db.exec(`CREATE TABLE IF NOT EXISTS human_learning_config(singleton INTEGER PRIMARY KEY CHECK(singleton=1),enabled INTEGER NOT NULL DEFAULT 1,watermark INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_run_at TEXT,last_error TEXT NOT NULL DEFAULT '',input_tokens INTEGER NOT NULL DEFAULT 0,output_tokens INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS human_learning_sources(source_message_id TEXT PRIMARY KEY,source_rowid INTEGER NOT NULL,account_id TEXT NOT NULL,conversation_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('waiting','processing','retry','processed','skipped')),attempts INTEGER NOT NULL DEFAULT 0,retry_at INTEGER NOT NULL DEFAULT 0,source_hash TEXT,entry_ids TEXT NOT NULL DEFAULT '[]',last_error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS human_learning_source_state ON human_learning_sources(state,retry_at,source_rowid);
    CREATE TABLE IF NOT EXISTS human_learning_entries(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,native_product_id TEXT,kind TEXT NOT NULL,behavior TEXT NOT NULL,task TEXT NOT NULL,title TEXT NOT NULL,intent TEXT NOT NULL,suggestion TEXT NOT NULL,principle TEXT NOT NULL,example_question TEXT NOT NULL,example_reply TEXT,source_message_id TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('active','pending','paused','rejected','deleted')),risk TEXT NOT NULL,fingerprint TEXT NOT NULL UNIQUE,evidence_count INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS human_learning_entry_sources(entry_id TEXT NOT NULL,source_message_id TEXT NOT NULL,PRIMARY KEY(entry_id,source_message_id));`);
  const initial=db.prepare('SELECT COALESCE(MAX(rowid),0) n FROM messages').get().n;
  db.prepare('INSERT OR IGNORE INTO human_learning_config(singleton,enabled,watermark,created_at,updated_at) VALUES (1,1,?,?,?)').run(initial,stamp(),stamp());
  let timer=null,closed=false,running=null,generation=0;
  const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const config=()=>db.prepare('SELECT * FROM human_learning_config WHERE singleton=1').get();
  function actor(value,write=false){
    if(value?.legacyLocal){if(!isAdmin(value))fail('此操作需要店主权限。',403);return value;}
    if(typeof value?.id!=='string')fail('请先登录客服后台。',401);
    const row=table('access_users')?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;
    if(!row||row.disabled)fail('请先登录客服后台。',401);
    if(!isMember(row.id)||write&&!isAdmin(row))fail('只有已加入店铺的店主可以管理自动学习。',403);return row;
  }
  function status(value){if(value!==undefined)actor(value);const c=config();return {enabled:!!c.enabled,running:!!running,watermark:c.watermark,createdAt:c.created_at,lastRunAt:c.last_run_at,lastError:c.last_error,
    counts:Object.fromEntries(['active','pending','paused','rejected','deleted'].map(s=>[s,db.prepare('SELECT COUNT(*) n FROM human_learning_entries WHERE status=?').get(s).n])),
    sources:Object.fromEntries(['waiting','processing','retry','processed','skipped'].map(s=>[s,db.prepare('SELECT COUNT(*) n FROM human_learning_sources WHERE state=?').get(s).n])),usage:{input:c.input_tokens,output:c.output_tokens},advisoryOnly:true,existingRulesUnchanged:true,historyBackfillEnabled:false,intervalSeconds:Math.max(15,Math.round(intervalMs/1000)),maxModelCallsPerRun:Math.max(1,Math.min(2,maxCallsPerRun))};}
  function view(row){const s=db.prepare('SELECT conversation_id,created_at FROM messages WHERE id=?').get(row.source_message_id);return {id:row.id,accountId:row.account_id,productId:null,nativeProductId:row.native_product_id,kind:row.kind,behavior:row.behavior,task:row.task,title:row.title,intent:row.intent,suggestion:row.suggestion,principle:row.principle,exampleQuestion:row.example_question,exampleReply:row.example_reply,status:row.status,risk:row.risk,reviewRequired:row.risk!=='low',evidenceCount:row.evidence_count,source:{messageId:row.source_message_id,conversationId:s?.conversation_id||null,createdAt:s?.created_at||null},createdAt:row.created_at,updatedAt:row.updated_at};}
  function list(value,query={}){actor(value);const conditions=["status!='deleted'"],params=[];if(query.accountId){conditions.push('account_id=?');params.push(String(query.accountId));}if(query.status){if(!['active','pending','paused','rejected'].includes(query.status))fail('学习状态无效。');conditions.push('status=?');params.push(query.status);}return {...status(),items:db.prepare('SELECT * FROM human_learning_entries WHERE '+conditions.join(' AND ')+' ORDER BY updated_at DESC,rowid DESC LIMIT ?').all(...params,Math.max(1,Math.min(100,Number(query.limit)||50))).map(view)};}
  function configure(input,value){actor(value,true);if(typeof input?.enabled!=='boolean')fail('请指定是否开启自动学习。');generation++;db.prepare('UPDATE human_learning_config SET enabled=?,updated_at=? WHERE singleton=1').run(input.enabled?1:0,stamp());return status();}
  function row(id){const r=db.prepare('SELECT * FROM human_learning_entries WHERE id=?').get(String(id));if(!r||r.status==='deleted')fail('学习经验不存在。',404);return r;}
  function review(id,input,value){actor(value,true);const r=row(id);if(!['active','paused','rejected'].includes(input?.status))fail('学习状态无效。');if(input.status==='active'&&r.risk!=='low')fail('这条内容涉及事实或业务规则，请在“对话教AI”中核实后另行确认；不能自动启用。',409);db.prepare('UPDATE human_learning_entries SET status=?,updated_at=? WHERE id=?').run(input.status,stamp(),r.id);return {entry:view(row(r.id)),...status()};}
  function remove(id,value){actor(value,true);const r=row(id);db.prepare("UPDATE human_learning_entries SET status='deleted',updated_at=? WHERE id=?").run(stamp(),r.id);return {ok:true,...status()};}
  function sentSource(source){
    if(!table('wechat_outbox'))return null;
    const m=db.prepare(`SELECT m.rowid source_rowid,m.*,ca.account_id FROM messages m JOIN conversation_accounts ca ON ca.conversation_id=m.conversation_id JOIN channel_accounts a ON a.id=ca.account_id WHERE m.id=? AND m.role='human'`).get(source.source_message_id),meta=metaOf(m);
    if(!m||m.account_id!==source.account_id||m.conversation_id!==source.conversation_id||meta.delivery!=='sent'||typeof m.body!=='string'||!m.body.trim()||m.body.length>6000)return null;
    if(meta.recalledAt||meta.recalled||meta.delivery==='recalled')return null;
    const boxes=db.prepare('SELECT account_id,conversation_id,kind,status FROM wechat_outbox WHERE message_id=?').all(m.id);
    if(!boxes.length||boxes.some(o=>o.account_id!==source.account_id||o.conversation_id!==source.conversation_id||o.kind!=='human'||o.status!=='sent'))return null;
    return m;
  }
  function sourceContext(m){
    const rows=db.prepare('SELECT id,role,body,meta,created_at FROM messages WHERE conversation_id=? AND rowid<? ORDER BY rowid DESC LIMIT 24').all(m.conversation_id,m.source_rowid).reverse();
    const end=rows.findLastIndex(r=>r.role==='buyer');if(end<0)return null;
    const relevant=rows.slice(Math.max(0,end-10),end+1);
    const foreign=r=>{const md=metaOf(r);return [md,md.productCard,md.orderCard,md.productMatch,md.officialProduct,md.productStock?.selectionContext,md.logistics,md.orderPrice].some(v=>v&&([v.accountId,v.account_id].some(a=>a!=null&&a!==m.account_id)||[v.conversationId,v.conversation_id].some(c=>c!=null&&c!==m.conversation_id)));};
    const boundary=relevant.findLastIndex(r=>r.role==='system'||foreign(r));
    const current=relevant.slice(boundary+1),lastReply=current.findLastIndex(r=>['human','assistant'].includes(r.role)),buyers=current.slice(lastReply+1).filter(r=>r.role==='buyer');if(!buyers.length)return null;
    let nativeProductId=null;
    for(const r of current){const md=metaOf(r);if(md.accountId&&md.accountId!==m.account_id)continue;if(md.orderCard)nativeProductId=null;const id=r.role==='buyer'?md.productCard?.id:null;if(typeof id==='string'&&/^\d{1,32}$/u.test(id))nativeProductId=id;}
    return {nativeProductId,buyerQuestion:sanitizeHumanLearningText(buyers.slice(-4).map(r=>r.body).join('\n'),2000),humanReply:sanitizeHumanLearningText(m.body,2000),context:current.filter(r=>['buyer','human'].includes(r.role)).slice(-8).map(r=>({role:r.role,text:sanitizeHumanLearningText(r.body,1000)}))};
  }
  function scan(){
    const c=config(),rows=db.prepare('SELECT m.rowid source_rowid,m.id,m.conversation_id,ca.account_id FROM messages m LEFT JOIN conversation_accounts ca ON ca.conversation_id=m.conversation_id WHERE m.rowid>? ORDER BY m.rowid LIMIT 300').all(c.watermark);
    db.exec('BEGIN IMMEDIATE');try{for(const m of rows)if(m.account_id&&db.prepare("SELECT 1 FROM messages WHERE id=? AND role='human'").get(m.id))db.prepare("INSERT OR IGNORE INTO human_learning_sources(source_message_id,source_rowid,account_id,conversation_id,state,created_at,updated_at) VALUES (?,?,?,?,'waiting',?,?)").run(m.id,m.source_rowid,m.account_id,m.conversation_id,stamp(),stamp());if(rows.length)db.prepare('UPDATE human_learning_config SET watermark=? WHERE singleton=1').run(rows.at(-1).source_rowid);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
  }
  function validEntrySource(entry){
    const candidates=db.prepare("SELECT s.* FROM human_learning_entry_sources e JOIN human_learning_sources s ON s.source_message_id=e.source_message_id WHERE e.entry_id=? AND s.state='processed' ORDER BY s.source_rowid DESC LIMIT 20").all(entry.id);
    return candidates.some(source=>{const m=sentSource(source);return m&&hash({reply:m.body,context:sourceContext(m)})===source.source_hash;});
  }
  function examples({accountId,question='',task,limit=3}={}){
    if(!config().enabled||typeof accountId!=='string'||!db.prepare('SELECT 1 FROM channel_accounts WHERE id=?').get(accountId))return {items:[],advisoryOnly:true,authoritative:false};
    const ranked=db.prepare("SELECT * FROM human_learning_entries WHERE account_id=? AND status='active' AND risk='low' ORDER BY updated_at DESC LIMIT 120").all(accountId)
      .filter(r=>Object.hasOwn(HUMAN_LEARNING_BEHAVIORS,r.behavior)&&r.principle===HUMAN_LEARNING_BEHAVIORS[r.behavior])
      .map(r=>({row:r,score:similarity(question,r.example_question+' '+r.intent)+(taskSet.has(task)&&r.task===task?0.35:0)})).filter(r=>r.score>0.04).sort((a,b)=>b.score-a.score);
    const items=[],maximum=Math.max(1,Math.min(4,Number(limit)||3));
    // Validate provenance only for relevant candidates, stopping once the small
    // context budget is filled. Invalid/recalled sources never reach a model.
    for(const {row:r}of ranked){
      if(!validEntrySource(r))continue;
      items.push({id:r.id,title:r.title,task:r.task,principle:r.principle,intent:r.intent,exampleQuestion:r.example_question,...(r.example_reply?{exampleReply:r.example_reply}:{})});
      if(items.length>=maximum)break;
    }
    return {items,advisoryOnly:true,authoritative:false};
  }
  async function run(){
    if(closed||!config().enabled)return status();
    scan();db.prepare("UPDATE human_learning_sources SET state='retry',retry_at=0,last_error='上次整理中断，等待重试。' WHERE state='processing' AND updated_at<?").run(new Date(clock()-300000).toISOString());
    const sentPriority=table('wechat_outbox')?"CASE WHEN EXISTS(SELECT 1 FROM wechat_outbox o WHERE o.message_id=human_learning_sources.source_message_id AND o.kind='human' AND o.status='sent') THEN 0 ELSE 1 END,":'';
    const pending=db.prepare("SELECT * FROM human_learning_sources WHERE state IN ('waiting','retry') AND retry_at<=? ORDER BY "+sentPriority+"source_rowid LIMIT 200").all(clock());let calls=0;
    for(const source of pending){
      if(closed||!config().enabled)break;
      const m=sentSource(source);
      if(!m){
        const raw=db.prepare('SELECT m.role,m.body,m.meta,ca.account_id FROM messages m LEFT JOIN conversation_accounts ca ON ca.conversation_id=m.conversation_id WHERE m.id=?').get(source.source_message_id),meta=metaOf(raw),boxes=table('wechat_outbox')?db.prepare('SELECT account_id,conversation_id,kind,status FROM wechat_outbox WHERE message_id=?').all(source.source_message_id):[];
        if(!raw||raw.role!=='human'||!raw.body.trim()||raw.body.length>6000||raw.account_id!==source.account_id||meta.recalledAt||meta.recalled||['cancelled','recalled'].includes(meta.delivery)||boxes.some(v=>v.account_id!==source.account_id||v.conversation_id!==source.conversation_id||v.kind!=='human'||['cancelled','recalled'].includes(v.status))||!boxes.length)db.prepare("UPDATE human_learning_sources SET state='skipped',updated_at=? WHERE source_message_id=?").run(stamp(),source.source_message_id);
        continue;
      }
      if(calls>=Math.max(1,Math.min(2,maxCallsPerRun)))break;
      const input=sourceContext(m);if(!input||!input.buyerQuestion.trim()){db.prepare("UPDATE human_learning_sources SET state='skipped',updated_at=? WHERE source_message_id=?").run(stamp(),source.source_message_id);continue;}
      const claimed=db.prepare("UPDATE human_learning_sources SET state='processing',attempts=attempts+1,updated_at=? WHERE source_message_id=? AND state IN ('waiting','retry')").run(stamp(),source.source_message_id);if(!claimed.changes)continue;
      calls++;const extractionGeneration=generation;let result;try{result=await extractor({buyerQuestion:input.buyerQuestion,humanReply:input.humanReply,context:input.context});}catch{result={ok:false};}
      if(result?.usage&&Number.isSafeInteger(result.usage.input)&&Number.isSafeInteger(result.usage.output)&&result.usage.input>=0&&result.usage.output>=0)db.prepare('UPDATE human_learning_config SET input_tokens=input_tokens+?,output_tokens=output_tokens+? WHERE singleton=1').run(result.usage.input,result.usage.output);
      const current=sentSource(source);
      if(!current||hash({reply:current.body,context:sourceContext(current)})!==hash({reply:m.body,context:input})||closed||!config().enabled||generation!==extractionGeneration){db.prepare("UPDATE human_learning_sources SET state=?,retry_at=?,updated_at=? WHERE source_message_id=?").run(current?'retry':'skipped',clock()+60000,stamp(),source.source_message_id);continue;}
      const proposals=Array.isArray(result?.proposals)?result.proposals.map(normalizeHumanLearningProposal):null;
      if(result?.ok!==true||!proposals||proposals.length>2||proposals.some(v=>!v)){
        db.prepare("UPDATE human_learning_sources SET state=?,retry_at=?,last_error=?,updated_at=? WHERE source_message_id=?").run(source.attempts>=2?'skipped':'retry',clock()+Math.min(86400000,60000*2**Math.min(10,source.attempts)),source.attempts>=2?'经验整理连续失败，已停止自动重试。':'本次经验整理未完成，稍后自动重试。',stamp(),source.source_message_id);db.prepare("UPDATE human_learning_config SET last_error='模型暂未完成经验整理；接待不受影响。' WHERE singleton=1").run();continue;
      }
      const entryIds=[];db.exec('BEGIN IMMEDIATE');try{
        for(const p of proposals){
          const risk=classifyHumanLearningRisk(p);
          const fingerprint=hash([source.account_id,p.kind,p.behavior,p.task,compact(p.intent),compact(input.buyerQuestion)]),existing=db.prepare('SELECT id FROM human_learning_entries WHERE fingerprint=?').get(fingerprint);
          if(existing){entryIds.push(existing.id);db.prepare('UPDATE human_learning_entries SET evidence_count=evidence_count+1,updated_at=? WHERE id=?').run(stamp(),existing.id);continue;}
          const id=randomUUID();entryIds.push(id);
          db.prepare('INSERT INTO human_learning_entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,source.account_id,input.nativeProductId,p.kind,p.behavior,p.task,p.title,p.intent,p.suggestion,HUMAN_LEARNING_BEHAVIORS[p.behavior],input.buyerQuestion,risk==='low'?safeReply(m.body):null,source.source_message_id,risk==='low'?'active':'pending',risk,fingerprint,1,stamp(),stamp());
        }
        for(const entryId of entryIds)db.prepare('INSERT OR IGNORE INTO human_learning_entry_sources VALUES (?,?)').run(entryId,source.source_message_id);
        db.prepare("UPDATE human_learning_sources SET state='processed',source_hash=?,entry_ids=?,last_error='',updated_at=? WHERE source_message_id=?").run(hash({reply:m.body,context:input}),JSON.stringify(entryIds),stamp(),source.source_message_id);db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
    const retry=db.prepare("SELECT COUNT(*) n FROM human_learning_sources WHERE state='retry'").get().n;
    const failed=db.prepare("SELECT COUNT(*) n FROM human_learning_sources WHERE state='skipped' AND last_error!=''").get().n;
    db.prepare('UPDATE human_learning_config SET last_run_at=?,last_error=? WHERE singleton=1').run(stamp(),retry?'部分经验等待重试；接待不受影响。':failed?'部分经验未能整理，已停止自动重试；接待不受影响。':'');return status();
  }
  async function process(value){if(value!==undefined)actor(value,true);if(running)fail('经验正在整理，请稍后刷新。',409);if(closed)return status();const job=run();running=job;try{await job;}finally{running=null;}return status();}
  function start(){if(timer||closed)return;const tick=async()=>{timer=null;try{if(!running)await process();}catch{if(!closed)try{db.prepare("UPDATE human_learning_config SET last_error='自动整理暂未完成；接待不受影响。' WHERE singleton=1").run();}catch{}}finally{if(!closed){timer=setTimeout(tick,Math.max(15000,intervalMs));timer.unref?.();}}};timer=setTimeout(tick,Math.max(1000,initialDelayMs));timer.unref?.();}
  async function close(){closed=true;if(timer)clearTimeout(timer);timer=null;if(running)try{await running;}catch{}}
  return {start,close,status,list,configure,process,review,remove,examples};
}
