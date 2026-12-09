import React,{useEffect,useId,useMemo,useRef,useState} from 'react';
import {createOrderShippingAddressReader,shippingAddressScope} from './order-shipping-address-state.mjs';
import './order-shipping-address.css';

const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)):'';

function AddressFields({address}){
  if(!address)return null;
  const location=[address.province,address.city,address.district,address.detail,address.houseNumber].filter(Boolean).join(' ');
  return <><dl className="order-shipping-address-fields"><div><dt>收件人</dt><dd>{address.recipientName||'平台未提供'}</dd></div><div><dt>联系电话</dt><dd>{address.phone||'平台未提供'}{address.phone&&<small>{address.phoneType==='masked'?'号码仍有隐藏部分':'平台返回的联系电话'}</small>}</dd></div><div className="order-shipping-address-location"><dt>收货地址</dt><dd>{location||'平台未提供'}</dd></div></dl>
    {address.masked&&<p className="order-shipping-address-warning">信息仍有隐藏部分，不能据此补齐或修改地址。</p>}
    {address.virtualPhone&&<div className="order-shipping-address-virtual"><strong>平台隐私号码{address.virtualPhone.expired?'（已过期）':''}</strong><p>{address.virtualPhone.number}{address.virtualPhone.extension?' · 分机号 '+address.virtualPhone.extension:''}</p><small>{address.virtualPhone.expired?'该隐私号码已过期，请重新查询。':'这是平台隐私号码，不代表买家的真实手机号。'}{date(address.virtualPhone.expiresAt)?' 有效期至 '+date(address.virtualPhone.expiresAt)+'。':''}</small></div>}
  </>;
}

export function ShippingAddressDetails({result}){
  if(!result)return null;
  return <div className="order-shipping-address-result"><section aria-label="当前订单收货信息"><h4>当前订单收货信息</h4><AddressFields address={result.current}/></section>
    {result.pending&&<section className="order-shipping-address-pending" aria-label="待审批的新收货信息"><h4>待审批的新收货信息（尚未生效）</h4><p>该申请尚未替换当前订单地址，请按审批后的订单记录处理。</p><AddressFields address={result.pending.address}/>{date(result.pending.appliedAt)&&<small>申请时间：{date(result.pending.appliedAt)}</small>}</section>}
    {date(result.checkedAt)&&<small className="order-shipping-address-checked">本次查询：{date(result.checkedAt)}（北京时间）</small>}
  </div>;
}

export default function OrderShippingAddress({api,conversation,actor,orderId,checkedAt}){
  const context={conversation,actor,orderId,checkedAt},scope=shippingAddressScope(context),latest=useRef(context),panelId=useId();latest.current=context;
  const [view,setView]=useState({scope,status:'hidden',result:null,error:''});
  const notify=useRef(setView);notify.current=setView;
  const reader=useMemo(()=>createOrderShippingAddressReader({api,onChange:next=>notify.current(next)}),[api]);
  useEffect(()=>{reader.setScope(scope);setView(reader.snapshot(scope));return()=>reader.clear({notify:false});},[reader,scope]);
  // A changed scope or API hides the previous result during the same render,
  // before effect cleanup can clear its in-memory request state.
  const bound=reader.snapshot(scope),shown=view.scope===scope&&bound===view?view:{scope,status:'hidden',result:null,error:''};
  const opened=shown.status!=='hidden',busy=shown.status==='loading',valid=!!conversation?.id&&!!conversation?.account_id&&!!actor?.id&&/^\d{1,32}$/.test(String(orderId||''));
  return <section className="order-shipping-address" aria-label="查看订单收货信息" aria-busy={busy}><div className="order-shipping-address-actions"><button type="button" className="button" disabled={!valid||busy} aria-expanded={opened} aria-controls={panelId} onClick={()=>reader.read(latest.current)}>{busy?'正在查询收货信息…':opened?'重新查询收货信息':'查看收货信息'}</button>{opened&&<button type="button" className="button" onClick={()=>reader.clear()}>隐藏收货信息</button>}</div>
    <p className="order-shipping-address-note">仅手动查看当前订单，不修改地址。隐藏或刷新订单后将清空本次显示。</p>
    {opened&&<div id={panelId}>{busy&&<p role="status">正在读取平台收货信息，请稍候…</p>}{shown.error&&<p className="order-shipping-address-warning" role="alert">{shown.error}</p>}<ShippingAddressDetails result={shown.result}/></div>}
  </section>;
}
