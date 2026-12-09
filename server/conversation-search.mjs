import {AppError} from './assistant.mjs';

const TYPES=new Set(['all','buyer','order','message']);
const escapeLike=value=>value.replace(/[\\%_]/g,'\\$&');
const parse=value=>{try{const result=JSON.parse(value);return result&&typeof result==='object'&&!Array.isArray(result)?result:{};}catch{return {};}};
const includes=(value,query)=>typeof value==='string'&&value.toLocaleLowerCase().includes(query.toLocaleLowerCase());
const text=value=>typeof value==='string'?value:typeof value==='number'&&Number.isSafeInteger(value)?String(value):'';
const fail=(message,status=400)=>{const error=new AppError(message,status);if(status===403){error.isAccessError=true;error.code='ACCESS_FORBIDDEN';}throw error;};

export function conversationSearchExcerpt(value,query,size=180){
  const source=text(value).replace(/\s+/g,' ').trim();
  const index=source.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const start=index<0?0:Math.max(0,index-45),end=Math.min(source.length,start+size);
  return (start?'…':'')+source.slice(start,end)+(end<source.length?'…':'');
}

// Searches only saved, meaningful conversation data. It never fetches orders
// from a platform or searches callback URLs, credentials or arbitrary metadata.
export function createConversationSearch({db,buyerContext,assertMember}={}){
  if(!db)throw new Error('Conversation search requires a database');
  const exists=table=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  function search(actor,input={}){
    if(!actor||typeof actor.id!=='string'||!assertMember)fail('请先登录有店铺权限的客服账号。',403);
    const accepted=assertMember(actor);if(accepted&&typeof accepted.then==='function')throw new Error('Conversation search membership check must be synchronous');
    if(accepted!==true)fail('当前账号没有查看店铺历史会话的权限。',403);
    if(typeof input.q!=='string'||input.q.trim().length<1||input.q.length>160||/[\x00-\x1f\x7f]/.test(input.q))fail('请输入1至160字的订单号、买家名称或聊天关键词。');
    const query=input.q.trim(),type=input.type||'all';if(!TYPES.has(type))fail('请选择有效的历史搜索类型。');
    const number=(value,fallback,max)=>{if(value===undefined||value==='')return fallback;if(!/^(0|[1-9]\d*)$/.test(String(value)))fail('搜索分页参数无效。');const n=Number(value);if(!Number.isSafeInteger(n)||n>max)fail('搜索分页范围过大。');return n;};
    const limit=number(input.limit,20,30),offset=number(input.offset,0,100000);if(!limit)fail('每页至少显示一条会话。');
    const accountId=input.accountId||'all',platform=input.platform||'all';
    if(typeof accountId!=='string'||accountId.length>100||typeof platform!=='string'||platform.length>40)fail('请选择有效的店铺搜索范围。');
    const scope=[],params=[];
    if(accountId==='unassigned'){
      if(!['all','local'].includes(platform))fail('本地测试会话的渠道范围无效。');
      scope.push('ca.account_id IS NULL');
    }else if(accountId==='all'){
      if(platform==='local')scope.push('ca.account_id IS NULL');
      else{scope.push('a.id IS NOT NULL');if(platform!=='all'){scope.push('a.platform=?');params.push(platform);}}
    }else{
      const account=db.prepare('SELECT id,platform FROM channel_accounts WHERE id=?').get(accountId);
      if(!account)fail('当前店铺不存在，请重新选择。',404);
      if(platform!=='all'&&platform!==account.platform)fail('店铺与所选渠道不一致。');
      scope.push('a.id=?');params.push(accountId);
    }
    const from='FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id LEFT JOIN channel_accounts a ON a.id=ca.account_id';
    const where=scope.join(' AND ');
    const conversations=db.prepare(`SELECT c.*,ca.account_id,a.name AS account_name,a.platform ${from} WHERE ${where}`).all(...params);
    const decorated=buyerContext?buyerContext.decorate(conversations):conversations;
    const byId=new Map(decorated.map(c=>[c.id,c])),matches=new Map(),pattern='%'+escapeLike(query)+'%';
    const add=(cid,value)=>{if(!byId.has(cid))return;const previous=matches.get(cid);if(!previous||value.createdAt>previous.createdAt)matches.set(cid,value);};
    if(type==='buyer'||type==='all'){
      const buyers=exists('wechat_buyers')?new Map(db.prepare(`SELECT b.conversation_id,b.open_id FROM wechat_buyers b JOIN conversations c ON c.id=b.conversation_id LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id LEFT JOIN channel_accounts a ON a.id=ca.account_id WHERE ${where} AND b.account_id=ca.account_id`).all(...params).map(b=>[b.conversation_id,b.open_id])):new Map();
      for(const c of decorated){
        const identities=[c.buyer,c.buyer_original,c.buyer_remark,c.platform_nickname,c.buyer_identifier,buyers.get(c.id),c.id];
        const identity=identities.find(v=>includes(v,query));
        if(identity)add(c.id,{matchedBy:'buyer',messageId:null,excerpt:'买家：'+text(c.buyer)+(identity!==c.buyer?' · 匹配：'+identity:''),createdAt:c.created_at});
      }
    }
    if(type!=='buyer'){
      const validMeta="CASE WHEN json_valid(m.meta) THEN m.meta ELSE '{}' END";
      const field=path=>`CAST(COALESCE(json_extract(${validMeta},'${path}'),'') AS TEXT)`;
      const orderFields=[field('$.orderCard.id'),field('$.orderCard.orderId'),field('$.orderCard.order_id'),`CASE WHEN json_extract(${validMeta},'$.receivedCard.type')='order' THEN ${field('$.receivedCard.id')} ELSE '' END`,`CASE WHEN json_extract(${validMeta},'$.receivedCard.type')='order' THEN ${field('$.receivedCard.order.id')} ELSE '' END`,...(/^\d{6,32}$/.test(query)?['m.body']:[])];
      const contentFields=['m.body',field('$.reference.text'),field('$.productCard.title'),field('$.orderCard.title'),field('$.receivedCard.title')];
      const selectedFields=type==='order'?orderFields:type==='message'?contentFields:[...orderFields,...contentFields];
      const predicate=selectedFields.map(value=>`${value} LIKE ? ESCAPE '\\'`).join(' OR ');
      const rows=db.prepare(`SELECT * FROM (SELECT m.id,m.conversation_id,m.body,m.meta,m.created_at,ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.created_at DESC,m.rowid DESC) AS position ${from} JOIN messages m ON m.conversation_id=c.id WHERE ${where} AND m.role IN ('buyer','human','assistant') AND (${predicate})) WHERE position=1`).all(...params,...selectedFields.map(()=>pattern));
      for(const m of rows){
        const meta=parse(m.meta),order=[meta.orderCard?.id,meta.orderCard?.orderId,meta.orderCard?.order_id,meta.receivedCard?.type==='order'?meta.receivedCard.id:null,meta.receivedCard?.type==='order'?meta.receivedCard.order?.id:null].map(text).find(value=>includes(value,query));
        const content=[m.body,meta.reference?.text,meta.productCard?.title,meta.orderCard?.title,meta.receivedCard?.title].find(value=>includes(value,query));
        add(m.conversation_id,{matchedBy:type==='order'||order&&type!=='message'?'order':'message',messageId:m.id,excerpt:conversationSearchExcerpt(order&&type!=='message'?'订单 '+order:content||m.body,query),createdAt:m.created_at});
      }
      if((type==='all'||type==='order')&&exists('aftersales_plans')){
        const rows=db.prepare(`SELECT * FROM (SELECT p.conversation_id,p.order_ref,p.summary,p.description,p.created_at,ROW_NUMBER() OVER(PARTITION BY p.conversation_id ORDER BY p.created_at DESC,p.rowid DESC) AS position ${from} JOIN aftersales_plans p ON p.conversation_id=c.id AND p.account_id=ca.account_id WHERE ${where} AND (p.order_ref LIKE ? ESCAPE '\\' OR p.summary LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')) WHERE position=1`).all(...params,pattern,pattern,pattern);
        for(const p of rows)add(p.conversation_id,{matchedBy:'order',messageId:null,excerpt:conversationSearchExcerpt([p.order_ref,p.summary,p.description].filter(Boolean).join(' · '),query),createdAt:p.created_at});
      }
    }
    const all=[...matches].map(([cid,match])=>{const c=byId.get(cid);return {conversationId:cid,buyer:c.buyer,buyerOriginal:c.buyer_original||c.buyer,buyerIdentifier:c.buyer_identifier||'',accountId:c.account_id||null,accountName:c.account_name||'本地测试',platform:c.platform||'local',...match};}).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.conversationId.localeCompare(b.conversationId));
    return {query,type,total:all.length,limit,offset,hasMore:offset+limit<all.length,items:all.slice(offset,offset+limit)};
  }
  return {search};
}
