import {immediateHandoffCategory} from '../shared/reception-policy.mjs';
import {deferredFixedQueryPromise} from '../shared/fixed-query-promise.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fields=new Set(['product','color','size','order','goal','height','weight']);
const controls=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;
const controlled=/库存|现货|現貨|预售|預售|发货|發貨|发出|發出|寄出|到货|到貨|送达|送達|物流|运单|退款|退货|退貨|退换|换货|換貨|补发|補發|赔偿|賠償|发票|發票|改址|改地址|修改地址|修改订单|修改訂單|取消订单|取消訂單|运费|運費|包邮|包郵|优惠|優惠|折扣|售价|售價|价格|價格|面料|材质|材質|成分|纯棉|純棉|全棉|聚酯|涤纶|滌綸|羽绒|羽絨|保暖|适穿温度|適穿溫度|零下|遮肉|显瘦|顯瘦|版型|宽松|寬鬆|合身|赠送|贈送|附送|围巾|圍巾|腰带|腰帶|配件|七天无理由|七天無理由|\b(?:refund|shipping|dispatch|inventory|in stock|preorder|fabric|material|cotton|polyester|insulation|warmth|scarf|belt|warranty|price|discount)\b/iu;
const dimensions=/(?:胸围|胸圍|腰围|腰圍|臀围|臀圍|衣长|衣長|裤长|褲長|袖长|袖長|肩宽|肩寬)|(?:推荐|推薦|建议|建議|适合|適合|穿|选|選).{0,10}(?:\b(?:[2-9]?XL|X{1,5}L|X{1,3}S|S|M|L)\b|[一二两三四五六1-6]个?加|[大小中]码)|\b(?:fits? you|size (?:recommendation|chart))\b/iu;
const privateText=/(?:https?:\/\/|www\.|javascript:|data:|file:\/\/)|\d{10,}|1[3-9][\d*＊xX]{9}|(?:收件人|联系人|联系电话|收货地址|详细地址|住址)\s*[:：]|[\u4e00-\u9fff]{2,12}(?:省|自治区).{0,45}(?:市|区|县|路|街|号)|[\u4e00-\u9fff]{2,12}市.{0,20}区.{0,20}(?:路|街|号)|(?:快麦|快麥|仙桃仓|\bERP\b)|(?:api[ _-]?key|app[ _-]?secret|access[ _-]?token|cookie|密钥|密码)|[A-Za-z0-9_/-]{32,}/iu;
const operations=/(?:已经|已經|已)(?:为您|帮您|帮你|给您|给你|替您|替你|经)?(?:联系|通知|备注|更改|修改|退款|赔付|补发|拦截|催促|安排|操作|查到|查过|查询到)|(?:我(?:们)?(?:这边)?|客服)(?:这就|马上|会|可以)(?:帮[你您]|为[你您])?(?:联系|通知|备注|修改|退款|赔付|补发|拦截)|保证|保證|\b(?:I|we)\s+(?:have\s+)?(?:refunded|modified|contacted|arranged|cancelled)|\bguarantee\b/iu;
const protectedKeys=new Set(['fixedReplyId','trainingRuleId','requiredTrainingRuleId','actionSourceId','productStock','logistics','orderPrice','orderDispatch','orderAddress','officialSizeReference','officialProductMeasurementReference','accessoryReference','accessoryPolicy','productWarmth','compositionReference','fitPolicy','replyActions']);
const asText=(value,max)=>typeof value==='string'&&value.isWellFormed()?value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu,'').slice(0,max):'';
function redactText(value,redact,max){
  let text=asText(value,30000);
  try{if(typeof redact==='function')text=redact(text);}catch{return '';}
  return asText(text,30000).normalize('NFKC').replace(/https?:\/\/[^\s<>]+|www\.[^\s<>]+/giu,'[链接]')
    .replace(/\d{10,}|1[3-9][\d*＊xX]{9}/gu,'[联系或编号信息]')
    .replace(/(?:姓名|收件人|联系人|联系电话|收货地址|详细地址|住址|地址)\s*[:：]\s*[^\n，。；;]+/gu,'[联系信息]')
    .replace(/[\u4e00-\u9fff]{2,12}省[^\n，。；;]{0,80}(?:号|收)/gu,'[联系信息]').slice(0,max);
}
function locked(result){
  if(result.mode!=='reasoning-knowledge'||result.action!=='facts')return true;
  if(Object.keys(result).some(key=>protectedKeys.has(key)&&result[key]!=null||/^(?:merchant.+Policy|approved.+Policy)$/u.test(key)&&result[key]!=null))return true;
  if(['images','attachments','productCards'].some(key=>Array.isArray(result[key])&&result[key].length)||result.productCard||result.quoteLatest)return true;
  return (result.sources||[]).some(source=>!object(source)||source.replyActions?.length||source.actionUnavailable
    ||/policy|stock|dispatch|logistic|price|size|accessor|warmth|composition|fit|training|fixed|merchant/iu.test(String(source.source||''))
    ||['店铺政策','售后流程','尺码版型'].includes(source.kind)||controlled.test(String(source.title||'')+'\n'+String(source.body||''))||dimensions.test(String(source.body||'')));
}
function missingFields(result){
  const values=[...(Array.isArray(result.missingFields)?result.missingFields:[]),...(Array.isArray(result.clarification?.missingFields)?result.clarification.missingFields:[]),...(Array.isArray(result.productStock?.missingDimensions)?result.productStock.missingDimensions:[])];
  if(!values.length&&result.action==='clarify'){
    if(['product','image-product'].includes(result.clarification?.kind))values.push('product');
    if(['order','logistics','order-price'].includes(result.clarification?.kind))values.push('order');
    if(result.clarification?.kind==='intent')values.push('goal');
  }
  return [...new Set(values.filter(value=>fields.has(value)))];
}

export function projectReasoningObservation(result,{index=1,task='conversation',redact}={}){
  if(!object(result)||!Number.isInteger(index)||index<1||index>10||!Array.isArray(result.sources))return null;
  const id='o'+index,references=new Map(),seen=new Set(),sources=[];
  for(const source of result.sources.slice(0,16)){
    if(!object(source)||typeof source.id!=='string'||!source.id||source.id.length>500||controls.test(source.id)||seen.has(source.id)||typeof source.body!=='string')continue;
    seen.add(source.id);const alias=id+'s'+(sources.length+1);
    const body=redactText(source.body,redact,6000);if(!body.trim())continue;
    references.set(alias,source);sources.push({id:alias,title:redactText(source.title,redact,200),body});
  }
  const observation={id,task:asText(task,80),action:asText(result.action,30),reply:redactText(result.reply,redact,12000),sources,missingFields:missingFields(result),locked:locked(result)};
  return {observation,references,result};
}

function validRecord(record){return object(record)&&object(record.observation)&&record.references instanceof Map&&object(record.result);}
function deliverable(record){return validRecord(record)&&['answer','clarify','handoff'].includes(record.result.action)&&typeof record.result.reply==='string'&&!!record.result.reply.trim();}

// Select an existing, complete backend reply; facts-only observations never
// become messages. Equal priorities prefer the latest successful read.
export function selectReasoningFallback(records){
  let selected=null,priority=-1;
  for(const record of Array.isArray(records)?records:[]){
    if(!deliverable(record))continue;
    const result=record.result,blocking=result.action==='handoff'&&(result.handoffBlocking===true||result.trainingRuleId||result.requiredTrainingRuleId);
    const rank=blocking?100:result.action==='answer'?60:result.action==='clarify'?40:20;
    if(rank>=priority){priority=rank;selected=result;}
  }
  return selected;
}

function inScope(record,state){
  for(const value of [record.result,...(Array.isArray(record.result.sources)?record.result.sources:[])]){
    if(state?.accountId&&value.accountId!=null&&value.accountId!==state.accountId)return false;
    if(state?.conversationId&&value.conversationId!=null&&value.conversationId!==state.conversationId)return false;
  }
  return true;
}
function buyerText(question,state){
  return [question,...(Array.isArray(state?.buyer?.statements)?state.buyer.statements:[]).map(row=>row?.text),...(Array.isArray(state?.history)?state.history:[]).filter(row=>row?.role==='buyer').map(row=>row.text??row.body)].filter(value=>typeof value==='string').join('\n');
}
function knownFields(question,state){
  const text=buyerText(question,state).normalize('NFKC'),slots={...(state?.slots||{}),...(state?.selectedSku||{}),...(state?.product?.confirmedSpecifications||{})};
  return {product:!!state?.product||state?.currentProduct?.known===true||state?.currentProduct?.referencePresent===true,
    order:!!state?.order||state?.buyerOrder?.known===true||(state?.history||[]).some(row=>row?.role==='buyer'&&row.orderReference),
    color:!!slots.color,size:!!slots.size,
    height:!!state?.buyer?.height||/(?:身高|我高|高)\s*[:：是为]?\s*\d{2,3}(?:\.\d+)?|\d{3}(?:\.\d+)?\s*(?:cm|厘米|公分|高|身高)/iu.test(text),
    weight:!!state?.buyer?.weight||/(?:体重|體重)\s*[:：是为]?\s*\d{2,3}(?:\.\d+)?|\d{2,3}(?:\.\d+)?\s*(?:斤|公斤|千克|kg)/iu.test(text),
    goal:!!state?.activeTask&&!['clarify','conversation','legacy'].includes(state.activeTask)||/(?:怎么|如何|多少|哪种|哪款|什么时候|啥时候|何时|能不能|可不可以|是否|推荐|推荐|有.{0,6}吗)/u.test(question||'')};
}
const askPatterns={product:/哪一?款|哪件|商品卡片|商品链接|款号|货号|\b(?:product card|item link|which item)\b/iu,color:/颜色|顏色|哪种色|\bcolou?r\b/iu,size:/尺码|尺碼|码数|碼數|什么码|多大码|\b(?:what|which) size\b/iu,order:/订单|訂單|哪一?单|\b(?:order (?:card|number)|which order)\b/iu,goal:/哪方面|什么问题|想咨询什么|想了解什么|具体需求|\bwhat (?:question|help)\b/iu,height:/身高|多高|\b(?:height|how tall)\b/iu,weight:/体重|體重|多少斤|几斤|\b(?:weight|weigh)\b/iu};
function askedFields(reply){
  const asked=new Set();
  for(const clause of reply.split(/[，,。;；!！\n]/u)){
    if(!/[?？]|多少|哪|什么|请|麻烦|方便|告诉|提供|\b(?:what|which|how|please|tell|provide)\b/iu.test(clause)||/(?:不用|不必|无需|不需要|不再|不要再).{0,12}(?:问|提供|发|告诉)/u.test(clause))continue;
    for(const [field,pattern]of Object.entries(askPatterns))if(pattern.test(clause))asked.add(field);
  }
  return asked;
}
function validClarification(decision,question,state){
  if(!Array.isArray(decision.missingFields)||!decision.missingFields.length||decision.missingFields.length>3||new Set(decision.missingFields).size!==decision.missingFields.length||decision.missingFields.some(field=>!fields.has(field)))return false;
  const known=knownFields(question,state);if(decision.missingFields.some(field=>known[field]))return false;
  for(const field of askedFields(decision.reply))if(known[field]||!decision.missingFields.includes(field))return false;
  return true;
}
function numberTokens(value){return new Set(String(value||'').match(/\d+(?:\.\d+)?|[一二两三四五六七八九十百]+(?=\s*(?:天|日|小时|元|折|度|码|件|条|斤|公斤|厘米))/gu)||[]);}
function numbersSupported(reply,evidence){const allowed=numberTokens(evidence);return [...numberTokens(reply)].every(value=>allowed.has(value));}
const careActions=/手洗|机洗|水洗|干洗|漂白|烘干|暴晒|阴干|浸泡|熨烫|拧干|平铺|悬挂|折叠|hand wash(?:ing)?|machine wash(?:ing)?|tumble dry|dry clean(?:ing)?|bleach(?:ing)?|iron(?:ing)?|line dry|flat dry/giu;
function carePolarity(text,action){
  const values=[];
  for(const clause of String(text).split(/[，,。；;!?！？\n]|\.\s+/u))for(const match of clause.matchAll(new RegExp(action,'giu'))){
    const prefix=clause.slice(Math.max(0,match.index-48),match.index);values.push(/不可|不能|禁止|请勿|避免|不要|切勿|不宜|不得|不支持|不建议|勿|\b(?:not|never|avoid|cannot|no)\b/iu.test(prefix)?false:true);
  }
  return new Set(values);
}
function supportedCare(reply,bodies){
  for(const action of new Set(reply.match(careActions)||[])){
    const evidence=carePolarity(bodies,action),claims=carePolarity(reply,action);
    if(evidence.size!==1||[...claims].some(value=>!evidence.has(value)))return false;
  }
  return true;
}
function canonicalClaim(value){
  return String(value).normalize('NFKC').toLowerCase().trim().replace(/^等(?=.{1,80}后)/u,'')
    .replace(/(?:放在|放到)?阴凉(?:通风)?处(?:自然)?(?:晾干|晾晒)|自然阴干|阴凉晾干/gu,'阴干')
    .replace(/不可以|不要|不可|不能|请勿|切勿|避免|不建议|不支持/gu,'不')
    .replace(/(?:根据|按照|按)?(?:这款|本款|商品)?(?:的)?(?:现有|当前|已核实)?资料(?:里|中)?(?:写的|写着|写|标注|说明|显示)?|这款|这件|本款|该款|商品|衣服|亲亲|亲|您好|你好|好的|建议|即可|就好|就行|就可以|可以|应当|应该|需要|最好|请|您|哦|呢|哈|呀|吧|啊|并且|然后|先|再|后|了|的|并|也/gu,'')
    .replace(/[\s\p{P}\p{S}]/gu,'');
}
function evidenceTextSupported(reply,bodies){
  const source=canonicalClaim(bodies);
  return reply.split(/[，,。；;!！?？\n]/u).every(clause=>{
    if(!clause.trim()||/^(?:亲|您好|你好|好的|收到|明白|不客气|不用谢|仅供参考|供您参考|这样处理即可|您可以参考以上说明)[哦呢哈呀吧啊]*$/u.test(clause.trim()))return true;
    const claim=canonicalClaim(clause);return !claim||source.includes(claim);
  });
}
function safeFreeReply(reply){
  if(typeof reply!=='string'||!reply.trim()||reply.length>1200||!reply.isWellFormed()||controls.test(reply))return false;
  const normalized=reply.normalize('NFKC');
  return !privateText.test(normalized)&&!/[0-9]{10,}/u.test(normalized.replace(/[\s()+-]/gu,''))&&!operations.test(normalized)&&!controlled.test(normalized)&&!dimensions.test(normalized)&&!deferredFixedQueryPromise(normalized);
}
function generalOnly(reply){
  // Uncited output can offer help, acknowledge or ask; it cannot assert new
  // product capabilities, shop terms, professional advice or product advice.
  if(/本店|咱家|我们店|这款|本款|该款|这件|该商品|商品(?:是|有|可)|支持|费用|金额|付款|支付|营业|开门|关门|产地|生产|功能|功效|抗菌|防水|防风|防晒|耐磨|不掉色|不缩水|不起球|洗涤|洗护|洗标|手洗|机洗|烘干|熨烫|漂白|治疗|诊断|用药|投资|收益|\b(?:waterproof|antibacterial|machine washable|treatment|dosage)\b/iu.test(reply))return false;
  const clauses=reply.split(/[，,。；;!！\n]/u).map(value=>value.trim()).filter(Boolean);
  return clauses.length>0&&clauses.every(clause=>/[?？]|什么|哪(?:一|个|种|方面)|多少|能否|是否|方便/u.test(clause)
    ||/^(?:亲亲?|您好|你好|好的|好哒|好|收到|明白|了解|我在|在的|不客气|不用谢|没关系|没有关系|没事|谢谢|感谢)(?:您|了|的|哦|呢|哈|呀|吧|啊)*$/u.test(clause)
    ||/^(?:您|你)(?:可以)?(?:直接|继续|接着)?(?:说|讲|告诉我|补充|说明|发来)/u.test(clause)
    ||/^(?:请|麻烦|劳烦|能否|可以).{0,25}(?:发|提供|告诉|补充|说明|确认)/u.test(clause)
    ||/^(?:我|我们)(?:会|可以|能)?(?:结合|按照|根据|按).{0,30}(?:帮您|帮你|为您|为你).{0,10}(?:看|了解|解答|梳理)/u.test(clause)
    ||/^(?:有需要|有问题|还有疑问|有想了解).{0,25}(?:找我|告诉我|联系我|说)/u.test(clause));
}

export function finalizeReasoningReply({decision,records=[],question='',state={},clock=()=>Date.now()}={}){
  const usable=(Array.isArray(records)?records:[]).filter(record=>validRecord(record)&&inScope(record,state));
  const fallback=()=>selectReasoningFallback(usable);
  const preserved=fallback();
  if(preserved?.action==='handoff'&&(preserved.handoffBlocking===true||preserved.trainingRuleId||preserved.requiredTrainingRuleId))return preserved;
  if(!object(decision)||decision.kind!=='final'||!['general','clarify','evidence'].includes(decision.answerType)||!Array.isArray(decision.sourceIds)||decision.sourceIds.length>24||new Set(decision.sourceIds).size!==decision.sourceIds.length||decision.sourceIds.some(value=>typeof value!=='string'))return fallback();
  const selected=[],sources=[],seen=new Set();
  for(const alias of decision.sourceIds){
    const record=usable.find(row=>row.references.has(alias)&&row.observation.sources?.some(source=>source.id===alias));if(!record)return fallback();
    if(!selected.includes(record))selected.push(record);
    const source=record.references.get(alias);if(!seen.has(source)){seen.add(source);sources.push(source);}
  }
  const authoritative=selected.filter(record=>record.observation.locked===true);
  if(authoritative.length)return selectReasoningFallback(authoritative)||fallback();
  // A completed existing read is more useful than a failed or generic model
  // final. Preserve all its original cards, actions, sources and metadata.
  if(usable.some(record=>record.observation.locked===true&&deliverable(record)))return fallback();
  if(immediateHandoffCategory(question,[])||['manualRequired','operationRequired','reviewedRuleRequired'].some(key=>state.protected?.[key]===true))return fallback();
  if(!safeFreeReply(decision.reply))return fallback();
  const type=decision.answerType;
  const known=knownFields(question,state),asked=askedFields(decision.reply);
  if([...asked].some(field=>known[field])||type!=='clarify'&&[...asked].some(field=>field!=='goal'))return fallback();
  if(type==='evidence'&&(!sources.length||selected.some(record=>record.observation.locked!==false||record.result.mode!=='reasoning-knowledge'||record.result.action!=='facts')))return fallback();
  if(type==='general'&&(sources.length||!generalOnly(decision.reply)||!numbersSupported(decision.reply,buyerText(question,state))))return fallback();
  if(type==='clarify'&&(!validClarification(decision,question,state)||!generalOnly(decision.reply)||!numbersSupported(decision.reply,buyerText(question,state))))return fallback();
  if(type==='evidence'){
    const bodies=sources.map(source=>source.body||'').join('\n');
    if(!numbersSupported(decision.reply,bodies)||!supportedCare(decision.reply,bodies)||!evidenceTextSupported(decision.reply,bodies))return fallback();
    const now=typeof clock==='function'?clock():clock;
    if(!Number.isFinite(now))return fallback();
    for(const source of sources)if(source.fetchedAt!=null){const at=Date.parse(source.fetchedAt);if(!Number.isFinite(at)||Math.abs(now-at)>300000)return fallback();}
  }
  return {mode:'reception-reasoning',action:type==='clarify'?'clarify':'answer',answerScope:sources.length?'knowledge':'general',knowledgeCoverage:type==='clarify'?'needs-buyer-info':sources.length?'complete':'not-needed',reply:decision.reply.trim(),reason:sources.length?'依据本轮已核实的适用资料回答，保留原有业务规则。':'结合当前问题和已知条件自然接待，不新增店铺事实或操作承诺。',sources,
    ...(type==='clarify'?{clarification:{kind:'reasoning',question:String(question).slice(0,6000),missingFields:[...decision.missingFields]}}:{})};
}
