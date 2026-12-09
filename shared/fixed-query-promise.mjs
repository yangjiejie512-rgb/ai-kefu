const textOf=value=>String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim();
const queryVerb='(?:查询|查詢|查看|查一下|查下|查查|核实|核實|核对|核對|确认|確認)';
const actor='(?:我(?:们|們)?(?:这边|這邊)?|这边|這邊|帮您|幫您|帮你|幫你|为您|為您|正在|马上|馬上|稍后|稍後|立刻)';
// Only an assistant's own future/ongoing action is a promise. “先核对…” is
// usually an instruction to the buyer; “按已经核对的尺码表” describes evidence.
const beforeQuery='(?:(?:这边|這邊|先|再|来|來|会|會|将|將|正在|现在|現在|就|马上|馬上|帮您|幫您|帮你|幫你|为您|為您|给您|給您|替您|需要|去|联系仓库|聯繫倉庫)|\\s){0,6}';
const ownQueryPromise=new RegExp(`${actor}${beforeQuery}${queryVerb}(?!到|过|過|了)`,'u');
const queryPromise=new RegExp(`${ownQueryPromise.source}|${queryVerb}(?!到|过|過|了).{0,8}(?:中|后再|後再|后给|後給)`,'u');
const waitingQuery=new RegExp(`(?:稍等|稍候|等一下|等一会|等一會|请等待|請等待).{0,24}${queryVerb}`,'u');
const queryObject='(?:库存|庫存|现货|現貨|有没有货|有沒有貨|物流|快递|快遞|订单|訂單|发货情况|發貨情況|商品详情|商品詳情|商品资料|商品資料|尺码表|尺碼表|尺寸|面料|成分|配件清单|配件清單)';
const weakQuery=new RegExp(`${actor}${beforeQuery}(?:看看|看一下|看下|查(?!询|詢|看|到|过|過|了)).{0,10}${queryObject}`,'u');
const onlyLook=/^(?:亲亲?|您好|你好)?[，,。\s]*(?:您|你|请|請)?(?:稍等|稍候|等一下)?[，,。\s]*(?:我|这边|這邊|帮您|幫您|帮你|幫你)(?:先|来|來)?(?:帮您|幫您|帮你|幫你)?(?:看看|看一下|看下)[吧哈哦呢。！!\s]*$/u;
const buyerQueryInstruction=/^(?:亲亲?|您好|你好)?[，,。\s]*(?:请(?:您|你)?|請(?:您|你)?|麻烦(?:您|你)?|麻煩(?:您|你)?|您|你)(?:先|再|自己)?(?:核对|核對|核实|核實|确认|確認|检查|檢查|查看|查询|查詢|看看|看一下|看下)/u;
function promisesLookup(text){
  let buyerDirected=false;
  for(const part of text.split(/[，,。；;！？!?\n]/u)){
    const clause=part.trim();
    if(buyerQueryInstruction.test(clause)){buyerDirected=true;continue;}
    const ownPromise=ownQueryPromise.test(clause)||weakQuery.test(clause)||onlyLook.test(clause);
    if(ownPromise||!buyerDirected&&(queryPromise.test(clause)||waitingQuery.test(clause)))return true;
  }
  return false;
}
const manualNotice=/(?:人工|真人客服|专员|專員|售后人员|售後人員).{0,18}(?:接手|处理|處理|核实|核實|确认|確認|回复|回覆|联系|聯繫|上班|下班)|转人工|轉人工|\b(?:human agent|human support|support agent)\b/i;
const stockWords=/库存|庫存|现货|現貨|有货|有貨|缺货|缺貨|余量|餘量|备货|備貨|到仓|到倉|\b(?:stock|inventory|availability)\b/i;
const logisticsWords=/物流|快递|快遞|运单|運單|包裹|发货|發貨|出库|出庫|送达|送達|订单|訂單|配送|\b(?:tracking|shipping|delivery|order)\b/i;
const requestsBuyerInput=/(?:请|請|麻烦|麻煩|您|你).{0,8}(?:发一下|發一下|发下|發下|发送|發送|提供|补充|補充|告诉|告訴|告知).{0,12}(?:商品卡片|商品链接|商品連結|款号|款號|货号|貨號|订单号|訂單號|订单卡片|訂單卡片|颜色|顏色|尺码|尺碼|身高|体重|體重)|(?:您|你).{0,6}(?:是|要|想问|想問|想看|咨询|諮詢).{0,6}(?:哪一?款|哪个?码|哪個?碼|什么颜色|什麼顏色)|(?:订单号|訂單號)(?:是|为|為)?多少/;
const requestsBuyerSizing=/(?:您|你).{0,6}(?:穿|选|選|买|買).{0,4}(?:多大|什么|什麼|哪[个個]?|几|幾).{0,3}(?:码|碼|尺寸)|(?:您|你).{0,6}(?:身高|体重|體重).{0,5}(?:多少|多高|多重)|(?:请|請|麻烦|麻煩|或者|也可以).{0,4}(?:提供|补充|補充|告诉|告訴).{0,6}(?:身高|体重|體重)/;

function hasSubstantiveAnswer(text){
  // A concrete dispatch policy or an actual result can coexist with a polite
  // lookup opener. Conditional “有的话第一时间发” gives neither one.
  const time='(?:\\d+(?:[—~至到-]\\d+)?|[一二两兩三四五六七八九十半]+)\\s*(?:个|個)?(?:小时|小時|天|工作日)';
  const dispatch='(?:发货|發貨|发出|發出|出库|出庫|送达|送達|到货|到貨)';
  const clauses=text.split(/[，,。；;！？!?\n]|\.\s+/u).map(clause=>clause.trim()).filter(Boolean);
  return clauses.some(clause=>!promisesLookup(clause)&&!/(?:如果|要是|若有|有的话|有的話|有现货的话|有現貨的話|核实后|核實後|确认后|確認後|查询后|查詢後|查完)/.test(clause)&&[
    new RegExp(`${time}.{0,12}${dispatch}|${dispatch}.{0,12}${time}`,'u'),
    /(?:今天|明天|后天|後天|当天|當天|当日|當日|次日|隔日).{0,6}(?:发货|發貨|发出|發出|出库|出庫|送达|送達)/,
    /(?:目前|当前|當前|现在|現在|确认|確認|核实|核實).{0,8}(?:有现货|有現貨|无现货|無現貨|没现货|沒現貨|缺货|缺貨|已售罄)|(?:库存|庫存|可售|剩余|剩餘|余量|餘量)\s*(?:为|為|是|有|:|：)?\s*\d+\s*(?:件|条|條|套|双|雙|个|個)/,
    /(?:物流|快递|快遞|包裹|订单|訂單).{0,10}(?:已发货|已發貨|已揽收|已攬收|运输中|運輸中|派送中|已签收|已簽收)|(?:运单号|運單號|快递单号|快遞單號)\s*[:：]?\s*[a-z\d]{6,}/i,
    /(?:面料|材质|材質|成分|填充).{0,8}(?:是|为|為|含|采用|採用)/,
    /(?:胸围|胸圍|腰围|腰圍|臀围|臀圍|衣长|衣長|裤长|褲長|袖长|袖長|肩宽|肩寬)\s*[:：]?\s*\d+/,
    /(?:支持|可以|享受).{0,8}(?:七天|7天|无理由|無理由|退货|退貨|换货|換貨|运费险|運費險)/,
    /(?:预售|預售).{0,12}(?:页面|頁面|详情|詳情|标注|標註|约定|約定|承诺|承諾).{0,10}(?:时间|時間|日期)/,
    /\b(?:ships?|dispatch(?:ed|es)?)\s+(?:within|in)\s+\d+\s+(?:hours?|days?)\b/i,
  ].some(pattern=>pattern.test(clause)));
}

// Transitional presets remain editable and visible in training, but cannot be
// selected as a completed answer instead of performing the promised lookup.
export function deferredFixedQueryPromise(reply){
  const text=textOf(reply);
  if(!text||manualNotice.test(text)||requestsBuyerInput.test(text)||requestsBuyerSizing.test(text))return null;
  const promise=promisesLookup(text)
    ||/\b(?:let me|i(?:'ll| will)|we(?:'ll| will)|please wait while i)\s+(?:check|look up|verify|confirm)\b/i.test(text);
  if(!promise||hasSubstantiveAnswer(text))return null;
  const kind=stockWords.test(text)?'stock':logisticsWords.test(text)?'logistics':'product';
  return {kind,reason:'固定回答仅承诺稍后查询或核实，尚未提供查询结果，不能作为最终答复。'};
}
