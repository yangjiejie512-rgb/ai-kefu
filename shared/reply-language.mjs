import {isThanksOnly} from './fulfilment-ack.mjs';

export function replyLanguage(text,history=[]){
  const value=String(text||history.filter(m=>m.role==='buyer').at(-1)?.body||'').normalize('NFKC').toLowerCase();
  if(/[\u3040-\u30ff]/.test(value))return 'ja';
  if(/[\uac00-\ud7af]/.test(value))return 'ko';
  if(/[\u4e00-\u9fff]/.test(value))return 'zh';
  if(/[\u0400-\u04ff]/.test(value))return 'ru';
  if(/[\u0600-\u06ff]/.test(value))return 'ar';
  if(/\b(hola|gracias|buenos|buenas|devolver|devolucion|factura|reembolso)\b|[ñ¿¡]/.test(value))return 'es';
  if(/\b(bonjour|salut|merci|facture|remboursement|retourner)\b/.test(value))return 'fr';
  if(/\b(hallo|guten|danke|rechnung|ruckgabe|rückgabe|erstattung)\b/.test(value))return 'de';
  if(/\b(ciao|grazie|fattura|rimborso)\b/.test(value))return 'it';
  if(/\b(olá|ola|obrigad[oa]|reembolso|fatura)\b/.test(value))return 'pt';
  return /[a-z]/.test(value)?'en':'zh';
}
const greetings={zh:'您好，我在的。请问有什么可以帮您？',en:'Hello, I’m here. How can I help you?',ja:'こんにちは。何かお手伝いできることはありますか？',ko:'안녕하세요. 무엇을 도와드릴까요?',es:'Hola, estoy aquí. ¿En qué puedo ayudarte?',fr:'Bonjour, je suis là. Comment puis-je vous aider ?',de:'Hallo, ich bin da. Wie kann ich Ihnen helfen?',it:'Ciao, sono qui. Come posso aiutarti?',pt:'Olá, estou aqui. Como posso ajudar?',ru:'Здравствуйте! Я здесь. Чем могу помочь?',ar:'مرحباً، أنا هنا. كيف يمكنني مساعدتك؟'};
function isCapabilityQuestion(compact){
  // Match the whole request: a concrete task after "can you help" must keep its business routing.
  const chinese=compact.replace(/^(?:你好|您好|嗨|哈喽|哈囉)?(?:请问(?:一下)?|請問(?:一下)?|想问一下|想問一下|问一下|問一下|麻烦问一下|麻煩問一下)?/u,'');
  const subject='(?:你|您|你们|你們|客服|你们客服|你們客服)?';
  const chinesePatterns=[
    '(?:都)?(?:能|可以|会|會)(?:做些?(?:什么|什麼)|做(?:点|點)?啥|干(?:什么|什麼|啥|嘛)|幹(?:什么|什麼|啥|嘛)|什么|什麼|啥)',
    '(?:都)?(?:能|可以)(?:帮|幫|帮助|幫助)(?:我|我们|我們)?(?:(?:做|干|幹)?(?:些?(?:什么|什麼)|啥)|(?:什么|什麼|啥|哪些)忙)?',
    '(?:都)?(?:能|可以)(?:(?:帮|幫)(?:我|我们|我們))?(?:回答|解答|解决|解決)(?:些?(?:什么|什麼)|哪些|啥)(?:问题|問題)?',
    '(?:都)?(?:能|可以)提供(?:什么|什麼|哪些|啥)(?:帮助|幫助|服务|服務|功能)',
    '(?:能|可以)(?:帮|幫)(?:我|我们|我們)?(?:个|個)?忙',
    '(?:都)?有(?:什么|什麼|哪些|啥)(?:功能|本事|能力)',
    '是(?:做|干|幹)(?:什么|什麼|啥|嘛)的',
  ];
  if(chinesePatterns.some(pattern=>new RegExp('^'+subject+'(?:'+pattern+')(?:吗|嗎|呢|呀|啊|嘛)?$','u').test(chinese)))return true;
  if(/^(?:(?:我)?(?:想|要)(?:咨询|諮詢)(?:一下)?|(?:我)?(?:能|可以)(?:咨询|諮詢)(?:一下)?|(?:我)?(?:该|該|要)?(?:怎么|怎麼|如何)(?:咨询|諮詢)|(?:我)?(?:能|可以)(?:问|問)你(?:问题|問題)|帮帮我|幫幫我)(?:吗|嗎|呢|呀|啊|嘛)?$/u.test(chinese))return true;
  const english=compact.replace(/^(?:hi|hello|hey)?(?:please)?/u,'').replace(/please$/u,'');
  return /^(?:whatcanyoudo(?:forme)?|whatdoyoudo|whatcanyouhelp(?:me)?with|how(?:can|do)youhelp(?:me)?|(?:can|could|would)youhelp(?:me)?|areyouabletohelp(?:me)?|whatcan(?:i|we)askyou|what(?:kinds?of|types?of)?questionscanyouanswer|what(?:areyour(?:capabilities|features)|servicesdoyou(?:provide|offer)|supportdoyouoffer)|ineed(?:some)?help)$/u.test(english);
}
export function socialReply(text){
  const compact=String(text||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
  const language=replyLanguage(text);
  const identity=/^(你是(?:ai|人工智能|机器人|人工|真人)(?:还是(?:ai|人工|机器人|真人))?(?:吗|呢)?|你是谁|areyou(?:an?ai|abot|human|arealperson)|whoareyou)$/i.test(compact);
  const greeting=/^(你好(?:呀|啊|哦|哈|吗)?|您好(?:呀|啊|吗)?|在吗|有人吗|客服在吗|在不在|哈喽|哈囉|嗨|早上好|早|晚上好|下午好|中午好|hello|hi|hey|hellothere|areyouthere|anyone(?:there|here)|good(?:morning|afternoon|evening)|こんにちは|こんばんは|おはよう(?:ございます)?|안녕(?:하세요)?|hola|buenosdias|buenastardes|bonjour|salut|hallo|gutenmorgen|ciao|olá|ola|привет|здравствуйте|مرحبا|مرحباً)$/u.test(compact);
  const closingThanks=isThanksOnly(text);
  const thanks=closingThanks||/^(谢谢(?:你|您)?|多谢|感谢|好|好的|好哒|嗯|嗯嗯|收到|thanks|thankyou|ok|okay|merci|gracias|danke|ありがとう(?:ございます)?|감사합니다)$/u.test(compact);
  const censored=/^[*＊]+$/.test(String(text||'').trim());
  const capability=isCapabilityQuestion(compact);
  if(!identity&&!greeting&&!thanks&&!censored&&!capability)return null;
  const identities={zh:'我是店铺的AI客服，可以根据已核实的商品资料为您解答。请问想了解什么？',en:'I’m the shop’s AI assistant. I can help with verified product information. What would you like to know?',ja:'ショップのAIアシスタントです。確認済みの商品情報についてご案内できます。',ko:'매장의 AI 상담원입니다. 확인된 상품 정보를 안내해 드릴 수 있어요.'};
  const capabilities={zh:'我是店铺的AI客服，可以根据已核实的商品资料解答商品问题。需要人工处理的事项会转交人工客服。您想咨询什么？',en:'I’m the shop’s AI assistant. I can answer product questions using verified information. Requests that need a human will be handed over to human support. What would you like to ask?'};
  const thankText={zh:'不客气，有其他问题随时告诉我。',en:'You’re welcome. Let me know if you need anything else.',ja:'どういたしまして。ほかにご質問があればお知らせください。',ko:'천만에요. 다른 질문이 있으면 말씀해 주세요.'};
  const reply=closingThanks?(language==='zh'?'不客气～':language==='en'?"You're welcome!":thankText[language]||thankText.en):censored?(language==='zh'?'我在的，请您说一下具体想了解什么，我来帮您。':greetings[language]):identity?(identities[language]||identities.en):capability?(capabilities[language]||capabilities.en):thanks?(thankText[language]||thankText.en):greetings[language];
  return {mode:'rule',action:closingThanks?'answer':'clarify',answerScope:'general',reply,language,...(closingThanks?{endsPreviousTopic:true}:{}),reason:capability?'客服能力或咨询方式询问，不需要商品事实资料。':'日常问候、身份确认或礼貌回应，不需要商品事实资料。',sources:[],usage:null,model:null};
}
const beijingHour=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'numeric',hourCycle:'h23'});
export function localizedWait(category,language='zh',at=Date.now()){
  const hour=Number(beijingHour.format(new Date(at)));
  if(category==='after-sales'&&(hour>=23||hour<8)){
    return `这个问题需要人工客服进一步核实和处理，目前人工客服已经下班，需要等${hour>=23?'明天':'今天'}早上8点才会回答。`;
  }
  const wait={
    zh:`请您稍等，${{invoice:'您的发票问题','after-sales':'您的售后问题',manual:'这个问题'}[category]||'这个问题'}需要人工客服进一步核实和处理。`,
    en:'Please wait a moment. A human support agent needs to check and handle '+(category==='invoice'?'your invoice request.':category==='after-sales'?'your after-sales request.':'this request.'),
    ja:'少々お待ちください。担当スタッフが内容を確認して対応いたします。',ko:'잠시만 기다려 주세요. 담당 상담원이 내용을 확인하고 처리해 드리겠습니다。',
    es:'Por favor, espera un momento. Un agente de atención al cliente revisará y atenderá tu solicitud.',fr:'Veuillez patienter un instant. Un conseiller doit vérifier et traiter votre demande.',de:'Bitte warten Sie einen Moment. Ein Mitarbeiter muss Ihre Anfrage prüfen und bearbeiten.',it:'Attendi un momento. Un operatore deve verificare e gestire la tua richiesta.',pt:'Por favor, aguarde um momento. Um atendente precisa verificar e tratar sua solicitação.',ru:'Пожалуйста, подождите. Сотруднику поддержки необходимо проверить и обработать ваш запрос.',ar:'يرجى الانتظار قليلاً. يحتاج موظف الدعم إلى التحقق من طلبك ومعالجته.'};
  return wait[language]||wait.zh;
}
