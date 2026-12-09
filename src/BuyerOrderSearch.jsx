import React,{useEffect,useRef,useState} from 'react';
import {AlertCircle,ArrowRight,ClipboardList,LoaderCircle,RefreshCw} from 'lucide-react';
import './buyer-order-search.css';

const rows=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value:'';
const orderId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?String(value):'';
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))
  ?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value))
  :'下单时间未提供';
const empty=scope=>({scope,orders:[],lookbackDays:28,searchComplete:false,truncated:false,warnings:[],checkedAt:null});

/** A separate read-only search, so passive note/aftersale refreshes do not
 * repeatedly scan orders and selecting a result still uses the panel's own
 * ownership lookup and draft-protection path. */
export default function BuyerOrderSearch({api,conversation,actor,selectedId='',disabled=false,onSelect}){
  const cid=conversation?.id;
  const scope=JSON.stringify([cid,conversation?.account_id,actor?.id]);
  const scopeRef=useRef(scope),serial=useRef(0),locked=useRef(false);
  scopeRef.current=scope;
  const [data,setData]=useState(()=>empty(scope)),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const inScope=data.scope===scope;
  const loading=busy||!inScope;
  const orders=inScope?rows(data.orders):[];
  const current=(stamp,key)=>stamp===serial.current&&key===scopeRef.current;

  async function search(days,{automatic=false}={}){
    if(locked.current||!cid||!automatic&&disabled)return;
    const stamp=++serial.current,key=scope;
    locked.current=true;setBusy(true);setError('');
    // Hide results from a different date range while the replacement loads.
    setData({...empty(key),lookbackDays:days});
    try{
      const result=await api('/conversations/'+encodeURIComponent(cid)+'/buyer-orders','POST',{lookbackDays:days});
      if(!current(stamp,key))return;
      if(result?.available===false)throw new Error(result.message||'当前渠道尚未接通按买家查询订单。');
      if(!result||!Array.isArray(result.orders))throw new Error('暂未取得可核实的买家订单，请稍后刷新或按订单号查询。');
      const seen=new Set();
      const orders=result.orders.filter(row=>{
        const id=orderId(row?.id);if(!id||seen.has(id))return false;seen.add(id);return true;
      }).map(row=>({...row,id:orderId(row.id)}));
      setData({...empty(key),orders,lookbackDays:days,searchComplete:result.searchComplete===true,truncated:result.truncated===true,
        warnings:rows(result.warnings).filter(value=>typeof value==='string'&&value.trim()).slice(0,3),checkedAt:result.checkedAt});
    }catch(caught){if(current(stamp,key))setError(caught.message||'买家订单暂时无法查询，请稍后刷新。');}
    finally{if(current(stamp,key)){locked.current=false;setBusy(false);}}
  }

  useEffect(()=>{
    locked.current=false;serial.current++;setData(empty(scope));setError('');setBusy(!!cid);
    if(cid)search(28,{automatic:true});
    return()=>{serial.current++;locked.current=false;};
  },[scope,api]);

  return <div className="buyer-order-search" aria-label="查询当前买家订单" aria-busy={loading}>
    <div className="buyer-order-search-heading"><div><strong>当前买家的本店订单</strong><small>自动查询，无需买家先发送订单卡片</small></div><div className="buyer-order-search-actions">
      <button type="button" className="button" disabled={disabled||loading||!cid} onClick={()=>search(inScope?data.lookbackDays:28)}><RefreshCw size={13}/>刷新订单</button>
      <button type="button" className="button" disabled={disabled||loading||!cid} onClick={()=>search(90)}>查近90天</button>
    </div></div>
    {loading&&<p className="buyer-order-search-progress" role="status"><LoaderCircle size={14} className="spin"/>正在查询当前买家近{inScope?data.lookbackDays:28}天的订单…</p>}
    {inScope&&error&&<p className="buyer-order-search-warning" role="alert"><AlertCircle size={14}/><span>{error}</span></p>}
    {!loading&&inScope&&!error&&<>
      <p className="buyer-order-search-range">近{data.lookbackDays}天 · 已核对{orders.length}笔订单{data.checkedAt?' · '+date(data.checkedAt)+'查询':''}</p>
      {(!data.searchComplete||data.truncated)&&<p className="buyer-order-search-warning" role="status"><AlertCircle size={14}/><span>本次仅显示已核实的部分订单。可选择下列订单继续查询；未列出的订单可刷新或按订单号查找。</span></p>}
      {orders.length?<div className="buyer-order-search-list">{orders.map(order=>{
        const products=rows(order.products),selected=orderId(selectedId)===order.id;
        return <button type="button" key={order.id} className={selected?'selected':''} aria-pressed={selected} disabled={disabled} onClick={()=>onSelect?.(order.id)}>
          <ClipboardList size={16}/><span><strong>{products.length?products.slice(0,3).map(product=>text(product.title)||'订单商品').join(' / '):'订单商品明细待核实'}{products.length>3?'等'+products.length+'项':''}</strong>
            {products.slice(0,3).some(product=>text(product.sku))&&<span className="buyer-order-search-skus">{products.slice(0,3).map(product=>[text(product.sku),Number.isSafeInteger(product.count)&&product.count>0?'×'+product.count:''].filter(Boolean).join(' ')).filter(Boolean).join('；')}</span>}
            <small>{date(order.createdAt)} · {text(order.statusLabel)||'状态待核实'}</small><small>订单 {order.id}</small>
          </span><ArrowRight size={14}/>
        </button>;
      })}</div>:<p className="buyer-order-search-empty">{data.searchComplete&&!data.truncated?`近${data.lookbackDays}天暂未查到可展示的订单，可尝试扩大范围或按完整订单号查询。`:'订单查询尚未完成，暂未取得可展示的结果。可稍后刷新或按完整订单号查询。'}</p>}
      {!!data.warnings.length&&<details className="buyer-order-search-details"><summary>查看查询提示</summary>{data.warnings.map((warning,index)=><p key={index}>{warning}</p>)}</details>}
    </>}
  </div>;
}
