import React,{useEffect,useRef,useState} from 'react';
import {AlertCircle,CheckCircle2,ClipboardList,ExternalLink,LoaderCircle,RefreshCw,ShieldCheck,X} from 'lucide-react';
import './aftersales.css';
import {mergeAftersaleCases,mergeAftersaleRefresh,aftersaleProductKey,aftersaleItemDefaults,aftersaleCaseDefaults,aftersaleCaseActions,aftersaleCaseTypeLabel,aftersaleCaseStatusLabel,aftersaleCaseNextStep,aftersaleOptionState,aftersalePrepareReadiness} from './aftersales-view.mjs';
import BuyerOrderSearch from './BuyerOrderSearch.jsx';
import AftersaleDetail from './AftersaleDetail.jsx';

const operations=[
  ['request-return','发起退货退款申请'],['refund-difference','退差价'],['request-refund','发起仅退款申请'],['request-exchange','发起换货申请'],
  ['accept-refund','同意退款 / 退货收货后退款'],['accept-return','同意退货 / 换货并提供地址'],['exchange-ship','提交换货发货信息'],
];
const label=value=>operations.find(([key])=>key===value)?.[1]||value||'待核实';
const money=value=>Number.isSafeInteger(value)?'¥'+(value/100).toFixed(2):'待核实';
const blank=(operation='accept-refund')=>({operation,orderId:'',aftersaleId:'',productId:'',skuId:'',count:'1',amount:'',reason:'',reasonCode:'',description:'',addressId:'',newSkuId:'',waybillId:'',deliveryId:''});
const asId=value=>value==null?'':String(value);
const statusLabel=value=>({prepared:'待店主确认',submitting:'正在提交',executing:'正在提交',submitted:'已提交微信',unknown:'提交结果需核对',failed:'提交失败',expired:'已过期',cancelled:'已取消'})[value]||asId(value)||'待核实';
const caseType=aftersaleCaseTypeLabel,caseStatus=aftersaleCaseStatusLabel;
const summaryText=value=>typeof value==='string'?value:value&&typeof value==='object'?Object.entries(value).map(([key,value])=>key+'：'+(typeof value==='object'?JSON.stringify(value):asId(value))).join('\n'):'';
const isCaseOperation=operation=>['accept-refund','accept-return','exchange-ship'].includes(operation);
const verificationText=form=>[form.reason.trim()?(isCaseOperation(form.operation)?'[平台申请原因]':'[核实原因]')+form.reason.trim():'',form.description.trim()?'[处理说明]'+form.description.trim():''].filter(Boolean).join('\n');
const itemFields=value=>value?{orderId:value.orderId,productId:value.productId,skuId:value.skuId,count:value.count,amount:value.amount}:{};
const defaultAddress=rows=>rows.length===1?rows[0].id:rows.filter(row=>row.isDefault).length===1?rows.find(row=>row.isDefault).id:'';
const actionLabel=(operation,row)=>operation==='accept-refund'?(row?.type==='RETURN'?'确认收货并退款':'同意退款'):operation==='accept-return'?(row?.type==='EXCHANGE'?'同意换货':'同意退货'):label(operation);
const submitLabel=operation=>({'request-return':'确认提交退货退款申请','refund-difference':'确认退差价','request-refund':'确认提交仅退款申请','request-exchange':'确认提交换货申请','accept-refund':'确认退款','accept-return':'确认同意并发送退货地址','exchange-ship':'确认换货发货'})[operation]||'确认提交到微信';

export default function AftersalesPanel({api,conversation,actor,onChanged=()=>{},initialOrderId='',onClose}){
  const cid=conversation?.id,base='/conversations/'+encodeURIComponent(cid||'')+'/aftersales';
  const [data,setData]=useState({orders:[],cases:[],plans:[],canExecute:false}),[form,setForm]=useState(blank),[order,setOrder]=useState(null);
  const [plan,setPlan]=useState(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[outcome,setOutcome]=useState(null),[time,setTime]=useState(Date.now());
  const [addresses,setAddresses]=useState([]),[returnReasons,setReturnReasons]=useState([]),[addressesChecked,setAddressesChecked]=useState(false);
  const [returnOptionsLoading,setReturnOptionsLoading]=useState(false),[addressError,setAddressError]=useState(''),[reasonError,setReasonError]=useState('');
  const [flow,setFlow]=useState('existing'),[amountHint,setAmountHint]=useState(''),[exchangeSkus,setExchangeSkus]=useState([]),[carriers,setCarriers]=useState([]);
  const [detailId,setDetailId]=useState('');
  const generation=useRef(0),revision=useRef(0),locked=useRef(false),notify=useRef(onChanged),reviewSection=useRef(null);notify.current=onChanged;
  useEffect(()=>{if(plan?.id)reviewSection.current?.scrollIntoView({block:'start',behavior:'smooth'});},[plan?.id]);
  const manual=conversation?.mode==='human',owner=actor?.role==='owner';
  useEffect(()=>setDetailId(''),[cid,conversation?.account_id,actor?.id,order?.id,form.aftersaleId]);
  const canPrepare=manual&&(!conversation?.assigned_user_id||conversation.assigned_user_id===actor?.id);
  const canExecute=owner&&data.canExecute&&plan?.state==='prepared'&&(plan.canExecute!==false)&&(!plan.expiresAt||Date.parse(plan.expiresAt)>time);
  function current(stamp){return stamp===generation.current;}
  async function reload(stamp=generation.current,passive=false){
    const serial=revision.current;const result=await api(base);if(!current(stamp)||(passive&&(locked.current||serial!==revision.current)))return;
    setData(previous=>mergeAftersaleRefresh(previous,{orders:[],cases:[],plans:[],canExecute:false,...result}));if(passive)setError(previous=>previous.startsWith('售后记录同步失败：')?'':previous);
    setPlan(previous=>{if(!previous)return previous;const saved=result.plans?.find(row=>row.id===previous.id);return saved?{...previous,...saved}:previous;});
    return result;
  }
  useEffect(()=>{
    const stamp=++generation.current;locked.current=true;setData({orders:[],cases:[],plans:[],canExecute:false});setForm({...blank(),orderId:asId(initialOrderId)});setOrder(null);setPlan(null);setConfirmed(false);setBusy('读取售后信息');setError('');setOutcome(null);setAddresses([]);setReturnReasons([]);setAddressesChecked(false);setReturnOptionsLoading(false);setAddressError('');setReasonError('');setFlow('existing');setAmountHint('');setExchangeSkus([]);setCarriers([]);
    if(cid)(async()=>{const result=await reload(stamp);if(!current(stamp))return;const id=asId(initialOrderId)||(result?.orders?.length===1?asId(result.orders[0].id):'');if(id)await readOrder({orderId:id},stamp);})().catch(error=>{if(current(stamp))setError(error.message);}).finally(()=>{if(current(stamp)){locked.current=false;setBusy('');}});else{locked.current=false;setBusy('');}
    const clock=setInterval(()=>setTime(Date.now()),5000);let reading=false;const sync=setInterval(async()=>{if(reading||locked.current)return;reading=true;try{await reload(stamp,true);}catch(error){if(current(stamp))setError('售后记录同步失败：'+error.message);}finally{reading=false;}},3000);return()=>{generation.current++;locked.current=false;clearInterval(clock);clearInterval(sync);};
  },[cid,conversation?.account_id,actor?.id,api,initialOrderId]);
  async function work(name,operation){
    if(locked.current||!cid)return;const stamp=generation.current;locked.current=true;revision.current++;setBusy(name);setError('');
    try{await operation(stamp);}catch(error){if(current(stamp))setError(error.message||'售后操作暂时无法完成，请核对平台状态。');}
    finally{if(current(stamp)){locked.current=false;setBusy('');}}
  }
  function resetPlan(){setPlan(null);setConfirmed(false);setOutcome(null);}
  function update(key,value){setForm(previous=>({...previous,[key]:value}));resetPlan();}
  async function chooseOrder(id){if(!id||locked.current)return;setForm({...blank(),orderId:asId(id)});setOrder(null);resetPlan();setExchangeSkus([]);setCarriers([]);await work('查询订单与买家售后申请',stamp=>readOrder({orderId:asId(id)},stamp));}
  async function readOrder(input,stamp){
    const result=await api(base+'/lookup','POST',input);if(!current(stamp))return;
    const found=result.order||null;if(!found?.id)throw new Error('平台没有返回可核对的订单，请重新查询。');
    const details=result.aftersales||found.aftersales||[],rows=mergeAftersaleCases(found,details);
    const row=rows.find(row=>asId(row.id)===asId(input.aftersaleId))||rows.find(row=>aftersaleCaseActions(row).length)||rows[0];
    const defaults=row?aftersaleCaseDefaults(found,row):null;
    setOrder(found);setData(previous=>({...previous,cases:details}));setFlow('existing');setAmountHint(defaults?.amountHint||'');setExchangeSkus([]);setCarriers([]);resetPlan();
    const next={...blank(defaults?.operation||''),orderId:asId(found.id),aftersaleId:asId(row?.id),amount:defaults?.amount||'',reason:defaults?.reason||''};setForm(next);
    if(defaults?.operation==='accept-return')await fetchReturnOptions(stamp);
    if(defaults?.operation==='exchange-ship')await fetchOptions('carriers',next,stamp);
  }
  async function lookup(){await work('核对订单与售后',async stamp=>{
    await readOrder({orderId:form.orderId.trim()||undefined,aftersaleId:form.aftersaleId.trim()||undefined},stamp);
  });}
  async function refreshStatus(stamp){
    await reload(stamp);if(!current(stamp)||!order?.id)return;
    const result=await api(base+'/lookup','POST',{orderId:order.id});if(!current(stamp))return;
    setOrder(result.order||null);setData(previous=>({...previous,cases:result.aftersales||[]}));resetPlan();
    if(flow==='existing'){
      const row=result.aftersales?.find(row=>asId(row.id)===form.aftersaleId),defaults=row?aftersaleCaseDefaults(result.order,row):null,operation=defaults?.operation||'';
      const next={...form,operation,amount:defaults?.amount||'',reason:defaults?.reason||'',...(operation!==form.operation?{description:'',waybillId:'',deliveryId:'',addressId:defaultAddress(addresses)}:{})};setForm(next);setAmountHint(defaults?.amountHint||'');
      if(operation==='accept-return')await fetchReturnOptions(stamp);
      if(operation==='exchange-ship')await fetchOptions('carriers',next,stamp);
    }
  }
  async function fetchReturnOptions(stamp){
    setReturnOptionsLoading(true);setAddressError('');setReasonError('');setAddressesChecked(false);setAddresses([]);setReturnReasons([]);resetPlan();
    try{
      const result=await api(base+'/addresses');if(!current(stamp))return;
      setAddresses(result.addresses||[]);setReturnReasons(result.reasons||[]);setAddressesChecked(true);setReasonError(result.reasonError||'');
      setForm(previous=>({...previous,addressId:result.addresses?.some(row=>row.id===previous.addressId)?previous.addressId:defaultAddress(result.addresses||[]),reasonCode:result.reasons?.some(row=>row.id===previous.reasonCode)?previous.reasonCode:'',reason:result.reasons?.some(row=>row.id===previous.reasonCode)?result.reasons.find(row=>row.id===previous.reasonCode).label:previous.operation==='request-return'?'':previous.reason}));
      if(result.truncated)setError('当前显示前100个地址，请核对所选退货地址。');
    }catch(error){if(current(stamp)){setAddressError(error.message||'退货地址读取失败。');setReasonError(error.message||'售后原因读取失败。');}throw error;}
    finally{if(current(stamp))setReturnOptionsLoading(false);}
  }
  async function loadReturnOptions(){await work('读取店铺退货地址和售后原因',fetchReturnOptions);}
  async function fetchOptions(kind,value,stamp){
    const result=await api(base+'/options','POST',{kind,orderId:value.orderId,productId:value.productId||undefined,skuId:value.skuId||undefined,aftersaleId:value.aftersaleId||undefined});if(!current(stamp))return;
    if(kind==='exchange')setExchangeSkus(result.skus||[]);else setCarriers(result.carriers||[]);
  }
  async function chooseCase(row){await work('查询买家售后申请',stamp=>readOrder({aftersaleId:asId(row.id)},stamp));}
  async function chooseFlow(nextFlow){
    if(locked.current)return;
    if(nextFlow==='existing'){setFlow(nextFlow);resetPlan();if(order?.id)await work('读取平台售后申请',stamp=>readOrder({orderId:asId(order.id)},stamp));return;}
    const defaults=aftersaleItemDefaults(order,'',{operation:'request-return'});
    setFlow('new');setForm({...blank('request-return'),orderId:asId(order?.id)||form.orderId,...itemFields(defaults),addressId:defaultAddress(addresses)});setAmountHint(defaults?.amountHint||'');setExchangeSkus([]);setCarriers([]);resetPlan();
    if(!addressesChecked&&order?.id)await loadReturnOptions();
  }
  async function chooseOperation(operation){
    const defaults=aftersaleItemDefaults(order,{productId:form.productId,skuId:form.skuId},{operation});
    const next={...form,operation,...itemFields(defaults),amount:defaults?.amount||'',reason:'',reasonCode:'',description:'',addressId:defaultAddress(addresses),newSkuId:'',waybillId:'',deliveryId:''};setForm(next);setAmountHint(defaults?.amountHint||'');setExchangeSkus([]);resetPlan();
    if(operation==='request-exchange'&&next.productId&&next.skuId)await work('读取可换货规格',stamp=>fetchOptions('exchange',next,stamp));
    if(operation==='request-return'&&!addressesChecked)await loadReturnOptions();
  }
  async function chooseProduct(key){
    const defaults=aftersaleItemDefaults(order,key,{operation:form.operation});
    const next={...form,productId:'',skuId:'',count:'1',amount:'',reason:'',reasonCode:'',description:'',addressId:defaultAddress(addresses),newSkuId:'',...itemFields(defaults)};setForm(next);setAmountHint(defaults?.amountHint||'');setExchangeSkus([]);resetPlan();
    if(form.operation==='request-exchange'&&next.productId&&next.skuId)await work('读取可换货规格',stamp=>fetchOptions('exchange',next,stamp));
  }
  function chooseCount(count){const defaults=aftersaleItemDefaults(order,{productId:form.productId,skuId:form.skuId},{operation:form.operation,count});setForm(previous=>({...previous,count,amount:defaults?.amount||''}));setAmountHint(defaults?.amountHint||'数量变化后，请按实际协商金额核对。');resetPlan();}
  async function prepare(event){event.preventDefault();if(!canPrepare)return;await work('核对售后处理内容',async stamp=>{
    if(!preparation.canSubmit)throw new Error(preparation.reason);
    const payload=Object.fromEntries(Object.entries(form).map(([key,value])=>[key,typeof value==='string'?value.trim():value]));
    if(!isCaseOperation(form.operation)&&!payload.reason)throw new Error('请选择或填写已与买家核实的售后原因。');
    if(isCaseOperation(form.operation)&&!aftersaleCaseActions(cases.find(row=>asId(row.id)===form.aftersaleId)).includes(form.operation))throw new Error('当前售后状态不能进行这项操作，请刷新平台状态。');
    payload.description=verificationText(form);if(payload.description.length>500)throw new Error('核实原因与处理说明合计请控制在500字以内。');
    if(form.operation==='refund-difference')payload.count=1;
    const result=await api(base+'/prepare','POST',payload);if(!current(stamp))return;setPlan(result);setConfirmed(false);setOutcome(null);await reload(stamp);if(current(stamp))await notify.current();
  });}
  async function execute(){
    if(!canExecute||!manual||!confirmed||!plan?.id)return;
    const selected=plan;
    await work('提交到微信',async stamp=>{
      try{
        const result=await api(base+'/execute','POST',{planId:selected.id,confirm:true,previewHash:selected.previewHash});if(!current(stamp))return;
        setOutcome(result);setConfirmed(false);setPlan(previous=>previous?.id===selected.id?{...previous,...result}:previous);
      }catch(error){
        if(!current(stamp))return;
        if(error.status&&error.status<500){setError(error.message);setConfirmed(false);return;}
        const uncertain={state:'unknown',summary:'暂时无法确认微信是否收到本次提交。请先查询售后记录及微信官方后台，核对完成前不要重复提交。'};setOutcome(uncertain);setPlan(previous=>previous?.id===selected.id?{...previous,...uncertain}:previous);setConfirmed(false);
      }
      try{await reload(stamp);}catch(error){if(current(stamp))setError('提交后的记录暂时无法刷新，请先核对微信后台。');}
      if(current(stamp))await notify.current();
    });
  }
  function review(row){setPlan(row);setConfirmed(false);setOutcome(['submitted','failed','unknown'].includes(row.state)?row:null);setError('');}
  const needsOrder=['refund-difference','request-refund','request-return','request-exchange'].includes(form.operation);
  const needsCase=['accept-refund','accept-return','exchange-ship'].includes(form.operation);
  const requestsItem=['refund-difference','request-refund','request-return','request-exchange'].includes(form.operation);
  const needsCount=['request-refund','request-return','request-exchange'].includes(form.operation);
  const needsAmount=['refund-difference','request-refund','request-return'].includes(form.operation);
  const needsAddress=['request-return','accept-return'].includes(form.operation);
  const products=order?.products||[],cases=mergeAftersaleCases(order,data.cases),planExpired=plan?.expiresAt&&Date.parse(plan.expiresAt)<=time;
  const selectedCase=cases.find(row=>asId(row.id)===form.aftersaleId),caseActions=aftersaleCaseActions(selectedCase);
  const selectedProduct=products.find(row=>aftersaleProductKey(row)===aftersaleProductKey({productId:form.productId,skuId:form.skuId}));
  const addressState=aftersaleOptionState({kind:'address',loading:returnOptionsLoading,checked:addressesChecked,error:addressError,items:addresses,selectedId:form.addressId});
  const reasonState=aftersaleOptionState({kind:'reason',loading:returnOptionsLoading,checked:addressesChecked,error:reasonError,items:returnReasons,selectedId:form.reasonCode});
  const preparation=aftersalePrepareReadiness({form,manual,canPrepare,busy:!!busy||returnOptionsLoading,order,selectedProduct,caseActions,addressState,reasonState,exchangeSkus,carriers,descriptionLength:verificationText(form).length});
  return <section className="aftersales-panel" aria-label="人工退款换货">
    <header className="aftersales-heading"><div><h2><ClipboardList size={19}/>退货 / 退款 / 换货</h2><p>{conversation?.buyer||'当前买家'} · 人工核实与处理</p></div><div><button type="button" className="button" disabled={!!busy} onClick={()=>work('刷新订单与售后状态',refreshStatus)}><RefreshCw size={15}/>刷新状态</button>{onClose&&<button type="button" className="icon-button" aria-label="关闭退款换货" disabled={!!busy} onClick={onClose}><X size={18}/></button>}</div></header>
    <p className="aftersales-note"><ShieldCheck size={16}/>选择订单 → 处理买家申请 → 核对后提交微信。订单信息自动带入，退款由人工确认。</p>
    <details className="aftersales-help"><summary>权限与处理说明</summary><p>{owner?'你可核对并提交售后操作。':'员工可准备处理内容，最终由超级管理员核对提交。'}平台是否受理由微信权限和订单状态决定。聊天回复窗口不会限制售后查询。</p></details>
    {manual&&!canPrepare&&<p className="aftersales-note">当前由{conversation?.assigned_name||'其他客服'}负责。你可查看处理进度；准备新方案前请先认领或由店主改派。</p>}{!manual&&<p className="aftersales-alert">请先人工接管当前会话，再准备退款或换货方案。</p>}
    {error&&<p role="alert" className="aftersales-alert"><AlertCircle size={16}/>{error}</p>}
    {busy&&<p className="aftersales-progress" role="status"><LoaderCircle size={15} className="spin"/>{busy}…</p>}
    <section className="aftersales-section"><h3>1. 选择当前买家的订单</h3>
      <BuyerOrderSearch api={api} conversation={conversation} actor={actor} selectedId={order?.id} disabled={!!busy} onSelect={chooseOrder}/>
      {!!data.orders?.length&&<label className="field"><span>买家发送过的订单 · 选择后自动查询</span><select aria-label="选择买家订单" disabled={!!busy} value={data.orders.some(row=>asId(row.id)===form.orderId)?form.orderId:''} onChange={event=>chooseOrder(event.target.value)}><option value="">请选择订单…</option>{data.orders.map(row=><option key={row.id} value={asId(row.id)}>{row.title?row.title+' · ':''}{row.id}</option>)}</select></label>}
      <details className="aftersales-manual-lookup" open={!data.orders?.length&&!order}><summary>通过订单号或售后单号查询</summary><div className="aftersales-grid"><label className="field"><span>订单号</span><input aria-label="售后订单号" value={form.orderId} disabled={!!busy} maxLength="80" onChange={event=>{setOrder(null);setData(previous=>({...previous,cases:[]}));update('orderId',event.target.value);setForm(previous=>({...previous,aftersaleId:'',productId:'',skuId:'',amount:''}));}} placeholder="输入或粘贴买家订单号"/></label><label className="field"><span>售后单号（已有申请时可填）</span><input aria-label="已有售后单号" value={form.aftersaleId} disabled={!!busy} maxLength="80" onChange={event=>{setOrder(null);update('aftersaleId',event.target.value);}} placeholder="也可直接查询售后单"/></label></div><button type="button" className="button" disabled={!!busy||(!form.orderId.trim()&&!form.aftersaleId.trim())} onClick={lookup}>查询订单与售后</button></details>
      {order&&<div className="aftersales-order">
        <div className="aftersales-order-total"><strong>订单 {order.id}</strong><span>订单实付 {money(order.paidCents)}</span></div>
        <div><strong>微信原订单备注</strong>{order.merchantNote?.available?<p className="aftersales-order-note">{order.merchantNote.text.trim()?order.merchantNote.text:'暂无商家备注'}</p>:<small>微信未返回可核实的商家备注</small>}</div>
        {products.map((product,index)=><div key={aftersaleProductKey(product)||index}><strong>{product.title||'订单商品'}</strong><small>{product.sku?product.sku+' · ':''}数量 {product.count??'待核实'} · 商品实付 {money(product.paidCents)}</small></div>)}
      </div>}
      {!order&&!busy&&<p className="aftersales-empty">选择上方查到的订单，或输入订单号，查看对应商品和售后申请。</p>}
    </section>
    <section className="aftersales-section"><h3>2. 处理售后</h3>
      <div className="aftersales-flow" role="group" aria-label="售后处理入口"><button type="button" aria-pressed={flow==='existing'} disabled={!!busy} onClick={()=>chooseFlow('existing')}>处理买家已申请的售后</button><button type="button" aria-pressed={flow==='new'} disabled={!!busy||!order} onClick={()=>chooseFlow('new')}>商家发起申请</button></div>
      {flow==='existing'&&<>{!order?<p className="aftersales-empty">查询订单后，会自动显示买家的售后申请及当前可处理步骤。</p>:!cases.length?<div className="aftersales-empty"><p>这笔订单暂未查到买家的售后申请。</p><button type="button" className="button" disabled={!!busy} onClick={()=>chooseFlow('new')}>为这笔订单发起退货 / 退款申请</button></div>:<div className="aftersales-cases" aria-label="买家售后申请">{cases.map(row=><button type="button" key={row.id} aria-pressed={asId(row.id)===form.aftersaleId} disabled={!!busy} onClick={()=>chooseCase(row)}><strong>{caseType(row.type)} · {caseStatus(row.status)}</strong><span>申请金额 {money(row.amountCents)}{row.reason?' · '+row.reason:''}</span><small>售后单 {row.id}</small></button>)}</div>}
        {selectedCase&&<div className="aftersales-case-summary"><strong>当前步骤：{caseActions.length?actionLabel(caseActions[0],selectedCase):caseStatus(selectedCase.status)}</strong><span>申请金额：{money(selectedCase.amountCents)} · 由平台申请自动读取</span>{selectedCase.reason&&<span>买家申请原因：{selectedCase.reason}</span>}<p>{aftersaleCaseNextStep(selectedCase)}</p></div>}</>}
      {flow==='existing'&&selectedCase&&<div className="aftersales-detail-entry"><button type="button" className="button" disabled={!!busy} aria-expanded={detailId===asId(selectedCase.id)} onClick={()=>setDetailId(previous=>previous===asId(selectedCase.id)?'':asId(selectedCase.id))}>售后详情 / 拆包视频</button>{detailId===asId(selectedCase.id)&&<AftersaleDetail api={api} conversation={conversation} actor={actor} aftersaleId={detailId} orderId={order.id} canUpload={canPrepare&&!busy} onClose={()=>setDetailId('')}/>}</div>}
      {flow==='new'&&<p className="aftersales-empty">用于买家尚未申请、由商家代为发起的售后。商品信息自动带入；数量、金额和原因请按实际协商内容核对。</p>}
      {order&&(flow==='new'||selectedCase&&caseActions.length>0)&&<form className="aftersales-form" onSubmit={prepare}>
        {flow==='new'&&<label className="field"><span>申请类型</span><select aria-label="退款换货处理类型" disabled={!!busy||!canPrepare} value={form.operation} onChange={event=>chooseOperation(event.target.value)}>{operations.filter(([key])=>!isCaseOperation(key)).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>}
        {requestsItem&&<><label className="field"><span>选择订单商品</span><select aria-label="退款换货订单商品" required value={selectedProduct?aftersaleProductKey(selectedProduct):''} disabled={!!busy||!canPrepare} onChange={event=>chooseProduct(event.target.value)}><option value="">请选择本次处理的商品…</option>{products.map((row,index)=><option key={aftersaleProductKey(row)||index} value={aftersaleProductKey(row)} disabled={!aftersaleProductKey(row)||row.availableCount===0}>{row.title||'订单商品'}{row.sku?' · '+row.sku:''} · 数量 {row.count??'待核实'} · {money(row.paidCents)}</option>)}</select></label>{selectedProduct&&<details className="aftersales-help"><summary>查看自动带入的商品编号</summary><p>商品：{form.productId} · 规格：{form.skuId}</p></details>}</>}
        {needsCount&&<label className="field"><span>处理数量</span><input type="number" aria-label="退款换货商品数量" min="1" step="1" max={selectedProduct?.availableCount??selectedProduct?.count??undefined} required value={form.count} disabled={!!busy||!canPrepare||form.operation==='request-exchange'} onChange={event=>chooseCount(event.target.value)}/></label>}
        {needsAmount&&<label className="field"><span>{form.operation==='refund-difference'?'退差价金额（元）':'申请退款金额（元）'}</span><input aria-label="退款金额元" inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" required maxLength="16" value={form.amount} disabled={!!busy||!canPrepare} onChange={event=>{update('amount',event.target.value);setAmountHint('按实际协商金额填写；提交前会再次核对订单及商品实付。');}} placeholder="填写实际申请金额"/><small>{amountHint||'无法自动核实金额，请按实际协商内容填写，提交前会再次校验。'}</small></label>}
        {form.operation==='request-exchange'&&<label className="field"><span>换成什么规格</span><select aria-label="换入商品规格" value={form.newSkuId} required disabled={!!busy||!canPrepare||!exchangeSkus.length} onChange={event=>update('newSkuId',event.target.value)}><option value="">请选择平台允许的可换规格…</option>{exchangeSkus.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select><button type="button" className="button" disabled={!!busy||!selectedProduct} onClick={()=>work('读取可换货规格',stamp=>fetchOptions('exchange',form,stamp))}><RefreshCw size={14}/>刷新可换规格</button></label>}
        {needsAddress&&<div className="field"><span>买家寄回的退货地址</span><select aria-label="店铺退货地址" aria-describedby="aftersales-address-status" value={form.addressId} required disabled={!!busy||!canPrepare||!addressState.canSelect} onChange={event=>update('addressId',event.target.value)}><option value="">{addressState.placeholder}</option>{addresses.map(row=><option key={row.id} value={row.id}>{row.isDefault?'默认 · ':''}{row.name} · {row.contact} · {row.address}</option>)}</select><small id="aftersales-address-status" role="status">{addressState.message}</small>{addressState.state==='ready'&&<small>从微信小店读取；只有一个地址或有唯一默认地址时自动选中，请核对。</small>}<button type="button" className="aftersales-inline-action" disabled={!!busy||returnOptionsLoading} onClick={loadReturnOptions}><RefreshCw size={13}/>刷新退货地址和原因</button></div>}
        {form.operation==='request-return'&&<div className="field"><label htmlFor="aftersales-return-reason">售后原因</label><select id="aftersales-return-reason" aria-label="平台退货原因" aria-describedby="aftersales-reason-status" value={form.reasonCode} required disabled={!!busy||!canPrepare||!reasonState.canSelect} onChange={event=>{const code=event.target.value;setForm(previous=>({...previous,reasonCode:code,reason:returnReasons.find(row=>row.id===code)?.label||''}));resetPlan();}}><option value="">{reasonState.placeholder}</option>{returnReasons.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select><small id="aftersales-reason-status" role="status">{reasonState.message}</small></div>}
        {flow==='new'&&form.operation!=='request-return'&&<label className="field"><span>售后原因</span><input aria-label="售后处理原因" value={form.reason} required maxLength="300" disabled={!!busy||!canPrepare} onChange={event=>update('reason',event.target.value)} placeholder="填写已与买家核实的原因"/></label>}
        {form.operation==='exchange-ship'&&<div className="aftersales-grid"><label className="field"><span>换货快递公司</span><select aria-label="换货快递公司" value={form.deliveryId} required disabled={!!busy||!canPrepare||!carriers.length} onChange={event=>update('deliveryId',event.target.value)}><option value="">请选择快递公司…</option>{carriers.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select><button type="button" className="aftersales-inline-action" disabled={!!busy} onClick={()=>work('读取快递公司',stamp=>fetchOptions('carriers',form,stamp))}>刷新快递公司</button></label><label className="field"><span>寄给买家的换货运单号</span><input aria-label="换货运单号" value={form.waybillId} required maxLength="100" disabled={!!busy||!canPrepare} onChange={event=>update('waybillId',event.target.value)} placeholder="填写本次换货真实运单号"/></label></div>}
        <label className="field aftersales-handling-remark"><span>{needsAddress?'退货处理备注（选填）':'售后处理备注（选填）'}</span><textarea aria-label="售后处理备注" rows="3" value={form.description} maxLength="500" disabled={!!busy||!canPrepare} onChange={event=>update('description',event.target.value)} placeholder="可填写与买家的沟通情况、商品核对事项和处理说明"/><small>生成核对方案时保存，可在本次处理记录中查看。{flow==='new'?'商家发起申请时，原因与备注会随申请说明提交微信。':'审核已有申请时，备注保存在本系统。'}原因与备注合计 {verificationText(form).length} / 500 字。</small></label>
        <button className="button primary" aria-describedby="aftersales-prepare-status" disabled={!preparation.canSubmit}>{actionLabel(form.operation,selectedCase)}{owner?'':'，交店主确认'}</button>
        {!preparation.canSubmit&&<p id="aftersales-prepare-status" className="aftersales-note" role="status">{preparation.reason}</p>}
        <small>{owner?'点击后核对订单和金额，再确认提交微信。':'点击后保存处理内容，由店主核对并提交微信。'}</small>
      </form>}
    </section>
    {!!data.plans?.length&&<section className="aftersales-section"><h3>待核对的处理记录</h3><div className="aftersales-plans">{data.plans.map(row=><button type="button" key={row.id} disabled={!!busy} onClick={()=>review(row)}><strong>{label(row.operation)} · {statusLabel(row.state)}</strong><span>{summaryText(row.summary)||('方案 '+row.id)}</span><small>{row.amountCents!=null?money(row.amountCents):''}{row.expiresAt?' · 确认有效期至 '+new Date(row.expiresAt).toLocaleString('zh-CN'):''}</small></button>)}</div></section>}
    {plan&&<section ref={reviewSection} className="aftersales-review" aria-label="退款换货提交前核对"><h3><ShieldCheck size={18}/>3. {submitLabel(plan.operation)}</h3><strong>{label(plan.operation)}{plan.amountCents!=null?' · '+money(plan.amountCents):''}</strong><p className="aftersales-buyer">当前会话：{conversation?.buyer||'当前买家'}</p><pre>{summaryText(plan.summary)||'请核对订单与处理内容。'}</pre>{plan.description&&<><h4>已保存的原因与处理备注</h4><pre>{summaryText(plan.description)}</pre></>}<p>处理状态：{planExpired?'已过期，请重新核对':statusLabel(plan.state)}</p>{plan.expiresAt&&<small>本次确认有效期至 {new Date(plan.expiresAt).toLocaleString('zh-CN')}</small>}
      {plan.state==='prepared'&&!planExpired&&<>{canExecute?<><label className="aftersales-confirm"><input type="checkbox" checked={confirmed} disabled={!!busy||!manual} onChange={event=>setConfirmed(event.target.checked)}/><span>我已核对买家、订单、商品和金额{['accept-refund','exchange-ship'].includes(plan.operation)?'；如涉及退货或换货收货处理，已实际收货并核验':''}，确认提交到微信。</span></label><button type="button" className="button primary" disabled={!!busy||!manual||!confirmed} onClick={execute}>{submitLabel(plan.operation)}</button></>:<p className="aftersales-note">处理内容已准备，请店主登录并核对后提交。</p>}</>}
      {outcome&&<p role="status" className={'aftersales-result '+(outcome.state==='submitted'?'submitted':'uncertain')}>{outcome.state==='submitted'?<CheckCircle2 size={17}/>:<AlertCircle size={17}/>}<span>{outcome.state==='submitted'?'操作已提交到微信，最终结果请以平台售后记录为准。':summaryText(outcome.result?.message)||summaryText(outcome.summary)||'请先核对微信官方后台，避免重复提交。'}{outcome.state==='submitted'&&outcome.result?.message&&<small>{summaryText(outcome.result.message)}</small>}{(outcome.result?.providerId||outcome.providerId)&&<small>平台记录编号：{outcome.result?.providerId||outcome.providerId}</small>}</span></p>}
    </section>}
    <footer className="aftersales-footer"><span>平台权限或订单状态不满足时，请到微信官方后台核对处理。</span><a href="https://store.weixin.qq.com/shop/" target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>打开微信小店后台</a></footer>
  </section>;
}
