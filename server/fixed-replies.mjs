import {conflictingFixedReplyIds} from './duplicate-content.mjs';
import {productShoppingIntent} from '../shared/product-shopping-intent.mjs';
import {deferredFixedQueryPromise} from '../shared/fixed-query-promise.mjs';
export const normalizePhrase=text=>text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const comparableReply=value=>value.normalize('NFKC').replace(/\s+/g,' ').trim();
export function fixedReplyIntentConflict(question,rule,history=[]){
  const deferred=deferredFixedQueryPromise(rule?.reply);
  if(deferred)return deferred.reason;
  if(!productShoppingIntent(question,history))return null;
  const reply=normalizePhrase(String(rule?.reply||''));
  const correction=/(?:这|那|该|本)(?:一)?(?:款|件|个|商品|衣服).{0,12}(?:是|属于|填充|用的).{0,14}(?:棉|羽绒|鸭绒|鹅绒|聚酯|化纤)|(?:实际|其实|并非|不是|并不是).{0,10}(?:棉服|棉衣|羽绒|鸭绒|鹅绒)|(?:主播|直播|讲解).{0,40}(?:口误|说错|讲错|对接错误|讲解错误)/.test(reply);
  return correction?'买家正在购买、索要链接或请求推荐，不能套用当前款材质纠错的固定回答。':null;
}
export function hasFixedReplyConflict(db,question){
  const conflicts=conflictingFixedReplyIds(db);
  const matches=db.prepare('SELECT * FROM fixed_replies WHERE enabled=1 ORDER BY rowid').all().map(row=>({...row,keywords:JSON.parse(row.keywords),matchMode:row.match_mode})).filter(row=>matchesFixedReply(question,row));
  return matches.some(row=>conflicts.has(row.id))||new Set(matches.map(row=>comparableReply(row.reply))).size>1;
}

// Match a whole short utterance. Never use substring matching for words like 好.
export function matchesFixedReply(question,rule){
  if(fixedReplyIntentConflict(question,rule))return false;
  const questionText=normalizePhrase(question);
  if(!questionText)return false;
  return rule.keywords.some(keyword=>{
    const word=normalizePhrase(keyword);
    if(!word)return false;
    if(questionText===word)return true;
    if(rule.matchMode!=='inquiry')return false;
    const bare=questionText.replace(/^(?:(?:亲亲?|你好|您好|请问一下|请问下|请问|想问一下|问一下))+/u,'');
    // Only greetings and short availability questions are expanded. Price,
    // claims, combined questions and negations do not fit these phrases.
    for(const prefix of ['','有','有没有','是否有','送','赠送','有赠送','包']){
      for(const suffix of ['','吗','么','嘛','呢','呀','啊']){
        if(bare===prefix+word+suffix)return true;
      }
    }
    return bare===word+'有吗'||bare===word+'有没有';
  });
}

export function fixedReply(db,question){
  if(hasFixedReplyConflict(db,question))return null;
  const rows=db.prepare('SELECT * FROM fixed_replies WHERE enabled=1 ORDER BY rowid').all();
  const rule=rows.map(row=>({...row,keywords:JSON.parse(row.keywords),matchMode:row.match_mode})).find(row=>matchesFixedReply(question,row));
  if(!rule)return null;
  return fixedReplyResult(rule);
}

export function fixedReplyResult(rule){
  return {mode:'fixed',action:'answer',reply:rule.reply,reason:'命中店主设置的固定回答，按原文回复，未调用模型。',
    sources:[{id:rule.id,title:'固定回答：'+rule.keywords.join('、'),body:rule.reply,productId:null}],
    model:null,usage:null,fixedReplyId:rule.id};
}

export function fixedCandidates(db,question,history=[]){
  const conflicts=conflictingFixedReplyIds(db);
  const words=normalizePhrase(question),context=normalizePhrase(history.slice(-12).filter(m=>m.role==='buyer').map(m=>m.body||'').join(' '));
  const grams=value=>new Set(Array.from(value).slice(0,-1).map((_,i)=>value.slice(i,i+2)));
  const currentGrams=grams(words),contextGrams=grams(context);
  const ranked=db.prepare('SELECT * FROM fixed_replies WHERE enabled=1 ORDER BY rowid').all().filter(row=>!conflicts.has(row.id)&&!fixedReplyIntentConflict(question,row,history))
    .map(row=>{const rule={...row,keywords:JSON.parse(row.keywords)},keywords=rule.keywords.map(normalizePhrase),haystack=normalizePhrase(keywords.join(' ')+' '+rule.reply);
      const score=keywords.filter(k=>words.includes(k)).length*100+[...currentGrams].filter(g=>haystack.includes(g)).length*4+[...contextGrams].filter(g=>haystack.includes(g)).length;
      return {rule,score};})
    .sort((a,b)=>b.score-a.score);
  // Ranking only retrieves candidates; it never authorizes a reply. Include the
  // usual whole rule library, with bounds for unusually large customer imports.
  const selected=[];let chars=0;
  for(const {rule} of ranked){const size=rule.keywords.join(' ').length+rule.reply.length;if(selected.length>=100)break;if(chars+size>48000)continue;selected.push(rule);chars+=size;}
  return selected;
}
