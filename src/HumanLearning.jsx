import React,{useEffect,useRef,useState} from 'react';
import {BookOpen,Copy,Pause,Play,RefreshCw,Trash2} from 'lucide-react';
import {copyMessageText} from './message-actions.mjs';
import ManualCopyText from './ManualCopyText.jsx';
import './human-learning.css';

const names={active:'可供参考',pending:'待核实 · 不参与接待',paused:'已暂停',rejected:'不采用'};
const kinds={expression:'自然表达',clarification:'补充提问',workflow:'处理方法','business-fact':'业务事实草案'};
const tasks={'product-stock':'库存咨询','product-dispatch':'发货咨询','order-logistics':'订单物流','order-price':'订单价格','product-options':'颜色与尺码','product-question':'商品咨询',recommendation:'商品推荐',clarify:'确认需求',conversation:'日常接待'};
const number=value=>Number.isSafeInteger(value)&&value>=0?value.toLocaleString('zh-CN'):'—';
const date=value=>Number.isFinite(Date.parse(value||''))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(Date.parse(value)):'尚无记录';
const totalPending=value=>['waiting','processing','retry'].reduce((sum,key)=>sum+(Number.isSafeInteger(value?.[key])?value[key]:0),0);
const entryPath=id=>'/training/human-learning/entries/'+encodeURIComponent(id);

function draftText(item,accountName){
  return ['人工接待经验待确认草案（尚未启用为业务规则）','适用店铺：'+accountName,'买家问题：'+item.exampleQuestion,'本例意图：'+item.intent,'待核实内容：'+item.suggestion,
    item.exampleReply?'可复用的人工表达：'+item.exampleReply:'本例没有可直接复用的人工原文；请回原会话核实商品、订单与人工实际承诺。',
    '请核对事实和适用范围后，再在“对话教AI”中整理、确认。原有已启用设定优先，不能用本例覆盖；不要把历史库存、日期或订单情况当成当前买家事实。'].join('\n');
}

export default function HumanLearning({api,accounts=[],actor,onCoach}){
  const canManage=actor?.role==='owner';
  const [records,setRecords]=useState(null),[accountId,setAccountId]=useState(''),[status,setStatus]=useState('');
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [readError,setReadError]=useState('');
  const [copying,setCopying]=useState(''),[manualCopy,setManualCopy]=useState(null);
  const alive=useRef(false),generation=useRef(0),inFlight=useRef(null),working=useRef(false),context=useRef(null);
  const params=new URLSearchParams({accountId,status,limit:'100'}).toString();
  context.current={api,path:'/training/human-learning?'+params,canManage};

  async function reload({wait=false,foreground=false}={}){
    while(inFlight.current){if(!wait)return;try{await inFlight.current.promise;}catch{}}
    if(!alive.current||!context.current.canManage)return;
    const current=context.current,ticket={generation:generation.current,promise:null};
    if(foreground)setLoading(true);
    inFlight.current=ticket;
    ticket.promise=(async()=>{
      try{
        const value=await current.api(current.path);
        if(!value||typeof value.enabled!=='boolean'||!Array.isArray(value.items))throw new Error('经验列表返回不完整，请刷新重试。');
        if(alive.current&&generation.current===ticket.generation&&context.current.path===current.path){setRecords(value);setReadError('');}
      }catch(error){
        if(alive.current&&generation.current===ticket.generation){setReadError(error.message||'经验列表暂时无法读取。');if([401,403].includes(error.status))setRecords(null);}
        throw error;
      }finally{
        if(inFlight.current===ticket)inFlight.current=null;
        if(alive.current&&generation.current===ticket.generation)setLoading(false);
      }
    })();
    return ticket.promise;
  }

  useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;};},[]);
  useEffect(()=>{
    generation.current++;setError('');setReadError('');setManualCopy(null);setRecords(previous=>previous?{...previous,items:[]}:null);
    if(!canManage){setLoading(false);return;}
    reload({wait:true,foreground:true}).catch(()=>{});
    const check=()=>{if(document.visibilityState!=='hidden'&&!working.current)reload().catch(()=>{});};
    const timer=setInterval(check,15000);document.addEventListener('visibilitychange',check);
    return()=>{generation.current++;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[api,accountId,status,canManage]);

  async function action(operation,success){
    if(working.current||!canManage)return;working.current=true;setBusy(true);setError('');setNotice('');
    const stamp=generation.current;
    try{
      const value=await operation();
      if(alive.current&&generation.current===stamp)setNotice(typeof success==='function'?success(value):success);
    }catch(error){if(alive.current&&generation.current===stamp){setError(error.message||'本次操作未完成，请核对状态后重试。');if([401,403].includes(error.status))setRecords(null);}}
    finally{
      if(alive.current)try{await reload({wait:true});}catch{}
      working.current=false;if(alive.current)setBusy(false);
    }
  }

  async function copyDraft(item){
    if(copying)return;setCopying(item.id);setError('');setNotice('');
    const text=draftText(item,accounts.find(account=>account.id===item.accountId)?.name||'对应来源店铺');
    try{await copyMessageText(text);if(alive.current){setManualCopy(null);setNotice('草案已复制。请到“对话教AI”粘贴并核实，确认后再启用；当前事实草案仍不参与接待。');}}
    catch(error){if(alive.current){setError(error.message||'复制未完成，请手动复制下方草案。');setManualCopy({id:item.id,text});}}
    finally{if(alive.current)setCopying('');}
  }

  if(!canManage)return <section className="panel"><h2>人工经验学习</h2><p className="training-note">请由店主登录后管理自动学习和待确认经验。</p></section>;
  const locked=busy||loading,runPending=totalPending(records?.sources);
  return <div className="human-learning">
    <section className="panel human-learning-intro">
      <div className="panel-title"><h2><BookOpen size={20}/>人工经验学习</h2><span className={'badge '+(records?.enabled?'green':'amber')}>{!records?'正在读取状态':records.enabled?'自动学习已开启':'学习及经验参考已暂停'}</span></div>
      <p>当前自动收集本工作台实际发送成功的微信小店人工文字回复，整理自然表达、追问方法和处理经验。外部后台或其他渠道的历史对话，仍可从“真实对话样本”导入。普通经验作为参考；涉及事实或业务规则的草案需核实，原有设定保持优先。</p>
      <div className="training-actions">
        <button type="button" className="button" disabled={locked||!records} onClick={()=>action(()=>api('/training/human-learning/config','PUT',{enabled:!records.enabled}),records.enabled?'已暂停整理和经验参考，原有客服接待照常。':'已开启自动整理与经验参考，不会重新扫描启用前的历史消息。')}>{records?.enabled?<Pause size={14}/>:<Play size={14}/>} {records?.enabled?'暂停学习及经验参考':'开启学习及经验参考'}</button>
        <button type="button" className="button primary" disabled={locked||!records?.enabled||records?.running} onClick={()=>action(()=>api('/training/human-learning/process','POST',{}, {timeoutMs:60000}),value=>value.lastError?'本轮检查已结束，部分经验尚未整理成功，请查看运行提示。':`本轮检查已结束，${totalPending(value.sources)?'仍有 '+totalPending(value.sources)+' 条来源等待后续批次。':'符合条件的经验会列在下方。'}`)}><RefreshCw size={14}/> {busy?'正在处理…':records?.running?'后台正在整理':'整理新回复'}</button>
        <button type="button" className="button" disabled={locked} onClick={()=>{setError('');reload({wait:true,foreground:true}).catch(()=>{});}}>刷新状态</button>
      </div>
      <p className="training-note">自动整理约每 {records?.intervalSeconds||60} 秒检查一次，每批最多调用模型 {records?.maxModelCallsPerRun||2} 次，会计入模型用量。“整理新回复”只处理尚待整理的新消息，不补扫旧聊天；可继续在工作台接待。</p>
      {records&&<>
        <div className="human-learning-counts" aria-label="全部店铺经验统计">{['active','pending','paused','rejected'].map(key=><div key={key}><strong>{number(records.counts?.[key])}</strong><span>{({active:'可供参考',pending:'待核实',paused:'已暂停',rejected:'不采用'})[key]}</span></div>)}</div>
        <div className="human-learning-status"><span>全部店铺统计</span><span>最近整理：{date(records.lastRunAt)}</span><span>启用起点：{date(records.createdAt)}</span><span>待处理来源：{number(runPending)}</span><span>已整理来源：{number(records.sources?.processed)}</span><span>跳过来源：{number(records.sources?.skipped)}</span><span>累计输入：{number(records.usage?.input)} tokens</span><span>累计输出：{number(records.usage?.output)} tokens</span></div>
        {records.lastError&&<p className="training-error" role="status">{records.lastError}</p>}
      </>}
    </section>
    {notice&&<p className="training-success" role="status">{notice}</p>}{(error||readError)&&<p className="training-error" role="alert">{error||readError}</p>}
    <section className="panel">
      <div className="panel-title"><h2>已整理的人工经验</h2><small>显示符合条件的最近 100 条</small></div>
      <div className="human-learning-filters">
        <label className="field"><span>来源店铺</span><select value={accountId} disabled={busy} onChange={event=>{setAccountId(event.target.value);setNotice('');}}><option value="">全部店铺</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label className="field"><span>经验状态</span><select value={status} disabled={busy} onChange={event=>{setStatus(event.target.value);setNotice('');}}><option value="">全部状态</option>{Object.entries(names).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      </div>
      {loading?<p role="status" className="training-note">正在读取人工经验…</p>:!records?<p className="training-note">经验列表尚未读取成功，请检查上方提示后刷新。</p>:!records.items.length?<p className="training-note">当前筛选下还没有经验。上线或开启后，人工成功发送新回复，后台会逐批整理；草稿、发送失败及取消发送的内容不会作为成功经验。</p>:<div className="human-learning-entries">{records.items.map(item=>{
        const reviewRequired=item.reviewRequired||item.risk!=='low',canActivate=!reviewRequired&&item.status!=='active',accountName=accounts.find(account=>account.id===item.accountId)?.name||'来源店铺未在当前列表中';
        return <article key={item.id} className={'human-learning-entry'+(reviewRequired?' needs-review':'')}>
          <header><div><small>{kinds[item.kind]||'接待经验'} · {tasks[item.task]||'接待咨询'}</small><h3>{item.title}</h3></div><span className={'badge '+(item.status==='active'&&!reviewRequired?'green':'amber')}>{names[item.status]||'状态待核实'}</span></header>
          <div className="human-learning-meta"><span>{accountName}</span><span>累计归纳 {number(item.evidenceCount)} 次</span><span>更新于 {date(item.updatedAt)}</span>{item.nativeProductId&&<span>来源商品 ID：{item.nativeProductId}</span>}</div>
          {reviewRequired&&<p className="human-learning-review-note">涉及事实或业务规则，尚未核实，不参与 AI 接待。核对后请通过“对话教AI”另行整理确认，这里不能直接启用。</p>}
          {!records.enabled&&item.status==='active'&&<p className="training-note">自动学习已暂停，这条经验当前不会被引用。</p>}
          <dl><div><dt>买家实际问题（已脱敏）</dt><dd>{item.exampleQuestion}</dd></div><div><dt>本例意图</dt><dd>{item.intent}</dd></div><div><dt>可参考处理方法</dt><dd>{item.principle}</dd></div><div><dt>可复用的人工原文</dt><dd>{item.exampleReply||'未保存可直接复用的人工原文，不能据此复述当时的商品或订单情况。'}</dd></div></dl>
          <details><summary>查看整理草案与来源</summary><p className="human-learning-proposal">{item.suggestion}</p><small>整理说明仅供核对，不会覆盖现有设定。来源人工回复时间：{date(item.source?.createdAt)}。</small></details>
          <div className="training-actions">
            {!reviewRequired&&item.status==='active'&&<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api(entryPath(item.id),'PUT',{status:'paused'}),'已暂停这条经验，后续不再作为参考。')}><Pause size={14}/>暂停参考</button>}
            {canActivate&&<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api(entryPath(item.id),'PUT',{status:'active'}),'这条接待经验已恢复为可参考状态；仍受原有设定约束。')}><Play size={14}/>恢复参考</button>}
            {reviewRequired&&<button type="button" className="button" disabled={busy||!!copying} onClick={()=>copyDraft(item)}><Copy size={14}/>{copying===item.id?'正在复制…':'复制待确认草案'}</button>}
            {reviewRequired&&typeof onCoach==='function'&&<button type="button" className="button" disabled={busy||!!copying} onClick={onCoach}>到对话教AI核实</button>}
            {item.status!=='rejected'&&<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api(entryPath(item.id),'PUT',{status:'rejected'}),'已标记为不采用，不再参与经验参考。')}>不采用</button>}
            <button type="button" className="button" disabled={busy} onClick={()=>action(()=>api(entryPath(item.id),'DELETE'),'经验已删除，不再参与后续参考。')}><Trash2 size={14}/>删除</button>
          </div>
          {manualCopy?.id===item.id&&<ManualCopyText text={manualCopy.text} label="待确认经验草案" onClose={()=>setManualCopy(null)}/>}
        </article>;
      })}</div>}
    </section>
  </div>;
}
