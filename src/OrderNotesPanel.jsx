import React,{useEffect,useId,useRef,useState} from 'react';
import {AlertCircle,CheckCircle2,ClipboardList,ExternalLink,LoaderCircle,RefreshCw,ShieldCheck,StickyNote,X} from 'lucide-react';
import './order-notes.css';
import {appendInternalNoteToPlatformDraft} from '../shared/order-note-drafts.mjs';
import {orderNoteSyncStatus} from '../shared/order-note-status.mjs';
import BuyerOrderSearch from './BuyerOrderSearch.jsx';

const asText=value=>value==null?'':String(value);
const characters=value=>Array.from(value||'').length;
const money=value=>Number.isSafeInteger(value)?'¥'+(value/100).toFixed(2):'待核实';
const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('zh-CN'):'时间待核实';
const stateLabel=value=>({prepared:'待人工确认',executing:'正在同步',submitted:'微信已受理，待回查',saved:'微信同步受理记录',failed:'同步失败',unknown:'结果待核对',reconciled:'已从微信回查核实',expired:'已过期'})[value]||value||'待核实';
const emptyData=()=>({orders:[],plans:[],canWrite:false,limits:{internal:2000,platform:500}});
const noteText=value=>asText(value?.text);

export default function OrderNotesPanel({api,conversation,actor,initialOrderId='',onChanged=()=>{},onClose,onAftersales,onLogistics,onEditingChange}){
  const cid=conversation?.id,accountId=conversation?.account_id,base='/conversations/'+encodeURIComponent(cid||'')+'/order-notes',inputId=useId();
  const [data,setData]=useState(emptyData),[query,setQuery]=useState(asText(initialOrderId)),[detail,setDetail]=useState(null);
  const [localDraft,setLocalDraft]=useState(''),[platformDraft,setPlatformDraft]=useState('');
  const [localBase,setLocalBase]=useState(null),[platformBase,setPlatformBase]=useState(null),[conflict,setConflict]=useState(null);
  const [plan,setPlan]=useState(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState(''),[pending,setPending]=useState(null),[now,setNow]=useState(Date.now());
  const [platformNeedsRefresh,setPlatformNeedsRefresh]=useState(false);
  const generation=useRef(0),locked=useRef(false),notify=useRef(onChanged);notify.current=onChanged;
  const context=useRef({localDraft,platformDraft,localBase,platformBase,plan});context.current={localDraft,platformDraft,localBase,platformBase,plan};
  const current=stamp=>stamp===generation.current;
  const localDirty=!!localBase&&localDraft!==noteText(localBase),platformDirty=!!platformBase&&platformDraft!==noteText(platformBase),dirty=localDirty||platformDirty;
  const orderId=asText(detail?.order?.id),queryMatches=!!orderId&&query.trim()===orderId;
  const manual=conversation?.mode==='human',assignedElsewhere=!!conversation?.assigned_user_id&&conversation.assigned_user_id!==actor?.id;
  const canWrite=!!detail?.canWrite&&manual&&!assignedElsewhere&&queryMatches;
  const platformAvailable=!!detail?.platform&&detail.platform.available!==false&&!!detail.platform.snapshotHash;
  const limits={...data.limits,...detail?.limits},localLimit=limits.internal||2000,platformLimit=limits.platform||500;
  const plans=detail?.plans||[],blockingPlan=[plan,...plans].find(row=>row&&asText(row.orderId)===orderId&&(['unknown','executing','submitted'].includes(row.state)||['saved','reconciled'].includes(row.state)&&!orderNoteSyncStatus({plan:row,platform:detail?.platform}).verified));
  const expired=!!plan?.expiresAt&&Date.parse(plan.expiresAt)<=now;
  const editing=dirty||!!busy;

  useEffect(()=>{onEditingChange?.(editing);},[editing,onEditingChange]);
  useEffect(()=>()=>onEditingChange?.(false),[onEditingChange]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=event=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);

  function acceptDetail(result,{resetLocal=false,resetPlatform=false}={}){
    const previous=context.current;setDetail(result);setPlatformNeedsRefresh(false);
    if(resetLocal||!previous.localBase||previous.localDraft===noteText(previous.localBase)){setLocalBase(result.internal);setLocalDraft(noteText(result.internal));}
    else if(result.internal?.version!==previous.localBase.version)setConflict(old=>({...old,internal:result.internal}));
    if(resetPlatform||!previous.platformBase||previous.platformDraft===noteText(previous.platformBase)){setPlatformBase(result.platform);setPlatformDraft(noteText(result.platform));}
    else if(result.platform?.snapshotHash!==previous.platformBase.snapshotHash)setConflict(old=>({...old,platform:result.platform}));
    setPlan(previousPlan=>{
      const saved=result.plans?.find(row=>row.id===previousPlan?.id);
      if(saved)return previousPlan?.state==='unknown'&&saved.state==='prepared'?previousPlan:saved;
      return previousPlan?.orderId===result.order?.id?previousPlan:null;
    });
  }
  async function loadDetail(id,stamp,reset=false){
    const result=await api(base+'/lookup','POST',{orderId:id});if(!current(stamp))return;
    if(reset){setConflict(null);setPlan(null);setConfirmed(false);setMessage('');}
    acceptDetail(result,{resetLocal:reset,resetPlatform:reset});
  }
  async function work(name,operation){
    if(locked.current||!cid)return;const stamp=generation.current;locked.current=true;setBusy(name);setError('');setMessage('');
    try{await operation(stamp);}catch(caught){if(current(stamp))setError(caught.message||'操作暂时无法完成，请刷新并核对订单。');}
    finally{if(current(stamp)){locked.current=false;setBusy('');}}
  }
  async function notifyChanged(stamp){try{await notify.current();}catch{if(current(stamp))setError('工作台暂时无法刷新，请重新连接后核对备注记录。');}}
  useEffect(()=>{
    const stamp=++generation.current;locked.current=true;setData(emptyData());setQuery(asText(initialOrderId));setDetail(null);setLocalBase(null);setPlatformBase(null);setLocalDraft('');setPlatformDraft('');setConflict(null);setPlan(null);setPlatformNeedsRefresh(false);setConfirmed(false);setPending(null);setError('');setMessage('');setBusy('读取订单备注');
    (async()=>{try{
      if(!cid)return;const result=await api(base);if(!current(stamp))return;setData({...emptyData(),...result});
      if(initialOrderId)await loadDetail(asText(initialOrderId),stamp,true);
    }catch(caught){if(current(stamp))setError(caught.message||'订单备注暂时无法读取。');}
    finally{if(current(stamp)){locked.current=false;setBusy('');}}})();
    const timer=setInterval(()=>setNow(Date.now()),5000);
    return()=>{generation.current++;locked.current=false;clearInterval(timer);};
  },[cid,accountId,actor?.id,api]);

  async function refresh(){await work('重新核对订单备注',async stamp=>{
    const result=await api(base);if(!current(stamp))return;setData({...emptyData(),...result});
    if(orderId)await loadDetail(orderId,stamp);if(current(stamp))setMessage('已重新读取备注；未保存的编辑已保留。');
  });}
  function requestLookup(id){
    const target=asText(id).trim();if(!target||busy)return;
    if(dirty){setPending({type:'lookup',id:target});return;}
    setQuery(target);setDetail(null);setLocalBase(null);setPlatformBase(null);setPlan(null);setConflict(null);
    work('核对订单归属',stamp=>loadDetail(target,stamp,true));
  }
  function requestLeave(type){if(busy)return;if(dirty){setPending({type});return;}if(type==='aftersales')onAftersales?.(orderId);else if(type==='logistics')onLogistics?.(orderId);else onClose?.();}
  function discardAndContinue(){if(busy||locked.current||!pending)return;const action=pending;setPending(null);if(action.type==='lookup'){
    setQuery(action.id);setDetail(null);setLocalBase(null);setPlatformBase(null);setLocalDraft('');setPlatformDraft('');setPlan(null);setConflict(null);work('核对订单归属',stamp=>loadDetail(action.id,stamp,true));
  }else if(action.type==='aftersales')onAftersales?.(orderId);else if(action.type==='logistics')onLogistics?.(orderId);else onClose?.();}
  async function conflictLookup(stamp,kind){
    setConflict(old=>({...old,[kind]:null}));
    try{const result=await api(base+'/lookup','POST',{orderId});if(!current(stamp))return;acceptDetail(result);setConflict(old=>({...old,[kind]:result[kind]}));}
    catch{if(current(stamp))setError('备注已更新，但最新内容暂时无法读取。草稿已保留，请重新查询后比较。');}
  }
  async function saveLocal(){
    if(!canWrite||!localBase||conflict?.internal!==undefined||characters(localDraft)>localLimit||!localDirty)return;
    await work('保存内部订单备注',async stamp=>{
      try{const result=await api(base,'PUT',{orderId,text:localDraft,expectedVersion:localBase.version});if(!current(stamp))return;acceptDetail(result,{resetLocal:true});setMessage('内部备注已保存，仅本系统可见。需要交给仓库的说明，请继续同步微信订单并在仓库端核对。');await notifyChanged(stamp);}
      catch(caught){if(!current(stamp))return;if(caught.status===409){setError(caught.message||'其他客服已更新内部备注。请比较最新内容后继续编辑。');await conflictLookup(stamp,'internal');}else throw caught;}
    });
  }
  async function preparePlatform(override){
    const draft=typeof override==='string'?override:platformDraft;
    if(!canWrite||!platformAvailable||!platformBase||blockingPlan||platformNeedsRefresh||conflict?.platform!==undefined||draft===noteText(platformBase)||characters(draft)>platformLimit)return;
    await work('生成微信商家备注预览',async stamp=>{
      try{const result=await api(base+'/prepare','POST',{orderId,text:draft,expectedPlatformHash:platformBase.snapshotHash});if(!current(stamp))return;setPlan(result);setPlatformDraft(noteText(result));setConfirmed(false);}
      catch(caught){if(!current(stamp))return;if(caught.status===409){setError(caught.message||'微信小店备注已变化，请先重新核对。');await conflictLookup(stamp,'platform');}else throw caught;}
    });
  }
  async function appendSavedInternal(){
    if(!canWrite||!platformAvailable||busy||blockingPlan||platformNeedsRefresh||conflict?.platform!==undefined)return;
    const merged=appendInternalNoteToPlatformDraft({internalDraft:noteText(detail?.internal),platformDraft,platformText:noteText(platformBase),limit:platformLimit});
    if(!merged.ok){setError(merged.issue?.message||'备注暂时无法追加，请核对内容。');return;}
    setPlatformDraft(merged.platformDraft);setPlan(null);setConfirmed(false);setError('');
    if(!merged.changed){setMessage('微信备注草稿已包含这条内部说明，请核对下方内容。');return;}
    await preparePlatform(merged.platformDraft);
  }
  async function executePlatform(){
    if(!canWrite||!platformAvailable||!confirmed||plan?.state!=='prepared'||expired||plan.text!==platformDraft||blockingPlan||conflict?.platform!==undefined)return;
    const selected=plan;setConfirmed(false);
    await work('同步微信小店商家备注',async stamp=>{
      let result;
      try{result=await api(base+'/execute','POST',{planId:selected.id,previewHash:selected.previewHash,confirm:true});if(!current(stamp))return;setPlan(result);if(['saved','reconciled','submitted'].includes(result.state))setPlatformNeedsRefresh(true);}
      catch(caught){if(!current(stamp))return;if(caught.status&&caught.status<500){setError(caught.message);}
        else{result={...selected,state:'unknown',result:{message:'暂时无法确认微信是否收到本次同步。请查询微信小店后台，核对完成前不要重复提交。'}};setPlan(result);}}
      if(!current(stamp))return;
      try{const latest=await api(base+'/lookup','POST',{orderId});if(!current(stamp))return;acceptDetail(latest,{resetPlatform:['saved','reconciled'].includes(result?.state)});}
      catch{if(current(stamp))setError('同步后的备注暂时无法读取，请先到微信小店后台核对，避免重复提交。');}
      if(current(stamp))await notifyChanged(stamp);
    });
  }
  function resolveConflict(kind,useLatest){
    const latest=conflict?.[kind];if(!latest)return;
    if(kind==='internal'){setLocalBase(latest);if(useLatest)setLocalDraft(noteText(latest));}
    else{setPlatformBase(latest);if(useLatest)setPlatformDraft(noteText(latest));setPlan(null);setConfirmed(false);}
    setConflict(previous=>{const next={...previous};delete next[kind];return Object.keys(next).length?next:null;});setError('');
  }
  const resultPlan=plan&&['saved','submitted','failed','unknown','reconciled','executing'].includes(plan.state)?plan:blockingPlan;
  const syncStatus=orderNoteSyncStatus({plan:resultPlan,platform:detail?.platform});
  const savedInternal=noteText(detail?.internal);
  const internalOnWeChat=platformAvailable&&!!savedInternal.trim()&&appendInternalNoteToPlatformDraft({internalDraft:savedInternal,platformDraft:noteText(detail?.platform),limit:platformLimit}).alreadyIncluded;
  function renderConflict(kind){
    if(conflict?.[kind]===undefined)return null;const latest=conflict[kind];
    return <div className="order-notes-conflict" role="alert"><strong>备注有新版本，你的草稿已保留</strong><p>{kind==='internal'?'其他客服已更新内部备注。':'微信小店商家备注已发生变化。'}请比较后再保存。</p>{latest?<><span>最新保存内容</span><pre>{noteText(latest)||'（空备注）'}</pre><div className="order-notes-actions"><button type="button" className="button" disabled={!!busy} onClick={()=>resolveConflict(kind,false)}>保留草稿并继续编辑</button><button type="button" className="button" disabled={!!busy} onClick={()=>resolveConflict(kind,true)}>使用最新备注</button></div><small>保留草稿后将基于最新版本保存，请先手动合并需要保留的内容。</small></>:<button type="button" className="button" disabled={!!busy} onClick={refresh}>重新读取最新备注</button>}</div>;
  }

  return <section className="order-notes-panel" aria-label="订单备注" aria-busy={!!busy}>
    <header className="order-notes-heading"><div><h2><StickyNote size={19}/>订单备注</h2><p>{conversation?.buyer||'当前买家'} · 核对订单后编辑</p></div><div><button type="button" className="button" disabled={!!busy} onClick={refresh}><RefreshCw size={15}/>刷新</button>{onClose&&<button type="button" className="icon-button" aria-label="关闭订单备注" disabled={!!busy} onClick={()=>requestLeave('close')}><X size={18}/></button>}</div></header>
    <p className="order-notes-note"><ShieldCheck size={16}/><span>需要交给仓库的订单说明，请同步到微信小店订单，再到仓库 ERP 核对。内部备注仅供本系统客服交接；两者均不会作为聊天消息发送给买家。</span></p>
    {!manual&&<p className="order-notes-alert">请先人工接管当前会话，再修改订单备注。</p>}
    {manual&&assignedElsewhere&&<p className="order-notes-note">当前会话由{conversation?.assigned_name||'其他客服'}负责。请先认领或完成改派后再编辑。</p>}
    {error&&<p className="order-notes-alert" role="alert"><AlertCircle size={16}/>{error}</p>}
    {message&&<p className="order-notes-success" role="status"><CheckCircle2 size={16}/>{message}</p>}
    {busy&&<p className="order-notes-progress" role="status"><LoaderCircle size={15} className="spin"/>{busy}…</p>}
    {pending&&<div className="order-notes-conflict" role="alert"><strong>还有未保存的订单备注</strong><p>继续{pending.type==='lookup'?'切换订单':pending.type==='aftersales'?'进入退款换货':'关闭面板'}将丢弃当前草稿。</p><div className="order-notes-actions"><button type="button" className="button primary" disabled={!!busy} onClick={()=>{setPending(null);if(orderId)setQuery(orderId);}}>继续编辑</button><button type="button" className="button" disabled={!!busy} onClick={discardAndContinue}>丢弃草稿并继续</button></div></div>}
    <section className="order-notes-section"><h3>核对订单</h3>
      <BuyerOrderSearch api={api} conversation={conversation} actor={actor} selectedId={orderId} disabled={!!busy||!!pending} onSelect={requestLookup}/>
      {!!data.orders.length&&<div className="order-notes-order-list" aria-label="会话关联订单">{data.orders.map(row=><button type="button" key={row.id} className={orderId===asText(row.id)?'selected':''} disabled={!!busy||!!pending} onClick={()=>requestLookup(row.id)}><ClipboardList size={16}/><span><strong>订单 {asText(row.id)}</strong><small>{row.verified?'已核对过归属，点击重新查询':'买家发送的订单，点击核对归属'}</small></span></button>)}</div>}
      {!data.orders.length&&!busy&&<p className="order-notes-muted">也可直接输入完整订单号查询。</p>}
      <form className="order-notes-lookup" onSubmit={event=>{event.preventDefault();requestLookup(query);}}><label className="field" htmlFor={inputId+'-order'}><span>完整订单号</span><input id={inputId+'-order'} value={query} maxLength={80} disabled={!!busy||!!pending} onChange={event=>setQuery(event.target.value)} placeholder="输入当前买家的完整微信订单号" autoComplete="off"/></label><button className="button" disabled={!!busy||!!pending||!query.trim()}>查询并核对</button></form>
      {detail&&<div className="order-notes-summary"><div><strong>订单 {orderId}</strong><span className="order-notes-verified"><ShieldCheck size={13}/>已核对属于当前买家</span></div><p><span>平台状态：{asText(detail.order.status)||'待核实'}</span><span>实付：{money(detail.order.paidCents)}</span></p>{detail.order.products?.map((row,index)=><p key={index}><span>{row.title||'订单商品'}</span>{row.count!=null&&<span>× {row.count}</span>}</p>)}{onLogistics&&<button type="button" className="order-notes-link" disabled={!!busy} onClick={()=>requestLeave('logistics')}>查看此订单的发货与物流 →</button>}{onAftersales&&<button type="button" className="order-notes-link" disabled={!!busy} onClick={()=>requestLeave('aftersales')}>处理此订单的退款 / 换货 →</button>}</div>}
    </section>
    {detail&&<>
      {!queryMatches&&<p className="order-notes-alert">订单号已更改，请先查询并核对后再编辑。</p>}
      {!detail.canWrite&&manual&&!assignedElsewhere&&<p className="order-notes-note">当前账号暂不能修改此订单备注，请检查会话接管、分配及店铺访问权限。</p>}
      <div className="order-notes-destinations" role="status" aria-label="备注保存与交接状态"><div><strong>微信订单</strong><span>{savedInternal.trim()?(internalOnWeChat?'已从微信读到这条内部说明':'这条内部说明尚未在当前微信备注中核实'):platformAvailable?'已读取微信当前备注':'微信备注尚未核实'}</span></div><div><strong>仓库 ERP</strong><span>接收状态尚未核实，请在仓库软件中核对该订单</span></div></div>
      <section className="order-notes-section"><div className="order-notes-title"><h3>微信小店订单备注</h3><span className="order-notes-badge platform">提交到微信订单</span></div><p className="order-notes-muted">先核对订单和完整备注，再确认同步。同步后会回查微信内容；仓库 ERP 是否更新仍需单独核对。</p><div className="order-notes-platform-snapshot"><span>微信当前商家备注</span><pre>{platformAvailable?(noteText(detail.platform)||'（空备注）'):'平台暂未提供可核实的商家备注'}</pre>{platformAvailable&&<small>查询于 {date(detail.platform?.verifiedAt)}</small>}</div>
        {!platformAvailable&&<p className="order-notes-note">{detail.platform?.message||'当前无法核对平台商家备注，暂不可同步。'}内部备注仍可单独保存。</p>}
        {platformNeedsRefresh&&<p className="order-notes-note">上次同步已提交，请刷新核对当前备注后再继续编辑。</p>}
        <label className="field" htmlFor={inputId+'-platform'}><span>拟同步的商家备注</span><textarea id={inputId+'-platform'} rows={4} value={platformDraft} disabled={!!busy||!canWrite||!platformAvailable||!!blockingPlan||!!platformNeedsRefresh||!!pending} onChange={event=>{setPlatformDraft(event.target.value);setPlan(null);setConfirmed(false);setMessage('');}} placeholder="填写同步到微信小店订单的商家备注"/><small className={characters(platformDraft)>platformLimit?'order-notes-over-limit':''}>{characters(platformDraft)} / {platformLimit} 字（工作台上限）{platformDirty?' · 尚未同步':''}</small></label>
        {!!savedInternal.trim()&&<div className="order-notes-append"><span>已保存的内部说明：{savedInternal}</span><button type="button" className="button" disabled={!!busy||!canWrite||!platformAvailable||!!blockingPlan||!!platformNeedsRefresh||!!pending||conflict?.platform!==undefined} onClick={appendSavedInternal}>追加内部备注并核对同步</button><small>保留上方微信原备注和已编辑草稿，核对后再确认提交。</small></div>}
        {renderConflict('platform')}<button type="button" className="button" disabled={!!busy||!canWrite||!platformAvailable||!platformDirty||characters(platformDraft)>platformLimit||!!blockingPlan||!!platformNeedsRefresh||conflict?.platform!==undefined||!!pending} onClick={preparePlatform}>核对同步到微信小店</button>
        {plan?.state==='prepared'&&<div className="order-notes-review" aria-label="微信小店备注同步前核对"><h4><ShieldCheck size={16}/>确认本次平台变更</h4><strong>订单 {asText(plan.orderId)}</strong><div className="order-notes-comparison"><div><span>同步前</span><pre>{asText(plan.previousText)||'（空备注）'}</pre></div><div><span>将同步为</span><pre>{asText(plan.text)||'（清空商家备注）'}</pre></div></div>{expired?<p className="order-notes-alert">预览已过期，请重新核对生成预览。</p>:<><label className="order-notes-confirm"><input type="checkbox" checked={confirmed} disabled={!!busy||!canWrite||!platformAvailable||conflict?.platform!==undefined||!!pending} onChange={event=>setConfirmed(event.target.checked)}/><span>我已核对订单号及备注内容，确认将此商家备注同步到微信小店。</span></label><button type="button" className="button primary" disabled={!!busy||!canWrite||!platformAvailable||!confirmed||plan.text!==platformDraft||!!blockingPlan||conflict?.platform!==undefined||!!pending} onClick={executePlatform}>确认同步商家备注</button></>}{plan.expiresAt&&<small>预览有效至 {date(plan.expiresAt)}</small>}</div>}
        {resultPlan&&<div className={'order-notes-result '+(syncStatus.verified?'saved':'uncertain')} role="status">{syncStatus.verified?<CheckCircle2 size={17}/>:<AlertCircle size={17}/>}<div><strong>{syncStatus.title}</strong><p>{syncStatus.message}</p>{!syncStatus.verified&&['unknown','executing','submitted','saved','reconciled'].includes(resultPlan.state)&&<button type="button" className="button" disabled={!!busy} onClick={refresh}>重新查询核对</button>}</div></div>}
      </section>
      <details className="order-notes-section order-notes-internal"><summary><strong>内部客服备注</strong><span>仅本系统共享</span></summary><p className="order-notes-muted">用于客服交接。单独保存在这里，不会写入微信订单或通知仓库。</p><label className="field" htmlFor={inputId+'-local'}><span>内部备注内容</span><textarea id={inputId+'-local'} rows={4} value={localDraft} disabled={!!busy||!canWrite||!!pending} onChange={event=>{setLocalDraft(event.target.value);setMessage('');}} placeholder="填写仅供本系统客服查看的交接说明"/><small className={characters(localDraft)>localLimit?'order-notes-over-limit':''}>{characters(localDraft)} / {localLimit} 字{localDirty?' · 有未保存修改':''}</small></label>{renderConflict('internal')}<div className="order-notes-save-row"><span>{detail.internal?.updatedAt?'最近保存：'+(detail.internal.updatedBy||'客服')+' · '+date(detail.internal.updatedAt):'尚无内部备注'}</span><button type="button" className="button" disabled={!!busy||!canWrite||!localDirty||characters(localDraft)>localLimit||conflict?.internal!==undefined||!!pending} onClick={saveLocal}>{localDraft?'保存内部备注（仅本系统）':'清空内部备注（仅本系统）'}</button></div></details>
      <section className="order-notes-section"><h3>备注修改记录</h3>{!detail.history?.length?<p className="order-notes-muted">暂无备注修改记录。</p>:<ol className="order-notes-history">{detail.history.map((row,index)=><li key={row.id||index}><div><strong>{row.kind==='platform'?'微信商家备注':'内部备注'}{row.kind==='platform'?' · '+stateLabel(row.state):''}</strong><small>{row.actorName||'客服'} · {date(row.createdAt)}{row.version!=null?' · 版本 '+row.version:''}</small></div><pre>{asText(row.text)||'（清空备注）'}</pre></li>)}</ol>}</section>
    </>}
    <footer className="order-notes-footer"><span>微信备注回查一致后，请到仓库 ERP 确认是否已更新；本页面不代表仓库已读。</span><a href="https://store.weixin.qq.com/shop/" target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>微信小店后台</a></footer>
  </section>;
}
