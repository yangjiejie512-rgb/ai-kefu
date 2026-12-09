import React,{useEffect,useRef,useState} from 'react';
import {AlertCircle,BookOpen,CheckCircle2,Code2,Download,FileImage,FileSpreadsheet,FileText,ImagePlus,LoaderCircle,MessageCircle,Paperclip,Pause,Pencil,Plus,RefreshCw,Send,ShieldCheck,Sparkles,UploadCloud,X} from 'lucide-react';
import {ChatText} from './ChatMedia.jsx';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './training-coach.css';

const types={guidance:'接待表达约定',handoff:'转人工条件',qa:'标准问答'};
const statuses={draft:'待确认',approved:'已启用',paused:'已暂停'};
const text=value=>typeof value==='string'?value:'';
const array=value=>Array.isArray(value)?value:[];
const accountOf=value=>text(value?.accountId??value?.account_id);
const productOf=value=>text(value?.productId??value?.product_id);
const date=value=>{const timestamp=Date.parse(value||'');return Number.isFinite(timestamp)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(timestamp):'';};
const makeId=()=>globalThis.crypto?.randomUUID?.()||'coach-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,14);
const attachmentLimit=20*1024*1024,attachmentCount=6;
const attachmentAccept='.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.tsv,.json,.xlsx,.xls,.docx,.pdf';
const attachmentUrl=(sessionId,id)=>'/training/coach/sessions/'+encodeURIComponent(sessionId)+'/attachments/'+encodeURIComponent(id);
const attachmentIds=rows=>array(rows).map(row=>text(row.id)).filter(Boolean);
const sameIds=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const bytesLabel=value=>Number(value)>=1024*1024?(Number(value)/1024/1024).toFixed(1)+'MB':Math.ceil((Number(value)||0)/1024)+'KB';
const attachmentSnapshot=value=>array(value).filter(row=>row&&typeof row.id==='string'&&row.id.length<=100).slice(0,attachmentCount).map(row=>({id:row.id,name:text(row.name).slice(0,160),kind:text(row.kind),mimeType:text(row.mimeType),bytes:Number(row.bytes)||0,messageId:text(row.messageId),status:'loading'}));
const draftMemory=new Map();
function readDraft(actorId,sessionId){
  const key=(actorId||'memory')+':'+sessionId;
  let value=draftMemory.get(key);
  if(actorId)try{value=JSON.parse(sessionStorage.getItem('ai-kefu:coach-draft:v1:'+key)||'null')||value;}catch{}
  if(!value||typeof value!=='object')return {text:'',pending:null,attachments:[]};
  return {text:text(value.text).slice(0,6000),attachments:attachmentSnapshot(value.attachments),pending:value.pending&&typeof value.pending.requestId==='string'&&typeof value.pending.content==='string'?{requestId:value.pending.requestId,content:value.pending.content.slice(0,6000),attachmentIds:array(value.pending.attachmentIds).filter(id=>typeof id==='string').slice(0,attachmentCount)}:null};
}
function writeDraft(actorId,sessionId,value){
  if(!sessionId)return;
  const key=(actorId||'memory')+':'+sessionId;
  const stored={...value,attachments:attachmentSnapshot(value.attachments)};
  draftMemory.set(key,stored);
  if(actorId)try{if(stored.text||stored.pending||stored.attachments.length)sessionStorage.setItem('ai-kefu:coach-draft:v1:'+key,JSON.stringify(stored));else sessionStorage.removeItem('ai-kefu:coach-draft:v1:'+key);}catch{}
}
function download(content,filename,mimeType='text/markdown;charset=utf-8'){
  if(typeof content!=='string')throw new Error('导出内容格式无效，请稍后重试。');
  const url=URL.createObjectURL(new Blob(mimeType.startsWith('application/json')?[content]:['\ufeff',content],{type:mimeType})),link=document.createElement('a');
  link.href=url;link.download=text(filename).replace(/[\\/\x00-\x1f]/g,'').slice(0,160)||'AI客服-经验总结.md';
  document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function AttachmentPreview({src,name,onClose}){
  const ref=useRef();useOutsideDismiss({ref,onDismiss:onClose});
  useEffect(()=>{ref.current?.showModal();},[]);
  return <dialog ref={ref} className="coach-attachment-preview" aria-label="训练截图预览" onCancel={event=>{event.preventDefault();onClose();}}><header><strong>{name}</strong><button type="button" className="icon-button" aria-label="关闭截图预览" onClick={onClose}><X size={19}/></button></header><img src={src} alt={name||'训练截图'}/></dialog>;
}

function CoachAttachment({attachment,api,sessionId,onRemove,onRetry,disabled=false}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[preview,setPreview]=useState(''),[loaded,setLoaded]=useState(null),[reading,setReading]=useState(false);
  const alive=useRef(true),urlRef=useRef(''),lock=useRef(false),context=useRef(0);
  useEffect(()=>{alive.current=true;context.current++;setPreview('');setError('');setLoaded(null);setReading(false);setBusy(false);lock.current=false;return()=>{alive.current=false;context.current++;if(urlRef.current)URL.revokeObjectURL(urlRef.current);urlRef.current='';};},[api,sessionId,attachment.id]);
  const status=attachment.status||'ready',image=attachment.kind==='image'||text(attachment.mimeType).startsWith('image/'),Icon=image?FileImage:attachment.kind==='table'?FileSpreadsheet:FileText;
  const extracted=attachment.text!==undefined?attachment:loaded;
  const title=({uploading:'正在上传并读取…',loading:'正在核对附件…',processing:'正在读取…',ready:'已读取',failed:'读取未完成'})[status]||'待核对';
  async function open(save=false){
    if(lock.current||!attachment.id)return;lock.current=true;setBusy(true);setError('');const stamp=context.current;
    try{const blob=await api(attachmentUrl(sessionId,attachment.id)+'/content','GET',undefined,{responseFormat:'blob',timeoutMs:120000});if(!alive.current||stamp!==context.current)return;
      const src=URL.createObjectURL(blob);
      if(!save&&image){if(urlRef.current)URL.revokeObjectURL(urlRef.current);urlRef.current=src;setPreview(src);}
      else{const link=document.createElement('a');link.href=src;link.download=text(attachment.name).replace(/[\\/\x00-\x1f]/g,'').slice(0,160)||'训练附件';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(src),1000);}
    }catch(caught){if(alive.current&&stamp===context.current)setError(caught.message||'附件暂时无法读取，请重试。');}
    finally{if(alive.current&&stamp===context.current){lock.current=false;setBusy(false);}}
  }
  async function readExtracted(event){
    if(!event.currentTarget.open||extracted||reading||!attachment.id)return;
    const stamp=context.current;setReading(true);setError('');
    try{const result=await api(attachmentUrl(sessionId,attachment.id));if(alive.current&&stamp===context.current)setLoaded(result.attachment||null);}
    catch(caught){if(alive.current&&stamp===context.current)setError(caught.message||'读取内容暂时无法展开，请重试。');}
    finally{if(alive.current&&stamp===context.current)setReading(false);}
  }
  function closePreview(){setPreview('');if(urlRef.current)URL.revokeObjectURL(urlRef.current);urlRef.current='';}
  return <article className={'coach-attachment '+status}><div className="coach-attachment-head"><Icon size={18}/><div><strong title={attachment.name}>{attachment.name||'训练附件'}</strong><small>{bytesLabel(attachment.bytes)} · {title}{attachment.truncated?' · 部分读取':''}</small></div>{['uploading','loading','processing'].includes(status)&&<LoaderCircle size={16} className="spin"/>}{onRemove&&<button type="button" className="icon-button" aria-label={'移除附件 '+(attachment.name||'训练附件')} disabled={disabled} onClick={onRemove}><X size={16}/></button>}</div>
    {(attachment.truncated||extracted?.truncated)&&<p className="coach-attachment-partial">只读取了部分内容，请展开核对；未读取部分不会作为已掌握资料。</p>}
    {array(attachment.warnings).length>0&&<ul className="coach-attachment-warnings">{attachment.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}
    {attachment.error&&<p className="coach-attachment-error">{attachment.error}</p>}
    {attachment.id&&!['uploading','loading','processing'].includes(status)&&<details className="coach-attachment-text" onToggle={readExtracted}><summary>查看实际读取内容</summary>{reading?<p>正在读取…</p>:extracted?<><pre>{extracted.text||'没有识别出可供训练使用的文字，请重新读取或补充文字说明。'}</pre>{!array(attachment.warnings).length&&array(extracted.warnings).length>0&&<ul className="coach-attachment-warnings">{extracted.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}</>:<p>展开后会核对附件读取结果。</p>}</details>}
    {attachment.id&&!['uploading','loading'].includes(status)&&<div className="coach-attachment-actions">{image&&<button type="button" disabled={busy} onClick={()=>open(false)}>预览截图</button>}<button type="button" disabled={busy} onClick={()=>open(true)}><Download size={12}/>{busy?'正在读取':'下载原件'}</button>{status==='failed'&&onRetry&&<button type="button" disabled={disabled} onClick={onRetry}><RefreshCw size={12}/>重新读取</button>}</div>}
    {error&&<p className="coach-attachment-error" role="alert">{error}</p>}{preview&&<AttachmentPreview src={preview} name={attachment.name} onClose={closePreview}/>}
  </article>;
}
function scopeLabel(value,accounts,products){
  const aid=accountOf(value),pid=productOf(value);
  return [(aid?accounts.find(row=>row.id===aid)?.name||'原店铺':'公司通用'),pid?products.find(row=>row.id===pid)?.title||'原商品':'通用问题'].join(' · ');
}
function ScopePicker({accounts,products,accountId,productId,onAccount,onProduct,disabled=false,exportMode=false}){
  return <div className="coach-scope-fields">
    <label className="field"><span>{exportMode?'导出店铺范围':'适用店铺'}</span><select value={accountId} disabled={disabled} onChange={event=>onAccount(event.target.value)}><option value="">{exportMode?'全部店铺经验':'公司通用 · 所有店铺'}</option>{accountId&&!accounts.some(row=>row.id===accountId)&&<option value={accountId}>原店铺</option>}{accounts.map(row=><option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
    <label className="field"><span>{exportMode?'导出商品范围':'适用商品'}</span><select value={productId} disabled={disabled} onChange={event=>onProduct(event.target.value)}><option value="">{exportMode?'全部商品及通用经验':'通用问题 · 不限定商品'}</option>{productId&&!products.some(row=>row.id===productId)&&<option value={productId}>原商品已归档</option>}{products.filter(row=>!row.status||row.status==='active').map(row=><option value={row.id} key={row.id}>{row.title}</option>)}</select></label>
  </div>;
}

function NewSession({accounts,products,busy,error,onCreate,onClose}){
  const ref=useRef(),[title,setTitle]=useState(''),[accountId,setAccount]=useState(''),[productId,setProduct]=useState('');
  useOutsideDismiss({ref,disabled:busy,onDismiss:onClose});
  useEffect(()=>{ref.current?.showModal();},[]);
  return <dialog ref={ref} className="coach-editor-dialog" aria-labelledby="coach-new-session-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <header><div><h2 id="coach-new-session-title">新建训练对话</h2><p>先选择这次指导适用的店铺和商品。</p></div><button type="button" className="icon-button" disabled={busy} aria-label="关闭新建训练对话" onClick={onClose}><X size={18}/></button></header>
    <form onSubmit={event=>{event.preventDefault();onCreate({title:title.trim()||'新的训练对话',accountId,productId});}}>
      <fieldset disabled={busy}><label className="field"><span>对话名称</span><input maxLength="80" value={title} onChange={event=>setTitle(event.target.value)} placeholder="例如：售后边界与接待语气"/></label><ScopePicker accounts={accounts} products={products} accountId={accountId} productId={productId} onAccount={setAccount} onProduct={setProduct}/></fieldset>
      <p className="coach-muted">对话会保存。AI整理出的规则，需要你确认启用后才会参与接待。</p>
      {error&&<p className="coach-error" role="alert">{error}</p>}
      <div className="coach-dialog-actions"><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="button primary" disabled={busy}>{busy?<LoaderCircle size={15} className="spin"/>:<Plus size={15}/>}创建并开始</button></div>
    </form>
  </dialog>;
}

function RuleEditor({rule,accounts,products,onSave,onClose}){
  const ref=useRef(),lock=useRef(false);
  const [type,setType]=useState(types[rule.type]?rule.type:'guidance'),[title,setTitle]=useState(text(rule.title)),[content,setContent]=useState(text(rule.content)),[keywords,setKeywords]=useState(array(rule.keywords).join('\n'));
  const [question,setQuestion]=useState(text(rule.question)),[answer,setAnswer]=useState(text(rule.answer)),[accountId,setAccount]=useState(accountOf(rule)),[productId,setProduct]=useState(productOf(rule));
  const [busy,setBusy]=useState(''),[error,setError]=useState('');
  const values=()=>({...rule,type,title,content,keywords:keywords.split(/[,，;；\n]/).map(value=>value.trim()).filter(Boolean),question,answer,accountId,productId});
  const close=()=>{if(!busy)onClose(values());};
  useOutsideDismiss({ref,disabled:!!busy,onDismiss:close});
  useEffect(()=>{ref.current?.showModal();},[]);
  async function save(status){
    if(lock.current)return;setError('');const value=values();
    if(!title.trim()){setError('请填写便于查看的规则名称。');return;}
    if(type==='qa'&&(!question.trim()||!answer.trim())){setError('请补全买家问题和确认后的标准回答。');return;}
    if(type!=='qa'&&!content.trim()){setError('请写清这条接待约定或转人工条件。');return;}
    if(type==='handoff'&&status==='approved'&&!value.keywords.length){setError('请填写触发转人工的具体关键词，再确认启用。');return;}
    if(type==='handoff'&&(value.keywords.length>30||value.keywords.some(keyword=>keyword.length>100))){setError('转人工关键词最多30个，每个不超过100字。');return;}
    lock.current=true;setBusy(status);
    try{await onSave({...value,title:title.trim(),content:type==='qa'?(content.trim()||'买家问题：'+question.trim()+'\n标准回答：'+answer.trim()):content.trim(),question:question.trim(),answer:answer.trim(),status,expectedVersion:rule.version??0});}
    catch(caught){setError(caught.message||'规则暂未保存，请重试。');}
    finally{lock.current=false;setBusy('');}
  }
  return <dialog ref={ref} className="coach-editor-dialog" aria-labelledby="coach-rule-editor-title" onCancel={event=>{event.preventDefault();close();}}>
    <header><div><h2 id="coach-rule-editor-title">{rule.id?'核对训练规则':'新增接待规则'}</h2><p>确认内容与适用范围，再选择保存或启用。</p></div><button type="button" className="icon-button" aria-label="关闭训练规则编辑" disabled={!!busy} onClick={close}><X size={18}/></button></header>
    <fieldset disabled={!!busy}><div className="coach-rule-fields"><label className="field"><span>规则类型</span><select value={type} onChange={event=>setType(event.target.value)}>{Object.entries(types).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label><label className="field"><span>规则名称</span><input value={title} maxLength="120" onChange={event=>setTitle(event.target.value)}/></label></div>
      <ScopePicker accounts={accounts} products={products} accountId={accountId} productId={productId} onAccount={setAccount} onProduct={setProduct}/>
      {type==='qa'?<><label className="field"><span>买家会怎样询问</span><textarea rows="3" maxLength="2000" value={question} onChange={event=>setQuestion(event.target.value)}/></label><label className="field"><span>确认后的标准回答</span><textarea rows="5" maxLength="3000" value={answer} onChange={event=>setAnswer(event.target.value)}/></label><label className="field"><span>补充说明（可选）</span><textarea rows="2" maxLength="6000" value={content} onChange={event=>setContent(event.target.value)}/></label></>:<label className="field"><span>{type==='handoff'?'转人工条件说明':'接待表达约定'}</span><textarea rows="5" maxLength="4000" value={content} onChange={event=>setContent(event.target.value)}/></label>}
      {type==='handoff'&&<label className="field"><span>触发关键词</span><textarea rows="3" maxLength="3000" value={keywords} onChange={event=>setKeywords(event.target.value)} placeholder={'例如：衣服破了\n包裹丢失'}/><small>每行一个，或用逗号分隔。系统会按这些关键词触发转人工，请使用明确的词句。</small></label>}
    </fieldset>
    <p className="coach-rule-boundary"><ShieldCheck size={15}/>发票、改单和买家明确要求人工等系统规则仍优先，不会被这条约定取消。</p>
    {error&&<p className="coach-error" role="alert">{error}</p>}
    <div className="coach-dialog-actions"><button type="button" className="button" disabled={!!busy} onClick={close}>暂不保存</button><button type="button" className="button" disabled={!!busy} onClick={()=>save('draft')}>{busy==='draft'&&<LoaderCircle size={15} className="spin"/>}保存为待确认</button><button type="button" className="button primary" disabled={!!busy} onClick={()=>save('approved')}>{busy==='approved'?<LoaderCircle size={15} className="spin"/>:<CheckCircle2 size={15}/>}确认并启用</button></div>
  </dialog>;
}

function RuleCard({rule,accounts,products,onEdit,onPause,busy=false}){
  const status=rule.status||'draft';
  return <article className="coach-rule-card"><div className="coach-rule-card-heading"><span className={'coach-rule-status '+status}>{statuses[status]||'待确认'}</span><small>{types[rule.type]||'接待规则'}</small></div><h4>{rule.title||'待命名规则'}</h4><p>{rule.type==='qa'?rule.question:rule.content}</p>{rule.type==='qa'&&<blockquote>{rule.answer}</blockquote>}{rule.type==='handoff'&&array(rule.keywords).length>0&&<div className="coach-rule-keywords">{rule.keywords.map((keyword,index)=><span key={index}>{keyword}</span>)}</div>}<small className="coach-rule-scope">{scopeLabel(rule,accounts,products)}</small><div className="coach-rule-card-actions"><button type="button" className="button" disabled={busy} onClick={()=>onEdit(rule)}><Pencil size={14}/>{status==='draft'?'核对并启用':'编辑'}</button>{status==='approved'&&<button type="button" className="button" disabled={busy} onClick={()=>onPause(rule)}><Pause size={14}/>暂停</button>}</div></article>;
}

export function TrainingExperienceExport({api,accounts=[],products=[],onExport}){
  const [accountId,setAccount]=useState(''),[productId,setProduct]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState(''),[result,setResult]=useState(null);
  const alive=useRef(true),lock=useRef(false),serial=useRef(0);
  useEffect(()=>{alive.current=true;lock.current=false;setBusy('');setError('');setResult(null);return()=>{alive.current=false;serial.current++;};},[api]);
  async function exportFile(format){
    if(lock.current)return;lock.current=true;setBusy(format);setError('');setResult(null);const stamp=++serial.current;
    try{const params=new URLSearchParams({format,...(accountId?{accountId}:{}),...(productId?{productId}:{})});const data=await api('/training/experience?'+params,'GET',undefined,{timeoutMs:120000});if(!alive.current||stamp!==serial.current)return;download(data.content,data.filename,data.mimeType);setResult(data.summary||{});onExport?.(data);}
    catch(caught){if(alive.current&&stamp===serial.current)setError(caught.message||'经验暂时无法导出，请稍后重试。');}
    finally{if(alive.current&&stamp===serial.current){lock.current=false;setBusy('');}}
  }
  return <section className="coach-experience panel" aria-label="AI经验导出"><header><div><span className="coach-eyebrow">经验归你保存</span><h2><Download size={20}/>整理与导出经验</h2><p>系统内换模型时，已确认的资料仍然保留。要交给外部模型，可把经验总结文件交给它阅读。</p></div></header>
    <ScopePicker accounts={accounts} products={products} accountId={accountId} productId={productId} onAccount={setAccount} onProduct={setProduct} disabled={!!busy} exportMode/>
    <div className="coach-export-includes"><h3>文件包含哪些内容</h3><p>已启用的训练约定、转人工条件、固定回答、已审核商品知识、标准问答，以及必须遵守的人工接管边界。</p><p>不包含待确认讨论、登录信息、模型密钥或原始买家记录。原图片和视频只列清单，迁移时需另行携带。</p></div>
    <div className="coach-export-options"><article><FileText size={24}/><div><h3>给下一个模型看的经验总结</h3><p>Markdown文字文件，可阅读、修改，也可作为新模型的参考资料。</p></div><button type="button" className="button primary" disabled={!!busy} onClick={()=>exportFile('markdown')}>{busy==='markdown'?<LoaderCircle size={15} className="spin"/>:<Download size={15}/>}导出经验总结 .md</button></article><article><BookOpen size={24}/><div><h3>保留完整的结构化内容</h3><p>JSON格式，保留各条资料与适用范围。此入口负责导出，暂不自动导入其他系统。</p></div><button type="button" className="button" disabled={!!busy} onClick={()=>exportFile('json')}>{busy==='json'?<LoaderCircle size={15} className="spin"/>:<Download size={15}/>}导出结构化备份 .json</button></article></div>
    {error&&<p className="coach-error" role="alert">{error}</p>}{result&&<div className="coach-export-result" role="status"><CheckCircle2 size={18}/><div><strong>经验文件已生成</strong><p>{[['rules','训练规则'],['fixedReplies','固定回答'],['knowledge','审核知识'],['trainingSamples','标准问答'],['mediaManifest','素材清单']].map(([key,label])=>label+' '+(Number(result[key])||0)+' 条').join(' · ')}</p>{(Array.isArray(result.conflicts)?result.conflicts.length:Number(result.conflicts))>0&&<p>文件同时标明了资料中的冲突，请核对后再交给其他模型使用。</p>}</div></div>}
  </section>;
}

export default function TrainingCoach({api,accounts=[],products=[],actor,onChanged=()=>{},onEditingChange,onExport,initialSessionId='',onOpenCodeRepair}){
  const actorId=text(actor?.id),identity=actorId||'current-owner';
  const [view,setView]=useState('chat'),[sessions,setSessions]=useState([]),[sessionId,setSessionId]=useState(''),[detail,setDetail]=useState(null),[rules,setRules]=useState([]);
  const [draft,setDraft]=useState(''),[pending,setPending]=useState(null),[loading,setLoading]=useState(true),[reading,setReading]=useState(false),[sending,setSending]=useState(false),[creating,setCreating]=useState(false),[ruleBusy,setRuleBusy]=useState('');
  const [attachments,setAttachments]=useState([]),[uploading,setUploading]=useState(false),[dragging,setDragging]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[newSession,setNewSession]=useState(false),[editing,setEditing]=useState(null),[ruleStatus,setRuleStatus]=useState('');
  const alive=useRef(true),context=useRef(0),readSerial=useRef(0),listSerial=useRef(0),sendLock=useRef(false),createLock=useRef(false),ruleLock=useRef(false),uploadLock=useRef(false),selected=useRef(''),identityRef=useRef(identity),draftRef=useRef({text:'',pending:null,attachments:[]}),notify=useRef(onChanged),editDrafts=useRef(new Map()),logRef=useRef(),fileRef=useRef(),imageRef=useRef();
  identityRef.current=identity;notify.current=onChanged;selected.current=sessionId;draftRef.current={text:draft,pending,attachments};
  const current=(stamp,key=identity)=>alive.current&&stamp===context.current&&key===identityRef.current;
  const busy=sending||creating||!!ruleBusy||uploading;
  const canRepairCode=actor?.role==='owner'&&!actor?.legacyLocal&&typeof onOpenCodeRepair==='function';
  const attachmentsReady=attachments.every(row=>row.id&&row.status==='ready');
  const isRetry=pending?.content===draft.trim()&&sameIds(pending.attachmentIds||[],attachmentIds(attachments));
  const activeSession=detail?.session&&detail.session.id===sessionId?detail.session:sessions.find(row=>row.id===sessionId);
  const messages=detail?.session?.id===sessionId?array(detail.messages):[],sessionRules=detail?.session?.id===sessionId?array(detail.rules):[];
  const shownRules=ruleStatus?rules.filter(rule=>rule.status===ruleStatus):rules;
  const draftDirty=!!draft.trim()||!!attachments.length||sending||creating||uploading||!!editing;
  useEffect(()=>{onEditingChange?.(draftDirty);return()=>onEditingChange?.(false);},[draftDirty,onEditingChange]);
  useEffect(()=>{if(!draft.trim()&&!attachments.length)return;const warn=event=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[draft,attachments.length]);
  useEffect(()=>{logRef.current?.scrollTo({top:logRef.current.scrollHeight,behavior:'smooth'});},[sessionId,messages.length,sending]);

  function setConversationDraft(id,value){const next={text:text(value.text),pending:value.pending||null,attachments:array(value.attachments)};setDraft(next.text);setPending(next.pending);setAttachments(next.attachments);draftRef.current=next;writeDraft(actorId,id,next);}
  function updateDraft(value){const previous=draftRef.current;setConversationDraft(sessionId,{...previous,text:value,pending:previous.pending?.content===value.trim()?previous.pending:null});}
  function changeAttachments(id,change){const previous=draftRef.current;setConversationDraft(id,{...previous,attachments:change(array(previous.attachments)),pending:null});}
  async function hydrateAttachments(id,stamp,key,serial){
    const before=attachmentIds(draftRef.current.attachments);if(!before.length)return;
    const results=await Promise.allSettled(before.map(aid=>api(attachmentUrl(id,aid))));
    if(!current(stamp,key)||serial!==readSerial.current||selected.current!==id||!sameIds(before,attachmentIds(draftRef.current.attachments)))return;
    const rows=results.map((result,index)=>result.status==='fulfilled'&&result.value.attachment?result.value.attachment:{...draftRef.current.attachments[index],status:'failed',error:result.reason?.message||'附件暂时无法核对，请刷新后重试。'});
    setConversationDraft(id,{...draftRef.current,attachments:rows});
  }
  async function readSession(id,stamp=context.current,key=identity){
    const serial=++readSerial.current;setReading(true);setDetail(null);
    try{const result=await api('/training/coach/sessions/'+encodeURIComponent(id));if(!current(stamp,key)||serial!==readSerial.current||selected.current!==id)return;setDetail(result);if(result.lastError)setError(result.lastError);await hydrateAttachments(id,stamp,key,serial);}
    catch(caught){if(current(stamp,key)&&serial===readSerial.current)setError(caught.message||'训练对话暂时无法读取。');}
    finally{if(current(stamp,key)&&serial===readSerial.current)setReading(false);}
  }
  async function reload({initial=false}={}){
    const stamp=context.current,key=identity,serial=++listSerial.current;setLoading(true);setError('');
    try{const [conversationRows,ruleRows]=await Promise.all([api('/training/coach/sessions'),api('/training/coach/rules')]);if(!current(stamp,key)||serial!==listSerial.current)return;const next=array(conversationRows.sessions);setSessions(next);setRules(array(ruleRows.rules));const id=initial?(text(initialSessionId)||selected.current||next[0]?.id||''):selected.current;if(id){selected.current=id;setSessionId(id);if(initial)setConversationDraft(id,readDraft(actorId,id));await readSession(id,stamp,key);}}
    catch(caught){if(current(stamp,key)&&serial===listSerial.current)setError(caught.message||'AI训练暂时无法连接，请稍后刷新。');}
    finally{if(current(stamp,key)&&serial===listSerial.current)setLoading(false);}
  }
  useEffect(()=>{alive.current=true;context.current++;selected.current='';sendLock.current=false;createLock.current=false;ruleLock.current=false;uploadLock.current=false;setUploading(false);setDragging(false);setSending(false);setCreating(false);setRuleBusy('');setReading(false);setSessionId('');setSessions([]);setDetail(null);setRules([]);setDraft('');setPending(null);setAttachments([]);draftRef.current={text:'',pending:null,attachments:[]};setEditing(null);setNewSession(false);setView('chat');setError('');setNotice('');editDrafts.current.clear();reload({initial:true});return()=>{alive.current=false;context.current++;readSerial.current++;listSerial.current++;};},[api,identity,initialSessionId]);
  async function selectSession(id){if(busy||id===sessionId)return;writeDraft(actorId,sessionId,draftRef.current);selected.current=id;setSessionId(id);setConversationDraft(id,readDraft(actorId,id));setNotice('');setError('');await readSession(id);}
  async function createSession(value){
    if(createLock.current||busy)return;createLock.current=true;setCreating(true);setError('');const stamp=context.current,key=identity;
    try{const result=await api('/training/coach/sessions','POST',value);if(!current(stamp,key))return;const row=result.session;if(!row?.id)throw new Error('新对话暂未返回，请刷新列表核对。');writeDraft(actorId,sessionId,draftRef.current);setSessions(previous=>[row,...previous.filter(item=>item.id!==row.id)]);selected.current=row.id;setSessionId(row.id);readSerial.current++;setReading(false);setDetail(result);setConversationDraft(row.id,readDraft(actorId,row.id));setNewSession(false);setView('chat');setNotice('可以直接告诉AI你希望怎样接待，整理后再确认规则。');}
    catch(caught){if(current(stamp,key))setError(caught.message||'训练对话创建失败，请刷新列表核对。');}
    finally{if(current(stamp,key)){createLock.current=false;setCreating(false);}}
  }
  async function uploadFiles(input){
    const files=Array.from(input||[]),id=sessionId;if(!files.length||!id||busy||reading||uploadLock.current)return;
    if(draftRef.current.attachments.length+files.length>attachmentCount){setError('每条指导最多添加6个附件，请分批发送。');return;}
    const invalid=files.find(file=>!attachmentAccept.split(',').includes('.'+file.name.split('.').pop().toLowerCase())||file.size===0||file.size>attachmentLimit);
    if(invalid){setError('“'+invalid.name+'”无法添加。请使用支持的图片、文档或表格，每个文件须大于0且不超过20MB。');return;}
    const stamp=context.current,key=identity,rows=files.map(file=>({localId:makeId(),name:file.name,mimeType:file.type,bytes:file.size,status:'uploading'}));
    uploadLock.current=true;setUploading(true);setError('');setNotice('');changeAttachments(id,previous=>[...previous,...rows]);
    try{for(let index=0;index<files.length;index++){
      if(!current(stamp,key)||selected.current!==id)return;const file=files[index],localId=rows[index].localId;
      try{const result=await api('/training/coach/sessions/'+encodeURIComponent(id)+'/attachments?name='+encodeURIComponent(file.name)+'&mimeType='+encodeURIComponent(file.type||'application/octet-stream'),'POST',file,{raw:true,timeoutMs:150000});if(!current(stamp,key)||selected.current!==id)return;if(!result.attachment?.id)throw new Error('附件保存结果暂时无法确认，请移除后重新添加。');changeAttachments(id,previous=>previous.map(row=>row.localId===localId?result.attachment:row));}
      catch(caught){if(!current(stamp,key)||selected.current!==id)return;changeAttachments(id,previous=>previous.map(row=>row.localId===localId?{...row,status:'failed',error:(caught.message||'上传或读取失败。')+' 请移除后重新添加。'}:row));}
    }}finally{if(current(stamp,key)&&selected.current===id){uploadLock.current=false;setUploading(false);}}
  }
  async function removeAttachment(attachment){
    if(busy||reading||uploadLock.current)return;const id=sessionId,stamp=context.current,key=identity;
    if(!attachment.id||attachment.messageId){changeAttachments(id,rows=>rows.filter(row=>row!==attachment));return;}
    uploadLock.current=true;setUploading(true);setError('');
    try{await api(attachmentUrl(id,attachment.id),'DELETE');if(current(stamp,key)&&selected.current===id)changeAttachments(id,rows=>rows.filter(row=>row.id!==attachment.id));}
    catch(caught){if(current(stamp,key))setError((caught.message||'附件移除结果暂时无法确认。')+' 请刷新训练记录后核对。');}
    finally{if(current(stamp,key)&&selected.current===id){uploadLock.current=false;setUploading(false);}}
  }
  async function retryAttachment(attachment){
    if(busy||reading||uploadLock.current||!attachment.id)return;const id=sessionId,stamp=context.current,key=identity;
    uploadLock.current=true;setUploading(true);setError('');changeAttachments(id,rows=>rows.map(row=>row.id===attachment.id?{...row,status:'processing',error:''}:row));
    try{const result=await api(attachmentUrl(id,attachment.id)+'/retry','POST',{}, {timeoutMs:150000});if(current(stamp,key)&&selected.current===id){if(!result.attachment?.id)throw new Error('附件读取结果暂时无法确认。');changeAttachments(id,rows=>rows.map(row=>row.id===attachment.id?result.attachment:row));}}
    catch(caught){if(current(stamp,key)&&selected.current===id)changeAttachments(id,rows=>rows.map(row=>row.id===attachment.id?{...attachment,status:'failed',error:caught.message||'重新读取失败，请稍后重试。'}:row));}
    finally{if(current(stamp,key)&&selected.current===id){uploadLock.current=false;setUploading(false);}}
  }
  function pasteImage(event){
    const files=Array.from(event.clipboardData?.items||[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter(Boolean);
    if(files.length){event.preventDefault();uploadFiles(files);}
  }
  function restoreMessage(message){
    if(draftRef.current.text.trim()||draftRef.current.attachments.length){setError('当前有未发送的指导，请先发送或清空草稿，再重新编辑历史指导。');return;}
    setConversationDraft(sessionId,{text:text(message.content),pending:null,attachments:array(message.attachments).map(attachment=>({...attachment,messageId:message.id}))});
    setNotice('已恢复这条指导和附件，可以修改后重新发送。');
  }
  async function send(event){
    event?.preventDefault();const content=draft.trim(),id=sessionId,ids=attachmentIds(attachments);if(sendLock.current||uploadLock.current||busy||reading||!id||(!content&&!ids.length)||!attachmentsReady)return;
    const requestId=isRetry?pending.requestId:makeId(),stamp=context.current,key=identity;
    sendLock.current=true;setSending(true);setError('');setNotice('');setConversationDraft(id,{text:draft,attachments,pending:{requestId,content,attachmentIds:ids}});
    try{const result=await api('/training/coach/sessions/'+encodeURIComponent(id)+'/messages','POST',{content,requestId,attachmentIds:ids},{timeoutMs:150000});if(!current(stamp,key)||selected.current!==id)return;setDetail(result);if(result.session)setSessions(previous=>[result.session,...previous.filter(row=>row.id!==id)]);setConversationDraft(id,{text:'',pending:null,attachments:[]});setError(result.lastError||'');setNotice(result.lastError?'':'AI已整理完成，请核对下方待确认规则；确认启用后才会参与接待。');try{const all=await api('/training/coach/rules');if(current(stamp,key))setRules(array(all.rules));}catch{if(current(stamp,key))setNotice('对话已保存；全部规则列表暂时未刷新，请稍后刷新查看。');}}
    catch(caught){if(current(stamp,key))setError((caught.message||'发送结果暂时无法确认。')+' 输入内容已在本页保留，可刷新对话核对后再重试。');}
    finally{if(current(stamp,key)){sendLock.current=false;setSending(false);}}
  }
  async function notifyChanged(stamp,key){try{await notify.current?.();}catch{if(current(stamp,key))setNotice('规则已保存；工作台摘要暂时未刷新，可稍后刷新查看。');}}
  function openRule(rule){if(busy)return;const key=(rule.id||'new')+':'+(rule.version??0);setEditing(editDrafts.current.get(key)||rule);}
  async function saveRule(value){
    if(ruleLock.current)throw new Error('上一条规则还在保存，请稍候。');ruleLock.current=true;setRuleBusy(value.id||'new');setError('');const stamp=context.current,key=identity;
    try{const result=await api('/training/coach/rules'+(value.id?'/'+encodeURIComponent(value.id):''),value.id?'PUT':'POST',value);if(!current(stamp,key))return;const saved=result.rule||result;if(!saved?.id)throw new Error('规则保存结果暂时无法确认，请刷新核对。');setRules(previous=>[saved,...previous.filter(rule=>rule.id!==saved.id)]);setDetail(previous=>previous?{...previous,rules:array(previous.rules).some(rule=>rule.id===saved.id)?previous.rules.map(rule=>rule.id===saved.id?saved:rule):saved.sessionId===sessionId||saved.session_id===sessionId?[saved,...array(previous.rules)]:previous.rules}:previous);editDrafts.current.delete((value.id||'new')+':'+(value.expectedVersion??0));setEditing(null);if(!value.id)setView('rules');setNotice(saved.status==='approved'?'规则已确认启用，后续接待会使用相应范围的约定。':saved.status==='paused'?'规则已暂停，后续接待不再使用这条约定。':'已保存为待确认，尚未参与接待。');await notifyChanged(stamp,key);}
    finally{if(current(stamp,key)){ruleLock.current=false;setRuleBusy('');}}
  }
  async function pauseRule(rule){const stamp=context.current,key=identity;try{await saveRule({...rule,accountId:accountOf(rule),productId:productOf(rule),expectedVersion:rule.version,status:'paused'});}catch(caught){if(current(stamp,key))setError(caught.message||'规则暂未暂停，请刷新核对。');}}
  function exportDiscussion(){
    if(!activeSession||!messages.length)return;
    const content=['# AI客服训练讨论记录','','> 此文件包含训练讨论。未确认、失败或暂停的内容不能当作已启用接待规则。','> 附件只列清单，原件与实际读取文字请在训练对话中查看；迁移时请另行携带原件。',...(detail?.historyTruncated?['> 此讨论较长，文件仅包含当前显示的最近500条消息。已启用经验请另用经验导出保存。']:[]),'',`对话：${activeSession.title||'训练对话'}`,`适用范围：${scopeLabel(activeSession,accounts,products)}`,'',...messages.flatMap(message=>['## '+(message.role==='user'?'店主指导':'AI整理')+(message.state==='failed'?'（整理失败）':''),'',text(message.content),...array(message.attachments).flatMap(item=>['- 附件：'+item.name+' · '+bytesLabel(item.bytes)+' · '+(item.status==='ready'?'已读取':'读取未完成')+(item.truncated?' · 仅部分读取':''),...array(item.warnings).map(warning=>'  提示：'+warning)]),'']), '## 本对话规则状态','',...sessionRules.flatMap(rule=>['### '+(rule.title||'规则')+' · '+(statuses[rule.status]||'待确认'),'类型：'+(types[rule.type]||'接待规则'),'适用范围：'+scopeLabel(rule,accounts,products),'',rule.type==='qa'?`买家问题：${rule.question||''}\n标准回答：${rule.answer||''}`:rule.content||'',rule.type==='handoff'?'触发关键词：'+array(rule.keywords).join('、'):'',''])].join('\n');
    try{download(content,'AI客服-训练讨论-'+new Date().toISOString().slice(0,10)+'.md');setNotice('当前训练讨论已导出，文件中已区分规则状态。');}catch(caught){setError(caught.message);}
  }
  return <div className="training-coach">
    <header className="coach-intro"><div><span className="coach-eyebrow">把接待经验留下来</span><h2><MessageCircle size={22}/>和AI聊一聊，教它怎样接待</h2><p>直接说清哪些可以回答、遇到什么情况交人工。AI先整理成待确认规则，由你核对启用；经验保存在系统里，换模型也能继续用。</p><p>保存的是接待规则与资料，不会改变模型本身。</p></div><div className="coach-intro-mark"><ShieldCheck size={22}/><span>你确认<br/>再用于接待</span></div></header>
    <nav className="coach-tabs" aria-label="对话训练功能">{[['chat','训练对话',MessageCircle],['rules','接待规则',ShieldCheck],['export','经验导出',Download]].map(([id,label,Icon])=><button type="button" key={id} aria-pressed={view===id} onClick={()=>setView(id)}><Icon size={16}/>{label}{id==='rules'&&<span>{rules.filter(rule=>rule.status==='approved').length}</span>}</button>)}</nav>
    {error&&<p className="coach-error" role="alert"><AlertCircle size={16}/>{error}</p>}{notice&&<p className="coach-notice" role="status"><CheckCircle2 size={16}/>{notice}</p>}
    {view==='chat'&&<div className="coach-chat-layout"><aside className="coach-sessions"><header><h3>训练对话</h3><button type="button" className="button" disabled={busy} onClick={()=>setNewSession(true)}><Plus size={14}/>新建</button></header><div className="coach-session-list">{loading&&!sessions.length?<p className="coach-muted">正在读取训练对话…</p>:sessions.length?sessions.map(session=><button type="button" key={session.id} disabled={busy} className={sessionId===session.id?'selected':''} onClick={()=>selectSession(session.id)}><strong>{session.title||'训练对话'}</strong><span>{scopeLabel(session,accounts,products)}</span><small>{date(session.updatedAt||session.updated_at)}</small></button>):<p className="coach-muted">还没有训练对话。新建后，就能把你的接待经验告诉AI。</p>}</div><button type="button" className="coach-refresh" disabled={busy||loading} onClick={()=>reload()}><RefreshCw size={14} className={loading?'spin':''}/>刷新训练记录</button></aside>
      <section className="coach-conversation" aria-label="AI训练对话"><header className="coach-conversation-heading"><div><h3>{activeSession?.title||'开始一段训练对话'}</h3><p>{activeSession?scopeLabel(activeSession,accounts,products):'先选择这次指导适用的店铺与商品'}</p></div><button type="button" className="button" disabled={sending||!messages.length} onClick={exportDiscussion}><Download size={14}/>{detail?.historyTruncated?'导出当前显示讨论':'导出这段讨论'}</button></header>
        {detail?.historyTruncated&&<p className="coach-history-note">共{Number(detail.messageCount)||messages.length}条消息，当前显示最近500条；已启用规则会完整保留。</p>}
        <div className="coach-message-log" ref={logRef} role="log" aria-live="polite" aria-label="训练对话记录">{reading?<div className="coach-chat-empty"><LoaderCircle size={24} className="spin"/><p>正在读取对话…</p></div>:messages.length?messages.map((message,index)=><article key={message.id||index} className={'coach-message '+(message.role==='user'?'user':'assistant')+(message.state==='failed'?' failed':'')}><header><strong>{message.role==='user'?'我的指导':'训练助手'}</strong><time>{date(message.createdAt||message.created_at)}</time>{message.state==='failed'&&<span>整理未完成</span>}{message.recoveredAfterRetry&&<span>自动重试后完成</span>}</header>{message.content&&<div className="coach-message-body"><ChatText text={message.content}/></div>}{array(message.attachments).length>0&&<div className="coach-message-attachments">{message.attachments.map(attachment=><CoachAttachment key={attachment.id} attachment={attachment} api={api} sessionId={sessionId}/>)}</div>}{message.role==='user'&&message.state==='failed'&&<button type="button" disabled={busy} className="coach-message-retry" onClick={()=>restoreMessage(message)}>重新编辑这条指导和附件</button>}</article>):<div className="coach-chat-empty"><Sparkles size={28}/><h3>像交接给新同事一样告诉AI</h3><p>可以粘贴截图、添加文档或表格，再告诉AI怎样接待，例如：“按表格里的标准回答处理这些问题”。</p>{!sessionId&&<button type="button" className="button primary" onClick={()=>setNewSession(true)}><Plus size={15}/>新建训练对话</button>}</div>}{sending&&<div className="coach-chat-progress" role="status"><LoaderCircle size={17} className="spin"/>AI正在整理你的指导与附件，生成后请核对规则。</div>}</div>
        <form className={'coach-composer'+(dragging?' dragging':'')} onSubmit={send} onPaste={pasteImage} onDragOver={event=>{if(Array.from(event.dataTransfer?.types||[]).includes('Files')){event.preventDefault();if(sessionId&&!busy&&!reading)setDragging(true);}}} onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget))setDragging(false);}} onDrop={event=>{if(event.dataTransfer?.files?.length){event.preventDefault();setDragging(false);uploadFiles(event.dataTransfer.files);}}}>
          <div className="coach-attachment-toolbar"><button type="button" className="button" disabled={!sessionId||busy||reading||attachments.length>=attachmentCount} onClick={()=>imageRef.current?.click()}><ImagePlus size={15}/>截图 / 图片</button><button type="button" className="button" disabled={!sessionId||busy||reading||attachments.length>=attachmentCount} onClick={()=>fileRef.current?.click()}><Paperclip size={15}/>文件 / 表格</button><span>Ctrl＋V粘贴截图，也可拖入文件 · 最多6个，每个20MB</span></div>
          <input type="file" ref={imageRef} accept="image/png,image/jpeg,image/webp" multiple hidden onChange={event=>{uploadFiles(event.target.files);event.target.value='';}}/>
          <input type="file" ref={fileRef} accept={attachmentAccept} multiple hidden onChange={event=>{uploadFiles(event.target.files);event.target.value='';}}/>
          {dragging&&<div className="coach-drop-hint"><UploadCloud size={20}/>松开鼠标，添加到这条训练指导</div>}
          {attachments.length>0&&<div className="coach-draft-attachments" aria-label="待发送的训练附件">{attachments.map(attachment=><CoachAttachment key={attachment.id||attachment.localId} attachment={attachment} api={api} sessionId={sessionId} disabled={busy||reading} onRemove={()=>removeAttachment(attachment)} onRetry={()=>retryAttachment(attachment)}/>)}</div>}
          <label className="sr-only" htmlFor="coach-message-input">给AI的接待指导</label><textarea id="coach-message-input" value={draft} maxLength="6000" rows="3" disabled={!sessionId||sending||creating||!!ruleBusy||reading} onChange={event=>updateDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing&&event.keyCode!==229){event.preventDefault();send();}}} placeholder={sessionId?'写下接待指导，或添加截图、文件和表格。可以只发送附件。':'先新建或选择一段训练对话'}/>
          <p className="coach-attachment-help">支持PNG、JPG、WebP、TXT、Markdown、CSV、TSV、JSON、Excel、Word（docx）、PDF。截图与图片需已连接的千问视觉模型识别，再由当前选择的模型整理，可能产生费用。发送前可展开核对实际读取内容。</p>
          {!attachmentsReady&&<p className="coach-attachment-error" role="status">{uploading?'正在上传或读取附件，请稍等后再发送。':'有附件尚未读取成功，请重新读取或移除后再发送。'}</p>}
          <div className="coach-composer-footer"><small>Enter发送 · Shift＋Enter换行 · {draft.length}/6000{attachments.length?' · '+attachments.length+'个附件':''}<span>接待指导会整理为待确认规则。程序故障请点“提交程序故障”，原草稿和附件会保留。</span></small><div className="coach-composer-actions">{canRepairCode&&<button type="button" className="button" disabled={busy||reading} onClick={()=>{if(!canRepairCode||busy||reading)return;onOpenCodeRepair({description:draft.trim(),sessionId,attachmentCount:attachments.length});}}><Code2 size={16}/>提交程序故障</button>}<button type="submit" className="button primary" disabled={!sessionId||(!draft.trim()&&!attachments.length)||!attachmentsReady||busy||reading}>{sending?<LoaderCircle size={16} className="spin"/>:<Send size={16}/>} {sending?'正在整理':isRetry?'重试发送':'发送指导'}</button></div></div>
        </form>
      </section>
      <section className="coach-session-rules"><header><div><h3>从这段对话整理的规则</h3><p>讨论内容不会自动变成接待规则，请逐条核对。</p></div><button type="button" className="button" disabled={busy} onClick={()=>openRule({type:'guidance',title:'',content:'',keywords:[],question:'',answer:'',accountId:accountOf(activeSession),productId:productOf(activeSession),status:'draft',version:0})}><Plus size={14}/>手工新增</button></header>{sessionRules.length?<div className="coach-rules-grid">{sessionRules.map(rule=><RuleCard key={rule.id} rule={rule} accounts={accounts} products={products} busy={busy} onEdit={openRule} onPause={pauseRule}/>)}</div>:<p className="coach-muted">AI整理出明确约定后会显示在这里。没有连接模型时，也可以手工新增并核对规则。</p>}</section>
    </div>}
    {view==='rules'&&<section className="coach-rule-library panel"><header><div><h2><ShieldCheck size={20}/>接待规则</h2><p>已启用规则会按适用店铺与商品参与接待；暂停后不再使用。</p></div><button type="button" className="button primary" disabled={busy} onClick={()=>openRule({type:'guidance',title:'',content:'',keywords:[],question:'',answer:'',accountId:'',productId:'',status:'draft',version:0})}><Plus size={15}/>新增规则</button></header><div className="coach-rule-library-tools"><label>查看状态<select value={ruleStatus} onChange={event=>setRuleStatus(event.target.value)}><option value="">全部规则</option>{Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><button type="button" className="button" disabled={busy||loading} onClick={()=>reload()}><RefreshCw size={14}/>刷新</button></div><p className="coach-rule-boundary"><ShieldCheck size={15}/>既有固定回答、审核资料和系统强制人工边界仍须遵守。对话不能取消发票、改单、实际退款等人工处理要求。</p>{shownRules.length?<div className="coach-rules-grid">{shownRules.map(rule=><RuleCard key={rule.id} rule={rule} accounts={accounts} products={products} busy={busy} onEdit={openRule} onPause={pauseRule}/>)}</div>:<p className="coach-muted">没有符合条件的规则。可以先和AI讨论，或手工新增一条。</p>}</section>}
    {view==='export'&&<TrainingExperienceExport api={api} accounts={accounts} products={products} onExport={onExport}/>}
    {newSession&&<NewSession accounts={accounts} products={products} busy={creating} error={error} onCreate={createSession} onClose={()=>setNewSession(false)}/>}
    {editing&&<RuleEditor key={(editing.id||'new')+':'+(editing.version??0)} rule={editing} accounts={accounts} products={products} onSave={saveRule} onClose={value=>{editDrafts.current.set((editing.id||'new')+':'+(editing.version??0),value);setEditing(null);}}/>}
  </div>;
}
