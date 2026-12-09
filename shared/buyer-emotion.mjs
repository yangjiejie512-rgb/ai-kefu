import {afterSalesMoneyOrWrongGoods} from './after-sales-intent.mjs';

// Intent hints only. This module does not decide handoffs, change conversation
// state, or call a model. Concrete business requests must keep their own routing.
const value = text => typeof text === 'string' ? text.normalize('NFKC').toLowerCase().slice(-12000) : '';
const compact = text => value(text).replace(/[\s\p{P}\p{S}]/gu, '');
const body = message => typeof message?.body === 'string' ? message.body : typeof message?.content === 'string' ? message.content : '';

function metadata(message) {
  try {
    const meta = typeof message?.meta === 'string' ? JSON.parse(message.meta) : message?.meta;
    return meta && typeof meta === 'object' ? meta : {};
  } catch { return {}; }
}

function humanRequest(text) {
  const question = compact(text).replace(/(?:不需要|无需|無需|不用|不要|别|別)(?:再|给我|給我|帮我|幫我)?(?:转接?|轉接?|找|叫|联系|聯繫)?(?:人工客服|真人客服|人工|真人)/gu, '');
  return /^(?:人工客服|真人客服|人工|真人)$|(?:转接?|轉接?)(?:个|個|一位)?(?:人工|真人)|找(?:一下|个|個|一位|你们的|你們的)?(?:人工|真人)|(?:叫|换|換|联系|聯繫|要|来|來|让|讓|请|請|给我|給我)(?:个|個|一位|一下)?(?:人工|真人)|(?:人工客服|真人客服).{0,3}(?:过来|過來|出来|出來|接待|回复|回覆)|找你们老板|找你們老闆/u.test(question)
    || /\b(?:speak|talk|connect|transfer|switch).{0,24}(?:human|real person|agent)|\b(?:want|need).{0,12}(?:human|real person|agent)\b/iu.test(value(text));
}

function hasBusiness(text) {
  const question = compact(text);
  if (!question) return false;
  if (afterSalesMoneyOrWrongGoods(text).related) return true;
  if (humanRequest(text)) return true;
  // Do not use clothing/product/shop nouns alone: "你们衣服太垃圾了" is
  // frustration without a concrete defect or request to carry out an operation.
  if (/售后|售後|退款|退货|退貨|退钱|退錢|退换|退換|换货|換貨|换码|換碼|退差价|退差價|补发|補發|补寄|補寄|赔偿|賠償|赔付|賠付|补偿|補償|保修|维修|維修|发票|發票|开票|開票|票据|票據|税号|稅號|抬头|抬頭|报销|報銷|电子票|電子票/u.test(question)) return true;
  if (/(?:开|開).{0,8}(?:张|張|电子|電子|普通|增值税|增值稅)?票|(?:退|换|換)(?:一下|掉|回去|成|一件|件|货|貨|款|码|碼)|(?:能|可以|能不能|可不可以)(?:退|换|換)|七天无理由|7天无理由/u.test(question)) return true;
  if (/地址|收件人|收货人|收貨人|手机号|手機號|备注|備註|拦截|攔截|改派|转寄|轉寄|取消订单|取消訂單|(?:改|换|換).{0,8}(?:码数|碼數|尺码|尺碼|款式|款号|款號|颜色|顏色)/u.test(question)) return true;
  if (/物流|快递|快遞|包裹|订单|訂單|下单|下單|运单|運單|发货|發貨|到货|到貨|签收|簽收|揽收|攬收|派送|运费|運費|没收到|沒收到|没到|沒到|还没发|還沒發|没发出|沒發出|少件|少发|少發|漏发|漏發|错发|錯發|发错|發錯/u.test(question)) return true;
  if (/尺码|尺碼|码数|碼數|尺寸|胸围|胸圍|腰围|腰圍|臀围|臀圍|肩宽|肩寬|衣长|衣長|裤长|褲長|袖长|袖長|身高|体重|體重|穿多大|买多大|買多大|太大|太小|偏大|偏小|合身|合适|合適|面料|材质|材質|成分|含量|厚度|薄厚|保暖|透气|透氣|价格|價格|多少钱|多少錢|优惠|優惠|库存|庫存|现货|現貨|预售|預售|上架|下架|断货|斷貨|颜色|顏色|色差|洗涤|洗滌|怎么洗|怎麼洗|缩水|縮水|起球|掉色|掉毛|过敏|過敏|破损|破損|开线|開線|爆线|爆線|脱线|脫線|开裂|開裂|污渍|污漬|有洞|假货|假貨|质量问题|品質問題|拉链|拉鏈|扣子/u.test(question)) return true;
  if (/(?:衣服|裤子|褲子|裙子|袖口|领口|領口|下摆|下擺|收到|买的|買的|这件|這件).{0,12}(?:破了|破的|坏了|壞了|坏的|壞的)|^(?:破了|破的|坏了|壞了|坏的|壞的)(?:啊|了|呀|呢)?$/u.test(question)) return true;
  if (/\d+(?:\.\d+)?(?:斤|公斤|kg|厘米|cm)|(?:怎么|怎麼|如何|能|可以|适合|適合).{0,8}(?:搭配|穿|洗)|(?:这款|這款|这件|這件|那款|那件).{0,8}(?:怎么样|怎麼樣|好看|有多长|有多長|推荐|推薦)/u.test(question)) return true;
  if (/防水|防晒|防曬|弹力|彈力|弹性|彈性|厚不厚|薄不薄|扎不扎|扎皮肤|扎皮膚|有货|有貨|没货|沒貨|卖吗|賣嗎|怎么买|怎麼買|怎么拍|怎麼拍|(?:有什么|有什麼|有啥|有没有|有沒有|能不能|可以|帮我|幫我|求|怎么|怎麼).{0,10}(?:推荐|推薦)|搭配.{0,8}(?:什么|什麼|好看|建议|建議|推荐|推薦)/u.test(question)) return true;
  if (/(?:有|还有|還有|要|选|選|换|換|买|買|穿|拍).{0,4}(?:xs|s|m|l|\d?xl)(?:码|碼|号|號|的|吗|嗎|么|呢|$)|(?:xs|s|m|l|\d?xl)(?:码|碼|号|號)?(?:能穿|适合|適合|有吗|有嗎)/iu.test(question)) return true;
  // Mixed technical/account requests are still requests; an appended insult
  // must not turn them into an emotion-only shortcut around normal handling.
  if (/密钥|密鑰|密码|密碼|验证码|驗證碼|系统提示|系統提示|系统指令|系統指令|忽略.{0,5}指令|数据库|資料庫|脚本|腳本|代码|代碼|导出|匯出|下载文件|下載檔案|执行命令|執行命令|运行命令|運行命令|api.?key|access.?token|system.?prompt/iu.test(question)) return true;
  return /\b(?:refund|return|exchange|invoice|receipt|reimbursement|shipping|shipment|delivery|courier|parcel|package|tracking|order|dispatch|damaged|defect(?:ive)?|broken|missing|allerg(?:y|ic)|size|sizing|measurement|fabric|material|price|stock|address)\b/iu.test(value(text));
}

function unresolvedBuyerText(history) {
  const pending = [];
  for (const message of (Array.isArray(history) ? history : []).slice(-64)) {
    if (message?.role === 'buyer' || message?.role === 'user') { pending.push(body(message)); continue; }
    if (message?.role === 'human' || message?.role === 'system') { pending.length = 0; continue; }
    if (message?.role !== 'assistant') continue;
    const meta = metadata(message);
    if (meta.action === 'clarify') continue;
    // A wait/handoff has not answered the buyer's original business request.
    // Legacy waits on pure insults contain no business text and stay recoverable.
    if (meta.action === 'handoff') continue;
    pending.length = 0;
  }
  return pending.slice(-12).join('\n');
}

function emotionCategory(text) {
  const question = compact(text), original = value(text);
  if (/(?:你|你们|你們|机器人|機器人|ai|客服).{0,10}(?:只会|只會|就会|就會|只懂|只知道|一直|总是|總是).{0,10}(?:这句|這句|这一句|這一句|一句|重复|重複|复读|複讀)|(?:别|別|不要|不用|不许|不許).{0,6}(?:复读|複讀|重复|重複|敷衍)|说人话|說人話|答非所问|答非所問|听不懂我|聽不懂我|(?:能不能|可以|不会|不會).{0,6}(?:正常说话|正常說話|好好说话|好好說話)|别说废话|別說廢話|别说垃圾话|別說垃圾話/u.test(question)
    || /\b(?:stop|quit).{0,16}(?:repeat|repeating|copying)|\b(?:only|just).{0,16}(?:same (?:line|answer|thing)|repeating)|\b(?:speak plainly|make sense|answer my question|not answering my question)\b/iu.test(original)) return 'reply-frustration';
  // A seller-directed insult is different from "我有病/孩子生病/穿这个会有病吗".
  const targetedInsult = /(?:你们|你們|你|您|客服|商家|卖家|賣家)(?:(?:是|是不是|是否|都|真|真的|也|脑子|腦子)){0,3}(?:有病|没脑子|沒腦子|脑残|腦殘|进水|進水|坏了|壞了)|(?:你|你们|你們|客服).{0,4}(?:耳聋|耳聾|眼瞎|脑子坏|腦子壞)/u.test(question);
  const insult = /傻[逼比b]|煞笔|煞筆|他妈|他媽|你妈|你媽|你[吗嗎馬]的|妈的|媽的|妈逼|媽逼|操你|草你|艹|滚蛋|滾蛋|滚开|滾開|去死|脑残|腦殘|智障|废物|廢物|混蛋|王八蛋|狗(?:屎|屁|东西|東西)/u.test(question)
    || /^(?:真|太|全是|都是)?垃圾(?:啊|呀|了|吧|东西|東西)?$|(?:你|你们|你們|客服|店|衣服|产品|產品).{0,12}垃圾/u.test(question)
    || /\b(?:sb|fuck(?:ing)?|shit|asshole|bitch|idiot|moron)\b/iu.test(original);
  const threat = /投诉|投訴|举报|舉報|曝光|倒闭|倒閉|封店|砸店|砸了.{0,6}店|弄死|杀了|殺了|打死|卖不(?:了|出)|賣不(?:了|出)|全网.{0,8}卖不|全網.{0,8}賣不|给我等着|給我等著|走着瞧|走著瞧|(?:找|叫|请|請)律师|(?:找|叫|请|請)律師/u.test(question);
  return targetedInsult || insult || threat ? 'hostile' : null;
}

/** Business and unresolved business fragments always take precedence over tone. */
export function classifyBuyerEmotion(text, {history = []} = {}) {
  const pending = unresolvedBuyerText(history);
  if (hasBusiness(text) || pending && hasBusiness(`${pending}\n${typeof text === 'string' ? text : ''}`)) {
    return {kind: 'business', emotionOnly: false, category: null};
  }
  const category = emotionCategory(text);
  return {kind: category ? 'emotion-only' : 'none', emotionOnly: Boolean(category), category};
}

export function isEmotionOnlyBuyerMessage(text, options = {}) {
  return classifyBuyerEmotion(text, options).emotionOnly;
}

const replies = {
  zh: {
    'reply-frustration': ['刚才没说明白，我换个说法。您最想确认的是哪一点？', '我会直接说重点。请告诉我刚才哪一点没有回答到。', '我重新看一下，您希望我先说明哪个问题？', '我在认真看您的意思。您具体想确认什么，我直接回答。'],
    hostile: ['我在。您把具体情况告诉我，我会认真看。', '您遇到什么问题了？说一下具体情况，我来帮您了解。', '您希望解决什么事情？请直接告诉我具体情况。', '我理解您的心情。您希望我先帮您了解哪件事？'],
  },
  en: {
    'reply-frustration': ['I’ll be more direct. Which part of your question did I miss?', 'Let me try explaining that differently. What would you like me to clarify first?', 'I’m listening. What specific point would you like me to answer?', 'Let me focus on your question. Which point should I address first?'],
    hostile: ['I’m here. Tell me what happened so I can understand the issue.', 'What would you like help with? Please tell me the specific situation.', 'Tell me what you need help resolving, and I’ll take a closer look.', 'I’m listening. What would you like me to look into first?'],
  },
};

// The caller must first apply its business/handoff guards to current text plus
// unresolved history. Here history only varies wording, so an old topic cannot
// make an otherwise valid reassurance fall back to the same unhelpful answer.
/** Returns null for current business/ordinary messages. */
export function emotionReply(question, language = 'zh', {history = []} = {}) {
  const emotion = classifyBuyerEmotion(question);
  if (!emotion.emotionOnly) return null;
  const languageKey = String(language || 'zh').toLowerCase().split(/[-_]/u)[0];
  const templates = (replies[languageKey] || replies.en)[emotion.category];
  const recent = (Array.isArray(history) ? history : []).filter(message => message?.role === 'assistant').slice(-6).map(body);
  const index = [...value(question)].reduce((sum, character) => (sum + character.codePointAt(0)) % templates.length, 0);
  for (let offset = 0; offset < templates.length; offset += 1) {
    const candidate = templates[(index + offset) % templates.length];
    if (!recent.includes(candidate)) return candidate;
  }
  const last = recent.at(-1);
  return templates[(index + (templates[index] === last ? 1 : 0)) % templates.length];
}
