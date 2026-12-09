import React,{useEffect,useRef,useState} from 'react';
import {Activity,AlertCircle,ArrowRight,CheckCircle2,ClipboardCheck,Download,FlaskConical,LoaderCircle,MessageCircle,Plus,RefreshCw,ShieldCheck,Sparkles,X} from 'lucide-react';
import {ChatText} from './ChatMedia.jsx';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './training-repair.css';

const array=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value:'';
const actionNames={answer:'直接回答',clarify:'先追问',handoff:'转人工',review:'等待核实'};
const stateNames={new:'待分析',analyzing:'正在分析',draft_ready:'建议待确认',analysis_failed:'分析未完成'};
const checkNames={ok:'正常',warning:'需检查',error:'需处理',info:'说明'};
const date=value=>{const stamp=Date.parse(value||'');return Number.isFinite(stamp)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(stamp):'';};
const makeId=()=>globalThis.crypto?.randomUUID?.()||'repair-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,14);
const emptyForm=()=>({mode:'source',conversationId:'',messageId:'',title:'',question:'',actualReply:'',note:'',expectedAction:'',expectedReply:'',accountId:'',productId:''});

export function maintenanceReport(value){
  return {reportType:'AI客服运行自检',schemaVersion:1,checkedAt:text(value?.checkedAt),overall:text(value?.overall),checks:array(value?.checks).map(check=>({id:text(check.id),title:text(check.title),status:text(check.status),summary:text(check.summary),details:array(check.details).filter(detail=>typeof detail==='string')}))};
}

function Maintenance({value,busy,error,onReload,onAction}){
  const checks=array(value?.checks),issues=checks.filter(check=>['warning','error'].includes(check.status)),[exportError,setExportError]=useState('');
  function exportReport(){
    setExportError('');let url='';
    try{const data=maintenanceReport(value),blob=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json;charset=utf-8'});url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download='AI客服-自检报告-'+(text(value?.checkedAt).replace(/\D/g,'').slice(0,14)||'当前')+'.json';document.body.appendChild(link);link.click();link.remove();const savedUrl=url;setTimeout(()=>URL.revokeObjectURL(savedUrl),1000);}
    catch{if(url)URL.revokeObjectURL(url);setExportError('报告暂未下载，请重试或检查浏览器下载权限。');}
  }
  return <section className="repair-maintenance panel" aria-label="客服运行自检">
    <header><div><span className="repair-eyebrow">运行自检</span><h2><Activity size={19}/>先检查连接和资料</h2><p>检查模型配置、店铺连接和资料状态，帮助区分接待回答问题与运行故障。</p></div><div className="repair-maintenance-tools"><button type="button" className="button" disabled={busy||!value} onClick={exportReport}><Download size={15}/>导出自检报告</button><button type="button" className="button" disabled={busy} onClick={onReload}><RefreshCw size={15} className={busy?'spin':''}/>{busy?'正在检查':'重新自检'}</button></div></header>
    {error?<p className="repair-error" role="alert">{error}</p>:value?<><div className={'repair-maintenance-summary '+(value.overall||'info')}><span>{issues.length?`${issues.length}项需要查看`:'本次自检已完成'}</span><small>{date(value.checkedAt)} · 只检查，不修改配置</small></div><details className="repair-checks" open={issues.length>0}><summary>查看 {checks.length} 项检查结果</summary><div>{checks.map(check=><article key={check.id} className={'repair-check '+check.status}><span className="repair-check-dot"/><div><h3>{check.title}<small>{checkNames[check.status]||'说明'}</small></h3><p>{check.summary}</p>{array(check.details).length>0&&<ul>{check.details.map((detail,index)=><li key={index}>{detail}</li>)}</ul>}{check.action&&<button type="button" className="repair-text-button" onClick={()=>onAction(check.action)}>前往处理<ArrowRight size={13}/></button>}</div></article>)}</div></details></>:<p className="repair-muted">{busy?'正在读取运行状态…':'点击“重新自检”查看当前状态。'}</p>}
    {exportError&&<p className="repair-error" role="alert">{exportError}</p>}
    <p className="repair-footnote">回复规则可在训练对话中改进。密钥、授权和网络问题需要按检查结果处理；程序故障需要经过验证的程序更新。自检报告导出本页已有检查结果，便于交给技术人员核对。</p>
  </section>;
}

function CaseEditor({form,onForm,accounts,products,sources,messages,sourceBusy,busy,error,onConversation,onCreate,onClose}){
  const ref=useRef();
  useOutsideDismiss({ref,disabled:busy,onDismiss:onClose});
  useEffect(()=>{ref.current?.showModal();},[]);
  const update=(key,value)=>onForm({...form,[key]:value});
  const source=messages.find(message=>message.id===form.messageId),index=messages.findIndex(message=>message.id===form.messageId);
  const scope=sources.find(row=>row.id===form.conversationId);
  const snippet=source?messages.slice(Math.max(0,index-5),index+1):[];
  return <dialog ref={ref} className="repair-editor" aria-labelledby="repair-editor-title" onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <header><div><span className="repair-eyebrow">记录一个真实问题</span><h2 id="repair-editor-title">告诉AI哪里需要改进</h2></div><button type="button" className="icon-button" aria-label="关闭纠错记录" disabled={busy} onClick={onClose}><X size={18}/></button></header>
    <form onSubmit={event=>{event.preventDefault();onCreate();}}>
      <fieldset disabled={busy}><div className="repair-source-mode" role="group" aria-label="纠错内容来源"><button type="button" aria-pressed={form.mode==='source'} onClick={()=>update('mode','source')}>选择已保存的错答</button><button type="button" aria-pressed={form.mode==='manual'} onClick={()=>update('mode','manual')}>手动描述问题</button></div>
        {form.mode==='source'?<><label className="field"><span>买家会话</span><select value={form.conversationId} required onChange={event=>onConversation(event.target.value)}><option value="">请选择一段会话</option>{sources.map(row=><option key={row.id} value={row.id}>{row.buyer||'买家'} · {row.accountName||accounts.find(account=>account.id===row.accountId)?.name||'本地测试'} · {date(row.updatedAt)}</option>)}</select></label><label className="field"><span>需要纠正的AI回复</span><select value={form.messageId} required disabled={!form.conversationId||sourceBusy} onChange={event=>update('messageId',event.target.value)}><option value="">{sourceBusy?'正在读取回复…':'请选择一条AI回复'}</option>{messages.filter(row=>row.role==='assistant').map(row=><option key={row.id} value={row.id}>{date(row.createdAt)} · {text(row.body).slice(0,100)||'无文字回复'}</option>)}</select><small>保留原会话不作修改，分析时会带上这条回复前的必要上下文。</small></label>{source&&<details className="repair-source-preview" open><summary>核对原会话片段 · {scope?.accountName||'原店铺'}</summary><div>{snippet.map(row=><article key={row.id} className={row.role}><small>{({buyer:'买家',assistant:'AI客服',human:'人工客服',system:'系统'})[row.role]||'消息'}</small><p><ChatText text={row.body}/></p></article>)}</div></details>}</>:<><div className="repair-form-grid"><label className="field"><span>适用店铺</span><select value={form.accountId} onChange={event=>update('accountId',event.target.value)}><option value="">公司通用</option>{accounts.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label className="field"><span>适用商品</span><select value={form.productId} onChange={event=>update('productId',event.target.value)}><option value="">通用问题</option>{products.filter(row=>!row.status||row.status==='active').map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></label></div><label className="field"><span>买家的问题</span><textarea rows="3" required maxLength={6000} value={form.question} onChange={event=>update('question',event.target.value)} placeholder="可以包含分条消息和必要前文"/></label><label className="field"><span>当时AI怎样回复（可选）</span><textarea rows="2" maxLength={4000} value={form.actualReply} onChange={event=>update('actualReply',event.target.value)}/></label></>}
        <label className="field"><span>哪里答错了，应该怎样理解</span><textarea rows="3" required maxLength={3000} value={form.note} onChange={event=>update('note',event.target.value)} placeholder="例如：买家已经发了商品卡片和体重，应先查看这款尺码资料，不应该再次问是哪款。"/></label>
        <label className="field"><span>这次应该怎样处理</span><select required value={form.expectedAction} onChange={event=>update('expectedAction',event.target.value)}><option value="">请选择期望的处理方式</option>{['answer','clarify','handoff'].map(action=><option key={action} value={action}>{actionNames[action]}</option>)}</select></label>
        <label className="field"><span>期望回答或示例（可选）</span><textarea rows="3" maxLength={3000} value={form.expectedReply} onChange={event=>update('expectedReply',event.target.value)} placeholder="只写你已核实的回答；未确认的商品、订单和售后事实请留待核实。"/></label>
      </fieldset>
      {error&&<p className="repair-error" role="alert">{error}</p>}
      <p className="repair-footnote">保存后先分析、测试，再核对规则。不会发给买家，也不会自动启用新的回答。</p>
      <div className="repair-editor-actions"><button type="button" className="button" disabled={busy} onClick={onClose}>稍后继续</button><button type="submit" className="button primary" disabled={busy||(form.mode==='source'&&(sourceBusy||!form.messageId))||!form.note.trim()||!form.expectedAction}>{busy?<LoaderCircle size={16} className="spin"/>:<Plus size={16}/>}保存纠错记录</button></div>
    </form>
  </dialog>;
}

export function RepairPreview({test,expectedReply}){
  if(!test)return null;
  if(test.state==='failed')return <section className="repair-preview" aria-label="纠错测试未完成"><header><h3><AlertCircle size={17}/>本次测试未完成</h3><time>{date(test.checkedAt)}</time></header><p className="repair-error" role="alert">{test.error||'本次没有取得有效预览结果，请检查自检提示后重新测试。'}</p><p className="repair-footnote">本次没有可核对的测试回答，不能判断问题是否已改善。未发送买家消息，也未启用新的规则。</p></section>;
  return <section className="repair-preview" aria-label="纠错测试结果"><header><h3><FlaskConical size={17}/>当前接待效果</h3><time>{date(test.checkedAt)}</time></header><div className="repair-compare"><span>期望：{actionNames[test.expectedAction]||'待核对'}</span><span>本次：{actionNames[test.action]||test.action||'未返回'}</span><strong className={test.actionMatches?'matches':'needs-review'}>{test.actionMatches?'处理方式一致':'处理方式需要核对'}</strong></div><p className="repair-preview-reply"><ChatText text={test.reply||'本次未返回文字回复。'}/></p>{expectedReply&&<details><summary>查看期望回答</summary><p>{expectedReply}</p></details>}<p className="repair-footnote">仅测试当前已启用的规则；待确认建议尚未参与本次测试。文字与商品事实仍需你核对，处理方式一致不代表答案全部正确。仅预览，不发送给买家。</p></section>;
}

export default function TrainingRepair({api,actor,accounts=[],products=[],onChanged=()=>{},onEditingChange,onOpenSession,onChannels,onModel,onKnowledge,onCoach}){
  const allowed=actor?.role==='owner',identity=text(actor?.id);
  const [repairs,setRepairs]=useState([]),[selectedId,setSelected]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [maintenance,setMaintenance]=useState(null),[checking,setChecking]=useState(false),[checkError,setCheckError]=useState('');
  const [editor,setEditor]=useState(false),[form,setForm]=useState(emptyForm),[sources,setSources]=useState([]),[messages,setMessages]=useState([]),[sourceBusy,setSourceBusy]=useState(false),[editorError,setEditorError]=useState('');
  const alive=useRef(true),epoch=useRef(0),listSerial=useRef(0),sourceSerial=useRef(0),checkSerial=useRef(0),lock=useRef(false),analysisRequests=useRef(new Map()),identityRef=useRef(''),contextIdentity=useRef('');
  identityRef.current=identity+':'+allowed;
  const selected=repairs.find(row=>row.id===selectedId),current=stamp=>alive.current&&epoch.current===stamp&&identityRef.current===contextIdentity.current;
  useEffect(()=>{onEditingChange?.(editor||!!busy);return()=>onEditingChange?.(false);},[editor,busy,onEditingChange]);
  function putRepair(row){if(!row?.id)return;setRepairs(previous=>[row,...previous.filter(item=>item.id!==row.id)]);setSelected(row.id);}
  async function reload(){
    const stamp=epoch.current,serial=++listSerial.current;setLoading(true);setError('');
    try{const data=await api('/training/repairs');if(!current(stamp)||serial!==listSerial.current)return;const next=array(data.repairs);setRepairs(next);setSelected(previous=>next.some(row=>row.id===previous)?previous:next[0]?.id||'');}
    catch(caught){if(current(stamp)&&serial===listSerial.current)setError(caught.message||'纠错记录暂时无法读取。');}
    finally{if(current(stamp)&&serial===listSerial.current)setLoading(false);}
  }
  async function inspect(){
    const stamp=epoch.current,serial=++checkSerial.current;setChecking(true);setCheckError('');
    try{const value=await api('/training/maintenance');if(current(stamp)&&serial===checkSerial.current)setMaintenance(value);}
    catch(caught){if(current(stamp)&&serial===checkSerial.current)setCheckError(caught.message||'自检暂时未完成，请检查后台连接。');}
    finally{if(current(stamp)&&serial===checkSerial.current)setChecking(false);}
  }
  useEffect(()=>{alive.current=true;epoch.current++;contextIdentity.current=identityRef.current;lock.current=false;analysisRequests.current.clear();setBusy('');setEditor(false);setForm(emptyForm());setSelected('');setRepairs([]);setMessages([]);setSources([]);setError('');setNotice('');setCheckError('');setMaintenance(null);if(allowed){reload();inspect();}else setLoading(false);return()=>{alive.current=false;epoch.current++;sourceSerial.current++;listSerial.current++;checkSerial.current++;};},[api,identity,allowed]);
  async function readSources(conversationId=''){
    const stamp=epoch.current,serial=++sourceSerial.current;setSourceBusy(true);setEditorError('');
    try{const value=await api('/training/repairs/sources'+(conversationId?'?'+new URLSearchParams({conversationId}):''));if(!current(stamp)||serial!==sourceSerial.current)return;setSources(array(value.conversations));setMessages(array(value.messages));}
    catch(caught){if(current(stamp)&&serial===sourceSerial.current){setMessages([]);setEditorError(caught.message||'会话暂时无法读取，也可以手动描述问题。');}}
    finally{if(current(stamp)&&serial===sourceSerial.current)setSourceBusy(false);}
  }
  function selectConversation(id){setForm(previous=>({...previous,conversationId:id,messageId:''}));setMessages([]);readSources(id);}
  function openEditor(){if(lock.current)return;setEditor(true);setEditorError('');readSources(form.conversationId);}
  async function create(){
    if(lock.current)return;lock.current=true;setBusy('create');setEditorError('');setNotice('');const stamp=epoch.current;
    const payload=form.mode==='source'?{conversationId:form.conversationId,messageId:form.messageId}:{question:form.question,actualReply:form.actualReply,accountId:form.accountId,productId:form.productId};
    try{const value=await api('/training/repairs','POST',{...payload,note:form.note,expectedAction:form.expectedAction,expectedReply:form.expectedReply});if(!current(stamp))return;if(!value.repair?.id)throw new Error('保存结果暂时无法确认，请先刷新记录核对。');putRepair(value.repair);setEditor(false);setForm(emptyForm());setMessages([]);setNotice('问题已保存。点击“让AI分析”，整理改进建议后再核对。');}
    catch(caught){if(current(stamp))setEditorError((caught.message||'保存暂未完成。')+' 内容已保留，重试前可先刷新纠错记录核对。');}
    finally{if(current(stamp)){lock.current=false;setBusy('');}}
  }
  async function act(operation){
    const row=selected;if(lock.current||!row)return;lock.current=true;setBusy(operation);setError('');setNotice('');const stamp=epoch.current;
    try{
      const payload={expectedVersion:row.version};
      if(operation==='analyze'){let request=analysisRequests.current.get(row.id);if(!request||request.version!==row.version){request={version:row.version,id:makeId()};analysisRequests.current.set(row.id,request);}payload.requestId=request.id;}
      const value=await api('/training/repairs/'+encodeURIComponent(row.id)+'/'+operation,'POST',payload,{timeoutMs:150000});if(!current(stamp))return;if(value.repair?.id!==row.id)throw new Error('操作结果暂时无法确认，请刷新纠错记录核对。');if(operation==='test'&&!['completed','failed'].includes(value.repair.lastTest?.state))throw new Error('本次未返回完整测试结果，请刷新记录核对后再试。');putRepair(value.repair);
      if(operation==='test'&&value.repair?.lastTest?.state==='failed')setError(value.repair.lastTest.error||'本次测试未完成，请查看自检提示后重试。');
      else if(operation==='analyze'&&value.repair.analysisState==='analysis_failed')setError(value.repair.lastError||'本次分析未完成，问题记录已保留，请稍后重试。');
      else if(operation==='analyze'&&value.repair.analysisState==='analyzing')setNotice('AI仍在分析，请稍后刷新纠错记录核对结果。');
      else if(value.repair?.lastError)setError(value.repair.lastError);
      else setNotice(operation==='analyze'?'分析已完成。请打开训练对话，核对AI建议，确认启用后再回来测试。':'测试已完成，请把本次回答与期望对照。新建议未经确认启用不会参与接待。');
      try{await onChanged();}catch{if(current(stamp))setNotice(previous=>previous+' 工作台摘要暂未刷新，可稍后重试。');}
    }catch(caught){if(!current(stamp))return;setError((caught.message||'本次操作尚未完成。')+' 请先刷新记录核对结果。');try{const value=await api('/training/repairs/'+encodeURIComponent(row.id));if(current(stamp))putRepair(value.repair);}catch{}}
    finally{if(current(stamp)){lock.current=false;setBusy('');}}
  }
  function maintenanceAction(action){({model:onModel,channels:onChannels,knowledge:onKnowledge,coach:onCoach})[action]?.();}
  if(!allowed)return <section className="panel"><h2>自检与纠错</h2><p>请使用超级管理员账号查看运行状态、分析真实错答和管理训练建议。</p></section>;
  return <div className="training-repair">
    <header className="repair-intro"><div><span className="repair-eyebrow">把一次错答变成可核对的改进</span><h2><ClipboardCheck size={23}/>自检与纠错</h2><p>选出错误回复，直接告诉AI你的要求。它会整理原因和规则草案，你确认启用后，再用原问题测试。</p></div><button type="button" className="button primary" disabled={!!busy} onClick={openEditor}><Plus size={16}/>记录一个问题</button></header>
    <div className="repair-boundary"><ShieldCheck size={18}/><p>AI可以提出接待改进建议，不会自行修改程序或启用规则。发票、明确找人工、改单和实际退款等处理权限继续受系统规则约束。</p></div>
    <Maintenance value={maintenance} busy={checking} error={checkError} onReload={inspect} onAction={maintenanceAction}/>
    {error&&<p className="repair-error" role="alert"><AlertCircle size={16}/>{error}</p>}{notice&&<p className="repair-notice" role="status"><CheckCircle2 size={16}/>{notice}</p>}
    <div className="repair-workspace"><aside className="repair-case-list"><header><h3>纠错记录 <span>{repairs.length}</span></h3><button type="button" className="icon-button" aria-label="刷新纠错记录" disabled={!!busy||loading} onClick={reload}><RefreshCw size={15} className={loading?'spin':''}/></button></header>{loading&&!repairs.length?<p className="repair-muted">正在读取记录…</p>:repairs.length?<div>{repairs.map(row=><button type="button" key={row.id} className={row.id===selectedId?'selected':''} disabled={!!busy} onClick={()=>{setSelected(row.id);setError('');setNotice('');}}><strong>{row.title||row.question?.slice(0,35)||'接待纠错'}</strong><span>{stateNames[row.analysisState]||'待分析'}</span><small>{accounts.find(account=>account.id===row.accountId)?.name||'公司通用'} · {date(row.updatedAt)}</small></button>)}</div>:<p className="repair-muted">还没有纠错记录。遇到答非所问、反复追问或误转人工时，可以保存原问题来分析。</p>}</aside>
      <section className="repair-case-detail" aria-label="纠错详情">{selected?<><header><div><span className={'repair-status '+selected.analysisState}>{stateNames[selected.analysisState]||'待分析'}</span><h3>{selected.title||'接待纠错'}</h3><p>{accounts.find(account=>account.id===selected.accountId)?.name||'公司通用'} · {selected.productId?products.find(product=>product.id===selected.productId)?.title||'原商品':'通用问题'}</p></div><span className="repair-muted">{date(selected.createdAt)}</span></header><div className="repair-original"><article><h4>买家当时的问题</h4><p><ChatText text={selected.question}/></p></article><article><h4>AI当时的回复</h4><p><ChatText text={selected.actualReply||'未记录原回复'}/></p></article></div><article className="repair-expectation"><h4>我的纠正</h4><p>{selected.note}</p><strong>期望处理：{actionNames[selected.expectedAction]||'待核对'}</strong>{selected.expectedReply&&<blockquote>{selected.expectedReply}</blockquote>}</article>
        <div className="repair-case-actions"><button type="button" className="button primary" disabled={!!busy||selected.analysisState==='analyzing'} onClick={()=>act('analyze')}>{busy==='analyze'?<LoaderCircle size={16} className="spin"/>:<Sparkles size={16}/>} {busy==='analyze'?'AI正在分析':selected.sessionId?'重新分析':'让AI分析'}</button>{selected.sessionId&&<button type="button" className="button" disabled={!!busy} onClick={()=>onOpenSession?.(selected.sessionId)}><MessageCircle size={16}/>打开训练对话与建议</button>}<button type="button" className="button" disabled={!!busy||selected.analysisState==='analyzing'} onClick={()=>act('test')}>{busy==='test'?<LoaderCircle size={16} className="spin"/>:<FlaskConical size={16}/>} {busy==='test'?'正在预览':'用原问题测试'}</button></div>
        {selected.lastError&&<p className="repair-error">{selected.lastError}</p>}
        <p className="repair-footnote">分析和预览可能调用当前模型并产生费用。分析建议仍为待确认；需要启用时，请在训练对话中逐条核对。系统不会因此自动改代码或处理订单。</p><RepairPreview test={selected.lastTest} expectedReply={selected.expectedReply}/>
      </>:<div className="repair-empty"><MessageCircle size={31}/><h3>从一个具体问题开始</h3><p>例如“已发商品卡片，还在重复问哪款”，或者“收错货协商被当成闲聊”。记录买家原话和你的期望，便于分析和复测。</p><button type="button" className="button" onClick={openEditor}><Plus size={15}/>记录问题</button></div>}</section></div>
    {editor&&<CaseEditor form={form} onForm={setForm} accounts={accounts} products={products} sources={sources} messages={messages} sourceBusy={sourceBusy} busy={!!busy} error={editorError} onConversation={selectConversation} onCreate={create} onClose={()=>{if(!lock.current)setEditor(false);}}/>}
  </div>;
}
