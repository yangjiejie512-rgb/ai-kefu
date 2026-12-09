// This view separates the question being answered from an unresolved human
// task. It never completes, cancels or rewrites that task or its assignment.
const compact=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,''):'';
const metaOf=row=>{try{const value=typeof row?.meta==='string'?JSON.parse(row.meta):row?.meta;return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return {};}};
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/u.test(value);
const operation=/退款|退货|退貨|退钱|退錢|退换|退換|换货|換貨|换码|換碼|换尺码|換尺碼|售后|售後|补发|補發|补寄|補寄|赔偿|賠償|赔付|賠付|补偿|補償|维修|維修|保修|理赔|理賠|少发|少發|漏发|漏發|错发|錯發|发错|發錯|缺件|退差价|退差價|补差价|補差價|发票|發票|开票|開票|抬头|抬頭|税号|稅號|报销|報銷|票据|票據|备注|備註|拦截|攔截|改派|转寄|轉寄|取消.{0,5}(?:订单|訂單)|(?:订单|訂單).{0,5}取消|(?:改|修改|换|換).{0,6}(?:地址|收件人|收货人|手机号|尺码|尺碼|码数|碼數|颜色|顏色|订单|訂單)|(?:能|可以|能不能|怎么|如何).{0,6}(?:退|换|換)|(?:退|换|換)(?:吗|嗎|不|货|貨|一下)|refund|returnmy|exchange|invoice|warranty/u;
const manual=/^(?:人工客服|真人客服|人工|真人)$|转(?:接)?(?:个|一位)?人工|找(?:一下|个|一位|你们的)?(?:人工|真人)|(?:叫|换|联系|要|来|让|请|给我)(?:个|一位|一下)?(?:人工|真人)|找你们老板|(?:want|need|talkto|speakto|connectto).{0,12}(?:human|realperson|agent)/u;
const damage=/破了|破的|破损|破損|磨破|磨穿|磨损|磨損|坏了|壞了|有洞|开线|開線|起球|缩水|縮水|掉色|污渍|污漬|质量问题|品質問題|质量太差|质量不好|假货|假貨|过敏|過敏|damaged|defective/u;
const receipt=/收到|收货|收貨|到货|到貨|拆包|拆开|拆開|订单|訂單|这单|這單|刚买|剛買|新买|新買|(?:才|只|刚|剛).{0,4}(?:穿|洗).{0,8}(?:天|次)|(?:你们|你們|你家|你店|本店)(?:家)?(?:给我|給我)?(?:寄|发|發|送)(?:来|來|给我|給我|过来|過來)?的|(?:你们|你們|你家|你店|本店)(?:家)?(?:买的|買的|的)(?:衣服|裤子|褲子|外套|裙子)/u;
const taskFollowup=/^(?:那|这个|這個|这事|這事|那事|刚才|剛才|之前|上面)?(?:还|還|到底|现在|現在|已经|已經)?(?:好了吗|好了没|好了沒有|好了没有|处理了吗|處理了嗎|处理好了没|怎么处理|怎麼處理|怎么办|怎麼辦|解决了吗|解決了嗎|解决了吗|退了吗|到哪了|弄好了吗|弄好了没|同意了吗|有人处理吗|有人處理嗎)|(?:退款|退钱|退货|人工|客服).{0,8}(?:进度|进展|处理|處理|下班|上班|回来|回來)|(?:钱|款).{0,6}(?:到账|到賬|退到|退回)|(?:怎么|如何).{0,6}(?:赔|补|退|换|換)/u;
const reviewed=meta=>!!(meta.trainingRuleId||meta.requiredTrainingRuleId||meta.fixedReplyId||String(meta.mode||'').startsWith('fixed')||/training/u.test(String(meta.mode||'')));

/** Current protected work cannot be re-labelled as shopping by a new topic. */
export function hasCurrentReceptionTask(question){
  const text=compact(question);
  const fit=productFitQuestion(question);
  return !!text&&(operation.test(text)||/(?:改|换|換)(?:成|为|為)?(?:xs|s|m|l|\d?xl|均码|均碼)(?:码|碼)?/u.test(text)||manual.test(text)||taskFollowup.test(text)||damage.test(text)&&receipt.test(text)||fit?.mixedTopics.some(topic=>['after-sales','invoice','manual'].includes(topic)));
}
function foreign(row,accountId){
  if(!accountId)return false;
  const meta=metaOf(row),scopes=[meta.accountId,meta.productCard?.accountId,meta.orderCard?.accountId,meta.recommendation?.accountId,...(Array.isArray(meta.productCards)?meta.productCards.map(card=>card?.accountId):[])];
  return scopes.some(scope=>typeof scope==='string'&&scope&&scope!==accountId);
}
function cardMessage(row){
  const meta=metaOf(row);
  return row?.role==='buyer'&&!meta.orderCard&&meta.msgType!=='order_share'&&(meta.msgType==='product_share'&&nativeId(meta.productCard?.id)||nativeId(meta.productCard?.id));
}
function independentKind(question,messages=[]){
  const text=compact(question);
  if(hasCurrentReceptionTask(question))return null;
  if(messages.some(cardMessage))return 'product';
  if(productFitQuestion(question)?.exclusive||productCompositionQuestion(question)?.exclusive)return 'product';
  if(!text||text.length>6000)return null;
  if(/^(?:(?:你好|您好|嗨|哈喽|哈囉|hello|hi|早上好|晚上好|下午好|早安|晚安)(?:啊|呀|呢|哦|喔)*)+$/u.test(text))return 'greeting';
  if(/^(?:请问|請問|你好|您好)?(?:你|您|你们|你們)(?:到底|究竟)?(?:是(?:谁|誰)|是什么|是什麼|叫什么|叫什麼|是什么身份|是什麼身份|是(?:ai|机器人|機器人|真人|人工客服|智能客服)(?:吗|嗎|么|不)|是(?:真人|人工|机器人|機器人|ai)还是(?:真人|人工|机器人|機器人|ai))(?:啊|呀|呢|吗|嗎|的)?$/u.test(text)||/^(?:areyou(?:abot|ai|human)|whoareyou)$/u.test(text))return 'identity';
  if(/推荐|推薦|帮.{0,5}(?:挑|选|找)|幫.{0,5}(?:挑|選|找)|想.{0,5}(?:买|買)|买(?:条|件|款|个|新)|買(?:條|件|款|個|新)|有没有.{0,12}(?:衣|裤|褲|裙|外套|棉服|羽绒|款)|还有(?:其他|其它|别的).{0,6}(?:款|衣|裤|褲|裙)/u.test(text)&&/款|衣|裤|褲|裙|外套|棉服|羽绒|羽絨|毛衣|卫衣|衬衫/u.test(text))return 'shopping';
  if(/尺码|尺碼|码数|碼數|穿(?:什么|什麼|多大|几|幾|哪).{0,3}(?:码|碼)|选(?:什么|哪).{0,3}(?:码|碼)|身高|体重|體重|胸围|胸圍|腰围|腰圍|臀围|臀圍|肩宽|肩寬|衣长|衣長|袖长|袖長|裤长|褲長|\d+(?:\.\d+)?(?:斤|公斤|kg|厘米|cm)/u.test(text))return 'sizing';
  if(/(?:这|這|那|本)(?:一)?(?:款|件|条|條|个|個)|衣服|裤子|褲子|裙子|外套/u.test(text)&&/面料|材质|材質|成分|厚度|保暖|透气|透氣|弹性|彈性|弹力|彈力|颜色|顏色|价格|價格|多少钱|多少錢|有货|有貨|现货|現貨|库存|庫存|怎么洗|怎麼洗/u.test(text))return 'product';
  return null;
}

/** Proof of an independent question after an acknowledged human task.
 * Only an interpretation view: preservesPending is always true. */
export function currentReceptionTopic(question,history=[],{currentMessages=[],accountId=null,mode='ai'}={}){
  const rows=Array.isArray(history)?history:[],current=Array.isArray(currentMessages)?currentMessages:[];
  const none=reason=>({independent:false,kind:null,startIndex:0,boundaryMessageId:null,preservesPending:true,reason});
  if(mode==='human')return none('human-mode');
  if(hasCurrentReceptionTask(question))return none('current-protected-task');
  if(current.some(row=>foreign(row,accountId)))return none('foreign-current-scope');
  const currentIds=new Set(current.map(row=>row?.id).filter(Boolean));
  let acknowledged=false,awaitingTask=false,manualBarrier=false,startIndex=null,kind=null;
  for(let index=0;index<rows.length;index++){
    const row=rows[index],meta=metaOf(row);
    if(currentIds.has(row?.id))continue;
    if(['human','system'].includes(row?.role)||foreign(row,accountId)){
      acknowledged=false;awaitingTask=false;manualBarrier=false;startIndex=null;kind=null;continue;
    }
    if(row?.role==='assistant'&&meta.action==='handoff'){
      const trigger=meta.replyTo?rows.slice(0,index).find(candidate=>candidate.id===meta.replyTo&&candidate.role==='buyer'):rows.slice(0,index).findLast(candidate=>candidate.role==='buyer');
      if(reviewed(meta)||meta.handoffCategory==='manual'&&(meta.handoffBlocking!==false||manual.test(compact(trigger?.body)))){
        acknowledged=false;awaitingTask=false;manualBarrier=true;startIndex=null;kind=null;continue;
      }
      if(!['after-sales','invoice'].includes(meta.handoffCategory))continue;
      // Previous buggy waits for a proven new topic cannot re-lock it.
      if(startIndex!==null&&trigger&&!hasCurrentReceptionTask(trigger.body))continue;
      acknowledged=true;awaitingTask=false;startIndex=null;kind=null;continue;
    }
    if(row?.role!=='buyer')continue;
    if(hasCurrentReceptionTask(row.body)){awaitingTask=true;startIndex=null;kind=null;continue;}
    const candidate=independentKind(row.body,[row]);
    if(acknowledged&&!awaitingTask&&!manualBarrier&&candidate){startIndex??=index;kind=candidate;}
  }
  if(!acknowledged||awaitingTask||manualBarrier)return none('no-independent-topic-proof');
  const currentKind=independentKind(question,current);
  if(startIndex===null&&!currentKind)return none('unclear-current-topic');
  return {independent:true,kind:currentKind||kind,startIndex:startIndex??rows.length,boundaryMessageId:startIndex===null?current[0]?.id||null:rows[startIndex]?.id||null,preservesPending:true,reason:'new-topic-after-pending-human-task'};
}

export function receptionTopicHistory(question,history=[],options={}){
  const rows=Array.isArray(history)?history:[],topic=currentReceptionTopic(question,rows,options);
  return topic.independent?rows.slice(topic.startIndex):rows;
}
import {productFitQuestion} from './product-fit-question.mjs';
import {productCompositionQuestion} from './product-composition-question.mjs';

