import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { resolve, extname, sep, dirname } from 'node:path';
import { openStore, snapshot, readSettings, event, id, now } from './store.mjs';
import { AppError, MODELS, makePreview, requiredHandoffResult,emotionOnlyResult,retrieve } from './assistant.mjs';
import {productShoppingIntent} from '../shared/product-shopping-intent.mjs';
import {stockShoppingIntent}from'../shared/stock-shopping-intent.mjs';
import {createStockShoppingRecommendations}from'./stock-shopping-recommendations.mjs';
import {productStockQuestion} from './product-stock.mjs';
import {prospectiveDispatchContext,stockFollowupContext,isPurchasedOrderStockQuestion} from '../shared/product-stock-context.mjs';
import {postPurchaseSizingQuestion} from '../shared/post-purchase-sizing.mjs';
import{classifyLogisticsIntent}from'../shared/logistics-intent.mjs';
import{receptionTopicHistory}from'../shared/reception-topic.mjs';
import{productFitQuestion}from'../shared/product-fit-question.mjs';
import{productCompositionQuestion}from'../shared/product-composition-question.mjs';
import{composeMerchantFitReply}from'./product-fit-reply.mjs';
import {isOrderCardOnly,orderCardQuestion} from '../shared/order-card-conversation.mjs';
import {createProductRecommendations} from './product-recommendations.mjs';
import{createShoppingTaskInterpreter}from'./shopping-task-interpreter.mjs';
import {createReceptionPlanner} from './reception-planner.mjs';
import {createReceptionCoordinator} from './reception-coordinator.mjs';
import {createReceptionReasoning} from './reception-reasoning.mjs';
import {createReceptionReasonerModel} from './reception-reasoner-model.mjs';
import {isReceptionAction} from './reception-action.mjs';
import{shouldInterpretShopping,interpretedShoppingIntent,shoppingInterpretationClarification,shoppingRoutingHistory}from'./shopping-task-routing.mjs';
import {createStylingRanker}from'./styling-ranker.mjs';
import {createOfficialAccessoryScan}from'./official-accessory-scan.mjs';
import {approvedProductAccessoryReply}from'./approved-product-accessories.mjs';
import {merchantAccessoryPolicyReply}from'./merchant-accessory-policy.mjs';
import {createStylingRecommendations}from'./styling-recommendations.mjs';
import {stylingIntent}from'../shared/styling-intent.mjs';
import {createProductDetailsView}from'./product-details-view.mjs';
import {createProductWarehouseStatus}from'./product-warehouse-status.mjs';
import { normalizePhrase,fixedReply,hasFixedReplyConflict } from './fixed-replies.mjs';
import {approvedTrainingRules,matchTrainingHandoff,matchTrainingAnswer} from './training-runtime.mjs';
import { createKeyStore } from './key-store.mjs';
import {createModelConnections} from './model-connections.mjs';
import {updatedModelSettings} from './model-settings.mjs';
import {PROVIDERS,providerForModel} from '../shared/model-providers.mjs';
import { createChannelSecretStore } from './wechat/secrets.mjs';
import { createWeChatConnector } from './wechat/connector.mjs';
import { createChatMediaStore, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_ASSET_BYTES } from './chat-media.mjs';
import {createOfficialChartImages} from './official-chart-images.mjs';
import {chatAssetLimit,WECHAT_MEDIA_BYTES} from '../shared/media-limits.mjs';
import { messageQuote } from './reply-format.mjs';
import { actionsForKnowledge } from './reply-actions.mjs';
import { saveKnowledgeScope, readApprovedKnowledgeImage,validateKnowledgeScope,getKnowledgeScope } from './knowledge-scope.mjs';
import {createDuplicateContent} from './duplicate-content.mjs';
import { createSizeCharts, MAX_SIZE_CHART_BYTES } from './size-charts.mjs';
import { createSizeChartExtractor } from './size-chart-extraction.mjs';
import {createBuyerVision} from './buyer-vision.mjs';
import {createBuyerInput} from './buyer-input.mjs';
import {matchVerifiedWechatProduct} from './buyer-links.mjs';
import {createScreenshotProductCompare}from'./screenshot-product-compare.mjs';
import {createScreenshotProductMatch}from'./screenshot-product-match.mjs';
import {createOfficialSizeChartScan} from './official-size-chart-scan.mjs';
import {createAccessControl,isTrustedLocalRequest} from './access.mjs';
import {createSpeechService} from './speech.mjs';
import {createBuyerMediaStore} from './wechat/buyer-media.mjs';
import {enrichLegacyDeliveryMeta} from './wechat/delivery-metadata.mjs';
import {createBuyerContext} from './buyer-context.mjs';
import {createAssignmentStore} from './assignment.mjs';
import {createBulkAIReturn}from'./bulk-ai-return.mjs';
import {createWorkspaceRevision} from './workspace-revision.mjs';
import {createTrayWorkspaceWake} from './tray-workspace-wake.mjs';
import {createHttpResponse,immutableBuildAsset} from './http-response.mjs';
import {createOrderNotes} from './order-notes.mjs';
import {createOrderLogistics} from './order-logistics.mjs';
import {createOrderShippingAddress} from './order-shipping-address.mjs';
import {createKuaimaiEmployeeSecretStore} from './erp/kuaimai-employee-secrets.mjs';
import {createKuaimaiEmployeeConnection} from './erp/kuaimai-employee-connection.mjs';
import {createKuaimaiInventory} from './erp/kuaimai-inventory.mjs';
import {applyKuaimaiStockReply} from './erp/kuaimai-stock-reply.mjs';
import {applyMerchantDispatchPolicy} from './product-dispatch-policy.mjs';
import {createAILogistics,createOrderDispatchInspector} from './ai-logistics.mjs';
import {createAIOrderPrice} from './ai-order-price.mjs';
import {createAIOrderAddress,isAddressGuidanceEligible} from './ai-order-address.mjs';
import {classifyOrdinaryConversation,ordinaryConversationReply} from '../shared/ordinary-conversation.mjs';
import {replyLanguage} from '../shared/reply-language.mjs';
import {createAgentProfiles} from './agent-profiles.mjs';
import {createAftersales} from './aftersales.mjs';
import {createAftersaleAddresses} from './aftersales-addresses.mjs';
import {createAftersaleDetails} from './aftersale-details.mjs';
import {createAftersaleReturnLogistics} from './aftersale-return-logistics.mjs';
import {createStorageHealth} from './storage-health.mjs';
import {createChatRetentionHealth} from './chat-retention-health.mjs';
import {createAftersaleEvidence} from './aftersale-evidence.mjs';
import {createAftersalePlatformMedia} from './aftersale-platform-media.mjs';
import {createAftersaleMediaDownloader} from './wechat/aftersale-media-download.mjs';
import {createConversationActivity} from './conversation-activity.mjs';
import {createReadState} from './read-state.mjs';
import {createTrainingRepairs} from './training-repairs.mjs';
import {createTrainingRepairPreview} from './training-repair-preview.mjs';
import {createTrainingDiagnostics} from './training-diagnostics.mjs';
import {createConversationSearch} from './conversation-search.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const currentAppVersion=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
import { isDoudianId, matchProductReference } from './product-reference.mjs';
import { requiredHandoffCategory, immediateHandoffCategory, isBlockingHandoff,isEmotionOnlyMessage } from '../shared/reception-policy.mjs';
import { CHANNELS } from './channels.mjs';
import { importTraining, trainingList, updateTraining, exportTraining } from './training.mjs';
import {createTrainingCoach,redactCoachText} from './training-coach.mjs';
import {createTrainingConsult} from './training-consult.mjs';
import {createTrainingAttachments,MAX_TRAINING_ATTACHMENT_BYTES} from './training-attachments.mjs';
import {extractTrainingDocument} from './training-document-parser.mjs';
import {createTrainingImageExtractor} from './training-image-extraction.mjs';
import {createTrainingExperience} from './training-experience.mjs';
import {createHumanLearning} from './human-learning.mjs';
import{fileURLToPath}from'node:url';
import{createCodeRepairs}from'./code-repairs.mjs';
import{createCodeRepairDockerRunner}from'./code-repair-docker.mjs';
import{createCodeRepairProposer}from'./code-repair-model.mjs';
import { MODEL_CATALOG, CATALOG_CHECKED_AT, getModel, modelProfile, THINKING_BUDGETS, THINKING_EFFORTS } from '../shared/model-catalog.mjs';

const string=(value,label,max=6000,required=true)=>{
  if(typeof value!=='string'||value.length>max||(required&&!value.trim()))throw new AppError(`${label}不能为空且不能超过 ${max} 字。`);
  return value.trim();
};
const bool=(v)=>{if(typeof v!=='boolean')throw new AppError('开关参数必须是布尔值。');return v;};
const status=(v)=>{if(!['draft','approved'].includes(v))throw new AppError('请选择待审核或已审核。');return v;};
const json=(res,data,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
async function body(req,maxBytes=65536){
  let size=0;const chunks=[];
  for await (const chunk of req){size+=chunk.length;if(size>maxBytes)throw new AppError('内容过大，请分批导入。',413);chunks.push(chunk);}
  try{const v=JSON.parse(Buffer.concat(chunks).toString()||'{}');if(!v||Array.isArray(v)||typeof v!=='object')throw Error();return v;}catch{throw new AppError('请求内容格式不正确。');}
}
async function binaryBody(req,maxBytes){
  const declared=Number(req.headers['content-length']);
  if(Number.isFinite(declared)&&declared>maxBytes){req.resume();throw new AppError(`附件超过${maxBytes/1024/1024}MB。`,413);}
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw new AppError(`附件超过${maxBytes/1024/1024}MB。`,413);chunks.push(chunk);}
  return Buffer.concat(chunks,size);
}

export function createApp({dbPath='data/store.sqlite',distPath='dist',seed=true,publicOrigin='',bootstrapToken,legacyLocalSessions=false,apiKey=process.env.DASHSCOPE_API_KEY||'',providerApiKeys={},providerKeyStores={},fetchImpl=fetch,keyStore=createKeyStore(dbPath===':memory:'?null:resolve(dirname(dbPath),'model-key.dpapi.json')),channelSecretStore=createChannelSecretStore(dbPath===':memory:'?null:resolve(dirname(dbPath),'channel-secrets.dpapi.json')),kuaimaiEmployeeSecretStore=createKuaimaiEmployeeSecretStore(dbPath===':memory:'?null:resolve(dirname(dbPath),'kuaimai-employee.dpapi.json')),wechatDebounceMs=3000,clock=()=>Date.now(),codeRepairOptions={},httpResponseOptions={},enableSemanticReception=false,enableHumanLearning=false,humanLearningOptions={},enableOrderAddressGuidance=false,enableAutonomousReception=false,storageHealthOptions={},chatRetentionOptions={}}={}){
  const db=openStore(dbPath,seed), token=randomBytes(32).toString('hex');
  const storageHealth=createStorageHealth({dataRoot:dbPath===':memory:'?null:resolve(dirname(dbPath)),receiptPath:process.platform==='linux'?'/var/lib/ai-kefu-maintenance/backup.json':null,clock,...storageHealthOptions});
  const chatRetentionHealth=createChatRetentionHealth({receiptPath:dbPath!==':memory:'&&process.platform==='linux'?'/var/lib/ai-kefu-maintenance/chat-retention.json':null,clock,...chatRetentionOptions});
  const chatMedia=createChatMediaStore(db);
  const officialChartImages=createOfficialChartImages({db,chatMedia,fetchImpl,clock,readProduct:(...args)=>wechat.readProduct(...args)});
  const duplicateContent=createDuplicateContent({db});
  const sizeCharts=createSizeCharts({db,chatMedia,beforeCreate:input=>duplicateContent.assert({kind:'knowledge',input})});
  let sharedUrl=null;if(publicOrigin){try{sharedUrl=new URL(publicOrigin);if(sharedUrl.protocol!=='https:'||sharedUrl.pathname!=='/'||sharedUrl.search||sharedUrl.hash||sharedUrl.username||sharedUrl.password)throw Error();}catch{db.close();throw new Error('SUPPORT_PUBLIC_ORIGIN须为完整HTTPS站点根地址。');}}
  if(bootstrapToken!==undefined&&(!sharedUrl||!/^[-_A-Za-z0-9]{43}$/.test(bootstrapToken))){db.close();throw new Error('受保护初始化需要HTTPS地址和服务器初始化口令。');}
  const access=createAccessControl(db,{secureCookies:!!sharedUrl,allowLegacyLocalSessions:legacyLocalSessions,currentVersion:currentAppVersion,...(bootstrapToken?{setupToken:bootstrapToken,allowRemoteSetup:true}:{}),onUserDeleted:({user,actor})=>{
    for(const row of db.prepare("SELECT conversation_id FROM conversation_assignments WHERE assigned_user_id=? AND state IN ('waiting','active')").all(user.id))assignments.release(row.conversation_id,actor);
    db.prepare("UPDATE agent_presence SET reception_status='offline',available=0,last_seen=0 WHERE user_id=?").run(user.id);
  }});
  if(sharedUrl&&!access.configured()&&!bootstrapToken){db.close();throw new Error('共享部署前请先在本机建立店主账号。');}
  const assignments=createAssignmentStore({db,isMember:access.isMember,hasSessions:access.hasSessions,
    hasQueuedHuman:cid=>!!db.prepare("SELECT 1 FROM wechat_outbox WHERE conversation_id=? AND kind='human' AND status='queued' LIMIT 1").get(cid)}),buyerContext=createBuyerContext(db),buyerMedia=createBuyerMediaStore({db,fetchImpl});
  const agentProfiles=createAgentProfiles({db,isMember:access.isMember,chatMedia});
  const conversationActivity=createConversationActivity({db,isMember:access.isMember});
  const readState=createReadState({db,assertMember:(cid,actor)=>actor.legacyLocal&&!access.configured()||access.isMember(actor.id)});
  const appRelease={version:currentAppVersion,buildId:(()=>{try{return createHash('sha256').update(readFileSync(resolve(distPath,'index.html'))).digest('hex').slice(0,16);}catch{return 'development';}})()};
  const workspaceRevision=createWorkspaceRevision({db});
  const trayWorkspaceWake=createTrayWorkspaceWake({readRevision:()=>workspaceRevision.read(null)});
  const httpResponse=createHttpResponse(httpResponseOptions);
  const pending=new Set();let epoch=0;
  const modelConnections=createModelConnections({stores:{qwen:keyStore,kimi:providerKeyStores.kimi||createKeyStore(dbPath===':memory:'?null:resolve(dirname(dbPath),'kimi-model-key.dpapi.json')),doubao:providerKeyStores.doubao||createKeyStore(dbPath===':memory:'?null:resolve(dirname(dbPath),'doubao-model-key.dpapi.json'))},apiKeys:{qwen:apiKey,kimi:process.env.KIMI_API_KEY||'',doubao:process.env.ARK_API_KEY||'',...providerApiKeys}});
  const kuaimaiEmployee=createKuaimaiEmployeeConnection({secretStore:kuaimaiEmployeeSecretStore,fetchImpl,clock});
  const kuaimaiInventory=createKuaimaiInventory({db,authorization:kuaimaiEmployee,fetchImpl,clock,readProduct:(aid,pid,options)=>wechat.readProduct(aid,pid,options)});
  const productWarehouseStatus=createProductWarehouseStatus({readProduct:(aid,pid)=>wechat.readProduct(aid,pid,{inventory:true}),readInventory:input=>kuaimaiInventory.prepare(input),clock});
  const selectedProvider=()=>providerForModel(readSettings(db).model,readSettings(db).provider)?.id||'qwen';
  const trainingAttachments=createTrainingAttachments({db,isMember:access.isMember,clock,extractDocument:extractTrainingDocument,extractImage:createTrainingImageExtractor({getKey:()=>modelConnections.key('qwen'),fetchImpl})});
  const trainingCoach=createTrainingCoach({db,attachments:trainingAttachments,isMember:access.isMember,clock,consult:createTrainingConsult({db,getKey:provider=>modelConnections.key(provider),fetchImpl})});
  const trainingExperience=createTrainingExperience({db,isMember:access.isMember,clock});
  const humanLearning=createHumanLearning({db,getKey:provider=>modelConnections.key(provider),fetchImpl,clock,isMember:access.isMember,isAdmin:actor=>actor?.role==='owner'&&!actor.disabled&&(actor.legacyLocal?!access.configured():access.isMember(actor.id)),...humanLearningOptions});
  const extractSizeChart=createSizeChartExtractor({getKey:()=>modelConnections.key('qwen'),fetchImpl});
  const buyerVision=createBuyerVision({db,buyerMedia,getKey:()=>modelConnections.key('qwen'),fetchImpl});
  const screenshotCompare=createScreenshotProductCompare({getKey:()=>modelConnections.key('qwen'),fetchImpl,clock,readImage:async({accountId,conversationId,messageId})=>{
    if(wechat.remote(conversationId)?.account_id!==accountId||!buyerVision.read(conversationId,messageId))throw new AppError('截图所属会话已变更，请重新发送商品卡片。',409);
    const image=await buyerMedia.read(conversationId,messageId);
    if(wechat.remote(conversationId)?.account_id!==accountId||!buyerVision.read(conversationId,messageId))throw new AppError('截图所属会话已变更，请重新发送商品卡片。',409);
    return image;
  }});
  const screenshotMatch=createScreenshotProductMatch({readCatalog:aid=>{const catalog=wechat.catalog.read(aid);if(catalog.sync?.stale)wechat.catalog.start(aid);return catalog;},readProduct:(aid,pid)=>wechat.readProduct(aid,pid),compare:args=>screenshotCompare.compare(args),clock});
  const buyerInput=createBuyerInput({db,vision:buyerVision,readCard:(cid,mid)=>wechat.receivedCard(cid,mid),readProduct:(aid,pid)=>wechat.readProduct(aid,pid),identifyImage:args=>screenshotMatch.match(args)});
  const officialSizeChartScan=createOfficialSizeChartScan({getKey:()=>modelConnections.key('qwen'),fetchImpl,clock});
  const officialAccessoryScan=createOfficialAccessoryScan({getKey:()=>modelConnections.key('qwen'),fetchImpl,clock});
  const handoff=(category,language='zh')=>requiredHandoffResult(category,language,clock());
  const productRecommendations=createProductRecommendations({db,clock,handoff,readCatalog:aid=>wechat.catalog.read(aid),refreshCatalog:aid=>wechat.catalog.start(aid),verifyProduct:(aid,pid)=>wechat.verifyProduct(aid,pid)});
  const shoppingInterpreter=createShoppingTaskInterpreter({db,getKey:provider=>modelConnections.key(provider),fetchImpl,clock});
  const receptionPlanner=createReceptionPlanner({db,getKey:provider=>modelConnections.key(provider),fetchImpl,clock});
  const stockRecommendations=createStockShoppingRecommendations({clock,readCatalog:aid=>{const catalog=wechat.catalog.read(aid);if(catalog.sync?.stale)wechat.catalog.start(aid);return catalog;},readProduct:(aid,pid,options)=>wechat.readProduct(aid,pid,{...options,inventory:true})});
  const stylingRanker=createStylingRanker({getKey:()=>modelConnections.key('qwen'),fetchImpl,clock});
  const stylingRecommendations=createStylingRecommendations({readCatalog:aid=>{const catalog=wechat.catalog.read(aid);if(catalog.sync?.stale)wechat.catalog.start(aid);return catalog;},verifyProduct:(aid,pid)=>wechat.verifyProduct(aid,pid),rankCandidates:args=>stylingRanker.rank(args),clock});
  const speech=createSpeechService({db,chatMedia,getKey:()=>modelConnections.key('qwen'),fetchImpl});
  const productId=(v)=>{
    if(v===undefined||v===null||v==='')return null;
    string(v,'商品编号',100);
    const p=db.prepare("SELECT id FROM products WHERE id=? AND status='active'").get(v);
    if(!p)throw new AppError('商品不存在或已归档。');return p.id;
  };
  const doudianId=(v,pid)=>{
    if(v===null||v===undefined||v==='')return null;
    const value=string(v,'抖店商品ID',20,false);
    if(!value)return null;
    if(!isDoudianId(value))throw new AppError('抖店商品ID须为16至20位数字。');
    if(db.prepare("SELECT id FROM products WHERE status='active' AND doudian_id=? AND id!=?").get(value,pid)){
      throw new AppError('这个抖店商品ID已关联到另一款在用商品。',409);
    }
    return value;
  };
  const accountId=value=>{
    if(value===undefined||value===null||value==='')return null;
    string(value,'店铺编号',100);
    if(!db.prepare('SELECT id FROM channel_accounts WHERE id=?').get(value))throw new AppError('店铺不存在。');
    return value;
  };
  const legacyPreview=async({question,fallbackProductId,history=[],currentMessages=[],conversationId,requiredCategory,accountId,voiceInput=false,semanticAction=null})=>{
    history=receptionTopicHistory(question,history,{currentMessages,accountId});
    history=shoppingRoutingHistory(history,accountId);
    const stockContinuation=stockFollowupContext(question,history,{currentMessages,accountId});
    const catalogStockRequest=!stockContinuation?stockShoppingIntent(question,history):null;
    const prospective=catalogStockRequest?null:prospectiveDispatchContext(question,history,{currentMessages});
    if(isReceptionAction(semanticAction,{accountId,conversationId})&&(prospective&&semanticAction.task!=='product-dispatch'
      ||stockContinuation&&!['product-stock','product-dispatch','product-options'].includes(semanticAction.task)))semanticAction=null;
    const semanticTask=isReceptionAction(semanticAction,{accountId,conversationId})?semanticAction.task:null;
    let semanticShopping=null,semanticShoppingInterpretation=null;
    if(semanticTask==='recommendation'&&!requiredCategory&&!immediateHandoffCategory(question,history)){
      try{
        semanticShoppingInterpretation=await shoppingInterpreter.classify({question,history,accountId});
        semanticShopping=interpretedShoppingIntent(semanticShoppingInterpretation,{question,history,currentMessages,accountId});
      }catch{}
    }
    const withVoice=async result=>{
      if(!voiceInput||!readSettings(db).voiceReplies||!['answer','clarify'].includes(result.action)||result.reply.length>600)return result;
      const count=(result.images||[]).length+(result.attachments?.length?1:0)+(result.productCards?.length||(result.productCard?1:0));
      if(count>=4)return {...result,voiceReplyStatus:'本轮附件较多，已保留文字回复。'};
      try{const audio=await speech.synthesize(result.reply);return {...result,images:[...(result.images||[]),audio],voiceReplyStatus:'已附音频文件'};}catch{return {...result,voiceReplyStatus:'语音生成暂不可用，本轮保留文字回复。'};}
    };
    const hasCurrentAttachment=currentMessages.some(message=>{let meta={};try{meta=typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{}return message.role==='buyer'&&(['image','product_share','order_share','video','file'].includes(meta.msgType)||meta.images?.length||meta.mediaUrl||meta.productCard||meta.orderCard);});
    const receivedSizing=postPurchaseSizingQuestion(question,history);
    if(!receivedSizing&&(!semanticTask||semanticTask==='order-price')&&!requiredCategory&&!immediateHandoffCategory(question,history)){
      const priceResult=await aiOrderPrice.prepare({question,history,currentMessages,conversationId,accountId,semanticAction});
      if(priceResult)return withVoice(priceResult);
    }
    if((semanticTask==='order-logistics'||isPurchasedOrderStockQuestion(question)&&classifyLogisticsIntent(question,history,{currentMessages}).kind==='query')&&!receivedSizing&&!requiredCategory&&!immediateHandoffCategory(question,history)){
      const logisticsResult=await aiLogistics.prepare({question,history,currentMessages,conversationId,accountId,semanticAction});
      if(logisticsResult)return withVoice(logisticsResult);
    }
    const fitInquiry=productFitQuestion(question),compositionInquiry=productCompositionQuestion(question),directProductFact=fitInquiry?.exclusive||compositionInquiry?.exclusive;
    const styling=!stockContinuation&&!prospective&&!receivedSizing&&!directProductFact?stylingIntent(question,history):null,shopping=!stockContinuation&&!prospective&&!receivedSizing&&!styling&&!directProductFact?productShoppingIntent(question,history,{accountId}):null;
    if(!semanticTask&&!stockContinuation&&!prospective&&!receivedSizing&&shouldInterpretShopping({question,history,currentMessages,accountId,localIntent:shopping,styling,requiredCategory,immediateCategory:immediateHandoffCategory(question,history),hasCurrentAttachment})){
      const interpretation=await shoppingInterpreter.classify({question,history,accountId}),planned=interpretedShoppingIntent(interpretation,{question,history,currentMessages,accountId});
      if(planned){
        let result=await makePreview({db,question,history,accountId,clock,interpretedShopping:planned,apiKey:modelConnections.key(selectedProvider()),fetchImpl,recommendProduct:intent=>productRecommendations.prepare({intent,accountId,question,history})});
        if(result.mode==='product-recommendation'&&result.action==='handoff')result={...result,action:'answer',handoffCategory:undefined,handoffBlocking:false,reply:'这会儿商品资料暂时没有查成功，先不给您乱推荐。',sources:[]};
        const recommendation=['product-recommendation','product-shopping'].includes(result.mode)&&result.action!=='handoff'?{...(result.recommendation||{}),accountId,semanticTask:planned.semanticTask,preferences:{...planned.semanticTask.requestedPreferences,...(result.recommendation?.preferences||{})}}:null;
        return withVoice({...result,...(recommendation?{recommendation}:{}),shoppingTask:planned.semanticTask,model:interpretation.model||result.model,usage:interpretation.usage||result.usage||null});
      }
      return withVoice(shoppingInterpretationClarification({question,history,accountId,interpretation}));
    }
    const stockShopping=!stockContinuation&&!prospective&&!receivedSizing&&!styling?catalogStockRequest:null;
    // WeChat currently allows five replies per buyer turn. Reserve one for the
    // matching explanation; this is a batch size, never a local eligibility gate.
    const stockCardBatchLimit=accountId&&db.prepare('SELECT platform FROM channel_accounts WHERE id=?').get(accountId)?.platform==='wechat'?4:undefined;
    if(!semanticTask&&stockShopping&&!hasCurrentAttachment&&!requiredCategory&&!requiredHandoffCategory(question,history))return withVoice(await makePreview({db,question,history,accountId,clock,apiKey:modelConnections.key(selectedProvider()),fetchImpl,recommendStock:intent=>stockRecommendations.prepare({intent,accountId,question,history,maxResults:stockCardBatchLimit})}));
    if(!styling&&!shopping?.recommendation&&!requiredCategory&&!requiredHandoffCategory(question,history)&&isEmotionOnlyMessage(question,history)&&!hasCurrentAttachment&&!/(?:https?:\/\/|www\.)/i.test(question))return withVoice(emotionOnlyResult(question,history));
    const ordinary=!styling&&!shopping?.recommendation&&!requiredCategory&&!requiredHandoffCategory(question,history)&&!hasCurrentAttachment?classifyOrdinaryConversation(question,{history}):null;
    if(ordinary?.canHandle&&(!prospective&&ordinary.kind==='no-order'||['thanks','fulfilment-ack','closing'].includes(ordinary.kind)))return withVoice(ordinaryConversationReply(question,replyLanguage(question,history),{history}));
    // Let input recovery attach a card-only supplement to the prospective
    // dispatch question we just asked the buyer to identify. It is not an
    // existing-order lookup; new text/order cards still use normal routing.
    const currentBuyers=currentMessages.filter(message=>message.role==='buyer');
    const cardOnlySupplement=currentBuyers.length>0&&currentBuyers.every(message=>{let meta={};try{meta=typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{}return meta.msgType==='product_share'||!!meta.productCard&&!meta.orderCard;});
    const previousProductPrompt=history.findLast(message=>message.role!=='buyer');
    let previousProductMeta={};try{previousProductMeta=typeof previousProductPrompt?.meta==='string'?JSON.parse(previousProductPrompt.meta):previousProductPrompt?.meta||{};}catch{}
    const dispatchCardSupplement=cardOnlySupplement&&previousProductPrompt?.role==='assistant'&&previousProductMeta.action==='clarify'&&!previousProductMeta.handoffBlocking&&!previousProductMeta.trainingRuleId&&previousProductMeta.clarification?.kind==='product'&&productStockQuestion(previousProductMeta.clarification.question||'');
    const purchasedLogistics=classifyLogisticsIntent(question,history,{currentMessages}).kind==='query';
    const newProductCard=currentBuyers.some(message=>{let meta={};try{meta=typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{}return !meta.orderCard&&meta.msgType!=='order_share'&&(meta.msgType==='product_share'||!!meta.productCard);});
    const explicitCurrentOrderQuery=classifyLogisticsIntent(question,[],{currentMessages}).kind==='query';
    const productCardChangesTopic=newProductCard&&!explicitCurrentOrderQuery;
    if(!semanticTask&&!receivedSizing&&!stockContinuation&&!ordinary?.canHandle&&!prospective&&!requiredCategory&&!immediateHandoffCategory(question,history)&&(!productStockQuestion(question,history)||purchasedLogistics)&&!dispatchCardSupplement&&!productCardChangesTopic){
      const logisticsResult=await aiLogistics.prepare({question,history,currentMessages,conversationId,accountId});
      if(logisticsResult)return withVoice(logisticsResult);
    }
    if(!requiredCategory&&!requiredHandoffCategory(question,history)&&isOrderCardOnly(question,currentMessages))return withVoice(orderCardQuestion(question,currentMessages));
    if(!semanticTask&&shopping?.recommendation&&!hasCurrentAttachment&&!requiredCategory&&!requiredHandoffCategory(question,history)){
      return withVoice(await makePreview({db,question,history,accountId,clock,apiKey:modelConnections.key(selectedProvider()),fetchImpl,recommendProduct:intent=>productRecommendations.prepare({intent,accountId,question,history})}));
    }
    let understood;
    if(!requiredCategory&&!immediateHandoffCategory(question,history)){
      try{understood=await buyerInput.prepare({question,history,currentMessages,conversationId,accountId});}
      catch(error){return {...handoff(requiredHandoffCategory(question,history)||'manual'),reason:error instanceof AppError?error.message:'买家图片或商品卡片暂时无法识别，请人工核实。',...(currentMessages.some(message=>{let meta;try{meta=typeof message.meta==='string'?JSON.parse(message.meta):message.meta;}catch{}return ['image','product_share'].includes(meta?.msgType);})?{productMatch:{status:'unmatched'}}:{})};}
    }
    // A semantic follow-up may not contain the old keyword trigger. Its
    // product anchor comes only from the scoped conversation, never the model.
    if(['product-stock','product-dispatch','product-options','product-question'].includes(semanticTask)&&semanticAction.nativeProductId&&!understood?.officialProduct
      &&!understood?.imageProductCandidate&&!understood?.imageProductCandidateRejected&&!understood?.imageProductUnresolved&&!understood?.multipleRecommendations?.length
      &&!['ambiguous','unreadable-link'].includes(understood?.productMatch?.status)&&!matchProductReference(db,question)
      &&!/(?:https?:\/\/|www\.)|(?:款号|货号|貨號)\s*[:：]?\s*\w|\b\d{5,32}\b/iu.test(question)){
      try{
        const card=await wechat.readProduct(accountId,semanticAction.nativeProductId,{inventory:['product-stock','product-dispatch','product-options'].includes(semanticTask),includeDetails:true});
        if(card.accountId!==accountId||card.id!==semanticAction.nativeProductId||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('当前商品资料发生变化，请重新核验。',409);
        const matched=matchVerifiedWechatProduct(db,{accountId,nativeProductId:card.id,verifiedCard:{...card,type:'product'}});
        understood={...(understood||{}),question,buyerMediaEvidence:understood?.buyerMediaEvidence||[],buyerLinkEvidence:[...(understood?.buyerLinkEvidence||[]),{source:'official-product-card',platform:'wechat',productId:card.id,title:card.title,accountId,status:matched.status==='matched'?'matched':'unresolved',availability:{accountId,nativeProductId:card.id,status:card.status,onSale:card.status===5,verified:true}}],officialProduct:card.officialProduct||null,officialProductEvidence:card.officialProductEvidence?[card.officialProductEvidence]:[],productMatch:matched,semanticInventoryRead:['product-stock','product-dispatch','product-options'].includes(semanticTask)};
      }catch(error){return {...handoff('manual'),reason:error instanceof AppError?error.message:'本轮商品资料查询暂未成功，需要核实。'};}
    }
    if(understood?.multipleRecommendations?.length>1)return withVoice({mode:'stock-shopping-selection',action:'clarify',answerScope:'general',reply:'您问的是刚才推荐的第几款？告诉我序号，或发一下对应商品卡片，我再查这款的最新资料。',sources:[],model:null,usage:null,productMatch:{status:'unmatched'}});
    if(understood?.imageProductCandidate||understood?.imageProductCandidateRejected||understood?.imageProductUnresolved){
      const candidate=understood.imageProductCandidate;
      const originalQuestion=(candidate?.question||understood.question||question).slice(0,6000);
      const common={mode:'screenshot-product-match',action:'clarify',answerScope:'general',sources:[],model:null,usage:null,buyerUnderstanding:understood.buyerUnderstanding,productMatch:{status:'unmatched'}};
      if(candidate?.accountId===accountId&&/^\d{1,32}$/.test(candidate.nativeProductId||''))return withVoice({...common,
        reply:'我在本店找到一款外观接近的商品，您截图里的是这款吗？确认后，我接着查您刚才的问题。',
        reason:'图片相似只能作为候选，需要买家确认同款后才能据此回答商品事实。',
        imageProductCandidate:{...candidate,question:originalQuestion},clarification:{kind:'image-product',question:originalQuestion},
        productCard:{id:candidate.nativeProductId,title:candidate.title,accountId,status:5}});
      return withVoice({...common,reply:understood.imageProductCandidateRejected?'好的，刚才那款先不采用。您把截图里商品的卡片、链接或清楚的款号发我，我接着核查刚才的问题。':'这张图暂时还不能确认对应本店哪一款。请发一下商品卡片、链接或清楚的款号，我接着核查您刚才的问题。',
        reason:'尚未确认截图中的商品，不根据外观猜测材质、尺码或配件。',clarification:{kind:'product',question:originalQuestion}});
    }
    if(understood?.officialProduct&&!understood.semanticInventoryRead&&(productStockQuestion(understood.question||question,history)||['product-stock','product-dispatch','product-options'].includes(semanticTask))){
      try{
        const card=await wechat.readProduct(accountId,understood.officialProduct.nativeProductId,{inventory:true});
        understood.officialProduct=card.officialProduct||null;
        understood.officialProductEvidence=card.officialProductEvidence?[card.officialProductEvidence]:[];
        understood.buyerLinkEvidence=understood.buyerLinkEvidence.map(link=>link.productId===card.id?{...link,availability:{accountId,nativeProductId:card.id,status:card.status,onSale:card.status===5,verified:true,statusText:card.status===5?'在售':'当前非在售'}}:link);
      }catch(error){return {...handoff('manual'),reason:error instanceof AppError?error.message:'实时商品库存查询暂时失败，请人工核实。'};}
    }
    const productMatch=understood?.productMatch||matchProductReference(db,question);
    const productId=productMatch ? (productMatch.productId??null) : fallbackProductId;
    const approvedAccessory=approvedProductAccessoryReply({question:understood?.question||question,history,accountId,officialProduct:understood?.officialProduct,officialProductEvidence:understood?.officialProductEvidence||[],productMatch,approvals:readSettings(db).approvedProductAccessories,clock});
    const accessoryPolicy=readSettings(db).merchantAccessoryPolicy;
    const policyAccessory=merchantAccessoryPolicyReply({question:understood?.question||question,history,accountId,officialProduct:understood?.officialProduct,officialProductEvidence:understood?.officialProductEvidence||[],productMatch,policy:accessoryPolicy,clock});
    if(understood?.officialProductEvidence?.length&&!styling&&approvedAccessory?.action!=='answer'&&policyAccessory?.accessoryPolicy?.verified!==true)understood.officialProductEvidence=await officialAccessoryScan.enrich({question:understood.question||question,accountId,officialProduct:understood.officialProduct,evidence:understood.officialProductEvidence,accessoryPolicy});
    if(understood?.officialProductEvidence?.length&&!styling&&!productStockQuestion(understood.question||question,history))understood.officialProductEvidence=await officialSizeChartScan.enrich({question:understood.question||question,accountId,evidence:understood.officialProductEvidence});
    const recommendStyling=async intent=>{
      const hasCurrentReference=hasCurrentAttachment||/(?:https?:\/\/|www\.)/i.test(question)||!!matchProductReference(db,question);
      const originalAnchor=!hasCurrentReference&&intent.anchorAccountId===accountId&&/^\d{1,32}$/.test(intent.anchorId||'')?intent.anchorId:null;
      const pid=originalAnchor||understood?.officialProduct?.nativeProductId;
      if(!pid)return {mode:'styling-recommendation',action:'clarify',answerScope:'general',reply:'把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。',reason:'搭配推荐需要先确认本店的主商品。',sources:[],model:null,usage:null,clarification:{kind:'styling',stage:'anchor',question:intent.question||understood?.question||question,originalQuestion:intent.originalQuestion||null,style:intent.style||null,key:intent.key||null,category:intent.category||null}};
      let anchor;try{anchor=await wechat.readProduct(accountId,pid);}catch{return {mode:'styling-recommendation',action:'clarify',answerScope:'general',reply:'这件商品的最新图片暂时没读取成功，您可以发一张清楚的款式图，或稍后让我再查一次。',reason:'未取得当前主商品资料，不假装已经比较图片。',sources:[],model:null,usage:null,clarification:{kind:'styling',question:understood?.question||question}};}
      const prepared=await stylingRecommendations.prepare({intent,accountId,anchor,question:understood?.question||question,history});
      const official=anchor?.officialProduct;
      if(anchor?.accountId!==accountId||anchor.id!==pid||anchor.status!==5||official?.accountId!==accountId||official.nativeProductId!==pid||official.status!==5||official.dataType!==1)return prepared;
      const stylingContext={accountId,anchorId:pid,style:intent.style||null,key:intent.key||null,category:intent.category||null,
        originalQuestion:String(intent.originalQuestion||understood?.question||question).slice(0,6000),question:String(intent.question||understood?.question||question).slice(0,6000),verifiedAt:anchor.checkedAt};
      return {...prepared,stylingContext,...(prepared.action==='clarify'?{clarification:{...prepared.clarification,stylingContext}}:{})};
    };
    let result=await makePreview({db,question:understood?.question||question,productId,productMatch,history,requiredCategory,accountId,buyerMediaEvidence:understood?.buyerMediaEvidence||[],buyerLinkEvidence:understood?.buyerLinkEvidence||[],officialProductEvidence:understood?.officialProductEvidence||[],officialProduct:understood?.officialProduct||null,apiKey:modelConnections.key(selectedProvider()),fetchImpl,clock,recommendProduct:intent=>productRecommendations.prepare({intent,accountId,question:understood?.question||question,history}),recommendStyling,semanticAction,semanticShoppingInterpretation,humanReceptionExamples:humanLearning.examples({accountId,productId,question:understood?.question||question,task:semanticTask}),...(semanticShopping?{interpretedShopping:semanticShopping}:{})});
    if(result.mode==='product-stock'&&understood?.officialProduct&&result.productStock?.needsSpecification!==true){
      const inventory=await kuaimaiInventory.prepare({accountId,officialProduct:understood.officialProduct,officialProductEvidence:understood.officialProductEvidence,matchingSkuIds:result.productStock?.matchingSkuIds});
      result=applyKuaimaiStockReply({result,inventory,warehouse:inventory.warehouse,accountId,nativeProductId:understood.officialProduct.nativeProductId,clock});
    }
    if(result.mode==='product-stock'&&understood?.officialProduct)result=applyMerchantDispatchPolicy({result,officialProduct:understood.officialProduct,officialProductEvidence:understood.officialProductEvidence,accountId,policy:readSettings(db).merchantDispatchPolicy,clock});
    result=composeMerchantFitReply({result,db,question:understood?.question||question,history,accountId,officialProduct:understood?.officialProduct,productMatch,clock,language:result.language||replyLanguage(question,history)});
    if(understood?.imageProductReference&&result.action!=='handoff')result.imageProductReference=understood.imageProductReference;
    const outputProductMatch=productMatch&&understood?.officialProduct?.status===5&&!['ambiguous','unreadable-link'].includes(productMatch.status)
      ?{...productMatch,officialVerified:true,nativeProductId:understood.officialProduct.nativeProductId,title:understood.officialProduct.title}:productMatch;
    if(understood&&(understood.buyerMediaEvidence.length||understood.buyerLinkEvidence.length))result.buyerUnderstanding=understood.buyerUnderstanding;
    if(result.actionSourceId&&result.action!=='handoff'){
      try{
        const actions=actionsForKnowledge(db,result.actionSourceId,accountId,productId);
        if(!actions.length)throw new AppError('回复动作未审核或不再适用。');
        const images=chatMedia.select(actions.filter(a=>a.type==='asset').map(a=>a.id),{mixed:true});
        const card=actions.find(a=>a.type==='product');
        const productCard=card?await wechat.verifyProduct(accountId,card.id):null;
        return withVoice({...result,reply:[result.reply,...actions.filter(a=>a.type==='link').map(a=>a.url)].join('\n'),images,productCard,quoteLatest:actions.some(a=>a.type==='quote'),attachments:[],...(outputProductMatch?{productMatch:outputProductMatch}:{})});
      }catch{return {...handoff('manual'),reason:'示范素材或商品卡片已失效，需人工核实。'};}
    }
    const imageQuery=db.prepare("SELECT i.id,i.knowledge_id,i.caption FROM knowledge_images i JOIN knowledge k ON k.id=i.knowledge_id LEFT JOIN products p ON p.id=k.product_id WHERE k.id=? AND k.status='approved' AND (k.product_id IS NULL OR p.status='active') ORDER BY i.rowid DESC LIMIT 1");
    const attachments=result.action==='handoff'?[]:result.sources.map(source=>sizeCharts.attachmentForKnowledge(source.id)||imageQuery.get(source.id)).filter(Boolean);
    return withVoice(await officialChartImages.attach({result:{...result,attachments,...(outputProductMatch?{productMatch:outputProductMatch}:{})},question:understood?.question||question,accountId,evidence:understood?.officialProductEvidence||[]}));
  };
  const receptionCoordinator=createReceptionCoordinator({db,planner:receptionPlanner,legacy:legacyPreview,execute:legacyPreview,
    getLearningExamples:input=>humanLearning.examples({accountId:input.accountId,question:input.question}),
    getScope:cid=>conversation(cid),getRequiredCategory:(cid,options)=>pendingRequiredCategory(cid,options),
    available:()=>!!modelConnections.key(selectedProvider())});
  const reasonerModel=createReceptionReasonerModel({db,getKey:provider=>modelConnections.key(provider),fetchImpl,clock});
  const readReasoningKnowledge=async(input,state,plan,{guard})=>{
    const query=plan.query||input.question;
    const controlled=plan.subject&& !['care','other'].includes(plan.subject)
      || /库存|现货|预售|发货|到货|物流|快递|价格|多少钱|降价|运费险|配件|赠品|围巾|腰带|项链|纯棉|全棉|成分|材质|保暖|温度|遮肉|显瘦|尺码|裤长|衣长|胸围|腰围|身高|体重/u.test(input.question+'\n'+query);
    // A semantic search cannot become a new route around an established
    // business handler or an owner-reviewed exact answer.
    const reviewed=approvedTrainingRules(db,{accountId:input.accountId,productId:input.fallbackProductId||null});
    if(controlled||fixedReply(db,query)||matchTrainingAnswer(reviewed,query)||matchTrainingHandoff(reviewed,query,input.history||[])){
      // Preserve the original question and operation-specific route. A
      // mischosen knowledge search cannot turn a stock/order inquiry into
      // generic product information and skip its actual inventory lookup.
      return legacyPreview(input);
    }
    guard();const understood=await buyerInput.prepare(input);guard();
    if(understood?.imageProductCandidate||understood?.imageProductCandidateRejected||understood?.imageProductUnresolved||understood?.multipleRecommendations?.length>1||['ambiguous','unreadable-link'].includes(understood?.productMatch?.status))return legacyPreview(input);
    const newCard=(input.currentMessages||[]).some(row=>{let meta={};try{meta=typeof row.meta==='string'?JSON.parse(row.meta):row.meta||{};}catch{}return row.role==='buyer'&&(meta.productCard||meta.msgType==='product_share');});
    const matched=understood?.productMatch;
    const localProduct=matched?.status==='matched'?matched.productId:!newCard&&!state.product?.nativeProductId?input.fallbackProductId:null;
    let official=understood?.officialProduct,evidence=understood?.officialProductEvidence||[];
    if(!official&&state.product?.nativeProductId&&!understood?.imageProductCandidate&&!understood?.imageProductUnresolved&&!['ambiguous','unreadable-link'].includes(matched?.status)){
      guard();const card=await wechat.readProduct(input.accountId,state.product.nativeProductId,{includeDetails:true});guard();
      if(card.accountId!==input.accountId||card.id!==state.product.nativeProductId||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('商品资料已变化，请重新核实。',409);
      official=card.officialProduct;evidence=card.officialProductEvidence?[card.officialProductEvidence]:[];
    }
    const knownLocal=localProduct&&db.prepare("SELECT id FROM products WHERE id=? AND status='active'").get(localProduct)?.id||null;
    const retrieved=retrieve(db,query,knownLocal,input.accountId,input.history||[]);
    const approved=retrieved.filter(source=>source.score>0&&(!source.product_id||source.product_id===knownLocal)).slice(0,12);
    const officialSources=Array.isArray(evidence)&&official?.accountId===input.accountId&&official.status===5?evidence.filter(source=>source.source==='wechat-official-online-product'&&source.accountId===input.accountId&&source.nativeProductId===official.nativeProductId&&source.status===5&&source.dataType===1&&Number.isFinite(Date.parse(source.fetchedAt))&&Math.abs(clock()-Date.parse(source.fetchedAt))<=300000).slice(0,2):[];
    guard();
    const sources=[...approved,...officialSources].map(source=>({id:source.id,title:redactCoachText(String(source.title||'')),body:redactCoachText(String(source.body||'')),
      ...(source.product_id?{product_id:source.product_id}:{}),...(source.source?{source:source.source}:{}),...(source.accountId?{accountId:source.accountId}:{}),...(source.nativeProductId?{nativeProductId:source.nativeProductId}:{}),...(source.fetchedAt?{fetchedAt:source.fetchedAt}:{}),...(source.status!==undefined?{status:source.status}:{}),...(source.dataType!==undefined?{dataType:source.dataType}:{})}));
    return {mode:'reasoning-knowledge',action:'facts',reply:'',sources,knowledgeCoverage:sources.length?'available':'missing',attachments:[],model:null,usage:null};
  };
  const autonomousReception=createReceptionReasoning({db,model:reasonerModel,execute:legacyPreview,readKnowledge:readReasoningKnowledge,legacy:legacyPreview,
    getScope:cid=>conversation(cid),getEpoch:()=>epoch,getRequiredCategory:(cid,options)=>pendingRequiredCategory(cid,options),
    getLearningExamples:input=>humanLearning.examples({accountId:input.accountId,question:input.question}),available:()=>!!modelConnections.key(selectedProvider()),clock});
  // Only read-only guidance may take this narrow address route. Reviewed
  // replies, real human waits and every other order operation keep priority.
  const canReadOnlyAddressGuidance=input=>{
    if(!enableOrderAddressGuidance||!input.conversationId||!input.accountId||input.requiredCategory)return false;
    const c=conversation(input.conversationId);
    if(c.mode!=='ai'||!c.enabled||c.account_id!==input.accountId)return false;
    if(pendingRequiredCategory(c.id,{question:input.question,currentMessages:input.currentMessages||[],accountId:input.accountId,mode:c.mode}))return false;
    if(!isAddressGuidanceEligible(input.question,input.history||[],input.currentMessages||[]))return false;
    if(fixedReply(db,input.question)||hasFixedReplyConflict(db,input.question))return false;
    const rules=approvedTrainingRules(db,{accountId:input.accountId,productId:input.fallbackProductId||null});
    if(matchTrainingHandoff(rules,input.question,input.history||[])||matchTrainingAnswer(rules,input.question))return false;
    return true;
  };
  const preview=async input=>{
    if(canReadOnlyAddressGuidance(input)){
      const before=conversation(input.conversationId),sourceEpoch=epoch;
      const result=await aiOrderAddress.prepare(input);
      const after=conversation(input.conversationId);
      if(after.mode!==before.mode||after.version!==before.version||after.account_id!==before.account_id||!after.enabled||epoch!==sourceEpoch)throw new AppError('接待状态已变化，本轮改址指引已作废。',409);
      if(result)return result;
    }
    return enableAutonomousReception?autonomousReception.run(input):enableSemanticReception?receptionCoordinator.run(input):legacyPreview(input);
  };
  const conversation=(cid)=>{
    const c=db.prepare('SELECT c.*,s.enabled,ca.account_id FROM conversations c JOIN seats s ON c.seat_id=s.id LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id WHERE c.id=?').get(cid);
    if(!c)throw new AppError('会话不存在。',404);return c;
  };
  const message=(cid,role,text,meta={})=>{
    const mid=id();
    db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(mid,cid,role,text,JSON.stringify(meta),now());
    return mid;
  };
  const pendingRequiredCategory=(cid,options={})=>{
    const history=db.prepare(`SELECT id,role,body,meta FROM messages WHERE conversation_id=? AND rowid>COALESCE(
      (SELECT rowid FROM messages WHERE conversation_id=? AND role IN ('human','system') ORDER BY rowid DESC LIMIT 1),0
    ) ORDER BY rowid`).all(cid,cid);
    for(let index=history.length-1;index>=0;index--){
      const item=history[index];if(item.role!=='assistant')continue;
      const meta=JSON.parse(item.meta);
      if(meta.action!=='handoff'||meta.delivery==='cancelled'||!['after-sales','invoice','manual'].includes(meta.handoffCategory))continue;
      const triggerIndex=meta.replyTo?history.findIndex(m=>m.id===meta.replyTo):history.slice(0,index).findLastIndex(m=>m.role==='buyer');
      const trigger=history[triggerIndex];
      if(isBlockingHandoff(meta,trigger?.body||'',history.slice(0,Math.max(0,triggerIndex)),{...options,currentHistory:history}))return meta.handoffCategory;
    }
    return null;
  };
  const touch=(cid)=>db.prepare('UPDATE conversations SET version=version+1 WHERE id=?').run(cid);
  const provider=()=>{const active=selectedProvider();return {...modelConnections.status(active),selectedProvider:active,region:PROVIDERS.find(p=>p.id===active)?.region,models:MODELS,modelCatalog:MODEL_CATALOG,modelCatalogCheckedAt:CATALOG_CHECKED_AT,providerCatalog:PROVIDERS,providers:Object.fromEntries(PROVIDERS.map(info=>[info.id,{...modelConnections.status(info.id),region:info.region}])),modelProfilesSupported:true,thinkingSupported:true,semanticFixedSupported:true,channelConnected:wechat.list().some(c=>c.enabled&&c.receivedAt&&c.sentAt),channel:'本地测试 / 微信小店待联调',speechProvider:'qwen',speechConfigured:modelConnections.status('qwen').configured};};
  const validateFixed=(b,existingId='')=>{
    if(!Array.isArray(b.keywords)||!b.keywords.length||b.keywords.length>30)throw new AppError('请填写 1～30 个关键词。');
    const keywords=b.keywords.map(k=>string(k,'关键词',60));
    const normalized=keywords.map(normalizePhrase);
    if(normalized.some(k=>!k))throw new AppError('关键词不能为空或只有标点。');
    if(!['exact','inquiry'].includes(b.matchMode))throw new AppError('请选择有效的匹配方式。');
    const reply=string(b.reply,'固定回答',3000),enabled=bool(b.enabled);
    return {keywords,reply,matchMode:b.matchMode,enabled};
  };
  const trainingRepairs=createTrainingRepairs({db,coach:trainingCoach,isMember:access.isMember,clock,preview:createTrainingRepairPreview({db,preview})});
  const trainingDiagnostics=createTrainingDiagnostics({db,isMember:access.isMember,clock,version:appRelease.version,getModelStatus:()=>({...modelConnections.status(selectedProvider()),provider:selectedProvider(),model:readSettings(db).model})});
  const repairRoot=codeRepairOptions.rootDir||fileURLToPath(new URL('../',import.meta.url)),repairJobs=codeRepairOptions.jobsDir||resolve(repairRoot,'data/code-repairs');
  const repairDocker=createCodeRepairDockerRunner({rootDir:repairRoot,jobsDir:repairJobs});
  const codeRepairs=createCodeRepairs({rootDir:repairRoot,jobsDir:repairJobs,clock,isMember:access.isMember,
    redact:text=>{for(const provider of['qwen','kimi','doubao']){const key=modelConnections.key(provider);if(key)text=text.split(key).join('[已隐藏密钥]');}return redactCoachText(text);},
    propose:createCodeRepairProposer({db,getKey:provider=>modelConnections.key(provider),fetchImpl}),validate:repairDocker.validate,
    capabilities:async()=>{const model=readSettings(db).model,provider=selectedProvider(),configured=modelConnections.status(provider).configured,sandbox=await repairDocker.status();return{canGenerate:configured&&sandbox.available,canRunSandbox:sandbox.available,canApply:sandbox.available,canRollback:true,provider,model,reasons:[...(!configured?['请先配置当前模型连接。']:[]),...(!sandbox.available?[sandbox.reason]:[])]};},...codeRepairOptions,db});
  const wechat=createWeChatConnector({db,secretStore:channelSecretStore,fetchImpl,publicOrigin:sharedUrl?.origin||'',preview,conversation,message,touch,pendingRequiredCategory,canReadOnlyAddressGuidance,getEpoch:()=>epoch,onHandoff:cid=>assignments.handoff(cid),canUnderstandImages:()=>modelConnections.status('qwen').configured,readKnowledgeImage:(imageId,aid)=>sizeCharts.readApprovedImage(imageId,aid)||readApprovedKnowledgeImage(db,imageId,aid),validateImagesForDelivery:(ids,aid)=>officialChartImages.validateForDelivery(ids,aid),canDeliverImage:(id,aid)=>officialChartImages.canDeliverImage(id,aid),canDeliverHuman:(cid,userId)=>{if(!access.configured())return true;const assigned=assignments.get(cid);return !!userId&&assigned.assigned_user_id===userId&&access.isMember(userId);},debounceMs:wechatDebounceMs,clock});
  const bulkAIReturn=createBulkAIReturn({db,assignments,conversationActivity,wechat,message,clock});
  const productDetails=createProductDetailsView({readProduct:(...args)=>wechat.readProduct(...args),fetchImpl,clock});
  const conversationSearch=createConversationSearch({db,buyerContext,assertMember:actor=>actor.legacyLocal&&!access.configured()||access.isMember(actor.id)});
  buyerContext.backfill();
  const aftersales=createAftersales({db,platformCall:wechat.platformCall,getBuyer:wechat.remote,isMember:access.isMember,assertAssignee:(cid,actor)=>assignments.assertCanHandle(cid,actor,{claimUnassigned:false})});
  const aftersaleAddresses=createAftersaleAddresses({platformCall:wechat.platformCall,getBuyer:wechat.remote});
  const aftersaleDetails=createAftersaleDetails({db,platformCall:wechat.platformCall,getBuyer:wechat.remote,isMember:access.isMember,clock,listEvidence:(...args)=>aftersaleEvidence.listVerified(...args),readPlatformEvidence:(...args)=>aftersalePlatformMedia.readVerified(...args),readReturnLogistics:(...args)=>aftersaleReturnLogistics.readVerified(...args)});
  const aftersaleEvidence=createAftersaleEvidence({db,getBuyer:wechat.remote,isMember:access.isMember,validateCase:aftersaleDetails.validateCase,assertAssignee:(cid,actor)=>assignments.assertCanHandle(cid,actor,{claimUnassigned:false}),clock});
  const aftersalePlatformMedia=createAftersalePlatformMedia({platformCall:wechat.platformCall,validateCase:aftersaleDetails.validateCase,assertCurrent:aftersaleDetails.assertCurrent,downloader:createAftersaleMediaDownloader({fetchImpl}),clock});
  const aftersaleReturnLogistics=createAftersaleReturnLogistics({db,platformCall:wechat.platformCall,validateCase:aftersaleDetails.validateCase,assertCurrent:aftersaleDetails.assertCurrent,clock});
  const orderNotes=createOrderNotes({db,platformCall:wechat.platformCall,getBuyer:wechat.remote,isMember:access.isMember,assertAssignee:(cid,actor)=>assignments.assertCanHandle(cid,actor,{claimUnassigned:false})});
  const orderLogistics=createOrderLogistics({db,platformCall:wechat.platformCall,getBuyer:wechat.remote,isMember:access.isMember,clock});
  const orderShippingAddress=createOrderShippingAddress({db,platformCall:wechat.platformCall,getBuyer:wechat.remote,isMember:access.isMember,clock});
  const inspectOrderDispatch=createOrderDispatchInspector({readProduct:(aid,pid)=>wechat.readProduct(aid,pid,{inventory:true}),readInventory:input=>kuaimaiInventory.prepare(input),getPolicy:()=>readSettings(db).merchantDispatchPolicy,clock});
  const aiLogistics=createAILogistics({logistics:orderLogistics,getBuyer:wechat.remote,inspectDispatch:inspectOrderDispatch,clock});
  const aiOrderPrice=createAIOrderPrice({logistics:orderLogistics,getBuyer:wechat.remote,platformCall:wechat.platformCall,clock});
  const aiOrderAddress=createAIOrderAddress({logistics:orderLogistics,getBuyer:wechat.remote,clock});
  const decorateConversations=rows=>agentProfiles.decorateConversations(readState.decorate(assignments.decorate(buyerContext.decorate(rows)))).map(c=>wechat.remote(c.id)?{...c,remotePlatform:'wechat'}:c);
  const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon'};
  const server=createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try{
      const host=req.headers.host||'';
      const localHost=/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
      if(!localHost&&host!==sharedUrl?.host)throw new AppError('仅允许本机或已配置的客服域名访问。',403);
      const expectedOrigin=localHost?`http://${host}`:sharedUrl.origin;
      if(req.headers.origin&&req.headers.origin!==expectedOrigin)throw new AppError('拒绝跨站请求。',403);
      const url=new URL(req.url,`http://${host}`), path=url.pathname;
      if(path==='/api/health'&&req.method==='GET')return json(res,{ok:true,app:'zhiyu-shop-support',version:appRelease.version,channelConnected:false,receptionPlanning:enableSemanticReception?'semantic-tools-v1':'legacy',humanLearning:enableHumanLearning?'auto-advisory-v1':'available',orderAddressGuidance:enableOrderAddressGuidance?'read-only-v1':'available',shippingAddressLookup:'manual-official-v1',receptionReasoning:enableAutonomousReception?'bounded-agent-v1':'available'});
      if(path.startsWith('/api/')){
        const supplied=Buffer.from(req.headers['x-local-token']||'');const expected=Buffer.from(token);
        if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw new AppError('页面会话已失效，请刷新页面。',403);
        const method=req.method;
        const loggingOut=path==='/api/access/logout'&&method==='POST'?access.session(req):null;
        if(await access.handle(req,res,{path,readBody:body,localTrusted:isTrustedLocalRequest(req),csrfValidated:true})){if(loggingOut&&access.isMember(loggingOut.id)&&!access.hasSessions(loggingOut.id))assignments.offline(loggingOut);return;}
        const actor=access.authorize(req,path);
        if(path==='/api/system/chat-retention-health'&&method==='GET'){
          if(actor.role!=='owner')throw new AppError('仅店主可查看自动清理状态。',403);
          const result=await chatRetentionHealth.read(),currentActor=access.authorize(req,path);
          if(currentActor.id!==actor.id||currentActor.role!=='owner')throw new AppError('登录身份已变化，请重新读取清理状态。',401);
          return json(res,result);
        }
        if(path==='/api/system/storage-health'&&method==='GET'){
          const result=await storageHealth.read(),currentActor=access.authorize(req,path);
          if(currentActor.id!==actor.id)throw new AppError('登录身份已变化，请重新读取服务器状态。',401);
          if(currentActor.role==='owner')return json(res,result);
          return json(res,{checkedAt:result.checkedAt,state:result.state,disk:{state:result.disk.state},backup:{state:result.backup.state},warnings:result.state==='ok'?[]:['存储或备份状态需要店主核对，请联系店主查看详情。']});
        }
        if(path==='/api/erp/kuaimai'&&method==='GET')return json(res,{...kuaimaiEmployee.status(),inventoryConnected:kuaimaiInventory.status().inventoryConnected});
        if(path==='/api/erp/kuaimai/config'&&method==='PUT'){
          if(!isTrustedLocalRequest(req)&&sharedUrl?.protocol!=='https:'){const error=new AppError('请在本机客服页面或已配置的 HTTPS 入口填写快麦授权。',403);error.code='ACCESS_FORBIDDEN';throw error;}
          const configured=await kuaimaiEmployee.configure(await body(req));kuaimaiInventory.invalidate(true);return json(res,configured);
        }
        if(path==='/api/erp/kuaimai/check'&&method==='POST')return json(res,await kuaimaiEmployee.check({repairEnvironment:true}));
        if(path==='/api/erp/kuaimai/warehouses'&&method==='GET')return json(res,await kuaimaiInventory.warehouses());
        if(path==='/api/erp/kuaimai/inventory'&&method==='GET')return json(res,kuaimaiInventory.status());
        if(path==='/api/erp/kuaimai/inventory'&&method==='PUT')return json(res,await kuaimaiInventory.configure(await body(req)));
        if(path==='/api/erp/kuaimai/inventory/test'&&method==='POST')return json(res,await kuaimaiInventory.test(await body(req)));
        if(path==='/api/bootstrap'&&method==='GET'){
          const state=workspaceRevision.capture(()=>{
          const state=snapshot(db);
          state.knowledgeImages=[...state.knowledgeImages,...sizeCharts.images()];
          const histories=new Map();
          for(const message of state.messages){if(!histories.has(message.conversation_id))histories.set(message.conversation_id,[]);histories.get(message.conversation_id).push(message);}
          state.messages=state.messages.map(m=>({...m,meta:enrichLegacyDeliveryMeta(m.meta,{message:m,history:histories.get(m.conversation_id),historyComplete:true})}));
          assignments.autoAssignPending(pendingHandoffs(state).map(c=>c.id));
          return {...state,appRelease,logisticsEnabled:true,trainingCoachEnabled:true,bulkAIReturnEnabled:true,currentActor:actor,agents:agentProfiles.decorateAgents(assignments.agents(actor)),conversations:decorateConversations(state.conversations),wechatConnections:wechat.list(),channels:CHANNELS,provider:provider()};
          });
          return await httpResponse.json(res,state,{acceptEncoding:req.headers['accept-encoding'],beforeSend:()=>{const current=access.authorize(req,path);if(current.id!==actor.id)throw new AppError('登录身份已变化，请刷新页面。',409);}});
        }
        if(path==='/api/workspace-status'&&method==='GET'){
          assignments.autoAssignPending();
          return json(res,{workspaceRevision:workspaceRevision.read({currentActor:actor,agents:agentProfiles.decorateAgents(assignments.agents(actor)),provider:provider(),appRelease}),appRelease});
        }
        if(path==='/api/tray-workspace-wake'&&method==='GET'){
          if(actor.legacyLocal)throw new AppError('请先登录客服工作台，再使用托盘提醒。',401);
          const values=url.searchParams.getAll('after');
          if(values.length>1)throw new AppError('托盘提醒版本无效，请重新连接。',400);
          const controller=new AbortController();
          const abort=()=>controller.abort();
          res.once('close',abort);
          if(res.destroyed)abort();
          try{
            const revision=await trayWorkspaceWake.wait({after:values[0]??null,actorId:actor.id,signal:controller.signal});
            if(res.destroyed||res.writableEnded)return;
            if(revision===null)throw new AppError('托盘提醒连接已结束。',503);
            const current=access.authorize(req,path);
            if(current.id!==actor.id||current.role!==actor.role)throw new AppError('登录身份已变化，请重新连接。',401);
            return json(res,{revision});
          }finally{res.off('close',abort);}
        }
        if(path==='/api/agents'&&method==='GET')return json(res,agentProfiles.decorateAgents(assignments.agents(actor)));
        if(path==='/api/conversations/search'&&method==='GET')return json(res,conversationSearch.search(actor,Object.fromEntries(url.searchParams)));
        const agentAvatarMatch=path.match(/^\/api\/agents\/([^/]+)\/avatar$/);
        if(agentAvatarMatch&&method==='GET')return json(res,agentProfiles.avatar(agentAvatarMatch[1],actor));
        if(agentAvatarMatch&&method==='PUT')return json(res,agentProfiles.save(agentAvatarMatch[1],(await body(req)).assetId,actor));
        if(path==='/api/agents/presence'&&method==='POST')return json(res,assignments.heartbeat(actor,await body(req)));
        const readMatch=path.match(/^\/api\/conversations\/([^/]+)\/read$/);
        if(readMatch&&method==='POST')return json(res,readState.mark(readMatch[1],actor,await body(req)));
        const avatarMatch=path.match(/^\/api\/conversations\/([^/]+)\/avatar$/);
        if(avatarMatch&&method==='GET')return json(res,buyerContext.avatar(avatarMatch[1]));
        if(avatarMatch&&method==='PUT'){const b=await body(req),cid=avatarMatch[1];let result;db.exec('BEGIN IMMEDIATE');try{if(actor.role!=='owner')assignments.assertCanHandle(cid,actor);result=buyerContext.saveAvatar(cid,b.assetId,actor);conversationActivity.record(cid,actor,{kind:'renamed'});db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}return json(res,result);}
        const activityMatch=path.match(/^\/api\/conversations\/([^/]+)\/activity$/);
        if(activityMatch&&method==='GET')return json(res,conversationActivity.list(activityMatch[1],actor));
        const assignmentMatch=path.match(/^\/api\/conversations\/([^/]+)\/assignment$/);
        if(assignmentMatch&&method==='POST'){
          const b=await body(req),cid=assignmentMatch[1],action=b?.action;
          if(action==='transfer'||action==='accept-transfer'){
            const current=access.authorize(req,path);
            if(current.id!==actor.id)throw new AppError('登录身份已变化，请刷新页面。',409);
            return json(res,action==='transfer'?assignments.transfer(cid,current,b):assignments.acceptTransfer(cid,current,b));
          }
          if(!['claim','release','assign'].includes(action))throw new AppError('请选择有效的会话分配操作。');
          const result=assignments[action](cid,actor,b);
          if(action==='release'||action==='assign')wechat.takeover(cid);
          return json(res,result);
        }
        const buyerMatch=path.match(/^\/api\/conversations\/([^/]+)\/buyer$/);
        if(buyerMatch&&method==='PUT'){const b=await body(req),cid=buyerMatch[1];let result;db.exec('BEGIN IMMEDIATE');try{if(actor.role!=='owner')assignments.assertCanHandle(cid,actor);result=buyerContext.save(cid,b.remark,actor);conversationActivity.record(cid,actor,{kind:'renamed'});db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}return json(res,result);}
        const buyerMessage=path.match(/^\/api\/conversations\/([^/]+)\/messages\/([^/]+)\/(media|card|retry|cancel-send)$/);
        if(buyerMessage){
          const [,cid,mid,op]=buyerMessage;
          if(op==='media'&&method==='GET')return json(res,await buyerMedia.read(cid,mid));
          if(op==='card'&&method==='GET'){
            const c=conversation(cid),m=db.prepare("SELECT meta FROM messages WHERE id=? AND conversation_id=? AND role='buyer'").get(mid,cid);if(!m)throw new AppError('只能查看当前买家会话中的卡片。',404);const meta=JSON.parse(m.meta),buyer=wechat.remote(cid);if(!buyer)throw new AppError('此会话尚未关联微信买家。',409);
            if(meta.msgType==='product_share'&&meta.productCard?.id){
              const card=await wechat.receivedCard(cid,mid);
              // Candidate gallery URLs are for server-side recognition. The
              // browser continues to load product images through its proxy.
              if(card.officialProductEvidence){const {chartImageCandidates,...visible}=card.officialProductEvidence;return json(res,{...card,officialProductEvidence:visible});}
              return json(res,card);
            }
            if(meta.remote===true&&meta.msgType==='order_share'&&meta.orderCard?.id){const result=await aftersales.lookup(cid,{orderId:meta.orderCard.id});return json(res,{type:'order',id:result.order.id,title:'买家订单',order:result.order,aftersales:result.aftersales});}
            throw new AppError('平台没有返回可查看的卡片编号。',404);
          }
          if(op==='retry'&&method==='POST'){if(conversation(cid).mode!=='human')throw new AppError('请先人工接管再重试。',409);let result;db.exec('BEGIN IMMEDIATE');try{assignments.assertCanHandle(cid,actor);result=wechat.retryMessage(cid,mid,{senderUserId:actor.legacyLocal?null:actor.id,senderName:actor.displayName});conversationActivity.record(cid,actor,{kind:'retry'});db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}return json(res,result);}
          if(op==='cancel-send'&&method==='POST'){
            if(conversation(cid).mode!=='human')throw new AppError('请先人工接管，再取消尚未发送的人工回复。',409);
            let result;db.exec('BEGIN IMMEDIATE');
            try{assignments.assertCanHandle(cid,actor);result=wechat.cancelMessage(cid,mid,actor);if(!result.alreadyCancelled)conversationActivity.record(cid,actor,{kind:'send-cancelled'});db.exec('COMMIT');}
            catch(error){db.exec('ROLLBACK');throw error;}
            return json(res,result);
          }
        }
        const buyerOrdersMatch=path.match(/^\/api\/conversations\/([^/]+)\/buyer-orders$/);
        if(buyerOrdersMatch){if(method!=='POST')throw new AppError('买家订单查询不支持此操作。',405);return json(res,await orderLogistics.discover(buyerOrdersMatch[1],await body(req),actor));}
        const logisticsMatch=path.match(/^\/api\/conversations\/([^/]+)\/logistics(?:\/(lookup))?$/);
        if(logisticsMatch){const [,cid,op]=logisticsMatch;if(!op&&method==='GET')return json(res,orderLogistics.list(cid,actor));if(op==='lookup'&&method==='POST')return json(res,await orderLogistics.lookup(cid,await body(req),actor));throw new AppError('物流查询不支持此操作。',405);}
        const shippingAddressMatch=path.match(/^\/api\/conversations\/([^/]+)\/shipping-address$/);
        if(shippingAddressMatch){
          if(method!=='POST')throw new AppError('请从订单详情点击查看收货信息。',405);
          const result=await orderShippingAddress.lookup(shippingAddressMatch[1],await body(req),actor);
          // Customer contact data must not leave a request whose login was
          // revoked while the platform lookup was in flight.
          const currentActor=access.authorize(req,path);
          if(currentActor.id!==actor.id)throw new AppError('登录身份已变化，请重新查询。',401);
          return json(res,result);
        }
        const orderNotesMatch=path.match(/^\/api\/conversations\/([^/]+)\/order-notes(?:\/(lookup|prepare|execute))?$/);
        if(orderNotesMatch){const [,cid,op]=orderNotesMatch;if(!op&&method==='GET')return json(res,orderNotes.list(cid,actor));if(!op&&method==='PUT')return json(res,await orderNotes.save(cid,await body(req),actor));if(method==='POST'){const b=await body(req);if(op==='lookup')return json(res,await orderNotes.lookup(cid,b,actor));if(op==='prepare')return json(res,await orderNotes.prepare(cid,b,actor));if(op==='execute')return json(res,await orderNotes.execute(cid,b,actor));}}
        const afterPlatformMatch=path.match(/^\/api\/conversations\/([^/]+)\/aftersales\/platform-media\/([^/]+)$/);
        if(afterPlatformMatch&&method==='GET'){
          const result=await aftersalePlatformMedia.read(afterPlatformMatch[1],afterPlatformMatch[2],actor);
          const latestActor=access.authorize(req,path);
          if(latestActor.id!==actor.id)throw new AppError('登录身份已变化，请重新加载平台凭证。',401);
          if(res.destroyed||res.writableEnded)return;
          const extension=({'video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm','image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'})[result.mimeType]||'bin';
          res.writeHead(200,{'Content-Type':result.mimeType,'Content-Length':result.bytes.length,'Cache-Control':'no-store','Content-Disposition':'inline; filename="wechat-aftersale-evidence.'+extension+'"'});
          return res.end(result.bytes);
        }
        const afterEvidenceMatch=path.match(/^\/api\/conversations\/([^/]+)\/aftersales\/evidence\/([^/]+)$/);
        if(afterEvidenceMatch&&method==='GET'){
          const result=await aftersaleEvidence.read(afterEvidenceMatch[1],afterEvidenceMatch[2],actor);
          const latestActor=access.authorize(req,path);
          if(latestActor.id!==actor.id)throw new AppError('登录身份已变化，请重新打开售后凭证。',401);
          return json(res,result);
        }
        const afterReturnMatch=path.match(/^\/api\/conversations\/([^/]+)\/aftersales\/return-logistics$/);
        if(afterReturnMatch&&method==='POST'){
          const input=await body(req,65536),latestActor=access.authorize(req,path);
          if(latestActor.id!==actor.id)throw new AppError('登录身份已变化，请重新读取退货物流。',401);
          const result=await aftersaleReturnLogistics.read(afterReturnMatch[1],input,latestActor);
          const responseActor=access.authorize(req,path);
          if(responseActor.id!==actor.id)throw new AppError('登录身份已变化，请重新读取退货物流。',401);
          return json(res,result);
        }
        const afterDetailsMatch=path.match(/^\/api\/conversations\/([^/]+)\/aftersales\/(details|evidence)$/);
        if(afterDetailsMatch&&method==='POST'){
          const [,cid,operation]=afterDetailsMatch;
          const input=await body(req,operation==='evidence'?42*1024*1024:65536);
          const latestActor=access.authorize(req,path);
          if(latestActor.id!==actor.id)throw new AppError('登录身份已变化，请重新打开售后详情。',401);
          const assertCurrent=()=>{const currentActor=access.authorize(req,path);if(currentActor.id!==actor.id)throw new AppError('登录身份已变化，请重新打开售后详情。',401);};
          const result=operation==='details'?await aftersaleDetails.read(cid,input,latestActor):{evidence:await aftersaleEvidence.upload(cid,input,latestActor,{assertCurrent})};
          const responseActor=access.authorize(req,path);
          if(responseActor.id!==actor.id)throw new AppError('登录身份已变化，请重新打开售后详情核对。',401);
          return json(res,result);
        }
        const afterMatch=path.match(/^\/api\/conversations\/([^/]+)\/aftersales(?:\/(lookup|prepare|execute|addresses|options))?$/);
        if(afterMatch?.[2]==='lookup'&&method==='POST'){
          const result=await aftersales.lookup(afterMatch[1],await body(req),actor);
          if(access.authorize(req,path).id!==actor.id)throw new AppError('登录身份已变化，请重新查询。',401);
          return json(res,result);
        }
        if(afterMatch){const [,cid,op]=afterMatch;if(!op&&method==='GET')return json(res,aftersales.list(cid,actor));if(op==='addresses'&&method==='GET'){aftersales.list(cid,actor);return json(res,await aftersaleAddresses(cid));}if(method==='POST'){const b=await body(req);if(op==='options')return json(res,await aftersales.options(cid,b,actor));if(op==='prepare'){if(conversation(cid).mode!=='human')throw new AppError('请先人工接管再准备售后操作。',409);assignments.assertCanHandle(cid,actor);return json(res,await aftersales.prepare(cid,b,actor));}if(op==='execute'){if(actor.role!=='owner')throw new AppError('退款、换货提交需店主确认。',403);return json(res,await aftersales.execute(cid,b,actor));}}}
        const thumbnailMatch=path.match(/^\/api\/wechat\/([^/]+)\/product-thumb\/([^/]+)$/);
        if(thumbnailMatch&&method==='GET'){
          const [,aid,pid]=thumbnailMatch;
          if(url.searchParams.get('format')!=='picker')return json(res,await wechat.catalog.thumbnail(aid,pid));
          const result=await wechat.catalog.pickerThumbnail(aid,pid);
          if(access.authorize(req,path).id!==actor.id)throw new AppError('登录身份已变化，请重新读取商品图片。',401);
          if(res.destroyed||res.writableEnded)return;
          res.writeHead(200,{'Content-Type':result.mimeType,'Content-Length':result.bytes.length,'Cache-Control':'private, no-store'});return res.end(result.bytes);
        }
        const productDetailMatch=path.match(/^\/api\/wechat\/([^/]+)\/product-details\/([^/]+)$/);
        if(productDetailMatch&&method==='GET'){const result=await productDetails.details(productDetailMatch[1],productDetailMatch[2]);access.authorize(req,path);return json(res,result);}
        const productStockStatusMatch=path.match(/^\/api\/wechat\/([^/]+)\/product-stock-status\/([^/]+)$/);
        if(productStockStatusMatch&&method==='GET'){
          const result=await productWarehouseStatus.read(productStockStatusMatch[1],productStockStatusMatch[2]);
          const currentActor=access.authorize(req,path);
          if(currentActor.id!==actor.id)throw new AppError('登录身份已变化，请重新读取商品库存。',401);
          return json(res,result);
        }
        const productImageMatch=path.match(/^\/api\/wechat\/([^/]+)\/product-image\/([^/]+)\/(main|detail)\/(\d+)$/);
        if(productImageMatch&&method==='GET'){
          const binary=url.searchParams.get('format')==='blob';
          const result=await productDetails[binary?'imageContent':'image'](productImageMatch[1],productImageMatch[2],productImageMatch[3],productImageMatch[4]);
          const latestActor=access.authorize(req,path);if(latestActor.id!==actor.id)throw new AppError('登录身份已变化，请重新读取商品图片。',401);
          if(!binary)return json(res,result);
          if(res.destroyed||res.writableEnded)return;
          res.writeHead(200,{'Content-Type':result.mimeType,'Content-Length':result.bytes.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});return res.end(result.bytes);
        }
        const catalogMatch=path.match(/^\/api\/wechat\/([^/]+)\/(catalog|catalog-sync)$/);
        if(catalogMatch){if(catalogMatch[2]==='catalog'&&method==='GET'){const result=wechat.catalog.read(catalogMatch[1]);return json(res,result.sync.status==='error'?result:wechat.catalog.start(catalogMatch[1]));}if(catalogMatch[2]==='catalog-sync'&&method==='POST'){const b=await body(req);return json(res,wechat.catalog.start(catalogMatch[1],{refresh:b.refresh===true}));}}
        if(path==='/api/speech/transcribe'&&method==='POST')return json(res,await speech.transcribe((await body(req)).assetId));
        if(path==='/api/speech/synthesize'&&method==='POST')return json(res,await speech.synthesize((await body(req)).text),201);
        const wechatMatch=path.match(/^\/api\/wechat\/([^/]+)\/(setup|config|keys|managed-options|check|relay-check|enabled|sync|products|product-check)$/);
        if(wechatMatch){
          const aid=wechatMatch[1],operation=wechatMatch[2];
          if(operation==='products'&&method==='GET')return json(res,await wechat.listProducts(aid,url.searchParams.get('nextKey')||''));
          if(operation==='product-check'&&method==='POST')return json(res,await wechat.verifyProduct(aid,(await body(req)).productId));
          if(operation==='setup'&&method==='POST')return json(res,wechat.setup(aid));
          if(operation==='managed-options'&&method==='POST'){
            if(actor.role!=='owner')throw new AppError('仅店主可选择本服务器接入。',403);
            const result=await wechat.managedOptions(aid),currentActor=access.authorize(req,path);
            if(currentActor.id!==actor.id||currentActor.role!=='owner')throw new AppError('登录身份已变化，请重新选择接入方式。',401);
            return json(res,result);
          }
          if(operation==='config'&&method==='GET')return json(res,wechat.describe(aid));
          if(operation==='config'&&method==='PUT')return json(res,wechat.save(aid,await body(req)));
          if(operation==='keys'&&method==='PUT')return json(res,wechat.setServerTokens(aid,await body(req)));
          if(operation==='check'&&method==='POST')return json(res,await wechat.check(aid));
          if(operation==='relay-check'&&method==='POST')return json(res,await wechat.checkRelay(aid));
          if(operation==='enabled'&&method==='POST')return json(res,wechat.enable(aid,(await body(req)).enabled));
          if(operation==='sync'&&method==='POST'){wechat.describe(aid);await wechat.sync();return json(res,wechat.describe(aid));}
          throw new AppError('不支持的连接操作。',405);
        }
        if(path==='/api/accounts'&&method==='POST'){
          const b=await body(req),time=now();
          if(!CHANNELS.some(channel=>channel.id===b.platform))throw new AppError('请选择支持的平台。');
          const aid=id();
          db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)')
            .run(aid,b.platform,string(b.name,'店铺名称',80),string(b.externalId||'','平台店铺编号',100,false),string(b.notes||'','接入备注',1000,false),time,time);
          event(db,'channel','登记店铺，等待平台授权与消息权限验证');
          return json(res,{id:aid,status:'pending_authorization'},201);
        }
        const accountMatch=path.match(/^\/api\/accounts\/([^/]+)$/);
        if(accountMatch&&method==='PUT'){
          const b=await body(req),aid=accountId(accountMatch[1]);
          db.prepare('UPDATE channel_accounts SET name=?,external_id=?,notes=?,updated_at=? WHERE id=?')
            .run(string(b.name,'店铺名称',80),string(b.externalId||'','平台店铺编号',100,false),string(b.notes||'','接入备注',1000,false),now(),aid);
          return json(res,{ok:true,status:'pending_authorization'});
        }
        if(path==='/api/training/human-learning'&&method==='GET')return json(res,humanLearning.list(actor,Object.fromEntries(url.searchParams)));
        if(path==='/api/training/human-learning/config'&&method==='PUT'){const result=humanLearning.configure(await body(req),actor);epoch++;return json(res,result);}
        if(path==='/api/training/human-learning/process'&&method==='POST')return json(res,await humanLearning.process(actor));
        const learningEntry=path.match(/^\/api\/training\/human-learning\/entries\/([^/]+)$/);
        if(learningEntry&&method==='PUT'){const result=humanLearning.review(learningEntry[1],await body(req),actor);epoch++;return json(res,result);}
        if(learningEntry&&method==='DELETE'){const result=humanLearning.remove(learningEntry[1],actor);epoch++;return json(res,result);}
        if(path==='/api/training/experience'&&method==='GET')return json(res,trainingExperience.export(Object.fromEntries(url.searchParams),actor));
        if(path==='/api/training/maintenance'&&method==='GET')return json(res,trainingDiagnostics.read(actor));
        if(path==='/api/training/code-repairs'&&method==='GET')return json(res,await codeRepairs.list(actor));
        if(path==='/api/training/code-repairs'&&method==='POST')return json(res,await codeRepairs.create(await body(req),actor),201);
        const codeRepairMatch=path.match(/^\/api\/training\/code-repairs\/([^/]+)(?:\/(generate|apply|rollback))?$/);
        if(codeRepairMatch){const[,rid,operation]=codeRepairMatch;
          if(!operation&&method==='GET')return json(res,await codeRepairs.get(rid,actor));
          if(operation&&method==='POST')return json(res,await codeRepairs[operation](rid,await body(req),actor),operation==='generate'?202:200);
        }
        if(path==='/api/training/repairs/sources'&&method==='GET')return json(res,trainingRepairs.sources(actor,url.searchParams));
        if(path==='/api/training/repairs'&&method==='GET')return json(res,trainingRepairs.list(actor,url.searchParams));
        if(path==='/api/training/repairs'&&method==='POST')return json(res,trainingRepairs.create(await body(req),actor),201);
        const repairMatch=path.match(/^\/api\/training\/repairs\/([^/]+)(?:\/(analyze|test))?$/);
        if(repairMatch){const [,rid,operation]=repairMatch;
          if(!operation&&method==='GET')return json(res,trainingRepairs.get(rid,actor));
          if(operation==='analyze'&&method==='POST')return json(res,await trainingRepairs.analyze(rid,await body(req),actor));
          if(operation==='test'&&method==='POST')return json(res,await trainingRepairs.test(rid,await body(req),actor));
        }
        if(path==='/api/training/coach/sessions'&&method==='GET')return json(res,trainingCoach.listSessions(actor));
        if(path==='/api/training/coach/sessions'&&method==='POST')return json(res,trainingCoach.createSession(await body(req),actor),201);
        const coachAttachmentMatch=path.match(/^\/api\/training\/coach\/sessions\/([^/]+)\/attachments(?:\/([^/]+)(?:\/(content|retry))?)?$/);
        if(coachAttachmentMatch){const [,sid,aid,operation]=coachAttachmentMatch;
          if(!aid&&method==='POST'){trainingCoach.readSession(sid,actor);return json(res,await trainingAttachments.save(sid,{name:url.searchParams.get('name'),mimeType:url.searchParams.get('mimeType')||req.headers['content-type']},await binaryBody(req,MAX_TRAINING_ATTACHMENT_BYTES),actor),201);}
          if(aid&&!operation&&method==='GET')return json(res,trainingAttachments.get(sid,aid,actor));
          if(aid&&!operation&&method==='DELETE')return json(res,trainingAttachments.remove(sid,aid,actor));
          if(aid&&operation==='retry'&&method==='POST')return json(res,await trainingAttachments.retry(sid,aid,actor));
          if(aid&&operation==='content'&&method==='GET'){
            const file=trainingAttachments.read(sid,aid,actor);
            res.writeHead(200,{'Content-Type':file.mimeType,'Content-Length':file.bytes.length,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.end(file.bytes);return;
          }
        }
        const coachSessionMatch=path.match(/^\/api\/training\/coach\/sessions\/([^/]+)(?:\/(messages))?$/);
        if(coachSessionMatch){const [,sid,op]=coachSessionMatch;
          if(!op&&method==='GET')return json(res,trainingCoach.readSession(sid,actor));
          if(op==='messages'&&method==='POST')return json(res,await trainingCoach.sendMessage(sid,await body(req),actor));
        }
        if(path==='/api/training/coach/rules'&&method==='GET')return json(res,trainingCoach.listRules(actor,url.searchParams));
        if(path==='/api/training/coach/rules'&&method==='POST'){
          const result=trainingCoach.createRule(await body(req),actor);epoch++;event(db,'training','新增店主训练约定');return json(res,result,201);
        }
        const coachRuleMatch=path.match(/^\/api\/training\/coach\/rules\/([^/]+)$/);
        if(coachRuleMatch&&method==='PUT'){
          const result=trainingCoach.saveRule(coachRuleMatch[1],await body(req),actor);epoch++;event(db,'training','保存店主训练约定及启用状态');return json(res,result);
        }
        if(path==='/api/training/samples'&&method==='GET')return json(res,trainingList(db,url.searchParams));
        if(path==='/api/training/samples'&&method==='POST'){
          const b=await body(req),result=importTraining(db,{filename:'回复动作示范.json',platform:'other',accountId:b.accountId,productId:b.productId,text:JSON.stringify([{question:b.question,answer:b.answer}])});
          const sample=db.prepare('SELECT id FROM training_samples WHERE batch_id=? ORDER BY rowid DESC LIMIT 1').get(result.id);
          if(!sample)throw new AppError('该问答已存在，请在样本中编辑。',409);
          updateTraining(db,[{...b,id:sample.id}]);epoch++;
          return json(res,{id:sample.id},201);
        }
        if(path==='/api/training/import'&&method==='POST'){
          const result=importTraining(db,await body(req,12*1024*1024));
          event(db,'training',result.reused?'识别到已导入的对话批次':'导入真实对话训练样本，等待审核');
          return json(res,result,201);
        }
        const trainingMatch=path.match(/^\/api\/training\/samples\/([^/]+)$/);
        if(trainingMatch&&method==='PUT'){
          const result=updateTraining(db,[{...await body(req),id:trainingMatch[1]}]);
          epoch++;event(db,'training','保存训练样本审核状态');
          return json(res,result);
        }
        if(path==='/api/training/review'&&method==='POST'){
          const b=await body(req);
          if(!Array.isArray(b.ids)||!['approved','paused','draft'].includes(b.status))throw new AppError('请选择样本及审核状态。');
          const result=updateTraining(db,b.ids.map(id=>({id,status:b.status})));
          epoch++;event(db,'training','批量更新训练样本状态');
          return json(res,result);
        }
        if(path==='/api/training/export'&&method==='GET'){
          res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Content-Disposition':'attachment; filename="customer-service-training.jsonl"','Cache-Control':'no-store'});
          Readable.from(exportTraining(db)).on('error',()=>res.destroy()).pipe(res);
          return;
        }
        if(path==='/api/chat-images'&&method==='GET')return json(res,chatMedia.stickers());
        if(path==='/api/chat-assets'&&method==='GET')return json(res,chatMedia.library());
        if(path==='/api/chat-assets/upload'&&method==='POST'){
          const kind=url.searchParams.get('kind')||'image';
          if(!['image','video','file','audio'].includes(kind))throw new AppError('附件类型不正确。');
          const sticker=url.searchParams.get('isSticker');
          if(sticker!==null&&!['true','false'].includes(sticker))throw new AppError('表情包类型无效。');
          const input={kind,name:url.searchParams.get('name'),mimeType:url.searchParams.get('mimeType')||undefined,isSticker:sticker==='true'};
          return json(res,chatMedia.saveBytes(input,await binaryBody(req,chatAssetLimit(kind))),201);
        }
        if(path==='/api/chat-assets'&&method==='POST')return json(res,chatMedia.saveAsset(await body(req,Math.ceil(MAX_CHAT_ASSET_BYTES/3)*4+4096)),201);
        if(path==='/api/chat-images'&&method==='POST')return json(res,chatMedia.save(await body(req,Math.ceil(MAX_CHAT_IMAGE_BYTES/3)*4+4096)),201);
        const chatContentMatch=path.match(/^\/api\/chat-assets\/([^/]+)\/content$/);
        if(chatContentMatch&&method==='GET'){
          const asset=chatMedia.readBytes(chatContentMatch[1]);
          res.writeHead(200,{'Content-Type':asset.mimeType,'Content-Length':asset.bytes.length,'Cache-Control':'no-store','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(asset.name)}`});
          return res.end(asset.bytes);
        }
        const chatImageMatch=path.match(/^\/api\/(?:chat-images|chat-assets)\/([^/]+)$/);
        if(chatImageMatch&&method==='GET')return json(res,chatMedia.read(chatImageMatch[1]));
        if(path==='/api/size-charts/extract'&&method==='POST'){
          if(pending.size>=2)throw new AppError('已有两次识别或测试在进行，请稍后重试。',429);
          const b=await body(req,Math.ceil(MAX_SIZE_CHART_BYTES/3)*4+16384),requestId=id(),startEpoch=epoch;
          pending.add(requestId);
          try{
            const result=await extractSizeChart(b);
            if(startEpoch!==epoch)throw new AppError('商品资料或模型设置已变更，请重新识别。',409);
            return json(res,result);
          }finally{pending.delete(requestId);}
        }
        if(path==='/api/size-charts'&&method==='POST'){
          const result=sizeCharts.create(await body(req,Math.ceil(MAX_SIZE_CHART_BYTES/3)*4+32768));
          epoch++;event(db,'knowledge',result.status==='approved'?'核对并审核商品尺码表':'添加待审核商品尺码表');
          return json(res,result,201);
        }
        const imageMatch=path.match(/^\/api\/knowledge-images\/([^/]+)$/);
        if(imageMatch&&method==='GET'){
          const stored=db.prepare('SELECT caption,image FROM knowledge_images WHERE id=?').get(imageMatch[1]);
          if(!stored){const chart=sizeCharts.readImage(imageMatch[1]);if(chart)return json(res,chart);throw new AppError('资料图片不存在。',404);}
          return json(res,{caption:stored.caption,mimeType:'image/png',data:Buffer.from(stored.image).toString('base64')});
        }
        const addImage=path.match(/^\/api\/knowledge\/([^/]+)\/images$/);
        if(addImage&&method==='POST'){
          const b=await body(req);
          if(!db.prepare("SELECT id FROM knowledge WHERE id=? AND status!='archived'").get(addImage[1]))throw new AppError('资料不存在。',404);
          if(sizeCharts.isSizeChart(addImage[1]))throw new AppError('尺码表图片需与转写文字一起重新核对，请使用“添加尺码表”创建新资料。',409);
          const caption=string(b.caption,'图片说明',100);
          if(typeof b.data!=='string'||b.data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(b.data))throw new AppError('请提供有效的 PNG 图片。');
          const bytes=Buffer.from(b.data,'base64');
          const signature=Buffer.from([137,80,78,71,13,10,26,10]);
          if(bytes.length<33||bytes.length>40960||bytes.toString('base64')!==b.data||!bytes.subarray(0,8).equals(signature)||bytes.toString('ascii',12,16)!=='IHDR'){
            throw new AppError('请使用不超过40KB的PNG资料图片。');
          }
          const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
          if(!width||!height||width>2000||height>2000)throw new AppError('图片尺寸须在2000像素以内。');
          const imageId=id();
          db.prepare('INSERT INTO knowledge_images VALUES (?,?,?,?,?)').run(imageId,addImage[1],caption,bytes,now());
          epoch++;event(db,'knowledge','添加商品资料图片');return json(res,{id:imageId},201);
        }
        if(path==='/api/fixed-replies'&&method==='POST'){
          const input=await body(req),b=validateFixed(input),rid=id(),t=now();
          duplicateContent.assert({kind:'fixed',input});
          db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(rid,JSON.stringify(b.keywords),b.reply,b.matchMode,b.enabled?1:0,t,t);
          epoch++;event(db,'fixed-reply','新增固定回答');return json(res,{id:rid},201);
        }
        const fixedMatch=path.match(/^\/api\/fixed-replies\/([^/]+)$/);
        if(fixedMatch&&method==='PUT'){
          if(!db.prepare('SELECT id FROM fixed_replies WHERE id=?').get(fixedMatch[1]))throw new AppError('固定回答不存在。',404);
          const input=await body(req),b=validateFixed(input,fixedMatch[1]);
          duplicateContent.assert({kind:'fixed',input,existingId:fixedMatch[1]});
          db.prepare('UPDATE fixed_replies SET keywords=?,reply=?,match_mode=?,enabled=?,updated_at=? WHERE id=?').run(JSON.stringify(b.keywords),b.reply,b.matchMode,b.enabled?1:0,now(),fixedMatch[1]);
          epoch++;event(db,'fixed-reply',b.enabled?'保存并启用固定回答':'暂停固定回答');return json(res,{ok:true});
        }
        if(fixedMatch&&method==='DELETE'){
          const rid=fixedMatch[1];
          if(!db.prepare('SELECT id FROM fixed_replies WHERE id=?').get(rid))throw new AppError('固定回答不存在或已删除。',404);
          db.exec('BEGIN IMMEDIATE');
          try{
            db.prepare('INSERT INTO fixed_replies_trash SELECT *,? FROM fixed_replies WHERE id=?').run(now(),rid);
            db.prepare('DELETE FROM fixed_replies WHERE id=?').run(rid);
            event(db,'fixed-reply','删除固定回答，可在已删除列表恢复');
            db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error;}
          epoch++;return json(res,{ok:true});
        }
        const restoreFixed=path.match(/^\/api\/fixed-replies\/([^/]+)\/restore$/);
        if(restoreFixed&&method==='POST'){
          const rid=restoreFixed[1];
          if(!db.prepare('SELECT id FROM fixed_replies_trash WHERE id=?').get(rid))throw new AppError('没有找到已删除的固定回答，可能已恢复。',404);
          if(db.prepare('SELECT id FROM fixed_replies WHERE id=?').get(rid))throw new AppError('此回答已存在，恢复操作未覆盖现有内容。',409);
          db.exec('BEGIN IMMEDIATE');
          try{
            // Restore paused so a reused keyword cannot silently create competing answers.
            db.prepare('INSERT INTO fixed_replies (id,keywords,reply,match_mode,enabled,created_at,updated_at) SELECT id,keywords,reply,match_mode,0,created_at,? FROM fixed_replies_trash WHERE id=?').run(now(),rid);
            db.prepare('DELETE FROM fixed_replies_trash WHERE id=?').run(rid);
            event(db,'fixed-reply','恢复固定回答为暂停状态');
            db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error;}
          epoch++;return json(res,{ok:true});
        }
        if(path==='/api/model/key'&&method==='POST'){
          const b=await body(req),vendor=b.provider??selectedProvider();
          if(!Object.hasOwn(b,'apiKey'))throw new AppError('请填写密钥或明确清除连接。');
          const change=modelConnections.prepare(vendor,b);change.persist();change.activate();
          epoch++;event(db,'model',b.apiKey?'更新模型服务商连接配置':'清除指定模型服务商连接');return json(res,{provider:provider()});
        }
        if(path==='/api/model-config'&&method==='PUT'){
          const b=await body(req),s=updatedModelSettings(readSettings(db),b),change=modelConnections.prepare(s.provider,b);
          db.exec('BEGIN IMMEDIATE');
          try{db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(s));change.persist();db.exec('COMMIT');}
          catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
          change.activate();epoch++;event(db,'model','保存模型服务商、型号与回复设置');return json(res,{settings:s,provider:provider()});
        }
        if(path==='/api/settings'&&method==='PATCH'){
          const b=await body(req),s=updatedModelSettings(readSettings(db),b);
          if('storeName'in b)s.storeName=string(b.storeName,'店铺名称',60);
          if('brandTone'in b)s.brandTone=string(b.brandTone,'回复风格',300);
          if('shortReplies'in b)s.shortReplies=bool(b.shortReplies);
          if('voiceReplies'in b)s.voiceReplies=bool(b.voiceReplies);
          if('transferOnComplaint'in b)s.transferOnComplaint=bool(b.transferOnComplaint);
          // Missing evidence and dangerous actions always remain protected by the backend.
          db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(s));epoch++;event(db,'settings','更新了接待规则或模型设置');return json(res,{settings:s});
        }
        if(path==='/api/products'&&method==='POST'){
          const b=await body(req),pid=id(),t=now();
          db.prepare('INSERT INTO products (id,title,category,sku,status,created_at,updated_at,doudian_id) VALUES (?,?,?,?,?,?,?,?)')
            .run(pid,string(b.title,'商品名称',100),string(b.category||'女装','品类',30),string(b.sku||'','款号',60,false),'active',t,t,doudianId(b.doudianId,pid));
          epoch++;event(db,'product','新增商品');return json(res,{id:pid},201);
        }
        let m=path.match(/^\/api\/products\/([^/]+)$/);
        if(m&&['PUT','DELETE'].includes(method)){
          if(method==='DELETE')db.prepare("UPDATE products SET status='archived',updated_at=? WHERE id=?").run(now(),productId(m[1]));
          else{
            const b=await body(req);
            const pid=productId(m[1]);
            const externalId='doudianId' in b?doudianId(b.doudianId,pid):db.prepare('SELECT doudian_id FROM products WHERE id=?').get(pid).doudian_id;
            db.prepare('UPDATE products SET title=?,category=?,sku=?,updated_at=?,doudian_id=? WHERE id=?')
              .run(string(b.title,'商品名称',100),string(b.category||'女装','品类',30),string(b.sku||'','款号',60,false),now(),externalId,pid);
          }
          epoch++;event(db,'product',method==='DELETE'?'归档商品':'更新商品');return json(res,{ok:true});
        }
        if(path==='/api/knowledge'&&method==='POST'){
          const b=await body(req),kid=id(),t=now();db.exec('BEGIN IMMEDIATE');
          try{
            const values=[kid,productId(b.productId),string(b.title,'资料标题',100),string(b.body,'资料正文',6000),string(b.kind||'常见问答','资料类型',30),status(b.status||'draft'),t,t];
            validateKnowledgeScope(db,b);duplicateContent.assert({kind:'knowledge',input:b});
            db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(...values);saveKnowledgeScope(db,kid,b);db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error;}
          epoch++;event(db,'knowledge','新增商品知识');return json(res,{id:kid},201);
        }
        m=path.match(/^\/api\/knowledge\/([^/]+)$/);
        if(m&&['PUT','DELETE'].includes(method)){
          if(!db.prepare("SELECT id FROM knowledge WHERE id=? AND status!='archived'").get(m[1]))throw new AppError('资料不存在。',404);
          if(db.prepare('SELECT id FROM training_samples WHERE knowledge_id=?').get(m[1]))throw new AppError('请从“AI 训练”入口编辑或暂停这条训练问答。',409);
          if(db.prepare('SELECT id FROM training_coach_rules WHERE knowledge_id=?').get(m[1]))throw new AppError('请从“AI训练 → 对话教AI”编辑或暂停这条训练约定。',409);
          if(method==='DELETE')db.prepare("UPDATE knowledge SET status='archived',updated_at=? WHERE id=?").run(now(),m[1]);
          else{const b=await body(req);sizeCharts.validateKnowledgeUpdate(m[1],b);db.exec('BEGIN IMMEDIATE');try{
            const values=[productId(b.productId),string(b.title,'资料标题',100),string(b.body,'资料正文',6000),string(b.kind||'常见问答','资料类型',30),status(b.status),now(),m[1]];
            validateKnowledgeScope(db,b,getKnowledgeScope(db,m[1]));duplicateContent.assert({kind:'knowledge',input:b,existingId:m[1]});
            db.prepare('UPDATE knowledge SET product_id=?,title=?,body=?,kind=?,status=?,updated_at=? WHERE id=?').run(...values);saveKnowledgeScope(db,m[1],b);db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error;}}
          epoch++;event(db,'knowledge',method==='DELETE'?'归档知识条目':'更新并保存知识条目');return json(res,{ok:true});
        }
        m=path.match(/^\/api\/seats\/([^/]+)$/);
        if(m&&method==='PATCH'){
          const b=await body(req);if(!db.prepare('SELECT id FROM seats WHERE id=?').get(m[1]))throw new AppError('席位不存在。',404);
          db.prepare('UPDATE seats SET enabled=? WHERE id=?').run(bool(b.enabled)?1:0,m[1]);
          db.prepare('UPDATE conversations SET version=version+1 WHERE seat_id=?').run(m[1]);event(db,'seat',b.enabled?'开启本地席位测试':'暂停本地席位测试');return json(res,{ok:true});
        }
        if(path==='/api/conversations/return-all-to-ai'){
          if(method!=='POST')throw new AppError('批量交回 AI 仅支持提交操作。',405);
          return json(res,bulkAIReturn.returnAll(actor,await body(req)));
        }
        if(path==='/api/conversations'&&method==='POST'){
          const b=await body(req),cid=id();string(b.seatId,'客服席位编号',100);if(!db.prepare('SELECT id FROM seats WHERE id=?').get(b.seatId))throw new AppError('请选择客服席位。');
          const aid=accountId(b.accountId);
          db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,string(b.buyer||'模拟买家','买家标签',60),productId(b.productId),b.seatId,'ai',0,now());
          if(aid)db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,aid);
          event(db,'conversation','创建本地测试会话');return json(res,{id:cid},201);
        }
        m=path.match(/^\/api\/conversations\/([^/]+)\/(messages|takeover|preview)$/);
        if(m&&method==='POST'){
          const cid=m[1],operation=m[2];
          if(operation==='messages'){
            const b=await body(req);if(!['buyer','human'].includes(b.role))throw new AppError('不支持的消息角色。');
            const c=conversation(cid);
            if(b.role==='human'&&c.mode!=='human')throw new AppError('请先接管该测试会话。',409);
            const images=chatMedia.select(b.assetIds??b.imageIds,{mixed:!!b.assetIds});
            if(wechat.remote(cid)&&images.some(asset=>asset.bytes>WECHAT_MEDIA_BYTES))throw new AppError('微信平台每个附件最大30MB，请压缩后再发送；大文件仍保留在本地资料库。',413);
            const quote=messageQuote(db,cid,b.quoteId);
            const productCard=b.productCardId?await wechat.verifyProduct(c.account_id,b.productCardId):null;
            if(b.role==='human'&&conversation(cid).mode!=='human')throw new AppError('会话接待状态已改变，本次回复未发送。',409);
            if((quote||productCard)&&b.role!=='human')throw new AppError('请先人工接管，再引用消息或发送商品卡片。',409);
            if(images.length+(productCard?1:0)>4)throw new AppError('每条回复最多4个附件或商品卡片。');
            if(images.length&&b.role!=='human')throw new AppError('请先人工接管，再发送图片或表情包。',409);
            const text=string(b.body??'','消息',2000,!images.length&&!productCard);
            if(b.role==='human')assignments.assertCanHandle(cid,actor);
            const replyMeta={...(images.length?{images}:{}),...(quote?{quote}:{}),...(productCard?{productCard}:{}),...(b.role==='human'?{senderUserId:actor.legacyLocal?null:actor.id,senderName:actor.displayName}:{})};
            if(wechat.remote(cid)){
              if(b.role!=='human')throw new AppError('真实买家消息由微信回调接收，不能在此模拟发送。',409);
              const mid=wechat.enqueue(cid,'human',text,replyMeta);return json(res,{ok:true,queued:true,id:mid});
            }
            const buyerHistory=db.prepare('SELECT role,body,meta FROM messages WHERE conversation_id=? ORDER BY rowid').all(cid);
            const receptionHistory=receptionTopicHistory(text,buyerHistory,{accountId:c.account_id,mode:c.mode});
            const category=b.role==='buyer'&&c.mode!=='human'?(immediateHandoffCategory(text,receptionHistory)||pendingRequiredCategory(cid,{question:text,accountId:c.account_id,mode:c.mode})||(!postPurchaseSizingQuestion(text,receptionHistory)&&!db.prepare('SELECT 1 FROM fixed_replies WHERE enabled=1 LIMIT 1').get()&&!db.prepare("SELECT 1 FROM knowledge WHERE status='approved' LIMIT 1").get()?requiredHandoffCategory(text,receptionHistory):null)):null;
            db.exec('BEGIN IMMEDIATE');
            try{
              const productMatch=b.role==='buyer'?matchProductReference(db,text):null;
              const mid=message(cid,b.role,text,{...(productMatch?{productMatch}:{}),...replyMeta});
              if(category){
                const result={...handoff(category),handoffBlocking:true};
                message(cid,'assistant',result.reply,{...result,replyTo:mid});
                event(db,'handoff','先保存等候提示，再加入人工待办');
              }
              if(productMatch){
                db.prepare('UPDATE conversations SET product_id=?,version=version+1 WHERE id=?').run(productMatch.productId??null,cid);
              }else{
                touch(cid);
              }
              db.exec('COMMIT');
            }catch(error){
              db.exec('ROLLBACK');
              throw error;
            }
            return json(res,{ok:true,waitingReplySent:!!category});
          }
          const c=conversation(cid);
          if(operation==='takeover'){
            const b=await body(req);if(!['human','ai'].includes(b.mode))throw new AppError('接管状态无效。');
            db.exec('BEGIN IMMEDIATE');try{if(b.mode==='human')assignments.assertCanHandle(cid,actor);else assignments.complete(cid,actor);db.prepare('UPDATE conversations SET mode=?,version=version+1 WHERE id=?').run(b.mode,cid);conversationActivity.record(cid,actor,{kind:b.mode==='human'?'takeover':'returned-to-ai'});db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
            wechat.takeover(cid);
            const mid=message(cid,'system',b.mode==='human'?'人工已接管；尚未完成的 AI 草稿将被丢弃。':wechat.remote(cid)?'已交回 AI；从下一条买家消息开始自动接待。':'已交回 AI 测试模式。');
            const updated=db.prepare('SELECT c.*,ca.account_id FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id WHERE c.id=?').get(cid),saved=db.prepare('SELECT * FROM messages WHERE id=? AND conversation_id=?').get(mid,cid);
            return json(res,{ok:true,conversationReceipt:{conversation:decorateConversations([updated])[0],message:{...saved,meta:JSON.parse(saved.meta)}}});
          }
          if(wechat.remote(cid))throw new AppError('真实会话由服务端自动接待；需要人工回复时请先接管。',409);
          if(c.mode==='human'||!c.enabled)throw new AppError('会话已由人工接管，或席位已暂停。',409);
          if(pending.has(cid))throw new AppError('该会话正在生成草稿，请稍候。',409);
          if(pending.size>=2)throw new AppError('已有两次测试在进行，请稍后重试。',429);
          const allMessages=db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid').all(cid);
          const history=allMessages.filter(message=>['buyer','human','assistant'].includes(message.role));
          const last=history.filter(x=>x.role==='buyer').at(-1);if(!last)throw new AppError('先输入一条模拟买家消息。');
          const existing=db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);
          if(existing&&JSON.parse(existing.meta).replyTo===last.id)throw new AppError('这条买家消息已有草稿，请输入新的测试消息。',409);
          if(history.at(-1)?.role==='human')throw new AppError('人工已记录回复，请添加新的买家消息后再测试。',409);
          const startEpoch=epoch;pending.add(cid);
          try{
            const result=await preview({question:last.body,fallbackProductId:c.product_id,history:allMessages.filter(x=>x.id!==last.id),currentMessages:[last],conversationId:cid,requiredCategory:pendingRequiredCategory(cid,{question:last.body,currentMessages:[last],accountId:c.account_id,mode:c.mode}),accountId:c.account_id});
            const current=conversation(cid);
            if(current.mode!=='ai'||!current.enabled||current.version!==c.version||startEpoch!==epoch)throw new AppError('会话或资料已变更，本次过期草稿已丢弃。',409);
            message(cid,'assistant',result.reply,{...result,...(result.quoteLatest?{quote:messageQuote(db,cid,last.id)}:{}),replyTo:last.id});touch(cid);event(db,'preview',result.mode==='model'?'完成一次真实模型草稿测试':result.mode==='fixed-ai'?'完成一次 AI 同类话术匹配（有模型用量）':result.mode==='fixed'?'完成一次固定回答测试':'完成一次本地规则或资料检索');return json(res,result);
          }finally{pending.delete(cid);}
        }
        if(path==='/api/preview'&&method==='POST'){
          if(pending.size>=2)throw new AppError('已有两次测试在进行，请稍后重试。',429);
          const b=await body(req),requestId=id(),startEpoch=epoch;pending.add(requestId);
          try{
            const result=await preview({question:string(b.question,'测试问题',2000),fallbackProductId:productId(b.productId),accountId:accountId(b.accountId)});
            if(startEpoch!==epoch)throw new AppError('商品资料或规则已更新，请重新生成草稿。',409);
            event(db,'preview',result.mode==='model'?'完成一次真实模型草稿测试':result.mode==='fixed-ai'?'完成一次 AI 同类话术匹配（有模型用量）':result.mode==='fixed'?'完成一次固定回答测试':'完成一次本地规则或资料检索');return json(res,result);
          }finally{pending.delete(requestId);}
        }
        throw new AppError('未找到这个接口。',404);
      }
      if(req.method!=='GET')throw new AppError('不支持的请求方式。',405);
      const root=resolve(distPath),requested=path==='/'?'index.html':decodeURIComponent(path).replace(/^\/+/,''),file=resolve(root,requested);
      if(!file.startsWith(root+sep))throw new AppError('路径无效。',403);
      let content;try{content=await readFile(file);}catch{throw new AppError('页面尚未构建，请先运行 npm run build。',404);}
      if(extname(file)==='.html')content=content.toString().replace('__LOCAL_TOKEN__',token);
      if(['.js','.css'].includes(extname(file)))return await httpResponse.asset(res,content,{acceptEncoding:req.headers['accept-encoding'],contentType:mime[extname(file)],cacheControl:immutableBuildAsset(requested)?'public, max-age=31536000, immutable':'no-store'});
      res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':'no-store'});res.end(content);
    }catch(error){const expected=error instanceof AppError||error.isAccessError||typeof error.code==='string'&&error.code.startsWith('CODE_REPAIR_')&&Number.isInteger(error.status)&&error.status>=400&&error.status<600;if(!res.headersSent)json(res,{error:expected?error.message:'本地服务处理失败，请查看运行日志。',...(expected&&typeof error.code==='string'?{code:error.code}:{}),...(expected&&error.code==='DUPLICATE_CONTENT'&&error.details?{details:error.details}:{})},expected?error.status:500);else res.end();if(!expected)console.error(error.name,error.message);}
  });
  server.on('listening',()=>{wechat.start();if(enableHumanLearning)humanLearning.start();});
  return {server,db,token,wechat,access,assignments,agentProfiles,buyerMedia,buyerVision,aftersales,orderLogistics,conversationActivity,readState,humanLearning,close:async()=>{trayWorkspaceWake.close();await aftersalePlatformMedia.close();await humanLearning.close();await codeRepairs.close();await repairDocker.close();await Promise.all([wechat.close(),buyerVision.close(),officialSizeChartScan.close(),officialAccessoryScan.close(),stylingRanker.close(),screenshotCompare.close(),trainingAttachments.close()]);await buyerMedia.close();await new Promise(resolve=>{server.close(()=>{db.close();resolve();});});}};
}
