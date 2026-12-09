const normalized=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';

/** A fabric question is not evidence that a garment contains any material. */
export function productCompositionQuestion(question){
  const text=normalized(question);if(!text||text.length>12000)return null;
  if(/吃|饮食|飲食|食品|食物|奶粉|药品|藥品|营养|營養/u.test(text)&&!/衣服|外套|裤|褲|裙|面料|里料|裏料|填充/u.test(text))return null;
  const cottonPurity=/纯棉|純棉|全棉|100\s*%\s*(?:的)?棉|棉\s*100\s*%|\b(?:pure|100\s*%)\s+cotton\b|棉[质質].{0,8}(?:意思|等于|等於|代表|是不是|是什|是什么)/iu.test(text);
  const requestsComposition=/成分|含量|配比|比例|含棉|棉含量|(?:是|是不是|是否).{0,6}(?:棉的|棉质|棉質|棉布)|(?:面料|里料|裏料|内衬|內襯|填充物|填充料).{0,12}(?:什么|什麼|哪种|哪種|是啥|啥|材质|材質)|什么.{0,8}(?:面料|材质|材質)|\b(?:composition|cotton content|what (?:fabric|material)|made of)\b/iu.test(text);
  if(!cottonPurity&&!requestsComposition)return null;
  const current=/(?:这|這|那|本|该|該)(?:一)?(?:款|件|条|條|个|個)|它/u.test(text);
  const shopping=/推荐|推薦|帮.{0,5}(?:挑|选|找)|幫.{0,5}(?:挑|選|找)|想.{0,4}(?:买|買)|(?:有没有|有沒有).{0,20}(?:纯棉|純棉|全棉|衣服|裤子|外套)/u.test(text.replace(/(?:你|您)(?:给我|給我)?推荐的/gu,'这款'));
  if(shopping&&!current)return null;
  const targets=[];
  const allLayers=/(?:完整|详细|詳細|全部|整件).{0,8}成分|成分表/u.test(text);
  const wholeGarmentPurity=cottonPurity&&/整件|各层|各層|每层|每層|所有层|所有層|全部层|全部層|从里到外|從裡到外/u.test(text);
  // Appending the full table does not change generic purity's shell scope.
  if(wholeGarmentPurity||allLayers&&!cottonPurity)targets.push('shell','lining','filling');
  if(/面料|表布|外层|外層|表层|表層|\b(?:shell|outer|fabric)\b/iu.test(text))targets.push('shell');
  if(/里料|裏料|里布|裏布|里衬|裏襯|内衬|內襯|内里|內裡|\blining\b/iu.test(text))targets.push('lining');
  if(/填充|充填|内胆|內膽|\b(?:filling|padding|insulation)\b/iu.test(text))targets.push('filling');
  if(!targets.length)targets.push('shell');
  const mixedTopics=[];
  const add=(key,pattern)=>{if(pattern.test(text))mixedTopics.push(key);};
  add('after-sales',/退款|退货|退貨|退钱|退錢|换货|換貨|换码|換碼|售后|售後|补发|補發|补寄|補寄|赔偿|賠償|维修|維修|破损|破損|缩水|縮水|掉色|过敏|過敏|起球|质量问题|品質問題|(?:想|要|帮我|幫我).{0,5}退(?:$|一下|掉|了|货|貨)|(?:改|换|換).{0,6}(?:地址|订单|訂單|码|碼)|\b(?:refund|return|exchange|damaged)\b/iu);
  add('invoice',/发票|發票|开票|開票|抬头|抬頭|税号|稅號|\binvoice\b/iu);
  add('manual',/人工|真人客服|转接|轉接|找客服|\b(?:human|live agent)\b/iu);
  add('sizing',/尺码|尺碼|码数|碼數|尺寸|穿多大|穿.{0,5}(?:什么|什麼|哪|几|幾).{0,2}(?:码|碼)|胸围|胸圍|腰围|腰圍|臀围|臀圍|衣长|衣長|裤长|褲長|\b(?:size|sizing|measurement)\b/iu);
  add('stock',/有货|有貨|现货|現貨|库存|庫存|补货|補貨|上架|下架|\b(?:stock|available)\b/iu);
  add('dispatch',/发货|發貨|发出|發出|物流|快递|快遞|预售|預售|\b(?:dispatch|shipping|delivery)\b/iu);
  add('warmth',/厚吗|厚嗎|厚不厚|薄吗|薄嗎|多厚|多薄|厚度|厚薄|加厚|加绒|加絨|暖和|保暖|多少度|几度|幾度|温度|溫度|\d+\s*(?:度|℃|°C)/iu);
  add('performance',/弹性|彈性|弹力|彈力|透气|透氣|防水|防晒|防曬|手感|柔软|柔軟|扎不扎|\b(?:elastic|stretch|breathable)\b/iu);
  add('care',/怎么洗|怎麼洗|洗护|洗護|洗涤|洗滌|机洗|機洗|干洗|乾洗|保养|保養|\b(?:wash|laundry|clean)\b/iu);
  add('price',/多少钱|多少錢|价格|價格|价钱|價錢|优惠|優惠|折扣|便宜|最低|底价|底價|(?:讲|講|议|議|还|還|砍|让|讓)(?:个|個|一下|下)?(?:价|價)|打折|\b(?:price|cost|discount)\b/iu);
  add('color',/颜色|顏色|什么色|什麼色|\bcolou?r\b/iu);
  add('fit',/遮肉|藏肉|遮肚|显瘦|顯瘦|显胖|顯胖/u);
  add('accessory',/配件|赠送|贈送|附送|围巾|圍巾|腰带|腰帶/u);
  if(shopping)mixedTopics.push('shopping');
  return {kind:'composition',cottonPurity,requestsComposition,targets:[...new Set(targets)],allLayers,wholeGarmentPurity,exclusive:mixedTopics.length===0,mixedTopics};
}
export const isProductCompositionQuestion=question=>productCompositionQuestion(question)!==null;
