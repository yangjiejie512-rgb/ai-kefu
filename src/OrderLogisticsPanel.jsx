import React,{useEffect,useId,useRef,useState} from 'react';
import {AlertCircle,ArrowRight,Check,ClipboardList,Copy,ExternalLink,LoaderCircle,Package,RefreshCw,ShieldCheck,Truck,X} from 'lucide-react';
import {copyMessageText} from './message-actions.mjs';
import ManualCopyText from './ManualCopyText.jsx';
import BuyerOrderSearch from './BuyerOrderSearch.jsx';
import OrderShippingAddress from './OrderShippingAddress.jsx';
import './order-logistics.css';

const text=value=>typeof value==='string'?value:typeof value==='number'&&Number.isFinite(value)?String(value):'';
const id=value=>typeof value==='string'?value:typeof value==='number'&&Number.isSafeInteger(value)?String(value):'';
const rows=value=>Array.isArray(value)?value:[];
const date=value=>{
  const parsed=typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(parsed)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(parsed):'平台未提供';
};
const quantity=value=>Number.isSafeInteger(value)&&value>0?String(value):'待核实';
const deliveryMethod=value=>({0:'普通物流',1:'虚拟发货',3:'虚拟充值'})[value]||(typeof value==='string'&&value.trim()?value:'平台未提供');
const sourceLabel=value=>({api:'微信电子面单查询',callback:'微信已接收推送',mixed:'电子面单查询 + 已接收推送',none:'暂无轨迹来源'})[value]||'平台物流记录';
const tone=value=>['shipped','completed'].includes(value)?'positive':value==='partial'?'partial':['unpaid','cancelled','virtual'].includes(value)?'neutral':'pending';
const empty=()=>({orders:[],available:true});

function Products({products,compact=false}){
  const items=rows(products);
  if(!items.length)return <p className="logistics-muted">平台未提供商品明细。</p>;
  return <ul className={'logistics-products'+(compact?' compact':'')}>{items.map((product,index)=><li key={id(product.productId)+':'+id(product.skuId)+':'+index}>
    <div><strong>{text(product.title)||'商品名称未提供'}</strong>{(text(product.sku)||id(product.skuId))&&<small>{text(product.sku)?'规格：'+text(product.sku):'SKU：'+id(product.skuId)}</small>}{id(product.productId)&&<small>商品ID：{id(product.productId)}</small>}</div>
    <span className="logistics-quantity">× {quantity(product.count)}</span>
  </li>)}</ul>;
}

function TimeField({label,value}){
  return <div><dt>{label}</dt><dd><time dateTime={typeof value==='string'?value:undefined}>{date(value)}</time></dd></div>;
}

export default function OrderLogisticsPanel({api,conversation,actor,initialOrderId='',onClose,onOrderNotes,onAftersales}){
  const cid=conversation?.id,scope=JSON.stringify([cid,conversation?.account_id,actor?.id,id(initialOrderId)]),base='/conversations/'+encodeURIComponent(cid||'')+'/logistics';
  const inputId=useId();
  const [data,setData]=useState(empty),[query,setQuery]=useState(id(initialOrderId)),[detail,setDetail]=useState(null),[busy,setBusy]=useState('读取关联订单'),[error,setError]=useState(''),[feedback,setFeedback]=useState('');
  const [displayScope,setDisplayScope]=useState(scope);
  const [manualCopy,setManualCopy]=useState(null);
  const generation=useRef(0),locked=useRef(false),scopeRef=useRef(scope),copySerial=useRef(0);
  scopeRef.current=scope;
  const current=(stamp,key)=>stamp===generation.current&&key===scopeRef.current;
  const inScope=displayScope===scope,loading=!!busy||!inScope,shownOrders=inScope?rows(data.orders):[];
  const matches=inScope&&!!detail?.order&&id(detail.order.id)===query.trim();
  const order=matches?detail.order:null,packages=matches?rows(detail.packages):[],warnings=matches?rows(detail.warnings).map(text).filter(Boolean):[];

  function validate(value){
    const target=id(value).trim();
    if(!/^\d{1,32}$/.test(target))throw new Error('请输入当前买家的完整数字订单号，最多32位。');
    return target;
  }
  async function readOrder(target,stamp,key){
    const result=await api(base+'/lookup','POST',{orderId:target});
    if(!current(stamp,key))return;
    if(!result?.order||id(result.order.id)!==target)throw new Error('平台未返回对应订单，请重新查询并核对订单号。');
    setDetail(result);
  }
  useEffect(()=>{
    const stamp=++generation.current,key=scope;locked.current=true;copySerial.current++;
    setDisplayScope(scope);setData(empty());setQuery(id(initialOrderId));setDetail(null);setError('');setFeedback('');setManualCopy(null);setBusy('读取关联订单');
    (async()=>{
      try{
        if(!cid)return;
        const result=await api(base);if(!current(stamp,key))return;
        setData({...empty(),...result});
        if(result?.available===false)throw new Error(result.message||'当前渠道尚未接通物流查询。');
        if(id(initialOrderId)){setBusy('查询订单物流');await readOrder(validate(initialOrderId),stamp,key);}
      }catch(caught){if(current(stamp,key))setError(caught.message||'关联订单暂时无法读取，请稍后重试。');}
      finally{if(current(stamp,key)){locked.current=false;setBusy('');}}
    })();
    return()=>{generation.current++;copySerial.current++;locked.current=false;};
  },[scope,api]);

  async function lookup(value,{reloadList=false}={}){
    if(locked.current||!cid)return;
    let target;
    try{target=validate(value);}catch(caught){setError(caught.message);setDetail(null);return;}
    const stamp=generation.current,key=scope;locked.current=true;copySerial.current++;
    setQuery(target);setDetail(null);setBusy('查询订单物流');setError('');setFeedback('');setManualCopy(null);
    try{
      if(reloadList){const result=await api(base);if(!current(stamp,key))return;setData({...empty(),...result});if(result?.available===false)throw new Error(result.message||'当前渠道尚未接通物流查询。');}
      await readOrder(target,stamp,key);
    }catch(caught){if(current(stamp,key))setError(caught.message||'订单物流查询失败，请稍后重试。');}
    finally{if(current(stamp,key)){locked.current=false;setBusy('');}}
  }
  async function refresh(){
    if(query.trim())return lookup(query,{reloadList:true});
    if(locked.current||!cid)return;
    const stamp=generation.current,key=scope;locked.current=true;setBusy('刷新关联订单');setError('');setFeedback('');
    try{const result=await api(base);if(current(stamp,key)){setData({...empty(),...result});if(result?.available===false)setError(result.message||'当前渠道尚未接通物流查询。');}}
    catch(caught){if(current(stamp,key))setError(caught.message||'关联订单暂时无法刷新。');}
    finally{if(current(stamp,key)){locked.current=false;setBusy('');}}
  }
  async function copy(value,label){
    const copyText=id(value);if(!copyText)return;
    const stamp=generation.current,key=scope,serial=++copySerial.current;
    setFeedback('');setManualCopy(null);
    try{
      await copyMessageText(copyText);
      if(current(stamp,key)&&serial===copySerial.current)setFeedback(label+'已复制。');
    }catch{
      if(current(stamp,key)&&serial===copySerial.current){setFeedback('复制失败，请使用下方的手动复制框。');setManualCopy({text:copyText,label});}
    }
  }
  function updateQuery(value){setQuery(value);setDetail(null);setError('');setFeedback('');setManualCopy(null);copySerial.current++;}

  return <section className="order-logistics-panel" aria-label="订单发货与物流查询" aria-busy={loading}>
    <header className="logistics-heading"><div><h2><Truck size={20}/>物流查询</h2><p>查看当前买家的发货情况、包裹与物流轨迹</p></div><div className="logistics-heading-actions"><button type="button" className="button" disabled={loading} onClick={refresh} aria-label="刷新物流查询"><RefreshCw size={15}/><span>刷新</span></button><button type="button" className="button logistics-close" onClick={onClose} aria-label="关闭物流查询"><X size={18}/></button></div></header>
    <p className="logistics-note"><ShieldCheck size={16}/><span>仅查询，不修改订单或接待状态。查询结果会核对订单是否属于当前买家。</span></p>
    {inScope&&error&&<p className="logistics-alert" role="alert"><AlertCircle size={17}/><span>{error}</span></p>}
    {loading&&<p className="logistics-progress" role="status"><LoaderCircle size={16} className="spin"/>{inScope?busy:'读取关联订单'}…</p>}
    {inScope&&feedback&&<p className={'logistics-feedback'+(feedback.startsWith('复制失败')?' failed':'')} role="status">{feedback.startsWith('复制失败')?<AlertCircle size={15}/>:<Check size={15}/ >}{feedback}</p>}
    {inScope&&manualCopy&&<ManualCopyText text={manualCopy.text} label={manualCopy.label} onClose={()=>setManualCopy(null)}/>}
    <section className="logistics-section logistics-query"><h3>选择或查询订单</h3>
      <BuyerOrderSearch api={api} conversation={conversation} actor={actor} selectedId={order?.id} disabled={loading} onSelect={lookup}/>
      {shownOrders.length>0&&<div className="logistics-order-list" aria-label="会话关联订单">{shownOrders.filter(row=>id(row.id)).map(row=><button type="button" key={id(row.id)} className={order?.id===id(row.id)?'selected':''} disabled={loading} onClick={()=>lookup(row.id)}><ClipboardList size={16}/><span><strong>订单 {id(row.id)}</strong><small>点击查询当前发货与物流情况</small></span><ArrowRight size={15}/></button>)}</div>}
      {!shownOrders.length&&!loading&&<p className="logistics-muted">也可直接输入当前买家的完整订单号查询。</p>}
      <form className="logistics-lookup" onSubmit={event=>{event.preventDefault();if(inScope)lookup(query);}}><label className="field" htmlFor={inputId}><span>完整订单号</span><input id={inputId} type="text" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={32} value={inScope?query:id(initialOrderId)} disabled={loading} onChange={event=>updateQuery(event.target.value)} placeholder="输入微信小店完整订单号"/></label><button className="button primary" disabled={loading||!query.trim()}>查询物流</button></form>
    </section>
    {order&&<>
      <section className={'logistics-summary '+tone(order.shippingState)} aria-label="订单发货状态"><div className="logistics-summary-label"><span>发货情况</span><strong>{text(order.shippingLabel)||'发货状态待核实'}</strong></div><div className="logistics-order-id"><span>订单 {id(order.id)}</span><button type="button" className="logistics-copy" onClick={()=>copy(order.id,'订单号')} aria-label="复制订单号"><Copy size={14}/>复制</button></div><p>平台订单状态：{text(order.statusLabel)||'待核实'}{Number.isSafeInteger(order.status)?'（'+order.status+'）':''}</p>{text(order.shippingMessage)&&<p>{text(order.shippingMessage)}</p>}<small>发货情况以订单记录为准；快递是否揽收或签收，请查看下方物流轨迹。</small></section>
      <section className="logistics-section"><div className="logistics-section-title"><h3>订单信息</h3><span className="logistics-badge"><ShieldCheck size={12}/>已核对当前买家</span></div>
        <dl className="logistics-times"><TimeField label="下单时间" value={order.createdAt}/><TimeField label="付款时间" value={order.paidAt}/><TimeField label="发货完成时间" value={order.shipDoneAt}/><TimeField label="订单完成时间" value={order.finishedAt}/><div><dt>配送方式</dt><dd>{deliveryMethod(order.deliveryMethod)}</dd></div></dl>
        <div className="logistics-products-heading">订单商品</div><Products products={order.products}/>
        <OrderShippingAddress api={api} conversation={conversation} actor={actor} orderId={id(order.id)} checkedAt={detail.checkedAt}/>
        {(onOrderNotes||onAftersales)&&<div className="logistics-related-actions">{onOrderNotes&&<button type="button" className="button" onClick={()=>onOrderNotes(id(order.id))}>订单备注<ArrowRight size={14}/></button>}{onAftersales&&<button type="button" className="button" onClick={()=>onAftersales(id(order.id))}>退款 / 换货<ArrowRight size={14}/></button>}</div>}
      </section>
      {!!warnings.length&&<div className="logistics-warnings" role="status"><AlertCircle size={16}/><ul>{warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul></div>}
      <section className="logistics-package-section" aria-label="包裹与物流轨迹"><div className="logistics-section-title"><h3>包裹与物流轨迹</h3><span className="logistics-badge">{packages.length} 个包裹记录</span></div>
        {!packages.length&&<div className="logistics-empty"><Package size={28}/><strong>暂无可展示的包裹</strong><p>平台尚未提供包裹或物流记录，请以上方订单发货状态为准。</p></div>}
        {packages.map((parcel,index)=>{
          const trace=parcel.trace||{},events=rows(trace.events).map((event,position)=>({...event,position})).sort((a,b)=>(Number.isFinite(Date.parse(b.time))?Date.parse(b.time):0)-(Number.isFinite(Date.parse(a.time))?Date.parse(a.time):0)||a.position-b.position);
          return <article className="logistics-parcel" key={text(parcel.key)||id(parcel.waybillId)+':'+index} aria-label={'包裹'+(index+1)}><div className="logistics-parcel-heading"><div><span>包裹 {index+1}</span><h4>{text(parcel.deliveryName)||text(parcel.deliveryId)||'快递公司待核实'}</h4></div><span className="logistics-badge">{text(trace.statusLabel)||'轨迹待核实'}</span></div>
            <div className="logistics-waybill"><span>运单号</span><strong>{id(parcel.waybillId)||'平台未提供'}</strong>{id(parcel.waybillId)&&<button type="button" className="logistics-copy" onClick={()=>copy(parcel.waybillId,'运单号')} aria-label={'复制包裹'+(index+1)+'运单号'}><Copy size={14}/>复制</button>}</div>
            <dl className="logistics-times parcel-times"><TimeField label="商家发货时间" value={parcel.shippedAt}/><TimeField label="最新轨迹时间" value={trace.updatedAt}/></dl>
            <details className="logistics-parcel-products"><summary>包裹内商品（{rows(parcel.products).length}项）</summary><Products products={parcel.products} compact/></details>
            <div className="logistics-trace-source"><span>{sourceLabel(trace.source)}</span><small>最新记录在前 · 北京时间</small></div>
            {!!text(trace.message)&&<p className="logistics-trace-note">{text(trace.message)}</p>}
            {!events.length?<p className="logistics-trace-empty">尚无可核实的物流节点，不能据此判断已经揽收或签收。</p>:<ol className="logistics-timeline">{events.map((event,eventIndex)=><li key={String(event.time)+':'+String(event.status)+':'+eventIndex} className={eventIndex===0?'latest':''}><div className="logistics-node-heading"><strong>{text(event.statusLabel)||'物流更新'}</strong><time dateTime={typeof event.time==='string'?event.time:undefined}>{date(event.time)}</time></div><p>{text(event.description)||'平台未提供此节点的详细描述。'}</p></li>)}</ol>}
          </article>;
        })}
      </section>
      <p className="logistics-checked-at">本次查询：{date(detail.checkedAt)}（北京时间） · 点击“刷新”重新查询</p>
    </>}
    {!order&&!loading&&!error&&<div className="logistics-start-hint"><Truck size={26}/><p>选择订单后查看详细发货情况</p><span>支持分批发货、多包裹和逐条物流记录。</span></div>}
    <footer className="logistics-footer"><span>轨迹仅显示平台实际返回或已推送的记录，可能存在更新延迟。</span><a href="https://store.weixin.qq.com/shop/" target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>微信小店后台</a></footer>
  </section>;
}
