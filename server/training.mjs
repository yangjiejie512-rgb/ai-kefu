import { createHash } from 'node:crypto';
import { AppError, requiredHandoffResult } from './assistant.mjs';
import { id, now } from './store.mjs';
import { immediateHandoffCategory } from '../shared/reception-policy.mjs';
import { parseTrainingText, maskTrainingText } from './training-import.mjs';
import { CHANNELS } from './channels.mjs';
import { validateReplyActions } from './reply-actions.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const text=(value,label,max)=>{
  if(typeof value!=='string'||!value.trim()||value.length>max)throw new AppError(label+'不能为空且不能超过'+max+'字。');
  return value.trim();
};
function validateScope(db,accountId,productId,active=true) {
  if((accountId&&typeof accountId!=='string')||(productId&&typeof productId!=='string'))throw new AppError('店铺和商品编号格式不正确。');
  if(accountId&&!db.prepare('SELECT id FROM channel_accounts WHERE id=?').get(accountId))throw new AppError('所选店铺不存在。');
  if(productId&&!db.prepare('SELECT id FROM products WHERE id=?'+(active?" AND status='active'":'')).get(productId))throw new AppError('所选商品不存在或已归档。');
}
const sampleHash=sample=>hash(JSON.stringify([sample.account_id,sample.product_id,sample.question,sample.answer]));

export function importTraining(db,input) {
  const filename=text(input.filename,'文件名',200);
  const content=text(input.text,'对话内容',8*1024*1024);
  const platform=input.platform||'other',accountId=input.accountId||null,productId=input.productId||null;
  if(![...CHANNELS.map(channel=>channel.id),'other'].includes(platform))throw new AppError('请选择对话来源平台。');
  validateScope(db,accountId,productId);
  const fingerprint=hash(JSON.stringify([accountId,productId,platform,content]));
  const prior=db.prepare('SELECT * FROM training_batches WHERE fingerprint=?').get(fingerprint);
  if(prior)return {...prior,reused:true,errors:[]};
  let parsed;
  try{parsed=parseTrainingText(content,filename);}catch(error){throw new AppError(error.message);}
  if(!parsed.samples.length)throw new AppError('这批内容没有可导入的有效问答。');
  const batchId=id(),time=now();
  let imported=0,duplicates=0;
  db.exec('BEGIN IMMEDIATE');
  try{
    db.prepare('INSERT INTO training_batches VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(batchId,filename,platform,accountId,productId,fingerprint,parsed.total,0,0,parsed.errors.length,time);
    const insert=db.prepare('INSERT OR IGNORE INTO training_samples VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for(const pair of parsed.samples){
      const sample={...pair,account_id:accountId,product_id:productId};
      const route=immediateHandoffCategory(sample.question,sample.context);
      const result=insert.run(id(),batchId,accountId,productId,pair.question,pair.answer,JSON.stringify(pair.context),'draft',route,sampleHash(sample),null,time,time);
      if(result.changes)imported++;
      else duplicates++;
    }
    db.prepare('UPDATE training_batches SET imported=?,duplicates=? WHERE id=?').run(imported,duplicates,batchId);
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return {id:batchId,total:parsed.total,imported,duplicates,rejected:parsed.errors.length,errors:parsed.errors.slice(0,30),reused:false};
}

export function trainingList(db,searchParams) {
  const conditions=[],params=[];
  for(const [query,column] of [['status','s.status'],['batchId','s.batch_id'],['accountId','s.account_id']]){
    const value=searchParams.get(query);
    if(value){conditions.push(column+'=?');params.push(value);}
  }
  const search=searchParams.get('search')?.trim();
  if(search){conditions.push('(s.question LIKE ? OR s.answer LIKE ?)');params.push('%'+search+'%','%'+search+'%');}
  const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
  const total=db.prepare('SELECT COUNT(*) AS n FROM training_samples s'+where).get(...params).n;
  const requestedOffset=Math.max(0,Number.parseInt(searchParams.get('offset')||'0',10)||0);
  const offset=Math.min(requestedOffset,Math.max(0,Math.floor((total-1)/50)*50));
  const rows=db.prepare('SELECT s.*,b.filename,b.platform FROM training_samples s JOIN training_batches b ON b.id=s.batch_id'+where+' ORDER BY s.rowid DESC LIMIT 50 OFFSET ?').all(...params,offset);
  return {
    samples:rows.map(row=>({...row,context:JSON.parse(row.context),actions:JSON.parse(db.prepare('SELECT actions FROM training_sample_actions WHERE sample_id=?').get(row.id)?.actions||'[]')})),total,offset,
    batches:db.prepare('SELECT * FROM training_batches ORDER BY rowid DESC LIMIT 50').all(),
    summary:db.prepare('SELECT status,COUNT(*) AS count FROM training_samples GROUP BY status').all(),
  };
}

export function updateTraining(db,updates) {
  if(!Array.isArray(updates)||!updates.length||updates.length>200)throw new AppError('每次请选择1至200条样本。');
  if(updates.some(update=>!update||typeof update!=='object'||typeof update.id!=='string'||!update.id.trim()))throw new AppError('样本编号格式不正确。');
  if(new Set(updates.map(update=>update.id)).size!==updates.length)throw new AppError('样本编号不能重复。');
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const update of updates){
      const stored=db.prepare('SELECT * FROM training_samples WHERE id=?').get(update.id);
      if(!stored)throw new AppError('训练样本不存在。',404);
      const status=update.status??stored.status;
      if(!['draft','approved','paused'].includes(status))throw new AppError('样本状态无效。');
      const question=maskTrainingText(text(update.question??stored.question,'买家问题',2000));
      const answer=maskTrainingText(text(update.answer??stored.answer,'标准回答',3000));
      const accountId='accountId' in update?(update.accountId||null):stored.account_id;
      const productId='productId' in update?(update.productId||null):stored.product_id;
      validateScope(db,accountId,productId,status==='approved');
      const actions=validateReplyActions(db,update.actions??JSON.parse(db.prepare('SELECT actions FROM training_sample_actions WHERE sample_id=?').get(stored.id)?.actions||'[]'),accountId,productId);
      const route=immediateHandoffCategory(question,JSON.parse(stored.context));
      const fingerprint=sampleHash({account_id:accountId,product_id:productId,question,answer});
      if(db.prepare('SELECT id FROM training_samples WHERE fingerprint=? AND id!=?').get(fingerprint,stored.id))throw new AppError('已经存在相同范围的这组问答。',409);
      let knowledgeId=stored.knowledge_id;
      const time=now();
      if(status==='approved'&&!route){
        knowledgeId=knowledgeId||id();
        const title='训练问答 · '+question.slice(0,70);
        const context=JSON.parse(stored.context).map(message=>(message.role==='buyer'?'历史买家':'历史客服')+'：'+message.body).join('\n').slice(-3000);
        const body='买家问法：'+question+'\n店主审核后的标准回答：'+answer+(context?'\n历史样本前文（用于理解问法，身高体重、偏好、订单情况均不属于当前买家）：\n'+context:'')+'\n来源：已审核的真实对话学习样本。仅在适用商品和店铺内使用。';
        db.prepare('INSERT INTO knowledge (id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET product_id=excluded.product_id,title=excluded.title,body=excluded.body,status=excluded.status,updated_at=excluded.updated_at')
          .run(knowledgeId,productId,title,body,'训练问答','approved',time,time);
        db.prepare('DELETE FROM knowledge_accounts WHERE knowledge_id=?').run(knowledgeId);
        if(accountId)db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(knowledgeId,accountId);
      }else if(knowledgeId){
        db.prepare("UPDATE knowledge SET status='draft',updated_at=? WHERE id=?").run(time,knowledgeId);
      }
      db.prepare('UPDATE training_samples SET account_id=?,product_id=?,question=?,answer=?,status=?,route=?,fingerprint=?,knowledge_id=?,updated_at=? WHERE id=?')
        .run(accountId,productId,question,answer,status,route,fingerprint,knowledgeId,time,stored.id);
      db.prepare('INSERT INTO training_sample_actions VALUES (?,?) ON CONFLICT(sample_id) DO UPDATE SET actions=excluded.actions').run(stored.id,JSON.stringify(actions));
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return {updated:updates.length};
}

export function* exportTraining(db) {
  const rows=db.prepare("SELECT s.* FROM training_samples s LEFT JOIN products p ON p.id=s.product_id WHERE s.status='approved' AND (s.product_id IS NULL OR p.status='active') ORDER BY s.rowid").all();
  for(const row of rows){
    const answer=row.route?requiredHandoffResult(row.route).reply:row.answer;
    const context=JSON.parse(row.context).map(message=>({role:message.role==='buyer'?'user':'assistant',content:message.body}));
    yield JSON.stringify({
      messages:[{role:'system',content:'你是女装店客服。仅按已审核资料回答，固定回答和已审核资料优先；缺少依据的售后、发票、改地址、改码数、改款式必须先提示等候再交人工。'},...context,{role:'user',content:row.question},{role:'assistant',content:answer}],
    })+'\n';
  }
}
