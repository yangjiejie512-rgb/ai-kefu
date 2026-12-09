import './browser-compat.mjs';
import {messageProductMatch} from './product-match-display.mjs';
import {chatTimestamp} from './chat-timestamp.mjs';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LayoutDashboard, MessagesSquare, BookOpen, FlaskConical, Users, SlidersHorizontal, Plug, ArrowUpRight, ArrowRight, Plus, Search, Check, X, ChevronRight, Send, Pause, Play, Sparkles, ShieldCheck, FileText, Pencil, Archive, CircleHelp, LoaderCircle, Hand, KeyRound, CheckCircle2, AlertCircle, Shirt, RefreshCw, Menu, GraduationCap, Network, Truck } from 'lucide-react';
import './style.css';
import { workspaceHandoffs } from './handoff-state.mjs';
import HandoffAlerts from './HandoffAlerts.jsx';
import FixedReplies from './FixedReplies.jsx';
import ModelPrices from './ModelPrices.jsx';
import TrainingCenter from './TrainingCenter.jsx';
import ChannelAccounts from './ChannelAccounts.jsx';
import InboxNavigation from './InboxNavigation.jsx';
import ConversationSearch from './ConversationSearch.jsx';
import KnowledgeDirectory,{ROOT_KNOWLEDGE_SCOPE,knowledgeCreationScope,KnowledgeScopeFields,KnowledgeScopeBadge} from './KnowledgeDirectory.jsx';
import { inboxConversations, scopeForConversation, SHARED_INBOX_SCOPE } from './inbox-scope.mjs';
import {mergeWorkspaceSnapshot,mergeConfirmedConversationSnapshot,createWorkspaceSync,reconcileWorkspaceMutation} from './workspace-sync.mjs';
import {startTrayWorkspaceWake,trayWorkbenchRequested,trayWorkbenchTitle} from './tray-workbench.mjs';
import useComposerDraft from './use-composer-draft.jsx';
import OrderNotesPanel from './OrderNotesPanel.jsx';
import OrderLogisticsPanel from './OrderLogisticsPanel.jsx';
import ReadStateControl from './ConversationReadState.jsx';
import TeamPresence from './TeamPresence.jsx';
import BuyerAvatar from './BuyerAvatar.jsx';
import AgentAvatar,{AssignedAgent} from './AgentAvatar.jsx';
import ConversationDetails from './ConversationDetails.jsx';
import ConversationTransfer from './ConversationTransfer.jsx';
import {isConversationModeShortcut} from './conversation-shortcuts.mjs';
import {TextSizeControl} from './ui-preferences.jsx';
import {isExplicitlyOffline} from './reception-status.mjs';
import {MAX_CHAT_TOTAL_BYTES,chatAssetLimit,CHAT_MEDIA_LIMIT_ERROR,WECHAT_MEDIA_LIMIT_ERROR} from '../shared/media-limits.mjs';
import ModelSettings from './ModelSettings.jsx';
import SizeChartEditor from './SizeChartEditor.jsx';
import ImageViewer from './ImageViewer.jsx';
import { createApiClient } from './api-client.mjs';
import {withDuplicateConfirmation} from './duplicate-confirmation.mjs';
import DuplicateConfirmationHost from './DuplicateConfirmation.jsx';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import { ShoppingBag } from 'lucide-react';
import { ChatText, ChatImage, ChatImages, ComposerTools } from './ChatMedia.jsx';
import AccessPanel,{AccessGate} from './AccessPanel.jsx';
import SiteRegistration from './SiteRegistration.jsx';
import {StorageHealthAlert} from './StorageHealth.jsx';
import VoiceComposer,{VoiceTranscript} from './VoiceComposer.jsx';
import BuyerMedia,{ReceivedCard,MessageActions} from './BuyerMedia.jsx';
import AddressMessageVisibility from './AddressMessageVisibility.jsx';
import MessageProductCards from'./MessageProductCards.jsx';
import {quoteMessagePreview} from './message-actions.mjs';
import MessageQuote from './MessageQuote.jsx';
import MessageSendControl from './MessageSendControl.jsx';
import {createMessageQuoteIndex,quotedMessageElement} from './message-quote.mjs';
import ConversationAftersalesPanel from './AftersalesPanel.jsx';
import {Maximize2,Minimize2,ClipboardList} from 'lucide-react';
import './chat-workspace.css';

import {AgentPresence,AssignmentFilters,assignmentConversations} from './AssignmentBar.jsx';
import './workbench-theme.css';
import './compact-chat.css';
import './reading-chat.css';
import './bulk-ai-return.css';

const token=document.querySelector('meta[name="local-token"]').content;
const api=withDuplicateConfirmation(createApiClient({token,onToken:next=>{document.querySelector('meta[name="local-token"]').content=next;}}));
const navigation=[['overview','工作概览',LayoutDashboard],['conversations','客服消息',MessagesSquare],['fixed','固定回答',MessagesSquare],['knowledge','商品知识',BookOpen],['training','AI 训练',GraduationCap],['channels','渠道接入',Network],['test','问答测试',FlaskConical],['seats','店铺席位',Users],['rules','接待规则',SlidersHorizontal],['model','模型设置',Plug],['prices','模型价格',FileText],['access','账号与版本',Users]];
const descriptions={fixed:'常用话术直接回复，让简单问题更快处理。',overview:'先把商品讲清楚，再让 AI 接待。',conversations:'保留上下文，让每一次回复都有依据。',knowledge:'维护商品与店铺事实，审核后用于回答。',test:'用真实问题测试理解能力，先验证，再接待。',seats:'共享店铺知识，分别控制每个客服席位。',rules:'把回复边界和人工接管条件说清楚。',model:'连接你的模型账户，按实际使用量计费。'};
descriptions.prices='查看官方报价，按实际消息用量估算费用。';
descriptions.access='店主管理客服账号、登录权限和版本发布记录。';
descriptions.training='对话教学、审核接待约定，整理可迁移的经验文件。';
descriptions.channels='管理视频号、抖音、快手、小红书、拼多多和百度店铺的接入进度。';
const typeLabel={'product-recommendation':'在售商品推荐核验','product-shopping':'购买需求确认','official-product-measurement':'官方尺码数据查询','official-size-reference':'官方规格选码参考','ai-logistics':'订单与物流实时查询','product-status':'商品状态核验','learned-actions':'已审核动作示范',model:'AI生成',local:'本地检索',rule:'规则处理',fixed:'固定回答 · 未调用模型','fixed-ai':'固定回答 · AI 识别同类问题'};
const actionLabel={answer:'回答草稿',clarify:'需要追问',handoff:'等待人工接管',review:'等待人工核实'};

function Button({children,icon:Icon,variant='',busy=false,...props}){return <button className={'button '+variant} {...props} disabled={props.disabled||busy}>{busy?<LoaderCircle size={16} className="spin"/>:Icon?<Icon size={16}/>:null}{children}</button>}
function ReturnAllToAi({count,busy,onReturn,compact=false}){return <div className={'bulk-ai-return'+(compact?' compact':'')}><span className="bulk-ai-return-scope">全渠道 · 全店铺<span>人工 <strong>{count}</strong> 条</span></span><Button type="button" variant="primary" icon={Play} busy={busy} disabled={!count} title="将全渠道、全店铺的人工会话交回 AI；从下一条买家消息开始接待" onClick={onReturn}>全部交回 AI</Button></div>}
function Badge({children,tone=''}){return <span className={'badge '+tone}>{children}</span>}
function Field({label,children,hint}){return <label className="field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>}
function Empty({icon:Icon=BookOpen,title,children}){return <div className="empty"><Icon size={30}/><h3>{title}</h3><p>{children}</p></div>}
function Modal({title,children,onClose,busy=false}){const ref=useRef();useEffect(()=>{ref.current.showModal();},[]);useOutsideDismiss({ref,onDismiss:onClose,enabled:!busy});return <dialog ref={ref} onCancel={event=>{event.preventDefault();if(!busy)onClose();}}><header><h2>{title}</h2><button className="icon-button" aria-label="关闭弹窗" disabled={busy} onClick={onClose}><X size={20}/></button></header>{children}</dialog>}
function Drawer({children,closeLabel}){const ref=useRef();useOutsideDismiss({ref,onDismiss:()=>ref.current?.querySelector('button[aria-label="'+closeLabel+'"]')?.click()});return <div className="chat-aftersales-backdrop"><aside ref={ref} className="chat-aftersales-drawer">{children}</aside></div>;}
function SourceList({sources=[]}){return sources.length?<div className="sources">{sources.map(s=><details key={s.id} open={sources.length===1}><summary><FileText size={15}/>{s.title}<ChevronRight size={14}/></summary>{s.source==='wechat-order-logistics'&&<small>微信官方订单与物流 · {s.checkedAt?new Date(s.checkedAt).toLocaleString('zh-CN'):''}</small>}{s.source==='wechat-official-online-product'&&<small>微信本店在售商品 · 官方接口实时读取</small>}{s.source==='official-size-chart-image'&&<small>本店商品详情图 · 尺码表自动识别{s.scan&&<> · 已处理{s.scan.scannedCount}/{s.scan.total}张</>}</small>}<p>{s.body}</p>{s.warnings?.length>0&&<small>{s.warnings.join('；')}</small>}</details>)}</div>:<p className="muted small">尚无可引用的店铺资料。</p>}

function KnowledgeImage({image}){
  const [src,setSrc]=useState(''),[error,setError]=useState(''),[open,setOpen]=useState(false);
  useEffect(()=>{
    let active=true;
    setSrc('');setError('');setOpen(false);
    if(image?.id){
      api('/knowledge-images/'+encodeURIComponent(image.id)).then(value=>{
        if(active)setSrc('data:'+value.mimeType+';base64,'+value.data);
      }).catch(()=>{if(active)setError('资料图片暂时无法加载。');});
    }
    return()=>{active=false;};
  },[image?.id]);
  if(!image)return null;
  return <figure className="reply-image">{src?<button type="button" className="knowledge-image-open" aria-label={'放大查看 '+image.caption} onClick={()=>setOpen(true)}><img src={src} alt={image.caption}/></button>:<p className="muted small">{error||'正在加载资料图片…'}</p>}<figcaption>{image.caption} {src&&<span>· 点击放大查看</span>}</figcaption>{open&&src&&<ImageViewer src={src} name={image.caption} onClose={()=>setOpen(false)}/>}</figure>;
}

function ReplyImages({images=[]}){
  return images.map(image=><KnowledgeImage key={image.id} image={image}/>);
}

function App({accessStatus,onAccessChanged}){
  const trayMode=trayWorkbenchRequested(window.location.search);
  const [data,setData]=useState(null),[page,setPage]=useState('overview'),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[modal,setModal]=useState(null),[selected,setSelected]=useState(''),[navOpen,setNavOpen]=useState(false);
  const [autoReply,setAutoReply]=useState(true);
  const [editorOpen,setEditorOpen]=useState(false);
  const [inboxScope,setInboxScope]=useState({...SHARED_INBOX_SCOPE});
  const [assignmentScope,setAssignmentScope]=useState('all');
  const [searchTarget,setSearchTarget]=useState(null);
  const [registrationPlatform,setRegistrationPlatform]=useState('douyin');
  const [knowledgeScope,setKnowledgeScope]=useState(ROOT_KNOWLEDGE_SCOPE);
  const [updateAvailable,setUpdateAvailable]=useState(false),initialBuild=useRef(null);
  const [returningAll,setReturningAll]=useState(false),returnAllInFlight=useRef(false);
  const owner=!accessStatus?.user||accessStatus.user.role==='owner';
  useEffect(()=>{if(!owner&&!['conversations','access'].includes(page))setPage('conversations');},[owner,page]);
  const [sync,setSync]=useState({ok:false,at:null,error:''});
  useEffect(()=>{if(!editorOpen&&!modal)return;const protect=event=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',protect);return()=>window.removeEventListener('beforeunload',protect);},[editorOpen,modal]);
  const workspaceSync=useRef(null);
  async function refresh(){return workspaceSync.current.refresh();}
  useEffect(()=>{
    const controller=createWorkspaceSync({loadSnapshot:()=>api('/bootstrap'),loadStatus:()=>api('/workspace-status'),
      onSnapshot:(result,{confirmedMutation=false}={})=>{if(!initialBuild.current)initialBuild.current=result.appRelease?.buildId;else if(result.appRelease?.buildId!==initialBuild.current)setUpdateAvailable(true);setData(previous=>confirmedMutation?mergeConfirmedConversationSnapshot(previous,result):mergeWorkspaceSnapshot(previous,result));},
      onHealthy:()=>setSync(previous=>previous.ok&&Date.now()-Date.parse(previous.at)<10000?previous:{ok:true,at:new Date().toISOString(),error:''}),
      onError:e=>setSync(previous=>({...previous,ok:false,error:e.message})),
    });
    workspaceSync.current=controller;controller.refresh().catch(e=>setError(e.message));
    const poll=()=>{if(document.visibilityState!=='hidden')controller.poll().catch(()=>{});};
    const timer=setInterval(poll,2000);window.addEventListener('online',poll);window.addEventListener('focus',poll);document.addEventListener('visibilitychange',poll);
    const stopTray=trayMode?startTrayWorkspaceWake({api,
      onWake:()=>{if(document.visibilityState==='hidden')return controller.poll();},
      onError:()=>{if(document.visibilityState==='hidden')setSync(previous=>({...previous,ok:false,error:'托盘窗口与工作台的连接暂时中断。'}));},
    }):null;
    return()=>{stopTray?.();controller.dispose();clearInterval(timer);window.removeEventListener('online',poll);window.removeEventListener('focus',poll);document.removeEventListener('visibilitychange',poll);};
  },[trayMode]);
  useEffect(()=>{if(!data||selected)return;const list=assignmentConversations(inboxConversations(data.conversations,inboxScope,data.accounts),assignmentScope,data.currentActor?.id||accessStatus?.user?.id);if(list[0])setSelected(list[0].id);},[data?.conversations,data?.accounts,inboxScope,assignmentScope,selected,data?.currentActor?.id]);
  useEffect(()=>{if(notice){const t=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(t);}},[notice]);
  async function mutate(path,method,body,message='已保存'){setBusy(true);setError('');try{const result=await api(path,method,body);await reconcileWorkspaceMutation(workspaceSync.current,{path,method,body,result});setNotice(message);return result;}catch(e){if(e.code!=='DUPLICATE_CANCELLED')setError(e.message);throw e;}finally{setBusy(false);}}
  async function returnAllToAi(){
    if(returnAllInFlight.current||busy||data?.bulkAIReturnEnabled!==true||data?.currentActor?.role!=='owner'||data.currentActor.legacyLocal||!data.conversations.some(conversation=>conversation.mode==='human'))return;
    returnAllInFlight.current=true;setReturningAll(true);
    try{
      const result=await mutate('/conversations/return-all-to-ai','POST',{},'');
      if(result?.ok!==true||!Number.isSafeInteger(result.returnedCount)||result.returnedCount<0)throw new Error('交回结果暂时无法确认，请刷新后查看。');
      setNotice(`已将 ${result.returnedCount} 条会话交回 AI；从下一条买家消息开始接待。`);
    }catch(error){setError(error.message);}finally{returnAllInFlight.current=false;setReturningAll(false);}
  }
  const run=fn=>{Promise.resolve().then(fn).catch(()=>{});};
  const go=p=>{setPage(p);setNavOpen(false);setEditorOpen(false);};
  const openHandoff=cid=>{setAssignmentScope('all');setInboxScope(scopeForConversation(data.conversations.find(conversation=>conversation.id===cid),data.accounts));setSelected(cid);go('conversations');};
  const openAccount=account=>{setInboxScope({platform:account.platform,accountId:account.id});setSelected('');go('conversations');};
  const openSearchResult=(item,query)=>{const found=data.conversations.find(conversation=>conversation.id===item.conversationId);if(!found){setError('会话列表正在同步，请稍后重试搜索。');return;}setAssignmentScope('all');setInboxScope(scopeForConversation(found,data.accounts));setSelected(found.id);setSearchTarget({conversationId:found.id,messageId:item.messageId,query,nonce:Date.now()});go('conversations');};
  const registerAccount=platform=>{setRegistrationPlatform(platform);go('channels');};
  async function acceptHandoff(cid,kind){
    if(isExplicitlyOffline(data?.agents?.find(agent=>agent.id===(data.currentActor||accessStatus?.user)?.id))){
      throw new Error('当前人员状态为离线，请先切换为在线或挂机后再处理。');
    }
    const path='/conversations/'+encodeURIComponent(cid);
    if(kind==='transfer'){
      const conversation=data.conversations.find(value=>value.id===cid);
      if(!conversation||conversation.assignment_kind!=='transfer'||conversation.assignment_state!=='waiting'){
        throw new Error('会话的转交状态已更新，请刷新后查看。');
      }
      await mutate(path+'/assignment','POST',{action:'accept-transfer',expectedVersion:conversation.assignment_version},'已接收同事转交的会话');
      openHandoff(cid);
      return;
    }
    openHandoff(cid);
    await mutate(path+'/takeover','POST',{mode:'human'},'已接管会话，自动回复已暂停');
  }
  useEffect(()=>{if(!data||selected)return;const list=assignmentConversations(inboxConversations(data.conversations,inboxScope,data.accounts),assignmentScope,data.currentActor?.id||accessStatus?.user?.id);if(list[0])setSelected(list[0].id);},[data?.conversations,data?.accounts,inboxScope,assignmentScope,selected]);
  if(!data)return <div className="boot"><div className="brand-mark">AI</div><h1>AI客服</h1>{error?<><p role="alert">{error}</p><Button onClick={()=>location.reload()}>重新加载</Button></>:<p><LoaderCircle className="spin" size={18}/>正在打开客服工作台…</p>}</div>;
  const approved=data.knowledge.filter(k=>k.status==='approved');
  const title=navigation.find(n=>n[0]===page)[1];
  const openKnowledge=(entry=null,body='',scope=knowledgeCreationScope(knowledgeScope))=>setModal({type:'knowledge',entry,body,scope});
  const actor=data.currentActor||accessStatus?.user;
  const canReturnAllToAi=data.bulkAIReturnEnabled===true&&data.currentActor?.role==='owner'&&!data.currentActor.legacyLocal,allHumanCount=data.conversations.filter(conversation=>conversation.mode==='human').length;
  const ownOffline=isExplicitlyOffline(data.agents?.find(agent=>agent.id===actor?.id));
  const accountConversations=inboxConversations(data.conversations,inboxScope,data.accounts);
  const scopedConversations=assignmentConversations(accountConversations,assignmentScope,actor?.id);
  const current=scopedConversations.find(c=>c.id===selected)||accountConversations.find(c=>c.id===selected)||scopedConversations[0];
  const handoffs=workspaceHandoffs(data,actor,owner);
  return <div className="app-shell">
    <aside className={'sidebar '+(navOpen?'open':'')}>
      <div className="brand"><span className="brand-mark">AI</span><div><strong>AI客服</strong><small>多渠道客服工作台</small></div><span className="edition">{accessStatus?.localOnly?'本机版':'共享版'}</span></div>
      <div className="shop-card"><span className="shop-avatar"><Shirt size={19}/></span><div><strong>{data.settings.storeName}</strong><span>店铺 · 共享工作台</span></div></div>
      <div className="nav-label">工作空间</div>
      <nav aria-label="主导航">{navigation.filter(([id])=>owner||['conversations','access'].includes(id)).map(([id,label,Icon],i)=><button key={id} className={(page===id?'active ':'')+(id==='seats'?'nav-break':'')} onClick={()=>go(id)} aria-current={page===id?'page':undefined}><Icon size={18}/><span>{label}</span>{id==='knowledge'&&data.knowledge.some(k=>k.status==='draft')?<span className="nav-dot"/>:null}</button>)}</nav>
      <div className="sidebar-bottom"><ShieldCheck size={18}/><div><strong>{accessStatus?.localOnly?'资料保存在本机':'资料保存在后台'}</strong><small>平台连接见渠道接入</small></div></div>
    </aside>
    <div className={'workspace page-'+page}>
      <header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-menu" aria-label="展开菜单" onClick={()=>setNavOpen(!navOpen)}><Menu size={20}/></button><span>工作空间</span><ChevronRight size={14}/><strong>{title}</strong></div><div className="top-status"><TextSizeControl/><span className="status-dot"/>{data.wechatConnections?.some(c=>c.enabled)?'微信小店接待已启用':'本地测试模式'} <span className="divider"/><span className={data.provider.configured?'connected':''}>{data.provider.configured?'模型密钥已配置':'模型未连接'}</span><button className="avatar account-avatar-button" onClick={()=>go('access')} aria-label="账号与头像" title={actor?.displayName||actor?.username||'账号与头像'}><AgentAvatar api={api} userId={actor?.id} name={actor?.displayName||actor?.username} avatar={data.agents?.find(agent=>agent.id===actor?.id)?.avatar} size={32}/></button></div></header>
      <main>
        <StorageHealthAlert api={api} owner={owner}/>
        {updateAvailable&&<div className="info-banner"><RefreshCw size={18}/><p>工作台已有新版本。请先保留未发送的内容，再刷新页面使用更新。</p><button className="button" onClick={()=>location.reload()}>刷新到新版本</button></div>}
        <section className={'workbench-connection '+(sync.ok?'healthy':'disconnected')} aria-label="工作台连接状态"><div><strong>{sync.ok?'工作台连接正常':'工作台连接中断'}</strong><small>{sync.ok?`最近同步 ${new Date(sync.at).toLocaleTimeString('zh-CN')}`:sync.error}</small>{!sync.ok&&<p>页面暂时无法更新消息和人工提醒。请重新连接，恢复后核对接待状态。</p>}</div>{!sync.ok&&<Button icon={RefreshCw} onClick={()=>run(()=>refresh())}>重试连接</Button>}</section>
        <div className={'workspace-statusbar'+(handoffs.length?' has-pending':'')}><HandoffAlerts handoffs={handoffs} onOpen={openHandoff} onTakeover={acceptHandoff} blocked={!!modal||editorOpen} paused={ownOffline} titleOverride={trayMode?trayWorkbenchTitle({count:handoffs.length,paused:ownOffline,sync}):undefined}/>
        <AgentPresence api={api} actor={actor} agents={data.agents||[]} onChanged={refresh}/><TeamPresence api={api} agents={data.agents||[]} actor={actor}/></div>
        <div className="page-heading"><div><span className="eyebrow">AI SUPPORT / YOUR STORE ASSISTANT</span><h1>{title}</h1><p>{descriptions[page]}</p></div>{page==='knowledge'?<div className="knowledge-heading-actions"><Button icon={Plus} onClick={()=>setModal({type:'size-chart',scope:knowledgeCreationScope(knowledgeScope)})}>添加尺码表</Button><Button variant="primary" icon={Plus} onClick={()=>openKnowledge()}>新增知识</Button></div>:page==='conversations'?<Button variant="primary" icon={Plus} onClick={()=>setModal({type:'conversation'})}>新建测试会话</Button>:<span className="local-label"><span/>渠道状态见渠道接入</span>}</div>
        {page==='overview'&&<>
          <section className="welcome"><div><Badge tone="purple">第一阶段 · 搭好基础</Badge><h2>从一款商品开始，<br/>让每一句回复更准确。</h2><p>录入商品资料，审核关键事实，再用买家的问题测试。<br/>你始终掌握接待规则和人工接管权。</p><Button variant="primary" icon={ArrowRight} onClick={()=>go('knowledge')}>完善商品知识</Button></div><div className="welcome-art" aria-hidden="true"><div className="art-ring"/><div className="art-note"><span><Shirt size={20}/>商品档案</span><i/><i/><div><CheckCircle2 size={16}/>先核实，再回答</div></div><div className="art-spark"><Sparkles size={24}/></div></div></section>
          <div className="metrics"><Metric label="在管商品" value={data.products.length} unit="款" desc="包含明确标注的示例商品" icon={Shirt}/><Metric label="已审核知识" value={approved.length} desc={`${data.knowledge.filter(k=>k.status==='draft').length} 条资料等待你核实`} icon={BookOpen}/><Metric label="客服会话" value={data.conversations.length} unit="段" desc={`${data.conversations.filter(c=>c.remotePlatform).length} 段平台会话，其余为本地测试`} icon={MessagesSquare}/></div>
          <div className="overview-grid"><section className="panel"><div className="panel-title"><h2>开始使用</h2><span className="muted small">按顺序完成即可</span></div><Step number="01" done={approved.length>0} title="录入并审核商品资料" detail="尺码、版型、面料、洗护与店铺政策" onClick={()=>go('knowledge')}/><Step number="02" done={data.provider.configured} title="连接AI模型" detail="密钥只交给后台，浏览器不保存" onClick={()=>go('model')}/><Step number="03" done={data.messages.some(m=>m.meta?.mode==='model')} title="完成一轮问答测试" detail="检查答案、依据与需要人工处理的情况" onClick={()=>go('test')}/></section><section className="panel"><div className="panel-title"><h2>最近操作</h2><span className="muted small">后台记录</span></div>{data.events.length?<div className="activity">{data.events.slice(0,5).map(e=><div key={e.id}><span className="activity-dot"/><p>{e.detail}<small>{new Date(e.created_at).toLocaleString('zh-CN')}</small></p></div>)}</div>:<Empty icon={FileText} title="准备好开始了">保存商品或测试问答后，操作记录会显示在这里。</Empty>}</section></div>
        </>}
        {page==='knowledge'&&<KnowledgeDirectory data={data} scope={knowledgeScope} onScope={setKnowledgeScope} onCreate={scope=>openKnowledge(null,'',scope)}>{({data:scopedData,creationScope})=><Knowledge onSizeChart={productId=>setModal({type:'size-chart',productId,scope:creationScope})} onTraining={()=>go('training')} data={scopedData} openKnowledge={(entry,body)=>openKnowledge(entry,body,creationScope)} onProduct={entry=>setModal({type:'product',entry})} archive={entry=>setModal({type:'archive',entry})}/>}</KnowledgeDirectory>}
        {page==='training'&&<TrainingCenter api={api} actor={actor} coachEnabled={data.trainingCoachEnabled===true} products={data.products} accounts={data.accounts} channels={data.channels} onChanged={refresh} onChannels={()=>go('channels')} onModel={()=>go('model')} onKnowledge={()=>go('knowledge')} onEditingChange={setEditorOpen}/>}
        {page==='channels'&&<ChannelAccounts channels={data.channels} accounts={data.accounts} api={api} onChanged={refresh} initialPlatform={registrationPlatform} onOpenAccount={openAccount}/>}
        {page==='fixed'&&<FixedReplies entries={data.fixedReplies} deletedEntries={data.deletedFixedReplies} busy={busy} mutate={mutate} onEditingChange={setEditorOpen}/>}
        {page==='test'&&<TestPanel data={data} refresh={refresh} onError={setError} onKnowledge={()=>go('knowledge')} onModel={()=>go('model')} onConversation={()=>go('conversations')}/>}
        {page==='conversations'&&<>{canReturnAllToAi&&<ReturnAllToAi count={allHumanCount} busy={busy||returningAll} onReturn={returnAllToAi}/>}<InboxNavigation data={data} scope={inboxScope} onScope={scope=>{setInboxScope(scope);setSelected('');}} handoffs={handoffs} onRegister={registerAccount}/><ConversationSearch api={api} scope={inboxScope} accounts={data.accounts} channels={data.channels} onOpen={openSearchResult} blocked={editorOpen}/>{inboxScope.accountId&&<><AssignmentFilters scope={assignmentScope} onScope={scope=>{setAssignmentScope(scope);setSelected('');}} conversations={accountConversations} actor={actor}/><Conversation key={inboxScope.accountId} searchTarget={searchTarget} onClearSearchTarget={()=>setSearchTarget(null)} data={{...data,conversations:scopedConversations}} actor={actor} onEditingChange={setEditorOpen} current={current} setSelected={setSelected} mutate={mutate} refresh={refresh} onError={setError} onKnowledge={(entry,body)=>openKnowledge(entry,body,current?.account_id?{scopeType:'account',accountId:current.account_id,platformId:data.accounts.find(a=>a.id===current.account_id)?.platform||''}:{scopeType:'global',platformId:'',accountId:''})} handoffs={handoffs} onOpenHandoff={openHandoff} autoReply={autoReply} setAutoReply={setAutoReply} onNewTest={owner?()=>setModal({type:'conversation'}):undefined} onReturnAllToAi={canReturnAllToAi?returnAllToAi:undefined} allHumanCount={allHumanCount} returningAll={busy||returningAll}/></>}</>}
        {page==='seats'&&<><div className="info-banner"><CircleHelp size={18}/><div><strong>席位配置已可保存，平台账号尚未绑定</strong><p>这里的“售前 01 / 售后 01”是本地测试席位。真实子账号的收发与转接，需要另行核实飞鸽权限。</p></div></div><div className="seat-grid">{data.seats.map((s,i)=><section className="panel seat-panel" key={s.id}><div className="seat-heading"><span className="seat-icon"><Users size={22}/></span><Badge tone={s.enabled?'green':''}>{s.enabled?'本地测试已开启':'本地测试已暂停'}</Badge></div><h2>{s.name}</h2><p>{i===0?'商品咨询、尺码与款式问答':'售后问题核实与人工处理'}</p><div className="seat-details"><span>平台连接<strong>未绑定飞鸽子账号</strong></span><span>知识范围<strong>本店已审核资料</strong></span></div><Button icon={s.enabled?Pause:Play} busy={busy} onClick={()=>run(()=>mutate('/seats/'+s.id,'PATCH',{enabled:!s.enabled},s.enabled?'已暂停本地席位':'已开启本地席位'))}>{s.enabled?'暂停本地席位':'开启本地席位'}</Button></section>)}</div></>}
        {page==='rules'&&<Rules settings={data.settings} busy={busy} onSave={values=>mutate('/settings','PATCH',values,'接待规则已保存')}/>}
        {page==='model'&&<ModelSettings data={data} busy={busy} mutate={mutate} onTest={()=>go('test')}/>}
        {page==='prices'&&<ModelPrices/>}
        {page==='access'&&<AccessPanel api={api} agents={data.agents||[]} status={accessStatus} onChanged={async next=>{await onAccessChanged?.(next);await refresh();}}/>}
        <footer className="page-footer"><ShieldCheck size={14}/>后台保存资料 · 商品事实由店主审核 · 真实接待状态见渠道接入</footer>
      </main>
    </div>
    {error&&<div className="toast error" role="alert"><AlertCircle size={18}/><span>{error}</span><button className="icon-button" aria-label="关闭错误提示" onClick={()=>setError('')}><X size={17}/></button></div>}
    {notice&&<div className="toast success" role="status"><CheckCircle2 size={18}/>{notice}</div>}
    {modal?.type==='size-chart'&&<SizeChartEditor api={api} data={data} initialProductId={modal.productId||''} scope={modal.scope} onSaved={async result=>{await refresh();setNotice(result.status==='approved'?'尺码表已审核，AI 可按对应商品使用':'尺码表已保存待审核');}} onClose={()=>setModal(null)}/>}
    {modal&&modal.type!=='size-chart'&&<Modal busy={busy} title={{product:modal.entry?'编辑商品':'添加女装商品',knowledge:modal.entry?'编辑知识条目':'新增知识条目',conversation:'新建本地测试会话',archive:'归档知识条目'}[modal.type]} onClose={()=>setModal(null)}>
      {modal.type==='product'&&<form onSubmit={e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.currentTarget));run(async()=>{await mutate('/products'+(modal.entry?'/'+modal.entry.id:''),modal.entry?'PUT':'POST',b);setModal(null);});}}><Field label="商品名称"><input name="title" required maxLength="100" defaultValue={modal.entry?.title} placeholder="例如：秋季圆领针织开衫"/></Field><div className="form-grid"><Field label="品类"><select name="category" defaultValue={modal.entry?.category||'针织衫'}>{['针织衫','衬衫','连衣裙','半身裙','裤装','外套','T恤','其他女装'].map(x=><option key={x}>{x}</option>)}</select></Field><Field label="款号（可选）"><input name="sku" maxLength="60" defaultValue={modal.entry?.sku} placeholder="店铺内部款号"/></Field></div><Field label="抖店商品ID（可选）" hint="可在抖店商品管理中查看。填写后，测试会话可根据商品ID或含ID的抖店商品链接识别此商品。"><input name="doudianId" inputMode="numeric" pattern="[0-9]{16,20}" maxLength="20" defaultValue={modal.entry?.doudian_id??''}/></Field><div className="modal-actions"><Button type="button" onClick={()=>setModal(null)}>取消</Button><Button variant="primary" busy={busy}>保存商品</Button></div></form>}
      {modal.type==='knowledge'&&<form onSubmit={e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.currentTarget));run(async()=>{await mutate('/knowledge'+(modal.entry?'/'+modal.entry.id:''),modal.entry?'PUT':'POST',b,'知识已保存');setModal(null);});}}><KnowledgeScopeFields entry={modal.entry} scope={modal.scope} accounts={data.accounts} channels={data.channels}/><div className="form-grid"><Field label="适用商品"><select name="productId" defaultValue={modal.entry?.product_id||''}><option value="">全店通用政策</option>{data.products.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></Field><Field label="资料类型"><select name="kind" defaultValue={modal.entry?.kind||'常见问答'}>{['常见问答','尺码版型','面料洗护','店铺政策','售后流程'].map(x=><option key={x}>{x}</option>)}</select></Field></div><Field label="标题"><input name="title" required maxLength="100" defaultValue={modal.entry?.title||''} placeholder="例如：尺码表和测量说明"/></Field><Field label="资料正文" hint="写入已核实的事实和适用条件，不要填入买家个人信息。"><textarea name="body" rows="7" required maxLength="6000" defaultValue={modal.entry?.body||modal.body||''} placeholder="填写商品的具体资料、问答和例外情况…"/></Field><Field label="审核状态" hint="仅“已审核”内容会用于回答。选择前请核实正文与实际商品、店铺政策一致。"><select name="status" defaultValue={modal.entry?.status||'draft'}><option value="draft">待审核 · 暂不用于回答</option><option value="approved">已审核 · 我已核实内容</option></select></Field><div className="modal-actions"><Button type="button" onClick={()=>setModal(null)}>取消</Button><Button variant="primary" busy={busy}>保存知识</Button></div></form>}
      {modal.type==='conversation'&&<form onSubmit={e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.currentTarget));run(async()=>{const r=await mutate('/conversations','POST',b,'已创建本地测试会话');setInboxScope(scopeForConversation({account_id:b.accountId},data.accounts));setSelected(r.id);setModal(null);go('conversations');});}}><p className="form-note">会话仅用于本机测试，不关联真实买家。</p><Field label="接待店铺"><select name="accountId" defaultValue={inboxScope.accountId==='unassigned'?'':inboxScope.accountId}><option value="">本地测试 · 未分配账号</option>{data.accounts.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></Field><Field label="模拟买家标签"><input name="buyer" required maxLength="60" defaultValue="模拟买家"/></Field><Field label="咨询商品"><select name="productId"><option value="">全店通用问题</option>{data.products.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></Field><Field label="客服席位"><select name="seatId">{data.seats.map(s=><option key={s.id} value={s.id}>{s.name}{s.enabled?'':'（已暂停）'}</option>)}</select></Field><div className="modal-actions"><Button type="button" onClick={()=>setModal(null)}>取消</Button><Button variant="primary" busy={busy}>创建测试会话</Button></div></form>}
      {modal.type==='archive'&&<><p className="form-note">归档“{modal.entry.title}”后，它将不再参与回答。资料仍保留在本机数据库中。</p><div className="modal-actions"><Button onClick={()=>setModal(null)}>取消</Button><Button variant="danger" busy={busy} onClick={()=>run(async()=>{await mutate('/knowledge/'+modal.entry.id,'DELETE',null,'资料已归档');setModal(null);})}>确认归档</Button></div></>}
    </Modal>}
  </div>;
}

function Metric({label,value,desc,unit='条',icon:Icon}){return <section className="metric"><div><span>{label}</span><Icon size={18}/></div><strong>{value}<small>{unit}</small></strong><p>{desc}</p></section>}
function Step({number,title,detail,done,onClick}){return <button className="setup-step" onClick={onClick}><span className={'step-number '+(done?'done':'')}>{done?<Check size={17}/>:number}</span><span><strong>{title}</strong><small>{detail}</small></span><ChevronRight size={17}/></button>}
function Knowledge({data,openKnowledge,onProduct,archive,onTraining,onSizeChart}){
  const [filter,setFilter]=useState('all'),[search,setSearch]=useState('');
  const items=data.knowledge.filter(k=>(filter==='all'||k.product_id===filter||(filter==='general'&&!k.product_id))&&(k.title+k.body).includes(search));
  return <div className="knowledge-layout"><aside className="panel product-list"><div className="panel-title"><h2>商品档案</h2><button className="icon-button" aria-label="添加商品" onClick={()=>onProduct(null)}><Plus size={18}/></button></div><button className={'product-row '+(filter==='all'?'selected':'')} onClick={()=>setFilter('all')}><BookOpen size={17}/><span>全部资料</span><small>{data.knowledge.length}</small></button><button className={'product-row '+(filter==='general'?'selected':'')} onClick={()=>setFilter('general')}><ShieldCheck size={17}/><span>全店通用</span></button><div className="product-divider"/>{data.products.map(p=><div className="product-item" key={p.id}><button className={'product-row '+(filter===p.id?'selected':'')} onClick={()=>setFilter(p.id)}><span className="garment-icon"><Shirt size={20}/></span><span><strong>{p.title}</strong><small>{p.category} · {p.sku||'未设置款号'}</small></span></button><button className="icon-button product-edit" aria-label={'编辑商品 '+p.title} onClick={()=>onProduct(p)}><Pencil size={13}/></button></div>)}<Button icon={Plus} onClick={()=>onProduct(null)}>添加商品</Button></aside><section className="knowledge-content"><div className="info-banner soft"><ShieldCheck size={18}/><div><strong>审核后，AI 才会使用这条资料</strong><p>示例条目只是录入提示，请替换成你的真实商品资料。</p></div></div><div className="list-toolbar"><div className="search-field"><Search size={17}/><input aria-label="搜索知识" value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索标题或资料内容"/></div><span className="muted small">{items.length} 条资料</span>{filter!=='all'&&filter!=='general'&&<Button icon={Plus} onClick={()=>onSizeChart(filter)}>添加尺码表</Button>}</div>{items.length?<div className="knowledge-cards">{items.map(k=><article className="knowledge-card" key={k.id}><div className="knowledge-card-top"><KnowledgeScopeBadge entry={k} accounts={data.accounts} channels={data.channels} currentScope={data.knowledgeScope}/><span className="category-label">{k.kind}</span><Badge tone={k.status==='approved'?'green':'amber'}>{k.status==='approved'?'已审核':'待审核'}</Badge></div><h3>{k.title}</h3><details className="knowledge-full-text"><summary>查看完整资料</summary><pre>{k.body}</pre></details><p>{k.body}</p><KnowledgeImage image={data.knowledgeImages?.findLast(image=>image.knowledge_id===k.id)}/><div className="knowledge-card-bottom"><small>{k.product_id?data.products.find(p=>p.id===k.product_id)?.title:'全店通用'}</small><div><button className="icon-button" aria-label={'编辑 '+k.title} onClick={()=>k.kind==='训练问答'?onTraining():openKnowledge(k)}><Pencil size={16}/></button><button className="icon-button" aria-label={'归档 '+k.title} onClick={()=>k.kind==='训练问答'?onTraining():archive(k)}><Archive size={16}/></button></div></div></article>)}</div>:<div className="panel"><Empty title="这里还没有资料">添加商品知识，或者调整搜索条件。</Empty><Button icon={Plus} onClick={()=>openKnowledge()}>新增知识</Button></div>}</section></div>;
}

function ProductMatchStatus({match}){
  if(!match)return null;
  if(match.officialVerified)return <p className="product-match-status"><Badge tone="green">已核验本店商品 · {match.title}</Badge></p>;
  const label={
    matched: '已识别商品 · '+match.title,
    ambiguous: '请确认咨询的是哪一款',
    unmatched: '待核验对应商品',
    'unreadable-link': '未能从链接识别商品',
  }[match.status];
  return <p className="product-match-status"><Badge tone={match.status==='matched'?'green':'amber'}>{label}</Badge></p>;
}

function PreviewResult({result}){return <><div className="preview-result"><div className="result-header"><Badge tone={['model','fixed','fixed-ai'].includes(result.mode)?'purple':''}>{typeLabel[result.mode]}</Badge><Badge tone={result.action==='handoff'?'amber':'green'}>{actionLabel[result.action]}</Badge>{result.thinkingEnabled&&<Badge>思考模式</Badge>}</div><ProductMatchStatus match={result.productMatch}/><ReplyImages images={result.attachments}/><p className="result-reply">{result.reply}</p><p className="result-reason">{result.reason}</p>{result.usage&&<div className="usage">{result.model} · 输入 {result.usage.input} / 输出 {result.usage.output} token{Number.isFinite(result.usage.reasoning)&&<>（其中思考 {result.usage.reasoning}，已包含在输出内）</>}</div>}</div><div className="sources-heading"><BookOpen size={16}/><h3>{result.action==='handoff'?'人工接待提示':result.answerScope==='general'?'接待说明':'回答依据'}</h3><span>{result.sources.length} 条店铺资料</span></div>{result.answerScope==='general'?<p className="muted small">先按接待规则确认信息，缺少资料时由人工继续处理。</p>:<SourceList sources={result.sources}/>}</>}
function TestPanel({data,refresh,onError,onKnowledge,onModel,onConversation}){
  const [account,setAccount]=useState('');
  const [product,setProduct]=useState(data.products[0]?.id||''),[question,setQuestion]=useState('这件偏宽松吗？我平时穿 M，想里面搭一件衬衫。'),[result,setResult]=useState(null),[loading,setLoading]=useState(false);
  async function test(e){e.preventDefault();setLoading(true);setResult(null);try{setResult(await api('/preview','POST',{question,productId:product,accountId:account}));await refresh();}catch(e){onError(e.message);}finally{setLoading(false);}}
  return <div className="test-grid"><section className="panel"><div className="panel-title"><h2>模拟一位买家</h2><FlaskConical size={19}/></div><form onSubmit={test}><Field label="接待店铺"><select value={account} onChange={event=>{setAccount(event.target.value);setResult(null);}}><option value="">公司通用资料</option>{data.accounts.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></Field><Field label="咨询商品"><select value={product} onChange={e=>{setProduct(e.target.value);setResult(null);}}><option value="">全店通用问题</option>{data.products.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></Field><Field label="买家问题" hint="可同时输入款号、商品ID或抖店商品链接。"><textarea rows="6" required maxLength="2000" value={question} onChange={e=>setQuestion(e.target.value)}/></Field><div className="question-examples">{['这个会不会透？','买了不合适怎么退？','我想找人工客服'].map(q=><button type="button" key={q} onClick={()=>setQuestion(q)}>{q}</button>)}</div><div className="test-disclosure"><ShieldCheck size={16}/><p>{data.provider.configured?'生成时，会将问题和适用的已审核资料发送至当前所选模型服务商；不会发送给买家。':'未配置模型密钥。仍可测试固定回答、资料检索和人工处理规则，不调用大模型。'}</p></div><Button variant="primary" icon={Sparkles} busy={loading}>{data.provider.configured?'生成回复草稿':'测试固定回答与资料'}</Button></form><div className="text-links"><button onClick={onKnowledge}>完善商品资料 <ArrowUpRight size={14}/></button><button onClick={onModel}>模型连接设置 <ArrowUpRight size={14}/></button><button onClick={onConversation}>去客服消息体验自动回复 <ArrowRight size={14}/></button></div></section><section className="panel result-panel"><div className="panel-title"><h2>回复与依据</h2><Badge>仅供核实</Badge></div>{loading?<Empty icon={LoaderCircle} title="正在生成草稿">请稍候，结果不会自动发送。</Empty>:result?<PreviewResult result={result}/>:<Empty icon={MessagesSquare} title="答案从资料中来">点击左侧测试，查看回复内容、依据和处理建议。</Empty>}</section></div>;
}

function Conversation({data,current,setSelected,mutate,refresh,onError,onKnowledge,handoffs,autoReply,setAutoReply,actor,onEditingChange,onNewTest,searchTarget,onClearSearchTarget,onOpenHandoff,onReturnAllToAi,allHumanCount,returningAll}){
  const {text,setText,images,setImages,quote,setQuote,productCard,setProductCard,clear:clearDraft}=useComposerDraft(actor?.id||(actor?.legacyLocal?'legacy-local':null),current?.id);
  const [working,setWorking]=useState(false),[generating,setGenerating]=useState('');
  const [takingOver,setTakingOver]=useState(false),[retrying,setRetrying]=useState(''),[transferOpen,setTransferOpen]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [quoteLocation,setQuoteLocation]=useState(null);
  const [expanded,setExpanded]=useState(()=>!!current?.remotePlatform),[showEvidence,setShowEvidence]=useState(false),[aftersales,setAftersales]=useState(null),[orderNotes,setOrderNotes]=useState(null),[logistics,setLogistics]=useState(null),[composerCollapsed,setComposerCollapsed]=useState(false);
  const composerInput=useRef(),uploadEpoch=useRef(0),submitting=useRef(false),activeConversation=useRef(current?.id),logRef=useRef(),nearBottom=useRef(true);
  const modeButton=useRef(null),changingMode=useRef(false);
  activeConversation.current=current?.id;
  useEffect(()=>setQuoteLocation(null),[current?.id]);
  useEffect(()=>{uploadEpoch.current++;setUploading(false);setRetrying('');setAftersales(null);setOrderNotes(null);setLogistics(null);nearBottom.current=true;},[current?.id]);
  const remote=!!current?.remotePlatform;
  const liveEnabled=!!data.wechatConnections?.find(connection=>connection.accountId===current?.account_id)?.enabled;
  const messages=current?data.messages.filter(m=>m.conversation_id===current.id):[];
  const quoteIndex=createMessageQuoteIndex(messages,current?.id);
  const waitingForHuman=handoffs.some(handoff=>handoff.id===current?.id);
  const belongsToOther=!!current?.assigned_user_id&&current.assigned_user_id!==actor?.id;
  const assignedName=current?.assigned_name||data.agents?.find(agent=>agent.id===current?.assigned_user_id)?.displayName||'其他客服';
  const ownOffline=isExplicitlyOffline(data.agents?.find(agent=>agent.id===actor?.id));
  const canReply=!ownOffline&&current?.mode==='human'&&!belongsToOther&&(!remote||liveEnabled);
  const canCompose=!ownOffline&&(canReply||(!remote&&current?.mode!=='human'&&!belongsToOther));
  const seat=data.seats.find(s=>s.id===current?.seat_id),lastResult=[...messages].reverse().find(m=>m.role==='assistant')?.meta;
  const lastBuyer=[...messages].reverse().find(m=>m.role==='buyer');
  const replied=lastResult?.replyTo===lastBuyer?.id||messages.filter(m=>m.role!=='system').at(-1)?.role==='human';
  const processing=working||!!generating||uploading||!!retrying;
  const modeDisabled=!current||belongsToOther||(current.mode==='human'&&processing)||(ownOffline&&current.mode!=='human');
  useEffect(()=>{
    function onShortcut(event){
      const button=modeButton.current;
      if(!button||event.defaultPrevented||!isConversationModeShortcut(event)||
        document.querySelector('dialog[open],.chat-aftersales-backdrop,.image-viewer-backdrop'))return;
      // The shortcut also works from the reply editor, but leaves other forms alone.
      if(event.target!==composerInput.current&&event.target instanceof Element&&
        event.target.closest('input,textarea,select,[contenteditable]'))return;
      event.preventDefault();
      if(!event.repeat&&!button.disabled&&!changingMode.current)button.click();
    }
    window.addEventListener('keydown',onShortcut,true);
    return()=>window.removeEventListener('keydown',onShortcut,true);
  },[]);
  useEffect(()=>{if(nearBottom.current){const frame=requestAnimationFrame(()=>{if(nearBottom.current)logRef.current?.scrollTo({top:logRef.current.scrollHeight});});return()=>cancelAnimationFrame(frame);}},[messages.length,current?.id,generating,composerCollapsed,expanded,showEvidence]);
  useEffect(()=>{if(searchTarget?.conversationId!==current?.id||!searchTarget?.messageId)return;const element=Array.from(logRef.current?.querySelectorAll('[data-message-id]')||[]).find(node=>node.dataset.messageId===searchTarget.messageId);if(element){nearBottom.current=false;element.scrollIntoView({block:'center'});}},[current?.id,searchTarget?.nonce,messages.length]);
  useEffect(()=>{onEditingChange?.(!!text.trim()||images.length>0||!!quote||!!productCard||uploading||working||!!aftersales||!!orderNotes||!!logistics||transferOpen);return()=>onEditingChange?.(false);},[text,images.length,quote,productCard,uploading,working,aftersales,orderNotes,logistics,transferOpen,onEditingChange]);
  useEffect(()=>{
    if(!expanded||!current?.id)return;
    const previous=document.body.style.overflow;document.body.style.overflow='hidden';
    const escape=event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('.image-viewer-backdrop')&&!aftersales&&!orderNotes&&!logistics)setExpanded(false);};
    document.addEventListener('keydown',escape);return()=>{document.body.style.overflow=previous;document.removeEventListener('keydown',escape);};
  },[expanded,current?.id,aftersales,orderNotes,logistics]);
  function focusComposer(){requestAnimationFrame(()=>{composerInput.current?.focus();composerInput.current?.scrollIntoView({block:'nearest',behavior:'smooth'});});}
  function quoteMessage(message){if(!canReply||processing||takingOver)return;setQuote({id:message.id,body:quoteMessagePreview(message).slice(0,120)});focusComposer();}
  function locateQuotedMessage(messageId){
    const cid=current?.id,element=quotedMessageElement(logRef.current,messageId);
    if(!element){onError('原消息不在当前保留记录中，无法定位。');return;}
    nearBottom.current=false;setQuoteLocation({conversationId:cid,messageId});
    requestAnimationFrame(()=>{if(activeConversation.current!==cid)return;const target=quotedMessageElement(logRef.current,messageId);if(!target){onError('原消息已不在当前记录中，请刷新后重试。');return;}target.scrollIntoView({block:'center',behavior:'smooth'});target.focus({preventScroll:true});});
  }
  function openOrder(card){setAftersales(null);setLogistics(null);setOrderNotes({orderId:card?.id||''});}
  function openLogistics(orderId=''){setAftersales(null);setOrderNotes(null);setLogistics({orderId});}
  async function generateReply(cid){
    setGenerating(cid);
    try{await api('/conversations/'+cid+'/preview','POST');}
    finally{try{await refresh();}finally{setGenerating('');}}
  }
  async function add(event){
    event.preventDefault();if(submitting.current||takingOver||uploading||!canCompose||(!text.trim()&&!images.length&&!productCard))return;
    const cid=current.id,role=current.mode==='human'?'human':'buyer';
    submitting.current=true;setWorking(true);onError('');let saved=false;
    try{
      const result=await api('/conversations/'+cid+'/messages','POST',{role,body:text,assetIds:images.map(image=>image.id),quoteId:quote?.id,productCardId:productCard?.id});saved=true;
      clearDraft(cid);if(activeConversation.current===cid){nearBottom.current=true;}
      const latest=await refresh(),conversation=latest.conversations.find(c=>c.id===cid);
      if(autoReply&&!result.waitingReplySent&&role==='buyer'&&conversation?.mode==='ai'&&latest.seats.find(s=>s.id===conversation.seat_id)?.enabled)await generateReply(cid);
    }catch(error){onError(saved?'消息已保存；'+error.message:error.message);}
    finally{submitting.current=false;setWorking(false);}
  }
  async function generate(){
    if(submitting.current||takingOver||belongsToOther)return;submitting.current=true;onError('');
    try{await generateReply(current.id);}catch(error){onError(error.message);}finally{submitting.current=false;}
  }
  async function takeover(){
    if(modeDisabled||changingMode.current)return;
    changingMode.current=true;setTakingOver(true);
    try{await mutate('/conversations/'+current.id+'/takeover','POST',{mode:current.mode==='human'?'ai':'human'},current.mode==='human'?'已交回 AI；从下一条买家消息开始处理':'已接管会话，自动回复已暂停');}
    catch{}finally{changingMode.current=false;setTakingOver(false);}
  }
  async function retryMessage(message){
    if(!canReply||processing||takingOver)return;const cid=current.id;setRetrying(message.id);onError('');
    try{await api('/conversations/'+cid+'/messages/'+message.id+'/retry','POST',{});nearBottom.current=true;await refresh();}
    catch(error){onError(error.message);}finally{if(activeConversation.current===cid)setRetrying('');}
  }
  function selectImage(image){
    if(!canReply||activeConversation.current!==current?.id)return;
    if(images.some(entry=>entry.id===image.id))return;
    if(images.length+(productCard?1:0)>=4||image.bytes>chatAssetLimit(image.kind||'image',remote?'wechat':null)||images.reduce((n,entry)=>n+entry.bytes,0)+image.bytes>MAX_CHAT_TOTAL_BYTES){onError(remote?WECHAT_MEDIA_LIMIT_ERROR:CHAT_MEDIA_LIMIT_ERROR);return;}
    setImages(previous=>[...previous,image]);
  }
  function insertText(value){
    if(!canCompose||activeConversation.current!==current?.id)return;
    const input=composerInput.current,start=input?.selectionStart??text.length,end=input?.selectionEnd??text.length;
    setText(previous=>(previous.slice(0,start)+value+previous.slice(end)).slice(0,2000));
    requestAnimationFrame(()=>{input?.focus();input?.setSelectionRange(start+value.length,start+value.length);});
  }
  async function uploadFiles(files,isSticker=false,forcedKind){
    if(!files.length||activeConversation.current!==current?.id)return;
    if(!canReply){onError(belongsToOther?'请先认领这段会话，再发送附件。':'请先人工接管，再发送图片、视频或文件。');return;}
    if(uploading)return;
    const kindFor=file=>forcedKind||(file.type.startsWith('image/')?'image':file.type.startsWith('video/')?'video':file.type.startsWith('audio/')?'audio':'file');
    if(files.length+images.length+(productCard?1:0)>4||files.some(file=>file.size>chatAssetLimit(kindFor(file),remote?'wechat':null))||files.reduce((n,file)=>n+file.size,images.reduce((n,image)=>n+image.bytes,0))>MAX_CHAT_TOTAL_BYTES){onError(remote?WECHAT_MEDIA_LIMIT_ERROR:CHAT_MEDIA_LIMIT_ERROR);return;}
    const cid=current.id,epoch=++uploadEpoch.current;setUploading(true);onError('');
    try{
      const added=[];
      for(const file of files){
        if(uploadEpoch.current!==epoch||activeConversation.current!==cid)return;
        const params=new URLSearchParams({kind:kindFor(file),name:file.name||'粘贴截图.png',isSticker:String(isSticker)});
        if(kindFor(file)==='image'&&file.type)params.set('mimeType',file.type);
        added.push(await api('/chat-assets/upload?'+params,'POST',file,{raw:true,timeoutMs:300000}));
      }
      if(uploadEpoch.current===epoch&&activeConversation.current===cid)setImages(previous=>[...previous,...added]);
    }catch(error){if(activeConversation.current===cid)onError(error.message);}finally{if(uploadEpoch.current===epoch)setUploading(false);}
  }
  const composerDisabled=processing||takingOver||!canCompose;
  const composerStatusLabel=belongsToOther?'由'+assignedName+'接待':current?.mode==='human'?'人工接管中':waitingForHuman?'待人工接管':!seat?.enabled?'席位已暂停':remote?(liveEnabled?'平台自动接待中':'本机接待已暂停'):autoReply?'本地自动回复已开启':'手动测试模式';
  const sourceFor=c=>{const account=data.accounts.find(a=>a.id===c?.account_id);return account?[data.channels.find(channel=>channel.id===account.platform)?.name||account.platform,account.name].join(' · '):'本地测试';};
  return <section className={'chat-workspace-shell'+(expanded&&current?' expanded':'')+(showEvidence?' show-evidence':'')} aria-label="客服聊天工作区">
    <div className="chat-workspace-tools"><div><strong>{expanded?'大窗口接待':'客服聊天'}</strong><small>{remote?'真实微信会话 · 回复会发给买家':current?.account_id?'渠道尚未接入 · 当前仅为本地记录':'本地问答测试'}</small></div><div>{expanded&&onReturnAllToAi&&<ReturnAllToAi compact count={allHumanCount} busy={returningAll} onReturn={onReturnAllToAi}/>} {handoffs.length>0&&onOpenHandoff&&<button type="button" className="button reading-handoff-button" onClick={()=>onOpenHandoff(handoffs[0].id)}>待人工 {handoffs.length}</button>}{onNewTest&&<button type="button" className="button reading-test-button" onClick={onNewTest}><Plus size={15}/>测试会话</button>}<button type="button" className="button" aria-expanded={!composerCollapsed} disabled={processing||takingOver} onClick={()=>setComposerCollapsed(value=>!value)}>{composerCollapsed?'展开输入区':'收起输入区'}</button><button type="button" className="button" aria-pressed={showEvidence} onClick={()=>setShowEvidence(value=>!value)}><BookOpen size={15}/>{showEvidence?'隐藏回答依据':'查看回答依据'}</button><button type="button" className="button" aria-pressed={expanded} title="返回工作台可查看渠道、历史搜索和人员状态" onClick={()=>setExpanded(value=>!value)}>{expanded?<Minimize2 size={16}/>:<Maximize2 size={16}/>}{expanded?'退出大窗口':'放大聊天窗口'}</button></div></div>
    <div className="conversation-layout">
      <aside className="conversation-list"><div className="list-label">店铺会话 <span>{data.conversations.length}</span></div>{data.conversations.map(c=><button type="button" key={c.id} onClick={()=>setSelected(c.id)} className={'conversation-item '+(current?.id===c.id?'selected':'')}><BuyerAvatar api={api} conversation={c}/><span><strong>{c.buyer}{c.unread_count>0&&<span className="conversation-unread-count" aria-label={c.unread_count+'条未读'}>{c.unread_count}</span>}</strong><small className="chat-source-label" title={sourceFor(c)}>{sourceFor(c)}</small><small>{data.products.find(p=>p.id===c.product_id)?.title||'店铺通用咨询'}</small><em className={handoffs.some(h=>h.id===c.id)?'needs-human':''}>{c.assigned_user_id?<AssignedAgent api={api} conversation={c} agents={data.agents||[]} size={22}/>:c.assignment_state==='waiting'?'待分配':c.mode==='human'?'人工接管':handoffs.some(h=>h.id===c.id)?'待人工处理':generating===c.id?'正在处理…':c.remotePlatform?'AI接待':'AI测试'}</em></span></button>)}</aside>
      {current?<><section className="chat-panel">
        <header className="chat-header"><div className="chat-customer-heading compact"><BuyerAvatar api={api} conversation={current}/><div><h2>{current.buyer}</h2><small className="chat-source-label" title={sourceFor(current)}>{sourceFor(current)}</small></div></div><div className="chat-header-controls">{remote&&data.logisticsEnabled&&<button type="button" className="button" onClick={()=>openLogistics()}><Truck size={16}/>查询物流</button>}{remote&&<button type="button" className="button" onClick={()=>openOrder(null)}><Pencil size={16}/>订单备注</button>}{remote&&<button type="button" className="button" onClick={()=>{setLogistics(null);setOrderNotes(null);setAftersales({orderId:''});}}><ClipboardList size={16}/>退货 / 退款 / 换货</button>}
          <ConversationTransfer key={actor?.id+':'+current.id} api={api} conversation={current} actor={actor} agents={data.agents||[]} disabled={processing||takingOver} onChanged={refresh} onDialogChange={setTransferOpen}/>
          <Button ref={modeButton} icon={current.mode==='human'?Play:Hand} busy={takingOver} disabled={modeDisabled} aria-keyshortcuts="Control+E" title={ownOffline&&current.mode!=='human'?'请先切换为在线或挂机':belongsToOther?undefined:current.mode==='human'?'交回 AI（Ctrl+E）':'人工接管（Ctrl+E）'} onClick={takeover}>{belongsToOther?'由'+assignedName+'接待':current.mode==='human'?'交回AI':'人工接管'}</Button></div></header>
        <ConversationDetails api={api} conversation={current} actor={actor} agents={data.agents||[]} onChanged={refresh} disabled={processing||takingOver||(belongsToOther&&actor?.role!=='owner')}/>
        {searchTarget?.conversationId===current.id&&<div className="chat-search-location" role="status"><span>已打开搜索结果：{searchTarget.query}{searchTarget.messageId?' · 已定位匹配消息':''}</span><button type="button" onClick={()=>{onClearSearchTarget?.();nearBottom.current=true;logRef.current?.scrollTo({top:logRef.current.scrollHeight});}}>回到最新消息</button></div>}
        {quoteLocation?.conversationId===current.id&&<div className="chat-quote-location" role="status"><span>已定位所引用的原消息</span><button type="button" onClick={()=>{const cid=current.id;setQuoteLocation(null);requestAnimationFrame(()=>{if(activeConversation.current!==cid)return;nearBottom.current=true;logRef.current?.scrollTo({top:logRef.current.scrollHeight,behavior:'smooth'});});}}>回到最新消息</button></div>}
        <div className="chat-log" ref={logRef} onScroll={event=>{const el=event.currentTarget;nearBottom.current=quoteLocation?.conversationId!==current.id&&el.scrollHeight-el.scrollTop-el.clientHeight<100;}}>
          {messages.map(message=>{
            const meta=message.meta||{},isBuyer=message.role==='buyer',humanSender=message.role==='human'?(data.agents||[]).find(agent=>agent.id===meta.senderUserId):null,cardType=meta.msgType==='product_share'?'product':meta.msgType==='order_share'?'order':null,timestamp=chatTimestamp(message.created_at);
            const platformMedia=isBuyer&&['image','video','file'].includes(meta.msgType);
            const placeholder=(platformMedia||cardType)&&/^\[(?:买家发送了|商品卡片)/.test(message.body||'');
            if(message.role==='system')return <div className="system-message" key={message.id}>{message.body}</div>;
            return <article key={message.id} data-message-id={message.id} tabIndex={-1} className={'chat-message '+(isBuyer?'buyer':'assistant')+(quoteLocation?.conversationId===current.id&&quoteLocation?.messageId===message.id?' quote-location-match':'')+(searchTarget?.conversationId===current.id&&searchTarget?.messageId===message.id?' search-match':'')}><div className="message-author" title={timestamp.label}>{isBuyer?<BuyerAvatar api={api} conversation={current} size={24}/>:message.role==='human'?<AgentAvatar api={api} userId={meta.senderUserId} name={humanSender?.displayName||meta.senderName||'客服'} avatar={humanSender?.avatar} size={24}/>:null}<strong>{isBuyer?current.buyer:message.role==='human'?(humanSender?.displayName||meta.senderName||'人工客服'):meta.remote?'AI客服':(typeLabel[meta.mode]||'AI草稿')}</strong><time dateTime={timestamp.dateTime}>{timestamp.label}</time></div><div className="message-bubble">
              <MessageQuote message={message} messages={messages} quoteIndex={quoteIndex} conversationId={current.id} api={api} onLocate={locateQuotedMessage} renderKnowledge={image=><KnowledgeImage image={image}/>}/>
              {cardType&&<ReceivedCard message={message} api={api} conversationId={current.id} accountId={remote?current.account_id:undefined} onOrder={openOrder}/>}
              {!isBuyer&&<MessageProductCards meta={meta} api={api} accountId={remote?current.account_id:undefined}/>}
              {platformMedia&&<BuyerMedia message={message} conversationId={current.id} api={api}/>}
              {meta.voice&&<VoiceTranscript voice={meta.voice} text={meta.voice.transcribed?message.body:''}/>}
              <ReplyImages images={meta.attachments}/><ChatImages images={meta.images} api={api}/>{!placeholder&&<ChatText text={message.body}/>}
              {!!meta.buyerUnderstanding?.images?.length&&<details className="buyer-understanding"><summary>已识别 {meta.buyerUnderstanding.images.length} 张买家图片</summary>{meta.buyerUnderstanding.images.map(item=><div key={item.messageId}><p>{item.summary}</p>{item.warnings?.map((warning,index)=><small key={index}>{warning}</small>)}</div>)}<small>图片内容用于理解问题；商品答复仍按已审核资料核实。</small></details>}
              {meta.delivery&&<small className={'delivery-state '+meta.delivery}>{({queued:'等待微信回执',sent:'微信已接收',failed:'发送失败',cancelled:'已取消发送'})[meta.delivery]||meta.delivery}</small>}
              {meta.delivery==='failed'&&<div className="message-send-failure" role="status"><strong>这条消息未确认发送成功</strong><p>{meta.reason||'微信未确认收到，请核对发送状态。'}{meta.wechatCode?'（错误码 '+meta.wechatCode+'）':''}</p>{message.role==='human'&&remote&&<button type="button" className="button" disabled={!canReply||processing||takingOver} onClick={()=>retryMessage(message)}><RefreshCw size={14}/>{retrying===message.id?'正在请求重试…':'手动重新发送'}</button>}<small>请先确认买家未收到。点击重试只补发尚未确认的部分。</small></div>}
            </div><AddressMessageVisibility message={message}/><MessageActions message={message} disabled={!canReply||processing||takingOver} onQuote={quoteMessage}/><MessageSendControl message={message} conversationId={current.id} actor={actor} api={api} onChanged={refresh} disabled={!canReply||processing||takingOver}/>{isBuyer&&<ProductMatchStatus match={messageProductMatch(message,messages)}/>}{message.role==='assistant'&&<div className="message-meta"><span>{actionLabel[meta.action]}</span><button type="button" onClick={()=>onKnowledge(null,message.body)}>整理为待审核知识</button></div>}</article>;
          })}
          {generating===current.id&&<div className="reply-progress" role="status"><LoaderCircle size={15} className="spin"/>{current.mode==='human'?'人工已接管，等待丢弃本次草稿…':'正在处理测试消息，请稍候…'}</div>}
          <ReadStateControl api={api} conversation={current} messages={messages} actor={actor} onChanged={refresh}/>
        </div>
        <div className={'chat-composer'+(remote?' remote-composer':'')+(composerCollapsed?' composer-collapsed':'')}>
          <div className="composer-restore"><span>{composerStatusLabel}{text.trim()||images.length||quote||productCard?' · 草稿已保留':''}</span><button type="button" className="button" onClick={()=>{setComposerCollapsed(false);requestAnimationFrame(()=>composerInput.current?.focus());}}>展开输入区</button></div>
          {ownOffline&&<p className="composer-owner-note" role="status">你已离线，接待提醒与新回复已暂停。请在顶部切换为“在线”或“挂机”后继续；聊天记录和未发送内容仍保留。</p>}
          {!remote&&<label className="toggle-row conversation-automation"><div><strong>新增消息自动回复</strong><small>优先使用固定回答及已审核资料；资料不足、发票及改单先提示等候，再提醒人工。</small></div><input type="checkbox" role="switch" aria-label="新增消息自动回复" checked={autoReply} disabled={processing||takingOver||current.mode==='human'||!seat?.enabled||belongsToOther} onChange={event=>setAutoReply(event.target.checked)}/></label>}
          {!remote&&<div className="composer-status"><Badge tone={current.mode==='human'?'amber':seat?.enabled?'purple':''}>{composerStatusLabel}</Badge><Button variant="subtle" icon={Sparkles} busy={generating===current.id} disabled={processing||takingOver||current.mode==='human'||!seat?.enabled||!lastBuyer||replied||belongsToOther} onClick={generate}>手动生成一次</Button></div>}
          {belongsToOther&&<p className="composer-owner-note">当前会话已分配给{assignedName}，你仍可查看和复制消息。请先重新分配再回复。</p>}
          <form onSubmit={add} onDragOver={event=>{if(Array.from(event.dataTransfer.types).includes('Files'))event.preventDefault();}} onDrop={event=>{const files=Array.from(event.dataTransfer.files||[]);if(files.length){event.preventDefault();uploadFiles(files);}}}>
            <ComposerTools key={current.id} api={api} disabled={composerDisabled} allowImages={canReply} onInsert={insertText} onFiles={uploadFiles} onSelectImage={selectImage} platform={remote?'wechat':null} accountId={current.account_id} onProduct={card=>{if(!canReply)return;if(images.length>=4){onError('每条回复最多4个附件/商品卡片。');return;}setProductCard(card);}}>
              <VoiceComposer key={'voice-'+current.id} api={api} contextKey={current.id} disabled={processing||takingOver||!canReply} onInsert={insertText} onSelectAsset={selectImage} onBusy={setUploading}/>
              {remote&&<Badge tone={current.mode==='human'?'amber':seat?.enabled?'purple':''}>{composerStatusLabel}</Badge>}
            </ComposerTools>
            {quote&&<div className="composer-selection"><strong>引用：</strong><button type="button" aria-label="取消引用" disabled={processing} onClick={()=>setQuote(null)}>×</button><MessageQuote message={{conversation_id:current.id,meta:{quote:{id:quote.id,text:quote.body}}}} messages={messages} quoteIndex={quoteIndex} conversationId={current.id} api={api} onLocate={locateQuotedMessage} renderKnowledge={image=><KnowledgeImage image={image}/>}/><small>发送到微信时以引用文字展示；下方预览可查看原图或定位原消息。</small></div>}
            {productCard&&<div className="composer-selection">商品卡片：{productCard.title}<button type="button" aria-label="移除商品卡片" disabled={processing} onClick={()=>setProductCard(null)}>×</button></div>}
            {images.length>0&&<div className="pending-chat-images" aria-label="待发送附件">{images.map(image=><div key={image.id}><ChatImage image={image} api={api} compact/><button type="button" disabled={processing} aria-label={'移除附件 '+image.name} onClick={()=>setImages(previous=>previous.filter(entry=>entry.id!==image.id))}><X size={14}/></button></div>)}</div>}
            {uploading&&<p className="media-upload-progress" role="status">正在处理附件，请稍候…</p>}
            <textarea ref={composerInput} aria-label={remote?'发送给微信买家的回复':current.mode==='human'?'人工回复记录':'模拟买家消息'} rows="2" maxLength="2000" value={text} onChange={event=>setText(event.target.value)} onPaste={event=>{const files=Array.from(event.clipboardData.items||[]).filter(item=>item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);if(files.length){event.preventDefault();uploadFiles(files);}}} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229){event.preventDefault();if(!event.repeat&&!composerDisabled&&(text.trim()||images.length||productCard))event.currentTarget.form.requestSubmit();}}} disabled={composerDisabled} placeholder={ownOffline?'请先切换为在线或挂机，再回复买家':belongsToOther?'请先重新分配这段会话':remote?(current.mode==='human'?'输入回复，可粘贴截图。Enter发送，Shift+Enter换行。':'点击“人工接管”后可回复真实买家'):current.mode==='human'?'输入人工回复，也可添加附件…':'输入模拟买家问题…'} required={!images.length&&!productCard}/>
            <div className="composer-footer"><small>{current.mode==='human'?'人工接管时，AI自动回复已暂停':waitingForHuman?'已提示买家等候，请人工接管':!seat?.enabled?'席位已暂停，消息只保存':autoReply?'新增测试消息后自动回复':'可发送测试消息后手动生成'}<span className="composer-shortcut">Enter发送 · Shift＋Enter换行 · 草稿自动保留</span></small><Button icon={Send} variant="primary" busy={working} disabled={(!text.trim()&&!images.length&&!productCard)||composerDisabled}>{remote?'发送到微信':current.mode==='human'?'保存记录':'发送测试消息'}</Button></div>
          </form>
        </div>
      </section>{showEvidence&&<aside className="evidence-panel"><div className="panel-title"><h2>最近回答依据</h2><BookOpen size={17}/></div>{lastResult?<><Badge tone={lastResult.action==='handoff'?'amber':'purple'}>{actionLabel[lastResult.action]}</Badge><p className="evidence-reason">{lastResult.reason}</p>{lastResult.answerScope==='general'?<p className="muted small">结合聊天上下文处理。</p>:<SourceList sources={lastResult.sources}/>}</>:<Empty icon={BookOpen} title="等待第一份草稿">生成后可在这里核对资料。</Empty>}</aside>}</>:<Empty title="先选择一段会话">选择左侧买家开始接待。</Empty>}
    </div>
    {logistics&&current&&<Drawer closeLabel="关闭物流查询"><OrderLogisticsPanel key={current.id} api={api} conversation={current} actor={actor} initialOrderId={logistics.orderId} onClose={()=>setLogistics(null)} onOrderNotes={orderId=>openOrder({id:orderId})} onAftersales={orderId=>{setLogistics(null);setAftersales({orderId});}}/></Drawer>}
    {orderNotes&&current&&<Drawer closeLabel="关闭订单备注"><OrderNotesPanel key={current.id} api={api} conversation={current} actor={actor} initialOrderId={orderNotes.orderId} onChanged={refresh} onClose={()=>setOrderNotes(null)} onLogistics={data.logisticsEnabled?openLogistics:undefined} onAftersales={orderId=>{setOrderNotes(null);setAftersales({orderId});}}/></Drawer>}
    {aftersales&&current&&<Drawer closeLabel="关闭退款换货"><ConversationAftersalesPanel key={current.id+':'+aftersales.orderId} api={api} conversation={current} actor={actor} initialOrderId={aftersales.orderId} onChanged={refresh} onClose={()=>setAftersales(null)}/></Drawer>}
  </section>;
}

function Rules({settings,busy,onSave}){
  const [values,updateValues]=useState(settings),dirty=useRef(false);const setValues=value=>{dirty.current=true;updateValues(value);};useEffect(()=>{if(!dirty.current)updateValues(settings);},[settings]);
  return <form className="settings-layout" onSubmit={e=>{e.preventDefault();onSave({storeName:values.storeName,brandTone:values.brandTone,shortReplies:values.shortReplies,transferOnComplaint:values.transferOnComplaint,voiceReplies:!!values.voiceReplies}).then(()=>{dirty.current=false;}).catch(()=>{});}}><section className="panel"><div className="panel-title"><h2>店铺与表达</h2><Shirt size={19}/></div><Field label="店铺名称"><input value={values.storeName} required maxLength="60" onChange={e=>setValues({...values,storeName:e.target.value})}/></Field><Field label="回复风格"><textarea rows="3" value={values.brandTone} required maxLength="300" onChange={e=>setValues({...values,brandTone:e.target.value})}/></Field><label className="toggle-row"><div><strong>优先简短回复</strong><small>先回答买家当前问题，避免堆叠营销话术</small></div><input type="checkbox" role="switch" checked={values.shortReplies} onChange={e=>setValues({...values,shortReplies:e.target.checked})}/></label><label className="toggle-row"><div><strong>买家发语音时附上AI语音文件</strong><small>先回复文字，再附音频文件；需人工处理的问题仍先提示等候。语音生成会调用千问语音模型。</small></div><input type="checkbox" role="switch" aria-label="买家语音自动附语音文件" checked={!!values.voiceReplies} onChange={e=>setValues({...values,voiceReplies:e.target.checked})}/></label><Button variant="primary" icon={Check} busy={busy}>保存接待规则</Button></section><section className="panel"><div className="panel-title"><h2>人工处理与回复边界</h2><ShieldCheck size={19}/></div><label className="toggle-row"><div><strong>其他具体投诉转人工</strong><small>售后优先使用固定回答及已审核资料；发票和实际操作始终交人工</small></div><input type="checkbox" role="switch" checked={values.transferOnComplaint} onChange={e=>setValues({...values,transferOnComplaint:e.target.checked})}/></label>{[['售后类问答','结合上下文优先使用固定回答及已审核知识；缺少依据时转人工，23:00—08:00提示次日早8点处理'],['所有发票问题','开票、补票、抬头、税号等先提示等候，再提醒人工'],['改地址、改码数、改款式、订单备注','结合买家分条消息识别，先发等候提示，再提醒人工接手'],['威胁、粗口和情绪发泄','单纯情绪由 AI 平和回应；售后优先使用已审核回答，发票始终交人工'],['买家明确要求人工','始终保留人工处理入口'],['资料缺少或未审核','先提示买家等候，再通知人工接管'],['退款、换货操作','人工核对订单、金额和商品，店主确认后提交；AI不执行资金操作'],['人工接管后的未完成草稿','丢弃过期结果，避免继续回复']].map(([a,b])=><div className="fixed-rule" key={a}><CheckCircle2 size={18}/><div><strong>{a}</strong><small>{b}</small></div><Badge>始终启用</Badge></div>)}</section></form>;
}

createRoot(document.getElementById('root')).render(<><AccessGate api={api}>{({status,reload})=><App accessStatus={status} onAccessChanged={reload}/>}</AccessGate><SiteRegistration/><DuplicateConfirmationHost/></>);
