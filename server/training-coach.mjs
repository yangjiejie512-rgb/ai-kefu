import {randomUUID,randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {AppError} from './assistant.mjs';
import {maskTrainingText} from './training-import.mjs';
import {ensureKnowledgeScopes,saveKnowledgeScope} from './knowledge-scope.mjs';
import {immediateHandoffCategory} from '../shared/reception-policy.mjs';

const types=new Set(['guidance','handoff','qa']),statuses=new Set(['draft','approved','paused']);
const fail=(message,status=400,code)=>{const error=new AppError(message,status);if(code)error.code=code;throw error;};
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const fold=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function redactCoachText(value){return maskTrainingText(value).replace(/\b(?:sk|ak)-[A-Za-z0-9_-]{16,}\b/g,'[已隐藏密钥]').replace(/(?:api[-_ ]?key|appsecret|password|secret|密码|密钥)\s*[:：=]\s*[^\s，。；;]+/gi,'[已隐藏凭据]');}
function string(value,label,max,{optional=false}={}){if(typeof value!=='string'||!value.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)||value.length>max||!optional&&!value.trim())fail(label+'格式无效，最多'+max+'字。');return redactCoachText(value.trim());}
const identifier=(value,label)=>{if(typeof value!=='string'||!value||value.length>100)fail(label+'无效。');return value;};
const knowledgeText=rule=>'买家问题：'+rule.question+'\n店主确认的标准回答：'+rule.answer+'\n来源：超级管理员已确认的训练对话。仅在对应店铺和商品范围内使用。';

export function createTrainingCoach({db,consult,attachments,isMember=()=>true,clock=()=>Date.now(),assertDuplicate}={}){
  if(!db||typeof consult!=='function')throw new Error('Invalid training coach configuration');
  ensureKnowledgeScopes(db);
  db.exec(`CREATE TABLE IF NOT EXISTS training_coach_sessions(
    id TEXT PRIMARY KEY,title TEXT NOT NULL,account_id TEXT REFERENCES channel_accounts(id),product_id TEXT REFERENCES products(id),
    created_by TEXT NOT NULL REFERENCES access_users(id),version INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS training_coach_messages(
    id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES training_coach_sessions(id),role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','completed','failed')),request_id TEXT NOT NULL,meta TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,
    UNIQUE(session_id,request_id,role));
    CREATE TABLE IF NOT EXISTS training_coach_rules(
    id TEXT PRIMARY KEY,session_id TEXT REFERENCES training_coach_sessions(id),source_message_id TEXT REFERENCES training_coach_messages(id),
    type TEXT NOT NULL CHECK(type IN ('guidance','handoff','qa')),title TEXT NOT NULL,content TEXT NOT NULL,keywords TEXT NOT NULL DEFAULT '[]',question TEXT NOT NULL DEFAULT '',answer TEXT NOT NULL DEFAULT '',
    account_id TEXT REFERENCES channel_accounts(id),product_id TEXT REFERENCES products(id),status TEXT NOT NULL CHECK(status IN ('draft','approved','paused')),version INTEGER NOT NULL DEFAULT 1,
    knowledge_id TEXT REFERENCES knowledge(id),created_by TEXT NOT NULL REFERENCES access_users(id),reviewed_by TEXT REFERENCES access_users(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS coach_rules_status_scope ON training_coach_rules(status,account_id,product_id);
    CREATE INDEX IF NOT EXISTS coach_messages_session ON training_coach_messages(session_id,created_at);`);
  db.prepare("UPDATE training_coach_messages SET state='failed',meta=json_set(meta,'$.error',?) WHERE role='user' AND state='pending'").run('上次整理中断，消息已保存，请重新发送。');
  const running=new Set(),secret=randomBytes(32),stamp=()=>new Date(clock()).toISOString();
  function transaction(fn){const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');try{const result=fn();if(own)db.exec('COMMIT');return result;}catch(error){if(own)db.exec('ROLLBACK');throw error;}}
  function actor(value){const row=typeof value?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;if(!row||row.disabled)fail('请先登录超级管理员账号。',401,'AUTH_REQUIRED');if(row.role!=='owner'||!isMember(row.id))fail('只有已加入店铺的超级管理员可以管理训练对话。',403,'ACCESS_FORBIDDEN');return row;}
  function scope(input,active=true){const result={account_id:input.accountId??null,product_id:input.productId??null};for(const [key,label] of [['account_id','店铺'],['product_id','商品']]){if(result[key]==='')result[key]=null;if(result[key]!==null&&(typeof result[key]!=='string'||result[key].length>100||!result[key].trim()))fail(label+'编号无效。');}if(result.account_id&&!db.prepare('SELECT 1 FROM channel_accounts WHERE id=?').get(result.account_id))fail('所选店铺不存在。',409);if(result.product_id&&!db.prepare('SELECT 1 FROM products WHERE id=?'+(active?" AND status='active'":'')).get(result.product_id))fail('所选商品不存在或已归档。',409);return result;}
  function session(sid,value,active=false){actor(value);identifier(sid,'训练会话编号');const row=db.prepare('SELECT * FROM training_coach_sessions WHERE id=?').get(sid);if(!row)fail('训练会话不存在。',404);if(active)scope({accountId:row.account_id,productId:row.product_id});return row;}
  const sessionView=row=>({id:row.id,title:row.title,accountId:row.account_id,productId:row.product_id,createdBy:row.created_by,version:row.version,createdAt:row.created_at,updatedAt:row.updated_at});
  const ruleView=row=>({id:row.id,sessionId:row.session_id,sourceMessageId:row.source_message_id,type:row.type,title:row.title,content:row.content,keywords:JSON.parse(row.keywords),question:row.question,answer:row.answer,accountId:row.account_id,productId:row.product_id,status:row.status,version:row.version,knowledgeId:row.knowledge_id,createdBy:row.created_by,reviewedBy:row.reviewed_by,createdAt:row.created_at,updatedAt:row.updated_at,...(row.type==='qa'?{mandatoryHandoffCategory:immediateHandoffCategory(row.question)}:{})});
  function readSession(sid,value){const row=session(sid,value),all=db.prepare('SELECT * FROM training_coach_messages WHERE session_id=? ORDER BY rowid').all(sid),messages=all.slice(-500).map(m=>({id:m.id,role:m.role,content:m.content,state:m.state,requestId:m.request_id,createdAt:m.created_at,...JSON.parse(m.meta)})),last=all.at(-1);return {session:sessionView(row),messages,rules:db.prepare('SELECT * FROM training_coach_rules WHERE session_id=? ORDER BY rowid DESC').all(sid).map(ruleView),messageCount:all.length,historyTruncated:all.length>500,contextWindow:24,...(last?.state==='failed'?{lastError:'整理未完成，消息已保存。请重新发送或手工添加规则。'}:{})};}
  function listSessions(value){actor(value);return {sessions:db.prepare('SELECT * FROM training_coach_sessions ORDER BY updated_at DESC,rowid DESC LIMIT 100').all().map(sessionView)};}
  function createSession(input,value){const by=actor(value);if(!object(input))fail('会话设置格式无效。');const scoped=scope(input),time=stamp(),sid=randomUUID(),title=input.title==null?'新的训练对话':string(input.title,'会话标题',120);db.prepare('INSERT INTO training_coach_sessions VALUES (?,?,?,?,?,?,?,?)').run(sid,title,scoped.account_id,scoped.product_id,by.id,0,time,time);return readSession(sid,value);}
  function listRules(value,query={}){actor(value);const conditions=[],params=[];if(query instanceof URLSearchParams)query=Object.fromEntries(query);if(query.status){if(!statuses.has(query.status))fail('规则状态无效。');conditions.push('status=?');params.push(query.status);}if(query.accountId){scope({accountId:query.accountId},false);conditions.push('(account_id IS NULL OR account_id=?)');params.push(query.accountId);}if(query.productId){scope({productId:query.productId},false);conditions.push('(product_id IS NULL OR product_id=?)');params.push(query.productId);}return {rules:db.prepare('SELECT * FROM training_coach_rules'+(conditions.length?' WHERE '+conditions.join(' AND '):'')+' ORDER BY updated_at DESC,rowid DESC').all(...params).map(ruleView)};}
  function normalized(input,old=null,{proposal=false}={}){
    if(!object(input))fail('规则格式无效。');const value={...old,...input};if(!types.has(value.type))fail('请选择表达约定、转人工条件或标准问答。');
    const status=proposal?'draft':value.status||'draft';if(!statuses.has(status))fail('规则状态无效。');
    const question=value.type==='qa'?string(value.question||'','买家问题',2000):'',answer=value.type==='qa'?string(value.answer||'','标准回答',3000):'';
    const title=string(value.title||(question?question.slice(0,70):''),'规则标题',120),content=string(value.content||(question?'买家问题：'+question+'\n标准回答：'+answer:''),'规则内容',value.type==='qa'?6000:4000);
    const rawKeywords=value.type==='handoff'?value.keywords||[]:[];if(!Array.isArray(rawKeywords)||rawKeywords.length>30)fail('转人工关键词最多30个。');const keywords=[...new Map(rawKeywords.map(v=>{const text=string(v,'转人工关键词',100);return [fold(text),text];})).values()];if(keywords.some(v=>!fold(v)))fail('转人工关键词不能只有标点。');if(value.type==='handoff'&&status==='approved'&&!keywords.length)fail('启用转人工规则前，请填写至少一个明确触发关键词。');
    const accountId=Object.hasOwn(input,'accountId')?input.accountId:old?.accountId??old?.account_id;
    const productId=Object.hasOwn(input,'productId')?input.productId:old?.productId??old?.product_id;
    return {type:value.type,title,content,keywords,question,answer,...scope({accountId,productId},status==='approved'),status};
  }
  function duplicates(rule,existing){
    const out=[];for(const row of db.prepare('SELECT * FROM training_coach_rules WHERE id!=? ORDER BY id').all(existing?.id||'')){if(row.type!==rule.type||row.account_id!==rule.account_id||row.product_id!==rule.product_id)continue;const reasons=[];if(fold(row.title)===fold(rule.title))reasons.push('规则标题重复');if(fold(row.content)===fold(rule.content)||rule.type==='qa'&&fold(row.question)===fold(rule.question))reasons.push('规则内容或问法重复');if(reasons.length)out.push({raw:row,detail:{id:row.id,title:row.title,status:row.status,scopeLabel:row.account_id?'指定店铺':'公司通用',productTitle:row.product_id?'指定商品':'通用问题',reasons}});}
    if(rule.type==='qa')for(const row of db.prepare("SELECT * FROM knowledge WHERE status!='archived' AND id!=? ORDER BY id").all(existing?.knowledge_id||'')){const reasons=[];if([fold('训练约定 · '+rule.title),fold(rule.title),fold(rule.question)].includes(fold(row.title)))reasons.push('已有商品知识标题重复');if([fold(knowledgeText(rule)),fold(rule.answer)].includes(fold(row.body)))reasons.push('已有商品知识正文重复');if(reasons.length)out.push({raw:row,detail:{id:row.id,title:row.title,status:row.status,scopeLabel:'商品知识',productTitle:row.product_id?'指定商品':'通用问题',reasons}});}
    return out;
  }
  const signature=body=>createHmac('sha256',secret).update(body).digest();
  function duplicateGuard(rule,input,existing){const matches=duplicates(rule,existing);if(!matches.length)return;const fingerprint=hash({rule,existing:existing||null,matches:matches.map(m=>m.raw)}),now=clock();let valid=false;try{const [body,mac]=String(input.duplicationConfirmation||'').split('.'),received=Buffer.from(mac||'','base64url'),expected=signature(body||'');const decoded=JSON.parse(Buffer.from(body,'base64url').toString());valid=received.length===expected.length&&timingSafeEqual(received,expected)&&decoded.fingerprint===fingerprint&&Number.isSafeInteger(decoded.expiresAt)&&decoded.expiresAt>=now&&decoded.expiresAt<=now+600_000;}catch{}
    if(valid)return;const body=Buffer.from(JSON.stringify({fingerprint,expiresAt:now+600_000})).toString('base64url'),error=new AppError('发现重复训练内容，请核对后选择是否继续保存。',409);error.code='DUPLICATE_CONTENT';error.details={kind:'knowledge',duplicates:matches.slice(0,20).map(m=>m.detail),duplicateCount:matches.length,confirmationToken:body+'.'+signature(body).toString('base64url')};throw error;
  }
  function writeRule(rule,{existing=null,sid=null,sourceMessageId=null,by,checkDuplicates=true,input={}}){
    if(checkDuplicates){duplicateGuard(rule,input,existing);assertDuplicate?.({rule,input,existingId:existing?.id||''});}
    const rid=existing?.id||randomUUID(),time=stamp();let knowledgeId=existing?.knowledge_id||null;
    if(rule.type==='qa'&&rule.status==='approved'){
      knowledgeId=knowledgeId||randomUUID();db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET product_id=excluded.product_id,title=excluded.title,body=excluded.body,kind=excluded.kind,status=excluded.status,updated_at=excluded.updated_at').run(knowledgeId,rule.product_id,'训练约定 · '+rule.title,knowledgeText(rule),'训练问答','approved',existing?.created_at||time,time);saveKnowledgeScope(db,knowledgeId,{scopeType:rule.account_id?'account':'global',accountId:rule.account_id||''});
    }else if(knowledgeId){db.prepare("UPDATE knowledge SET status='draft',updated_at=? WHERE id=?").run(time,knowledgeId);if(rule.type!=='qa')knowledgeId=null;}
    db.prepare(`INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET type=excluded.type,title=excluded.title,content=excluded.content,keywords=excluded.keywords,question=excluded.question,answer=excluded.answer,account_id=excluded.account_id,product_id=excluded.product_id,status=excluded.status,version=excluded.version,knowledge_id=excluded.knowledge_id,reviewed_by=excluded.reviewed_by,updated_at=excluded.updated_at`)
      .run(rid,existing?.session_id||sid,existing?.source_message_id||sourceMessageId,rule.type,rule.title,rule.content,JSON.stringify(rule.keywords),rule.question,rule.answer,rule.account_id,rule.product_id,rule.status,(existing?.version||0)+1,knowledgeId,existing?.created_by||by.id,rule.status==='approved'?by.id:existing?.reviewed_by||null,existing?.created_at||time,time);
    return ruleView(db.prepare('SELECT * FROM training_coach_rules WHERE id=?').get(rid));
  }
  function createRule(input,value){const by=actor(value),rule=normalized(input);return transaction(()=>writeRule(rule,{by,input}));}
  function saveRule(rid,input,value){const by=actor(value);identifier(rid,'规则编号');if(!object(input))fail('规则格式无效。');return transaction(()=>{const old=db.prepare('SELECT * FROM training_coach_rules WHERE id=?').get(rid);if(!old)fail('训练规则不存在。',404);if(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion!==old.version)fail('规则已被更新，请重新读取后再确认。',409,'TRAINING_RULE_CONFLICT');const rule=normalized(input,{...old,keywords:JSON.parse(old.keywords),accountId:old.account_id,productId:old.product_id});return writeRule(rule,{existing:old,by,input});});}
  async function sendMessage(sid,input,value){
    const by=actor(value),initial=session(sid,value,true);if(!object(input))fail('训练消息格式无效。');const content=string(input.content??'','训练消息',6000,{optional:true}),requestId=identifier(input.requestId,'请求编号');if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(requestId))fail('请求编号格式无效。');
    const attachmentIds=input.attachmentIds??[];
    if(!Array.isArray(attachmentIds)||attachmentIds.length>6||attachmentIds.some(id=>typeof id!=='string'||!id||id.length>100)||new Set(attachmentIds).size!==attachmentIds.length)fail('每条训练消息最多附6个不同附件。');
    if(!content&&!attachmentIds.length)fail('请填写训练消息或添加附件。');
    if(attachmentIds.length&&!attachments)fail('训练附件服务未启用。',409);
    const prior=db.prepare("SELECT * FROM training_coach_messages WHERE session_id=? AND request_id=? AND role='user'").get(sid,requestId);if(prior){if(prior.content!==content||JSON.stringify(JSON.parse(prior.meta).attachmentIds||[])!==JSON.stringify(attachmentIds))fail('同一请求编号对应的内容或附件已变化，请重新发送。',409);if(prior.state==='pending')fail('这段训练对话正在整理，请稍后再试。',409,'TRAINING_CHAT_BUSY');return readSession(sid,value);}
    if(running.has(sid)||db.prepare("SELECT 1 FROM training_coach_messages WHERE session_id=? AND role='user' AND state='pending'").get(sid))fail('这段训练对话正在整理，请稍后再试。',409,'TRAINING_CHAT_BUSY');
    const mid=randomUUID(),time=stamp();transaction(()=>{session(sid,value,true);const selected=attachmentIds.length?attachments.select(sid,attachmentIds,value):[];db.prepare('INSERT INTO training_coach_messages VALUES (?,?,?,?,?,?,?,?)').run(mid,sid,'user',content,'pending',requestId,JSON.stringify(attachmentIds.length?{attachmentIds,attachments:selected.map(item=>({...item,messageId:mid}))}:{}),time);if(attachmentIds.length)attachments.bind(sid,attachmentIds,mid,value);db.prepare('UPDATE training_coach_sessions SET title=?,version=version+1,updated_at=? WHERE id=?').run(initial.title==='新的训练对话'?(content||'附件训练资料').slice(0,40):initial.title,time,sid);});running.add(sid);
    try{
      const history=db.prepare("SELECT role,content,meta FROM training_coach_messages WHERE session_id=? AND (state='completed' OR id=?) ORDER BY rowid DESC LIMIT 24").all(sid,mid).reverse().map(m=>{const ids=JSON.parse(m.meta).attachmentIds||[];return {role:m.role,content:m.content,...(ids.length?{attachments:attachments.context(sid,ids,value).attachments}:{})};});
      const approved=listRules(value,{status:'approved',...(initial.account_id?{accountId:initial.account_id}:{}),...(initial.product_id?{productId:initial.product_id}:{})}).rules.filter(r=>(!r.accountId||r.accountId===initial.account_id)&&(!r.productId||r.productId===initial.product_id));
      const result=await consult({messages:history,scope:{accountId:initial.account_id,productId:initial.product_id},approvedRules:approved});
      const current=session(sid,value,true);if(current.account_id!==initial.account_id||current.product_id!==initial.product_id)fail('训练会话范围已变化，请重新发送。',409,'TRAINING_SCOPE_CHANGED');
      if(!object(result)||!Array.isArray(result.proposals)||result.proposals.length>8)throw Error('Invalid coaching response');
      const reply=string(result.reply,'AI整理内容',8000),proposals=result.proposals.map(p=>normalized({...p,accountId:initial.account_id,productId:initial.product_id},{},{proposal:true}));
      transaction(()=>{actor(value);const assistantId=randomUUID();db.prepare('INSERT INTO training_coach_messages VALUES (?,?,?,?,?,?,?,?)').run(assistantId,sid,'assistant',reply,'completed',requestId,JSON.stringify({model:typeof result.model==='string'?redactCoachText(result.model).slice(0,128):null,provider:typeof result.provider==='string'?redactCoachText(result.provider).slice(0,30):null,...(result.recoveredAfterRetry===true?{recoveredAfterRetry:true}:{})}),stamp());const seen=new Set();for(const rule of proposals){const key=hash(rule);if(seen.has(key))continue;seen.add(key);writeRule(rule,{sid,sourceMessageId:assistantId,by,checkDuplicates:false});}db.prepare("UPDATE training_coach_messages SET state='completed' WHERE id=?").run(mid);db.prepare('UPDATE training_coach_sessions SET version=version+1,updated_at=? WHERE id=?').run(stamp(),sid);});
      return readSession(sid,value);
    }catch(error){
      const failureCode=['TRAINING_MODEL_BILLING','TRAINING_MODEL_AUTH'].includes(error.code)?error.code:null;
      const failureText=failureCode==='TRAINING_MODEL_BILLING'?'模型余额或计费状态受限，请在服务商后台核对后重试。您的指导已保存，未启用新规则。':failureCode==='TRAINING_MODEL_AUTH'?'模型密钥或调用权限不可用，请到模型设置核对后重试。您的指导已保存，未启用新规则。':'这次没有完成整理。您的训练消息已保存，可以稍后重新发送，也可以手工添加并确认规则。';
      transaction(()=>{const current=db.prepare('SELECT meta FROM training_coach_messages WHERE id=?').get(mid);if(current)db.prepare("UPDATE training_coach_messages SET state='failed',meta=? WHERE id=? AND state='pending'").run(JSON.stringify({...JSON.parse(current.meta),error:'AI整理暂时失败，消息已保存。',...(failureCode?{failureCode}:{})}),mid);});
      // Re-check before returning any conversation data or adding a failure note.
      session(sid,value);
      if(error.code==='TRAINING_SCOPE_CHANGED')throw error;
      transaction(()=>{db.prepare('INSERT OR IGNORE INTO training_coach_messages VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(),sid,'assistant',failureText,'failed',requestId,JSON.stringify(failureCode?{failureCode}:{}),stamp());});
      return readSession(sid,value);
    }finally{running.delete(sid);}
  }
  return {listSessions,createSession,readSession,sendMessage,listRules,saveRule,createRule};
}
