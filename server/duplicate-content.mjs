import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {AppError} from './assistant.mjs';
import {CHANNELS} from './channels.mjs';

const CONFIRM_MS=10*60*1000;
const MAX_SHOWN=20;
const channelNames=new Map(CHANNELS.map(channel=>[channel.id,channel.name]));
export const normalizeDuplicateText=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,''):'';
const canonicalReply=value=>String(value).normalize('NFKC').trim().replace(/\s+/gu,' ');
const keywords=row=>{try{const value=typeof row.keywords==='string'?JSON.parse(row.keywords):row.keywords;return Array.isArray(value)?value.filter(item=>typeof item==='string'):[];}catch{return [];}};
const preview=value=>String(value??'').trim().slice(0,280);
const stable=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const stripConfirmation=input=>Object.fromEntries(Object.entries(input).filter(([key])=>key!=='duplicationConfirmation'));
const scopeLabel=row=>row.account_id?`${channelNames.get(row.account_platform)||row.account_platform||'渠道'} / ${row.account_name||'指定店铺'}`:row.platform_id?`${channelNames.get(row.platform_id)||row.platform_id}通用`:'公司通用';

function knowledgeRows(db){
  return db.prepare(`SELECT k.*,p.title AS product_title,p.status AS product_status,
    ka.account_id,kp.platform_id,ca.name AS account_name,ca.platform AS account_platform
    FROM knowledge k LEFT JOIN products p ON p.id=k.product_id
    LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id
    LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id
    LEFT JOIN channel_accounts ca ON ca.id=ka.account_id
    WHERE k.status!='archived' AND (k.product_id IS NULL OR p.status='active') ORDER BY k.id`).all();
}

function inspectKnowledge(db,input,existingId){
  const title=normalizeDuplicateText(input.title),body=normalizeDuplicateText(input.body??input.text);
  const rows=knowledgeRows(db),matches=[];
  for(const row of rows){
    if(row.id===existingId)continue;
    const reasons=[];
    if(title&&title===normalizeDuplicateText(row.title))reasons.push('标题重复（忽略空格和标点）');
    if(body&&body===normalizeDuplicateText(row.body))reasons.push('正文重复（忽略空格和标点）');
    if(reasons.length)matches.push({row,detail:{id:row.id,title:row.title,reasons,productTitle:row.product_title||'全店通用',scopeLabel:scopeLabel(row),status:row.status,bodyPreview:preview(row.body)}});
  }
  return {matches,current:rows.find(row=>row.id===existingId)||null,activeKeywordConflict:false};
}

function inspectFixed(db,input,existingId){
  const currentWords=keywords(input),normalized=currentWords.map(normalizeDuplicateText).filter(Boolean),words=new Set(normalized),reply=normalizeDuplicateText(input.reply);
  const rows=db.prepare('SELECT * FROM fixed_replies ORDER BY id').all(),matches=[];
  const repeated=[...new Set(normalized.filter((word,index)=>normalized.indexOf(word)!==index))];
  if(repeated.length)matches.push({row:{id:'__input_keywords__',keywords:currentWords},detail:{id:'__input_keywords__',title:'本次填写的关键词',reasons:['同一条回答中含重复关键词'],keywords:currentWords.filter(word=>repeated.includes(normalizeDuplicateText(word))),status:'editing',scopeLabel:'固定回答',productTitle:'全店通用'}});
  let activeKeywordConflict=false;
  for(const row of rows){
    if(row.id===existingId)continue;
    const rowWords=keywords(row),overlap=rowWords.filter(word=>words.has(normalizeDuplicateText(word))),reasons=[];
    if(overlap.length)reasons.push('关键词重复：'+overlap.slice(0,8).join('、'));
    if(reply&&reply===normalizeDuplicateText(row.reply))reasons.push('固定回复内容重复（忽略空格和标点）');
    const conflict=overlap.length>0&&!!input.enabled&&!!row.enabled&&canonicalReply(input.reply)!==canonicalReply(row.reply);
    if(conflict)activeKeywordConflict=true;
    if(reasons.length)matches.push({row,detail:{id:row.id,title:rowWords.join('、'),reasons,keywords:rowWords,replyPreview:preview(row.reply),status:row.enabled?'enabled':'paused',scopeLabel:'固定回答',productTitle:'全店通用',activeKeywordConflict:!!conflict}});
  }
  return {matches,current:rows.find(row=>row.id===existingId)||null,activeKeywordConflict};
}

/** Detect first; the caller must run this immediately before its synchronous
 * write. Confirmation authorizes this exact content against the reviewed rows,
 * never a blanket bypass for later edits or another administrator's new entry. */
export function createDuplicateContent({db,clock=()=>Date.now(),secret=randomBytes(32)}={}){
  if(!db||!(typeof secret==='string'||Buffer.isBuffer(secret))||Buffer.byteLength(secret)<16)throw new Error('Duplicate confirmation configuration is invalid');
  const sign=body=>createHmac('sha256',secret).update(body).digest();
  const tokenFor=fingerprint=>{const body=Buffer.from(JSON.stringify({v:1,fingerprint,expiresAt:clock()+CONFIRM_MS})).toString('base64url');return body+'.'+sign(body).toString('base64url');};
  const valid=(token,fingerprint)=>{
    if(typeof token!=='string'||token.length>1024)return false;
    const parts=token.split('.');if(parts.length!==2||!/^[A-Za-z0-9_-]+$/.test(parts[0])||!/^[A-Za-z0-9_-]+$/.test(parts[1]))return false;
    const signature=Buffer.from(parts[1],'base64url'),expected=sign(parts[0]);
    if(signature.length!==expected.length||!timingSafeEqual(signature,expected))return false;
    try{const value=JSON.parse(Buffer.from(parts[0],'base64url'));return value.v===1&&value.fingerprint===fingerprint&&Number.isSafeInteger(value.expiresAt)&&value.expiresAt>=clock()&&value.expiresAt<=clock()+CONFIRM_MS;}catch{return false;}
  };
  return {
    assert({kind,input,existingId=''}={}){
      if(!['knowledge','fixed'].includes(kind)||!input||typeof input!=='object'||Array.isArray(input)||typeof existingId!=='string')throw new AppError('重复检查内容格式无效。');
      const checked=kind==='knowledge'?inspectKnowledge(db,input,existingId):inspectFixed(db,input,existingId);
      if(!checked.matches.length)return;
      const fingerprint=createHash('sha256').update(stable({kind,existingId,input:stripConfirmation(input),current:checked.current,duplicates:checked.matches.map(match=>match.row)})).digest('hex');
      if(valid(input.duplicationConfirmation,fingerprint))return;
      const error=new AppError('发现重复内容，请核对后选择是否继续保存。',409);
      error.code='DUPLICATE_CONTENT';
      error.details={kind,duplicateCount:checked.matches.length,duplicates:checked.matches.slice(0,MAX_SHOWN).map(match=>match.detail),activeKeywordConflict:checked.activeKeywordConflict,confirmationToken:tokenFor(fingerprint)};
      throw error;
    },
  };
}

/** Conflicting active aliases are omitted from semantic candidate selection.
 * Connected groups include aliases shared by a third rule, so an equivalent
 * alternative cannot quietly reintroduce one side of a competing answer. */
export function conflictingFixedReplyIds(db){
  const rows=db.prepare('SELECT id,keywords,reply FROM fixed_replies WHERE enabled=1').all();
  const parent=new Map(rows.map(row=>[row.id,row.id])),find=id=>{while(parent.get(id)!==id){parent.set(id,parent.get(parent.get(id)));id=parent.get(id);}return id;};
  const byKeyword=new Map();
  for(const row of rows)for(const word of new Set(keywords(row).map(normalizeDuplicateText).filter(Boolean))){const previous=byKeyword.get(word);if(previous)parent.set(find(row.id),find(previous));else byKeyword.set(word,row.id);}
  const groups=new Map();
  for(const row of rows){const key=find(row.id);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
  const conflicts=new Set();
  for(const group of groups.values())if(new Set(group.map(row=>canonicalReply(row.reply))).size>1)for(const row of group)conflicts.add(row.id);
  return conflicts;
}
