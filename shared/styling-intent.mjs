import {sentRecommendationCard}from'./product-recommendation-context.mjs';
const normalize=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim():'';
const compact=value=>normalize(value).replace(/[\s\p{P}\p{S}]/gu,'');
const metaOf=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const operation=value=>/退款|退货|退錢|退钱|换货|換貨|发票|發票|开票|開票|改单|改地址|改收货|修改订单|改尺码|换尺码|转人工|轉人工|人工客服|找人工|找真人|\b(?:refund|return|exchange|invoice|human support)\b/i.test(value);
const targetCategories=[
  {key:'jeans',category:'牛仔裤',pattern:/牛仔(?:阔腿|闊腿|弯刀|彎刀)?[裤褲]|\bjeans\b/i},
  {key:'dress',category:'连衣裙',pattern:/连衣(?:长|長|短)?裙|連衣(?:长|長|短)?裙|\bdress(?:es)?\b/i},
  {key:'skirt-separate',category:'半身裙',pattern:/半身(?:中长|中長|长|長|短)?裙|半裙|\bskirt\b/i},
  {key:'long-skirt',category:'长裙',pattern:/长裙|長裙|\b(?:long|maxi|midi)\s+skirt\b/i},
  {key:'skirt',category:'裙子',pattern:/裙子|裙装|裙裝|短裙|\bskirts\b/i},
  {key:'pants',category:'裤子',pattern:/[裤褲](?:子|装|裝)|长[裤褲]|長褲|短[裤褲]|阔腿[裤褲]|闊腿褲|直筒[裤褲]|休[闲閒][裤褲]|运动[裤褲]|運動褲|\b(?:pants|trousers)\b/i},
  {key:'sweater',category:'毛衣',pattern:/毛衣|针织衫|針織衫|\b(?:sweater|cardigan)\b/i},
  {key:'shirt',category:'衬衫',pattern:/衬衫|襯衫|衬衣|襯衣|\b(?:shirt|blouse)\b/i},
  {key:'hoodie',category:'卫衣',pattern:/卫衣|衛衣|\bhoodie\b/i},
  {key:'outerwear',category:'外套',pattern:/外套|夹克|夾克|大衣|风衣|風衣|\b(?:jacket|coat)\b/i},
  {key:'top',category:'上衣',pattern:/上衣|打底衫|内搭|內搭|t恤|\b(?:top|t-shirt)\b/i},
];
const styles=[
  {style:'casual',label:'休闲风',pattern:/休[闲閒](?:风|風)?|日常(?:风|風)?|\bcasual\b/gi},
  {style:'office',label:'通勤风',pattern:/通勤(?:风|風)?|上班|职场|職場|\boffice\b/gi},
  {style:'sport',label:'运动风',pattern:/运动(?:风|風)?|運動(?:风|風)?|\bsport(?:y)?\b/gi},
  {style:'minimal',label:'简约风',pattern:/简约(?:风|風)?|簡約(?:风|風)?|极简|極簡|\bminimal(?:ist)?\b/gi},
  {style:'feminine',label:'温柔风',pattern:/温柔(?:风|風)?|溫柔(?:风|風)?|淑女|甜美|\bfeminine\b/gi},
  {style:'formal',label:'正式风',pattern:/正式(?:风|風)?|商务|商務|\bformal\b/gi},
  {style:'vintage',label:'复古风',pattern:/复古(?:风|風)?|復古(?:风|風)?|\bvintage\b/gi},
];
const negated=(value,index)=>/(?:不要|不用|不想|不喜欢|不喜歡|别|別|不考虑|不考慮|不是|不选|不選|不走)[^但而我要选,，。;；]{0,5}$/.test(value.slice(Math.max(0,index-16),index));
const stylingWords=value=>/搭配|穿搭|怎么搭|怎麼搭|怎么配|怎麼配|如何搭|如何配|配什么|配什麼|搭什么|搭什麼|帮我搭|幫我搭|看着搭|看著搭|看着配|看著配|\b(?:styling|outfit|goes? with|pair with|match with)\b/i.test(value);
const linkRequest=value=>/(?:弹|彈|发|發|给|給|来|來|甩|丢|丟|上|要).{0,15}(?:商品)?[链鏈]接|(?:商品)?[链鏈]接(?:呢|啊|呀|吧|发|發|给|給)|\b(?:send|show).{0,12}(?:link|product card)\b/i.test(value);
const delegated=value=>/你看着|你看著|看着搭|看著搭|看着配|看著配|你来选|你來選|你来挑|你來挑|你推荐|你推薦|你帮我选|你幫我選|都行|都可以|随意|隨意|随便|隨便|没要求|沒要求|无所谓|無所謂|不挑/i.test(value);

export function isStylingReminder(value){
  const text=compact(value);
  return text.length<=90&&!operation(text)&&/^(?:(?:我|我不是|不是|不都|我都|我已经|已经|刚才|前面|上面|之前|刚刚|我刚才|我刚刚)?(?:给你|给您|跟你|跟您)?(?:发|发过|发给你|发给您|发你|发您)(?:了|过了|过)?(?:链接|商品链接|商品卡片|卡片)?(?:吗|么|啊|呀|呢)?|(?:链接|商品链接|商品卡片|卡片)?(?:在|就在)?(?:上面|前面|刚才|上边)(?:啊|呀|呢)?|(?:你|您)?(?:看|看看|看下|看一下)(?:上面|前面|上文))$/.test(text);
}

export function isStylingAnchorRequest(message){
  if(!isStylingClarification(message))return false;
  const meta=metaOf(message);
  return meta.clarification?.stage==='anchor'||/(?:发|提供|给我).{0,25}(?:商品)?(?:卡片|链接|款号|货号)|(?:商品卡片|商品链接|卡片或链接|款号|货号).{0,12}(?:发|提供|给我)/.test(normalize(message.body));
}

export function isStylingClarification(message){
  if(message?.role!=='assistant')return false;
  const meta=metaOf(message),body=normalize(message.body);
  if(meta.action!=='clarify'||meta.handoffBlocking||meta.handoffCategory||meta.trainingRuleId)return false;
  if(meta.clarification?.kind==='styling')return true;
  return body.length<=1000&&/搭配|穿搭|怎么搭|怎么配|pair|outfit/i.test(body)
    &&/想|喜欢|喜歡|偏好|偏向|prefer|would you/i.test(body)
    &&/休闲|休閒|通勤|裤装|褲裝|裙装|裙裝|风格|風格|casual|office|trousers|skirt/i.test(body);
}

/** Only a known paired UI toggle with no human message can be transparent. */
export function stylingHistory(history=[]){
  if(!Array.isArray(history))return [];
  const result=[];
  for(let index=0;index<history.length;index++){
    const take=history[index],back=history[index+1],takeMeta=metaOf(take),backMeta=metaOf(back);
    const paired=take?.role==='system'&&back?.role==='system'
      &&compact(take.body)==='人工已接管尚未完成的ai草稿将被丢弃'
      &&compact(back.body)==='已交回ai从下一条买家消息开始自动接待'
      &&!takeMeta.handoffBlocking&&!backMeta.handoffBlocking&&!takeMeta.trainingRuleId&&!backMeta.trainingRuleId;
    if(paired&&isStylingClarification(result.at(-1))){index++;continue;}
    result.push(take);
  }
  return result;
}

export function isStylingPreference(value){
  const text=normalize(value);if(!text||text.length>160||operation(text)||/https?:\/\/|www\.|怎么|怎麼|什么|什麼|为什么|為什麼|多少|材质|材質|面料|价格|價格|发货|發貨|物流|订单|訂單/.test(text))return false;
  let remainder=compact(text).replace(/都可以|都喜歡|都喜欢/g,'都行')
    .replace(/^(?:(?:我|我们|我們|您)?(?:更喜欢|更喜歡|喜欢|喜歡|想要|想看|想|要|选择|選擇|选|選|偏向|偏好|就要|还是|還是))+/,'')
    .replace(/一点儿|一點兒|一点|一點|风格|風格|风|風|的|吧|啊|呀|呢|可以|就|和|或|偏|一些/g,'');
  // Remove the complete outfit-choice labels before a pattern such as
  // 休闲裤 can consume their first character and leave a stray 装 behind.
  remainder=remainder.replace(/裤装|褲裝|裙装|裙裝/g,'');
  for(const item of targetCategories)remainder=remainder.replace(new RegExp(item.pattern.source,'gi'),'');
  for(const item of styles)remainder=remainder.replace(new RegExp(item.pattern.source,'gi'),'');
  remainder=remainder.replace(/你看着搭|你看著搭|你看着配|你看著配|你看着推荐|你看著推薦|你来选|你來選|你来挑|你來挑|你推荐|你推薦|你帮我选|你幫我選|都行|都喜欢|都喜歡|随意|隨意|随便|隨便|没要求|沒要求|无所谓|無所謂|不挑|宽松|寬鬆|合身|简单|簡單|裤装|褲裝|裙装|裙裝|裤子|褲子|裙子/g,'');
  // Request grammar can follow a category ("裤装，需要裤子"). Remove it
  // after complete preference phrases, so "你推荐" retains its meaning.
  // Substantive questions and leftover words still prevent topic borrowing.
  remainder=remainder.replace(/(?:请|請|麻烦|麻煩)?(?:帮|幫|给|給)(?:我|我们|我們)(?:挑选|挑選|推荐|推薦|选|選|挑|配)?|需要|想穿|想配|挑选|挑選|推荐|推薦|选|選|挑/g,'')
    .replace(/(?:一|几|幾|两|兩)?(?:条|條|件|套|款|个|個)/g,'');
  return remainder.length===0;
}

function hardBoundary(message){
  const meta=metaOf(message);
  return ['human','system'].includes(message?.role)||meta.handoffBlocking===true||meta.trainingRuleId&&meta.action==='handoff'
    ||meta.action==='handoff'&&['invoice','after-sales'].includes(meta.handoffCategory)
    ||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext
    ||message?.role==='buyer'&&(meta.msgType&&meta.msgType!=='text'||operation(normalize(message.body)));
}
function targetOf(value){
  const text=normalize(value),relation=[...text.matchAll(/搭配|穿搭|怎么搭|怎么配|如何搭|如何配|配什么|配什麼|搭什么|搭什麼|帮我搭|幫我搭/g)].at(-1);
  const rawTarget=relation?text.slice(relation.index+relation[0].length):text;
  // In "搭配这件上衣的裤子", the demonstrative possessive names the anchor,
  // not a second requested category. Keep coordinated targets ambiguous.
  const target=rawTarget.replace(/(?:这|這|那)(?:个|個|件|款|条|條)?(?:上衣|衣服|外套|夹克|夾克|衬衫|襯衫|衬衣|襯衣|卫衣|衛衣|毛衣|针织衫|針織衫|棉服|羽绒服|羽絨服|大衣|风衣|風衣|牛仔裤|牛仔褲|裤子|褲子|长裤|長褲|短裤|短褲|半身裙|连衣裙|連衣裙|裙子)的/g,'');
  const matches=targetCategories.filter(item=>item.pattern.test(target)&&!negated(target,target.search(item.pattern)));
  let scoped=matches;
  if(scoped.some(item=>item.key==='jeans'))scoped=scoped.filter(item=>item.key!=='pants');
  if(scoped.some(item=>['dress','skirt-separate','long-skirt'].includes(item.key)))scoped=scoped.filter(item=>item.key!=='skirt');
  if(scoped.some(item=>['dress','skirt-separate'].includes(item.key)))scoped=scoped.filter(item=>item.key!=='long-skirt');
  if(scoped.some(item=>['sweater','shirt','hoodie','outerwear'].includes(item.key)))scoped=scoped.filter(item=>item.key!=='top');
  if(scoped.length===1)return {key:scoped[0].key,category:scoped[0].category};
  const unsupported=/鞋子?|包包?|帽子|腰带|腰帶|\b(?:shoes?|bags?|hats?)\b/i.exec(target);
  return {key:null,category:null,...(unsupported?{unsupportedTarget:unsupported[0]}:{})};
}
function styleOf(value){
  const text=normalize(value),found=[];let mentioned=false;
  for(const item of styles)for(const match of text.matchAll(item.pattern)){
    mentioned=true;if(!negated(text,match.index))found.push({...item,index:match.index});
  }
  const distinct=[...new Map(found.sort((a,b)=>a.index-b.index).map(item=>[item.style,item])).values()];
  return distinct.length===1?{style:distinct[0].style,styleLabel:distinct[0].label}:mentioned?{style:null,styleLabel:null}:null;
}

function deliveredStylingContext(message){
  const meta=metaOf(message),value=meta.styling,card=sentRecommendationCard(message,meta.productCard?.accountId);
  if(!value||typeof value!=='object'||Array.isArray(value)||!card
    ||typeof value.anchorId!=='string'||!/^\d{1,32}$/.test(value.anchorId)||meta.recommendation?.styling?.anchorId!==value.anchorId
    ||!targetCategories.some(item=>item.key===value.key&&item.category===value.category))return null;
  const original=normalize(value.originalQuestion||value.question);
  if(!original||!stylingWords(original))return null;
  return {anchorId:value.anchorId,anchorAccountId:card.accountId,key:value.key,category:value.category,style:styles.some(item=>item.style===value.style)?value.style:null,
    originalQuestion:original,question:normalize(value.question||original)};
}

function pendingStylingContext(message){
  if(!isStylingClarification(message))return null;
  const value=metaOf(message).clarification?.stylingContext;
  if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.accountId!=='string'||!value.accountId.trim()
    ||typeof value.anchorId!=='string'||!/^\d{1,32}$/.test(value.anchorId)||typeof value.verifiedAt!=='string'||!Number.isFinite(Date.parse(value.verifiedAt))
    ||typeof value.originalQuestion!=='string'||!stylingWords(value.originalQuestion)||operation(value.originalQuestion)
    ||typeof value.question!=='string'||!value.question.trim()||value.question.length>6000||operation(value.question))return null;
  const target=value.key||value.category?targetCategories.find(item=>item.key===value.key&&item.category===value.category):null;
  if((value.key||value.category)&&!target||value.style&&!styles.some(item=>item.style===value.style))return null;
  return {anchorId:value.anchorId,anchorAccountId:value.accountId,key:target?.key||null,category:target?.category||null,style:value.style||null,originalQuestion:normalize(value.originalQuestion),question:normalize(value.question)};
}

/** Outfit advice is a separate task from replacing the currently viewed item. */
export function stylingIntent(question,history=[]){
  const current=normalize(question);if(!current||operation(current))return null;
  const explicitReference=/https?:\/\/|www\.|(?:款号|款號|货号|貨號|商品id)\s*[:：]?\s*[a-z0-9]/i.test(current);
  const direct=stylingWords(current),continuation=isStylingPreference(current)||linkRequest(current)||isStylingReminder(current);
  if(!direct&&!continuation)return null;
  const recent=stylingHistory(history).slice(-48),parts=[current];let original=direct?current:null,foundPrompt=false,completedContext=null,pendingContext=null,initialCard=false;
  for(let index=recent.length-1;index>=0;index--){
    const row=recent[index],meta=metaOf(row),body=normalize(row.body);
    if(row.role==='buyer'&&meta.msgType==='product_share'){
      const previous=recent.slice(0,index).findLast(message=>message.role!=='buyer');
      if(initialCard||!isStylingAnchorRequest(previous))break;
      if(pendingContext&&meta.productCard?.id!==pendingContext.anchorId){pendingContext=null;break;}
      initialCard=true;continue;
    }
    if(hardBoundary(row))break;
    if(row.role==='assistant'){
      const softWait=meta.action==='handoff'&&meta.handoffBlocking===false&&!meta.trainingRuleId&&!['invoice','after-sales'].includes(meta.handoffCategory);
      if(softWait)continue;
      if(isStylingClarification(row)){
        foundPrompt=true;
        const remembered=pendingStylingContext(row);
        if(!pendingContext&&remembered){pendingContext=remembered;parts.unshift(remembered.question);original??=remembered.originalQuestion;}
        if(typeof meta.clarification?.question==='string'&&stylingWords(meta.clarification.question)){
          const saved=normalize(meta.clarification.question);original??=saved;parts.unshift(saved);
        }
        continue;
      }
      const completed=!direct&&linkRequest(current)&&!/https?:\/\/|www\.|(?:款号|款號|货号|貨號|商品id)\s*[:：]?\s*[a-z0-9]/i.test(current)?deliveredStylingContext(row):null;
      if(completed){
        foundPrompt=true;
        completedContext=completed;original??=completed.originalQuestion;parts.unshift(completed.question);break;
      }
      break;
    }
    if(row.role!=='buyer'||!body)continue;
    if(stylingWords(body)){parts.unshift(body);original??=body;break;}
    if(!isStylingPreference(body)&&!isStylingReminder(body))break;
    parts.unshift(body);
  }
  if(!direct&&!original&&!foundPrompt)return null;
  // A legacy model prompt is only a pending task when a buyer's actual
  // styling question can still be found. Do not derive targets from its text.
  if(!direct&&!original)return null;
  let target=targetOf(current),style=styleOf(current);
  for(const text of parts.slice(0,-1).toReversed()){
    if(!target.category&&!target.unsupportedTarget){const previous=targetOf(text);if(previous.category||previous.unsupportedTarget)target=previous;}
    style??=styleOf(text);
  }
  if(!target.category&&!target.unsupportedTarget&&original)target=targetOf(original);
  if(!target.category&&!target.unsupportedTarget&&(pendingContext||completedContext)){const remembered=pendingContext||completedContext;target={key:remembered.key,category:remembered.category};}
  style??=styleOf(original||'');
  if(!style&&(pendingContext||completedContext)?.style){const value=styles.find(item=>item.style===(pendingContext||completedContext).style);style={style:value.style,styleLabel:value.label};}
  const delegatedChoice=parts.some(delegated)||delegated(original||'');
  return {styling:true,...target,style:style?.style||null,styleLabel:style?.styleLabel||null,requestLink:linkRequest(current),originalQuestion:original,
    question:[...new Set([original,...parts].filter(Boolean))].join('\n').slice(0,6000),
    ...(!explicitReference&&pendingContext?{anchorId:pendingContext.anchorId,anchorAccountId:pendingContext.anchorAccountId,continuation:true}:!direct&&linkRequest(current)&&completedContext&&!explicitReference?{anchorId:completedContext.anchorId,anchorAccountId:completedContext.anchorAccountId,continuation:true}:{}),
    ...(delegatedChoice?{preferences:{delegated:true}}:{})};
}
