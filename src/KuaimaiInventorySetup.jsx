import React,{useEffect,useRef,useState} from 'react';
import {inventoryTestFeedback,inventoryTestReadiness,inventorySetupStatus} from './kuaimai-inventory-test.mjs';
import {ProductPicker} from './ChatMedia.jsx';

const number=value=>Number.isSafeInteger(value)?String(value):'未返回';
export default function KuaimaiInventorySetup({api,accounts=[]}){
  const [setup,setSetup]=useState(null),[warehouses,setWarehouses]=useState([]),[accountId,setAccountId]=useState(''),[warehouseId,setWarehouseId]=useState('');
  const [productId,setProductId]=useState(''),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [pickerOpen,setPickerOpen]=useState(false),[pickerQuery,setPickerQuery]=useState('');
  const [selectedProduct,setSelectedProduct]=useState(null),pickerRef=useRef(null);
  useEffect(()=>{if(pickerOpen)pickerRef.current?.scrollIntoView({block:'nearest',behavior:'smooth'});},[pickerOpen,pickerQuery]);
  useEffect(()=>{let active=true;api('/erp/kuaimai/inventory').then(value=>{if(active){setSetup(value);setAccountId(value.accountId||'');setWarehouseId(value.warehouse?.id||'');}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[api]);
  async function loadWarehouses(){setBusy(true);setError('');setNotice('');try{const [value,list]=await Promise.all([api('/erp/kuaimai/inventory'),api('/erp/kuaimai/warehouses')]);setSetup(value);setWarehouses(list.items||[]);if(!(list.items||[]).length)setError('当前员工没有可用的本公司仓库，请管理员核对仓库权限。');else setNotice('已读取当前员工可用仓库。若绑定正确，可直接选择商品测试；更换店铺或仓库后需要重新保存绑定。');}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function save(enabled=true){setPickerOpen(false);setBusy(true);setError('');setNotice('');setResult(null);try{const value=await api('/erp/kuaimai/inventory','PUT',{accountId,warehouseId,enabled});setSetup(value);setNotice(enabled?'已绑定仓库。请用一个已知商品测试，并与快麦同仓库、同规格的实际可用数核对。':'已停用快麦库存查询。');}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function test(){if(readiness.canSearch){setPickerQuery(readiness.styleQuery);setPickerOpen(true);clearTest();setNotice('已按款号 '+readiness.styleQuery+' 查找本店商品，请选择对应商品后查询库存。');return;}if(!readiness.canTest)return;setPickerOpen(false);setBusy(true);setError('');setNotice('');setResult(null);try{const value=await api('/erp/kuaimai/inventory/test','POST',{accountId:setup.accountId,nativeProductId:readiness.productId});setResult(value);const feedback=inventoryTestFeedback(value);if(feedback.ok)setNotice(feedback.text);else setError(feedback.text);try{setSetup(await api('/erp/kuaimai/inventory'));}catch{/* Keep the actual test outcome even when the status refresh fails. */}}catch(e){setError(e.message);try{setSetup(await api('/erp/kuaimai/inventory'));}catch{}}finally{setBusy(false);}}
  const readiness=inventoryTestReadiness({setup,accountId,warehouseId,input:productId,verifiedProductId:selectedProduct?.accountId===accountId?selectedProduct.id:'',busy}),status=inventorySetupStatus(setup),locked=busy||!setup;
  const lastSuccess=setup?.lastSuccessAt&&Number.isFinite(Date.parse(setup.lastSuccessAt))?new Date(setup.lastSuccessAt).toLocaleString('zh-CN'):null;
  function clearTest(){setResult(null);setNotice('');setError('');}
  function selectProduct(card){setProductId(card.id);setSelectedProduct({id:card.id,accountId});setPickerOpen(false);clearTest();setNotice('已选择本店商品：'+card.title+'。请点击“查询真实仓库库存”读取各规格实际可用数。');}
  return <section className="panel" aria-label="快麦仓库库存查询">
    <div className="panel-title"><h2>快麦仓库库存</h2><span className={'badge '+status.tone}>{status.label}</span></div>
    <p className="training-note">指定店铺和仓库后，AI 会按商品的完整商家规格编码查询仓库库存。微信线上可售数与仓库实际可用数分别显示。</p>
    <p className="training-note" role="status">{status.description}{lastSuccess&&<> 上次成功查询：{lastSuccess}。</>}</p>
    <div className="training-form">
      <label className="field"><span>1. 选择客服店铺</span><select value={accountId} disabled={locked} onChange={e=>{setAccountId(e.target.value);setProductId('');setSelectedProduct(null);setPickerOpen(false);clearTest();}}><option value="">请选择微信小店</option>{accounts.filter(a=>a.platform==='wechat').map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <label className="field"><span>2. 选择实际发货仓库</span><select value={warehouseId} disabled={locked} onChange={e=>{setWarehouseId(e.target.value);setPickerOpen(false);clearTest();}}><option value="">请先读取授权仓库</option>{setup?.warehouse&&!warehouses.some(w=>w.id===setup.warehouse.id)&&<option value={setup.warehouse.id}>{setup.warehouse.name}（已保存绑定）</option>}{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
      <div className="training-actions"><button className="button" disabled={locked} onClick={loadWarehouses}>读取授权仓库</button><button className="button primary" disabled={locked||!accountId||!warehouseId} onClick={()=>save(true)}>绑定并启用库存查询</button><button className="button" disabled={locked||!setup?.enabled} onClick={()=>save(false)}>停用库存查询</button></div>
      {setup?.enabled&&<>
        <div className="training-actions"><button className="button" disabled={busy||!readiness.sameBinding} aria-expanded={pickerOpen&&readiness.sameBinding} aria-controls="kuaimai-inventory-product-picker" onClick={()=>{setPickerQuery(readiness.styleQuery);setPickerOpen(value=>!value);}}>{pickerOpen?'收起商品选择':'按名称或款号选择商品'}</button></div>
        {pickerOpen&&readiness.sameBinding&&<div id="kuaimai-inventory-product-picker" ref={pickerRef}><ProductPicker api={api} accountId={setup.accountId} disabled={busy} purpose="inventory" initialQuery={pickerQuery} onSelect={selectProduct}/></div>}
        <label className="field"><span>3. 选择商品并测试库存</span><input value={productId} disabled={busy} onChange={e=>{setProductId(e.target.value);setSelectedProduct(null);clearTest();}} maxLength="4096" placeholder="输入五位款号，或粘贴完整商品 ID／商品卡信息" aria-describedby="kuaimai-test-help kuaimai-test-readiness" onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();test();}}}/><small id="kuaimai-test-help">输入五位款号后点“按款号查找商品”，选择对应商品再查询库存。也可直接粘贴完整商品 ID，或聊天商品卡的“复制商品信息”内容。</small></label>
        {readiness.styleQuery&&<small>已识别款号：{readiness.styleQuery}；先选择本店对应商品，再查询库存。</small>}
        {readiness.productId&&<small>将查询商品 ID：{readiness.productId}；仍由后台核验它是否属于绑定店铺。</small>}
        <div className="training-actions"><button className="button" disabled={!readiness.canTest&&!readiness.canSearch} onClick={test} aria-describedby="kuaimai-test-readiness" title={readiness.canSearch?'按此款号查找本店商品':readiness.reason||'查询已保存绑定仓库的最新库存'}>{busy?'正在查询…':readiness.styleQuery?'按款号查找商品':'查询真实仓库库存'}</button></div>
        <p id="kuaimai-test-readiness" className="training-note" role="status">{readiness.reason||'已具备查询条件。点击按钮后会读取当前库存，不会修改商品、库存或订单。'}</p>
        <small>当前绑定：{accounts.find(a=>a.id===setup.accountId)?.name||setup.accountId} · {setup.warehouse?.name}。更换选择后须先保存绑定，测试使用已保存的仓库。</small>
      </>}
      <p className="training-note">此配置用于所选店铺；重新绑定其他店铺会替换原绑定。缺少规格编码、没有权限或返回不完整时，会标为未核实。库存不能保证订单已配货或今天发出。订单备注同步需另行接通。</p>
    </div>
    {busy&&<p role="status">正在核对快麦数据…</p>}{notice&&<p className="training-success" role="status">{notice}</p>}{error&&<p className="training-error" role="alert">{error}</p>}
    {result&&<div className="sources"><p>查询仓库：{result.warehouse?.name||'未确认'} · {result.checkedAt?new Date(result.checkedAt).toLocaleString('zh-CN'):''}</p>{result.items?.length>0&&<table><thead><tr><th>规格</th><th>实际可用</th><th>实际总库存</th><th>锁定</th><th>采购在途</th></tr></thead><tbody>{result.items.map((item,i)=><tr key={item.nativeSkuId||i}><td>{item.label||item.merchantCode}</td><td>{number(item.availableStock)}</td><td>{number(item.totalStock)}</td><td>{number(item.lockedStock)}</td><td>{number(item.purchaseInTransit)}</td></tr>)}</tbody></table>}</div>}
  </section>;
}
