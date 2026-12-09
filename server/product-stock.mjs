import {isStockSpecificationReply,isProductDispatchQuestion,isPurchasedOrderStockQuestion,isStockContextBoundary,isStockOptionsQuestion,isStockRestockQuestion,stockFollowupContext}from'../shared/product-stock-context.mjs';
import {isReceptionAction} from './reception-action.mjs';
const metaOf=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};
const plain=value=>String(value||'').normalize('NFKC').toUpperCase().replace(/[\s\p{P}\p{S}]/gu,'');
const sizeOf=value=>/^(\d{1,3}(?:\/\d{1,3}[A-Z]?)?|\d{1,2}XL|X{1,5}L|X{1,3}S|S|M|L|均码)(?=$|[^A-Z0-9])/.exec(String(value||'').normalize('NFKC').trim().toUpperCase())?.[1]||null;
const canonicalSize=value=>/^([2-5])XL$/.test(value||'')?'X'.repeat(Number(value[0]))+'L':value;
const isSize=name=>/尺码|大小|SIZE/i.test(name),isColor=name=>/颜色|色彩|色号|COLOR|COLOUR/i.test(name);
function optionDimensions(text){
  const ask='(?:什么|什麼|啥|哪些|哪几种|哪幾種|几种|幾種)',value=String(text).normalize('NFKC').replace(/\s+/gu,'');
  return [['color','(?:颜色|顏色|色号|色號)'],['size','(?:尺码|尺碼|码数|碼數)']].filter(([,field])=>new RegExp('(?:有)?'+ask+field+'|'+field+'(?:有|是)?'+ask,'u').test(value)).map(([dimension])=>dimension);
}
const colorOf=value=>plain(String(value||'').split(/[([【/|]/)[0]).replace(/色$/,'');
const colorPrefix=/^(?:(?:颜色分类|颜色|色号|还有没有|有没有|查一下|看一下|帮我|给我|请问|您好|你好|你们|我们|这款|那款|这件|那件|这个|那个|想要|想买|想看|喜欢|选择|看看|是否|是不是|需要|直接|之前|刚才|上面|下面|改成|换成|还剩|可以|能否|可否|麻烦|推荐|那就|就要|好的|想|要|选|看|买|找|有|没有|请|帮|查|问|我|你|的|这|那|款|件|是|为|能|还|也|都|好|就))+/;
function colorMentions(text){
  const value=String(text).normalize('NFKC'),tokens=[];
  // The suffix is open-ended: an unfamiliar 杏色/砂岩色 must not disappear
  // merely because it is absent from a hard-coded list of basic colors.
  for(const match of value.matchAll(/[\p{Script=Han}]{1,20}色/gu)){
    const token=match[0].replace(colorPrefix,'');if(token)tokens.push(colorOf(token));
  }
  // Common color compounds are often said without 色. Also accept arbitrary
  // labels after an explicit 颜色/色号 field rather than guessing a substitute.
  for(const match of value.matchAll(/(?:卡其|咖啡|[\p{Script=Han}]{1,8}(?:红|橙|黄|绿|青|蓝|紫|粉|黑|白|灰|棕|咖|驼))(?=有|还|现货|库存|预售|尺码|[SMXL\d]|码|吗|呢|$|[\s，。！？?])/gu)){
    const token=match[0].replace(colorPrefix,'');if(token)tokens.push(colorOf(token));
  }
  for(const match of value.matchAll(/(?:颜色(?:分类)?|色号)\s*[:：]?\s*(?:是|为|要|选)?\s*([^\s，。！？?]{1,20})/g)){
    const token=match[1].split(/(?:还有|有没有|有(?:现货|货|库存)|现货|库存|预售|吗|呢|啊|吧|[A-Z0-9])/i)[0];
    if(token&&!/^(?:什么|哪些|多少|都|还|有|的)$/.test(token))tokens.push(colorOf(token));
  }
  for(const match of value.matchAll(/(?:^|[\s，。！？?]|要|选|买)(红|橙|黄|绿|青|蓝|紫|粉|黑|白|灰|棕|咖|驼)(?=有|现货|库存|预售|[SMXL\d]|码|$|[\s，。！？?])/gi))tokens.push(colorOf(match[1]));
  return [...new Set(tokens.filter(Boolean))];
}
function sizeMentions(text){
  // A buyer's displayed dispatch date is a claim to verify, not a shoe or
  // clothing size. Keep the original question and strip dates only here.
  const value=String(text).normalize('NFKC').toUpperCase().replace(/(?:\d{4}年)?\d{1,2}月\d{1,2}[号日]/gu,'[日期]').replace(/\d{1,2}[号日](?=.{0,4}(?:发货|發貨|发出|發出|寄出))/gu,'[日期]'),tokens=[];
  for(const match of value.matchAll(/(?:^|[^A-Z0-9])(\d{1,2}XL|X{1,5}L|X{1,3}S|S|M|L|均码)(?=码|$|[^A-Z0-9])/g))tokens.push(canonicalSize(match[1]));
  for(const match of value.matchAll(/(?:^|[^0-9])(\d{1,3}(?:\/\d{1,3}[A-Z]?)?)\s*(?:码|号)/g))tokens.push(canonicalSize(match[1]));
  for(const match of value.matchAll(/尺码\s*[:：]?\s*(?:是|为|要|选)?\s*([^\s，。！？?]{1,20})/g)){
    const token=match[1].split(/(?:还有|有没有|有(?:现货|货|库存)|现货|库存|预售|吗|呢|啊|吧)/)[0];
    if(token&&!/^(?:什么|哪些|多少|都|还|有|的)$/.test(token))tokens.push(canonicalSize(sizeOf(token)||plain(token)));
  }
  return [...new Set(tokens.filter(Boolean))];
}
export function productDispatchQuestion(question,history=[]){
  if(isStockOptionsQuestion(question))return false;
  if(isStockRestockQuestion(question)&&(stockFollowupContext(question,history)||/补货|補貨|到货|到貨|来货|來貨|有货|有貨|现货|現貨/u.test(question)))return true;
  if(isProductDispatchQuestion(question))return true;
  if(!isStockSpecificationReply(question)||isPurchasedOrderStockQuestion(question))return false;
  const last=history.findLast(message=>message.role!=='buyer'),clarification=metaOf(last||{}).clarification;
  return last?.role==='assistant'&&clarification?.kind==='product-stock'&&clarification.inquiry==='dispatch'&&isProductDispatchQuestion(clarification.question);
}
export function productStockQuestion(question,history=[]){
  if(isPurchasedOrderStockQuestion(question))return false;
  if(/衣长|胸围|腰围|裤长|尺码表|面料|材质|怎么洗|洗护/.test(question))return false;
  if(productDispatchQuestion(question,history))return true;
  if(isStockOptionsQuestion(question))return true;
  if(/现货|库存|缺货|有货|没货|无货|预售|\b(?:in stock|out of stock|preorder|pre-order)\b/i.test(question))return true;
  const last=history.findLast(message=>message.role!=='buyer');
  return !!stockFollowupContext(question,history)||last?.role==='assistant'&&metaOf(last).clarification?.kind==='product-stock'
    &&isStockSpecificationReply(question);
}

function selectorText(question,history,{accountId,nativeProductId,semanticSlots={}}){
  // Only use buyer preferences since the latest product boundary. In
  // particular a selected size for an old item must not select this item's SKU.
  const supplied=[semanticSlots.color?'颜色：'+semanticSlots.color:'',semanticSlots.size?'尺码：'+semanticSlots.size:''].filter(Boolean).join('\n');
  // Slots reach here only through the scoped, grounded reception capability.
  // Its interpreted current choice resolves negated old mentions in raw text;
  // untouched dimensions still come from that text and the normal history.
  const buyers=supplied?[supplied,question]:[question];
  for(let i=history.length-1;i>=0&&buyers.length<8;i--){
    const row=history[i],meta=metaOf(row);
    if(['human','system'].includes(row.role)||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext
      ||row.role==='assistant'&&(meta.productCard||meta.handoffBlocking||meta.action==='handoff'||meta.mode==='ai-logistics')
      ||row.role==='buyer'&&(meta.productCard||meta.orderCard||meta.msgType&&meta.msgType!=='text'||isStockContextBoundary(row.body||'')||/(?:https?:\/\/|www\.)/i.test(row.body||'')))break;
    if(row.role==='assistant'){
      const context=meta.productStock?.selectionContext;
      if(context){
        if(context.accountId!==accountId||context.nativeProductId!==nativeProductId)break;
        const chosen=context.confirmedSpecifications;
        if(chosen&&typeof chosen==='object'&&!Array.isArray(chosen)){
          const color=typeof chosen.color==='string'&&chosen.color.length<=200?chosen.color:null,size=typeof chosen.size==='string'&&chosen.size.length<=200?chosen.size:null;
          buyers.push([color?'颜色：'+color:'',size?'尺码：'+size:''].filter(Boolean).join('\n'));
        }
        break;
      }
      if(meta.clarification?.kind==='product-stock'&&meta.clarification.nativeProductId&&meta.clarification.nativeProductId!==nativeProductId)break;
    }
    if(row.role==='buyer')buyers.push(row.body||'');
  }
  // Recovered dispatch questions may have the original inquiry on one line
  // and the buyer's newer specification on the last line. Resolve each line
  // newest first rather than treating both colors as a single ambiguous ask.
  return buyers.flatMap(text=>String(text).split(/\r?\n/u).reverse());
}
function skuSelection(skus,question,history,scope){
  const confirmedSpecifications={},invalidDimensions=new Set(),seen=new Set(),requestedSpecifications={},aliases={};
  for(const text of selectorText(question,history,scope)){
    const compact=plain(text);
    for(const [dimension,match,canonical,mentions]of [['color',isColor,colorOf,colorMentions],['size',isSize,value=>canonicalSize(sizeOf(value))||plain(value),sizeMentions]]){
      if(seen.has(dimension))continue;
      if(optionDimensions(text).includes(dimension)){seen.add(dimension);continue;}
      const values=[...new Set(skus.flatMap(sku=>sku.attrs.filter(attr=>match(attr.name)).map(attr=>canonical(attr.value))).filter(Boolean))];
      let asked=mentions(text);
      if(!asked.length&&dimension==='color')asked=values.filter(value=>value&&compact.includes(value));
      if(!asked.length)continue;
      seen.add(dimension);
      requestedSpecifications[dimension]=asked;
      // Only generic white may stand for a unique verified white-family label.
      // 米白/奶白 and all exact published labels retain their own identities.
      if(dimension==='color'&&asked.length===1&&asked[0]==='白'&&!values.includes('白')){
        const whites=values.filter(value=>/^(?:米|奶|本|乳|象牙|珍珠|瓷|纯|暖|冷|雪)?白$/u.test(value));
        if(whites.length===1){aliases.color={asked:'白',matched:whites[0]};asked=whites;}
      }
      if(asked.length!==1||!values.includes(asked[0]))invalidDimensions.add(dimension);
      else confirmedSpecifications[dimension]=asked[0];
    }
  }
  let selected=skus;
  for(const [dimension,value]of Object.entries(confirmedSpecifications)){
    const match=dimension==='color'?isColor:isSize,canonical=dimension==='color'?colorOf:input=>canonicalSize(sizeOf(input))||plain(input);
    selected=selected.filter(sku=>sku.attrs.some(attr=>match(attr.name)&&canonical(attr.value)===value));
  }
  if(!selected.length&&skus.length)for(const dimension of Object.keys(confirmedSpecifications))invalidDimensions.add(dimension);
  const missing=missingSpecifications(selected.length?selected:skus,false);
  for(const dimension of invalidDimensions)if(!missing.includes(dimension))missing.push(dimension);
  return {skus:invalidDimensions.size?[]:selected,ambiguous:invalidDimensions.size>0,missingDimensions:['color','size'].filter(key=>missing.includes(key)),confirmedSpecifications,requestedSpecifications,aliases};
}

function verifiedDispatchRule(sku){
  const rule=sku.dispatchRule,path=sku.deliverySourcePath;
  if(sku.stockType!==1||!rule||rule.kind!=='presale'||!['payment','presale-end'].includes(rule.basis)||!Number.isSafeInteger(rule.days)||rule.days<1||rule.days>365||!/^product\.(?:skus\[\d+\]|spu_deliver_info)\.sku_deliver_info$/u.test(path||''))return null;
  const names=['stock_type','full_payment_presale_delivery_type','full_payment_presale_delivery_time',...(rule.basis==='presale-end'?['presale_end_time']:[])];
  if(!Array.isArray(rule.sourcePaths)||names.some(name=>!rule.sourcePaths.includes(path+'.'+name)))return null;
  if(rule.basis==='presale-end'&&(typeof rule.presaleEndAt!=='string'||!Number.isFinite(Date.parse(rule.presaleEndAt))||Date.parse(rule.presaleEndAt)<=0||!Number.isFinite(new Date(Date.parse(rule.presaleEndAt)+8*3600000).getTime())))return null;
  return rule;
}
const ruleText=(rule,language='zh')=>rule.basis==='payment'?(language==='en'?`within ${rule.days} days after payment`:`付款后${rule.days}天内发货`)
  :(language==='en'?`within ${rule.days} days after the presale ends (${new Date(Date.parse(rule.presaleEndAt)+8*3600000).toISOString().slice(0,16).replace('T',' ')} Beijing time)`:`预售结束后${rule.days}天内发货；预售结束时间为${new Date(Date.parse(rule.presaleEndAt)+8*3600000).toISOString().slice(0,16).replace('T',' ')}（北京时间）`);

function missingSpecifications(skus,ambiguous){
  const dimensions=[];
  for(const [key,match,canonical]of [['color',isColor,colorOf],['size',isSize,value=>canonicalSize(sizeOf(value))]]){
    const values=new Set(skus.flatMap(sku=>sku.attrs.filter(attr=>match(attr.name)).map(attr=>canonical(attr.value))).filter(Boolean));
    if(values.size>1||ambiguous&&values.size)dimensions.push(key);
  }
  return dimensions;
}

function specificationOptions(rows,selection,dimension){
  let candidates=rows;
  for(const [key,value]of Object.entries(selection.confirmedSpecifications)){
    if(key===dimension)continue;
    const match=key==='color'?isColor:isSize,canonical=key==='color'?colorOf:input=>canonicalSize(sizeOf(input))||plain(input);
    candidates=candidates.filter(sku=>sku.attrs.some(attr=>match(attr.name)&&canonical(attr.value)===value));
  }
  const match=dimension==='color'?isColor:isSize,labels=[...new Set(candidates.flatMap(sku=>sku.attrs.filter(attr=>match(attr.name)).map(attr=>attr.value.split(/[（(]/u)[0].trim())).filter(Boolean))];
  const whites=dimension==='color'&&selection.requestedSpecifications.color?.[0]==='白'?labels.filter(label=>/^(?:米|奶|本|乳|象牙|珍珠|瓷|纯|暖|冷|雪)?白$/u.test(colorOf(label))):[];
  return whites.length>1?whites:labels;
}

export function officialProductStockReply({question,history=[],accountId,officialProduct,officialProductEvidence=[],productMatch,clock=()=>Date.now(),language='zh',semanticAction=null}={}){
  // An order's purchased SKU/status must be resolved through its verified
  // order service, even if semantic planning selected a current-item tool.
  if(isPurchasedOrderStockQuestion(question))return null;
  const semanticQuery=isReceptionAction(semanticAction,{accountId,tasks:['product-stock','product-dispatch','product-options']})&&(!semanticAction.nativeProductId||semanticAction.nativeProductId===officialProduct?.nativeProductId);
  if((!semanticQuery&&!productStockQuestion(question,history))||!accountId||officialProduct?.accountId!==accountId||officialProduct.status!==5||['ambiguous','unreadable-link'].includes(productMatch?.status))return null;
  const source=officialProductEvidence.find(row=>row?.source==='wechat-official-online-product'&&row.accountId===accountId&&row.nativeProductId===officialProduct.nativeProductId&&row.status===5&&row.dataType===1&&Number.isFinite(Date.parse(row.fetchedAt))&&Math.abs(clock()-Date.parse(row.fetchedAt))<=300000);
  if(!source)return null;
  const inventory=source.inventory,valid=inventory?.scope==='wechat-online-stock'&&Array.isArray(inventory.skus)&&inventory.skus.length<=200;
  const rows=valid?inventory.skus.filter(sku=>typeof sku.id==='string'&&Array.isArray(sku.attrs)&&sku.attrs.length&&sku.attrs.every(attr=>typeof attr.name==='string'&&typeof attr.value==='string')&&(sku.stock===null||Number.isSafeInteger(sku.stock)&&sku.stock>=0)&&[0,1,null].includes(sku.stockType)):[];
  const selection=skuSelection(rows,question,history,{accountId,nativeProductId:officialProduct.nativeProductId,semanticSlots:semanticQuery?semanticAction.slots:{}}),skus=selection.skus;
  const optionsInquiry=semanticQuery?semanticAction.task==='product-options':isStockOptionsQuestion(question),dispatchInquiry=semanticQuery?semanticAction.task==='product-dispatch':productDispatchQuestion(question,history),restockInquiry=dispatchInquiry&&isStockRestockQuestion(question),missingDimensions=selection.missingDimensions;
  const selectionContext={accountId,nativeProductId:officialProduct.nativeProductId,confirmedSpecifications:selection.confirmedSpecifications};
  const pending=metaOf(history.findLast(message=>message.role!=='buyer')||{}).clarification;
  const samePending=pending?.kind==='product-stock'&&pending.nativeProductId===officialProduct.nativeProductId;
  const continued=samePending&&(isStockSpecificationReply(question)||optionsInquiry||typeof pending.question==='string'&&question.startsWith(pending.question+'\n'));
  const originalQuestion=continued?String(pending.question||'').split(/\r?\n/u).filter(line=>!isStockSpecificationReply(line)&&!isStockOptionsQuestion(line)).join('\n')||question:question;
  if(rows.length&&optionsInquiry){
    const detected=optionDimensions(question),dimensions=detected.length?detected:['color','size'];
    const options=Object.fromEntries(dimensions.map(key=>[key,specificationOptions(rows,selection,key)]));
    const reply=dimensions.map(key=>language==='en'?`This item's ${key} options: ${options[key].join(', ')}.`:`这款${key==='color'?'颜色有':'尺码有'}${options[key].join('、')}。`).join(language==='en'?' ':'')
      +(selection.confirmedSpecifications.size&&!dimensions.includes('size')?(language==='en'?` I have kept size ${selection.confirmedSpecifications.size}.`:`已记下您要${selection.confirmedSpecifications.size}码。`):'')
      +(language==='en'?` Which ${dimensions.join(' and ')} would you like?`:`您想要哪个${dimensions.map(key=>key==='color'?'颜色':'尺码').join('和')}呢？`);
    const evidence={id:`wechat-options:${accountId}:${officialProduct.nativeProductId}`,source:'wechat-product-options',accountId,nativeProductId:officialProduct.nativeProductId,title:'当前商品SKU规格选项',fetchedAt:source.fetchedAt,checkedAt:source.fetchedAt,body:dimensions.map(key=>(key==='color'?'颜色':'尺码')+'：'+options[key].join('、')).join('\n')+'\n仅说明当前发布的SKU选项，不表示有现货。',sourcePaths:rows.map(sku=>sku.sourcePath).filter(Boolean)};
    const inquiry=pending?.nativeProductId===officialProduct.nativeProductId&&pending.inquiry==='dispatch'?'dispatch':'stock';
    return {mode:'product-stock',action:'clarify',answerScope:'knowledge',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',reply,reason:'列出当前同款已核实的SKU选项，保留买家已选的其他规格。',sources:[evidence],model:null,usage:null,language,
      productStock:{inquiry:'options',needsSpecification:true,selectionAmbiguous:false,stockVerified:false,dispatchRuleVerified:false,dispatchDateVerified:false,matchingSkuIds:[],missingDimensions:dimensions,availableSpecifications:options,selectionContext},
      clarification:{kind:'product-stock',nativeProductId:officialProduct.nativeProductId,accountId,question:originalQuestion,inquiry,selectedSpecifications:selection.confirmedSpecifications}};
  }
  if(rows.length&&(missingDimensions.length||selection.ambiguous||skus.length!==1)){
    const dimensions=missingDimensions.map(key=>key==='color'?'颜色':'尺码').join('和');
    let reply=language==='en'?(missingDimensions.length?`Which ${missingDimensions.join(' and ')} would you like?`:'Which exact option would you like?')
      :dimensions?`您想要哪个${dimensions}呢？`:'您想要哪一个具体规格呢？';
    if(selection.ambiguous){
      const options=missingDimensions.map(key=>[key,specificationOptions(rows,selection,key)]).filter(([,values])=>values.length);
      reply=options.map(([key,values])=>language==='en'?`Available ${key} options: ${values.join(', ')}. `:`这款${key==='color'?'颜色有':'尺码有'}${values.join('、')}。`).join('')+reply;
    }
    return {mode:'product-stock',action:'clarify',answerScope:'knowledge',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',reply,
      reason:'先确认买家要查询的颜色和尺码，不将助手推荐的尺码或整款库存当成买家所选规格。',sources:[],model:null,usage:null,language,
      productStock:{inquiry:dispatchInquiry?'dispatch':'stock',restockInquiry,needsSpecification:true,selectionAmbiguous:selection.ambiguous,stockVerified:false,dispatchRuleVerified:false,dispatchDateVerified:false,matchingSkuIds:[],missingDimensions,selectionContext},
      clarification:{kind:'product-stock',nativeProductId:officialProduct.nativeProductId,accountId,question:originalQuestion,inquiry:dispatchInquiry?'dispatch':'stock',selectedSpecifications:selection.confirmedSpecifications}};
  }
  const known=!!(inventory?.stockRead===true&&inventory.countsSource==='batchgetstock'&&inventory.quantityScope==='normal'&&skus.length&&!selection.ambiguous&&skus.every(sku=>sku.stock!==null));
  const stockVerified=known&&!(inventory.complete!==true&&skus.length===rows.length);
  let dispatchRuleVerified=false;
  let reply,action='answer';
  const ask=missingDimensions.length?(language==='en'?`Which ${missingDimensions.join(' and ')} would you like?`:`您想要哪个${missingDimensions.map(key=>key==='color'?'颜色':'尺码').join('和')}？`)
    :language==='en'?'You can ask me to check again later.':'稍后可以再查一次。';
  if(!known||inventory.complete!==true&&skus.length===rows.length){
    action='clarify';reply=language==='en'?`I checked this item's WeChat shop data, but the available information does not confirm the requested option's stock or preorder setting. ${ask}`:`我查了这款的微信小店后台，但返回的资料无法确认所问规格的库存和现货／预售设置。${ask}`;
  }else if(skus.every(sku=>sku.stock===0)){
    reply=language==='en'?"I checked the selected options: their ordinary online sellable inventory is currently zero. Regional stock and a restock date have not been confirmed.":'我刚查了这款对应规格的微信小店后台，当前线上通用可售库存为0，区域库存和补货时间还没有核实，暂时不能按有货来推荐。';
  }else if(skus.some(sku=>sku.stock>0&&sku.stockType===null)){
    action='clarify';reply=language==='en'?`I checked the online inventory, but the shop response does not confirm whether these options are spot goods or preorder. ${ask}`:`我查到线上库存，但后台没有返回可确认的现货／预售设置，不能直接承诺现货。${ask}`;
  }else{
    const available=skus.filter(sku=>sku.stock>0),types=new Set(available.map(sku=>sku.stockType));
    if(types.size>1||skus.some(sku=>sku.stock===0)){
      action='clarify';reply=language==='en'?`Stock and preorder settings differ by option. ${ask}`:`我查了后台，不同规格的库存或现货／预售设置不一样。${ask}`;
    }else if(types.has(1)){
      reply=language==='en'?`I checked this item's WeChat shop data: the available options are configured as preorder, so I cannot describe them as ready stock. ${skus.length>1?ask:''}`:`我刚查了这款的微信小店后台，有可售库存的规格设置为预售，不能当作现货承诺。${skus.length>1?ask:''}`;
    }else{
      reply=language==='en'?`I checked this item's WeChat shop data: the options checked are marked as spot goods with sellable inventory. ${skus.length>1?ask:''}`:`我刚查了这款的微信小店后台，所查规格当前标为现货，并且有可售库存。${skus.length>1?ask:''}`;
    }
  }
  if(dispatchInquiry){
    const missing=missingDimensions.length?missingDimensions.map(key=>key==='color'?'颜色':'尺码').join('和'):skus.length>1?'具体规格':null;
    const dispatchAsk=missing?(language==='en'?` Which ${missingDimensions.join(' and ')||'option'} would you like?`:`您想要哪个${missing}？`):'';
    const unknown=language==='en'?'The current response does not confirm a dispatch date; I cannot promise dispatch today or tomorrow.':'具体发货时间暂未确认，不能承诺今天或明天发出。';
    if(!stockVerified){
      action=dispatchAsk?'clarify':'answer';reply=(language==='en'?"I read this item's current shop data, but the ordinary stock and fulfilment setting could not be confirmed. ":'我读取了这款当前后台资料，但还无法确认所问规格的实时普通库存和现货／预售设置。')+unknown+dispatchAsk;
    }else if(skus.every(sku=>sku.stock===0)){
      action=dispatchAsk?'clarify':'answer';reply=(language==='en'?'The checked options currently have zero ordinary online sellable stock. Restock and dispatch dates remain unconfirmed. ':'所查规格当前线上通用可售库存为0，补货和发货时间尚未确认。')+dispatchAsk;
    }else if(skus.some(sku=>sku.stock===0)||new Set(skus.map(sku=>sku.stockType)).size>1||skus.some(sku=>sku.stockType===null)){
      action=dispatchAsk?'clarify':'answer';reply=(language==='en'?'Stock or spot/preorder settings vary or are incomplete for these options. ':'所查规格的库存或现货／预售设置不一致，或设置尚未返回完整。')+unknown+dispatchAsk;
    }else{
      action=dispatchAsk?'clarify':'answer';
      if(skus[0].stockType===0){
        reply=(language==='en'?'The checked options are marked as spot goods and currently have ordinary online sellable stock. ':'所查规格当前标为现货，并且有线上通用可售库存。')+unknown+dispatchAsk;
      }else{
        const rules=skus.map(verifiedDispatchRule),first=rules[0],same=first&&rules.every(rule=>rule&&rule.basis===first.basis&&rule.days===first.days&&rule.presaleEndAt===first.presaleEndAt);
        dispatchRuleVerified=!!same;
        reply=(language==='en'?'The checked options have sellable stock but are configured as preorder. ':'所查规格有线上可售库存，但设置为预售。')+(same?(language==='en'?`The current configured rule is ${ruleText(first,language)}. This is a configured window; the earliest actual dispatch date is unconfirmed. `:`后台当前预售时效设置为“${ruleText(first,language)}”。这是配置的发货时效，具体最早哪天发出仍未确认。`):unknown)+dispatchAsk;
      }
    }
  }
  if(restockInquiry){
    const rules=skus.map(verifiedDispatchRule),first=rules[0],same=first&&rules.every(rule=>rule&&rule.basis===first.basis&&rule.days===first.days&&rule.presaleEndAt===first.presaleEndAt);
    dispatchRuleVerified=!!same;action='answer';
    reply=language==='en'?'The restock arrival date has not been confirmed.':'补货到货日期尚未确认。';
    if(same)reply+=language==='en'?` This option is sold on preorder with the configured dispatch rule ${ruleText(first,language)}. This is a dispatch window, not a restock arrival date.`:`该规格为预售，后台当前预售时效设置为“${ruleText(first,language)}”。这是下单后的发货时效，并非补货到货日期。`;
    else reply+=language==='en'?' The dispatch date is also unconfirmed.':'具体发货时间也还未确认。';
  }
  if(action==='answer'&&skus.length===1){
    const label=skus[0].attrs.map(attr=>attr.value).join('／');
    reply=(language==='en'?`For ${label}: `:`您问的${label}：`)+reply;
  }
  if(action==='answer'&&/库存.{0,6}(?:多少|几|剩)|还剩.{0,4}(?:几|多少)/.test(question)){
    const total=skus.reduce((sum,sku)=>sum+sku.stock,0);
    if(Number.isSafeInteger(total))reply+=(language==='en'?` The checked options have ${total} units of ordinary online sellable inventory.`:`所查规格合计线上通用可售库存为${total}件。`);
  }
  const body=skus.map(sku=>`${sku.attrs.map(attr=>attr.name+'：'+attr.value).join('；')}；线上通用可售库存：${sku.stock??'未返回'}；库存类型：${sku.stockType===0?'现货':sku.stockType===1?'预售':'未返回'}${verifiedDispatchRule(sku)?'；后台预售时效：'+ruleText(verifiedDispatchRule(sku)):''}`).join('\n');
  const sourcePaths=[...new Set(skus.flatMap(sku=>[sku.sourcePath,sku.stockSourcePath,sku.deliverySourcePath,...(verifiedDispatchRule(sku)?.sourcePaths||[])]).filter(Boolean))];
  const evidence={id:`wechat-stock:${accountId}:${officialProduct.nativeProductId}`,source:'wechat-product-stock',accountId,nativeProductId:officialProduct.nativeProductId,title:'微信小店实时库存与销售设置',fetchedAt:source.fetchedAt,checkedAt:source.fetchedAt,body:body.slice(0,22000)+'\n仅表示微信小店线上库存和销售设置，不是快麦仓库盘点、已购订单配货或发货承诺。',sourcePaths,countsSource:inventory?.countsSource||'unavailable'};
  return {mode:'product-stock',action,answerScope:'knowledge',knowledgeCoverage:action==='answer'?'complete':'needs-buyer-info',conversationIntent:'shopping',reply:reply.trim(),reason:'先读取当前商品的本店实时SKU库存和现货／预售设置，区分线上可售库存与仓库实物库存。',sources:[evidence],model:null,usage:null,
    productStock:{inquiry:dispatchInquiry?'dispatch':'stock',restockInquiry,needsSpecification:false,selectionAmbiguous:selection.ambiguous,stockVerified,dispatchRuleVerified,dispatchDateVerified:false,matchingSkuIds:skus.map(sku=>sku.id),missingDimensions,selectionContext,...(Object.keys(selection.aliases).length?{specificationAliases:selection.aliases}:{})},
    clarification:{kind:'product-stock',nativeProductId:officialProduct.nativeProductId,accountId,question:originalQuestion,inquiry:dispatchInquiry?'dispatch':'stock',selectedSpecifications:selection.confirmedSpecifications}};
}
