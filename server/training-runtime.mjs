import {applicableKnowledge} from './knowledge-scope.mjs';

const normalized=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const metadata=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};
function unresolvedQuestion(question,history=[]){
  const boundary=history.findLastIndex(m=>m.role==='human'||m.role==='system'||m.role==='assistant'&&metadata(m).action!=='clarify');
  return normalized([...history.slice(boundary+1).filter(m=>m.role==='buyer').slice(-12).map(m=>m.body||''),question].join('\n'));
}

// Standalone preview tests and older databases can have no coach tables.
export function approvedTrainingRules(db,{accountId=null,productId=null}={}){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='training_coach_rules'").get())return [];
  const knowledge=new Map(applicableKnowledge(db,{accountId,productId}).map(k=>[k.id,k]));
  return db.prepare(`SELECT r.* FROM training_coach_rules r LEFT JOIN products p ON p.id=r.product_id
    WHERE r.status='approved' AND (r.account_id IS NULL OR r.account_id=?)
    AND (r.product_id IS NULL OR r.product_id=?) AND (r.product_id IS NULL OR p.status='active')
    ORDER BY CASE WHEN r.account_id IS NOT NULL THEN 0 ELSE 1 END,
      CASE WHEN r.product_id IS NOT NULL THEN 0 ELSE 1 END,r.updated_at DESC,r.id`).all(accountId,productId).flatMap(row=>{
    if(!['guidance','handoff','qa'].includes(row.type))return [];
    let keywords=[];try{const parsed=JSON.parse(row.keywords||'[]');if(Array.isArray(parsed))keywords=parsed.filter(k=>typeof k==='string'&&normalized(k));}catch{}
    const source=row.knowledge_id?knowledge.get(row.knowledge_id):null;
    // The linked knowledge is independently pausable in the knowledge screen.
    if(row.type==='qa'&&!source)return [];
    return [{id:row.id,type:row.type,title:row.title,content:row.content,keywords,question:row.question||'',answer:row.answer||'',source}];
  });
}

export function matchTrainingHandoff(rules,question,history=[]){
  const text=unresolvedQuestion(question,history);if(!text)return null;
  return rules.find(rule=>rule.type==='handoff'&&rule.keywords.some(keyword=>text.includes(normalized(keyword))))||null;
}

export function matchTrainingAnswer(rules,question){
  const text=normalized(question);if(!text)return null;
  const candidates=rules.filter(rule=>rule.type==='qa'&&rule.source&&normalized(rule.question)===text&&rule.answer.trim());
  if(!candidates.length)return null;
  const answers=new Set(candidates.map(r=>r.answer.trim()));
  return answers.size===1?{rule:candidates[0],conflict:false}:{rule:null,conflict:true};
}

export function trainingGuidance(rules){
  const guidance=rules.filter(rule=>rule.type==='guidance');let size=0;
  const selected=[];
  for(const rule of guidance){const cost=(rule.title||'').length+(rule.content||'').length;if(size+cost>12000)break;selected.push({id:rule.id,title:rule.title,content:rule.content});size+=cost;}
  return {rules:selected,total:guidance.length,complete:selected.length===guidance.length};
}
