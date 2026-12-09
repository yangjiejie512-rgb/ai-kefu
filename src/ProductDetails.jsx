import React,{useEffect,useMemo,useRef,useState}from'react';
import {createPortal}from'react-dom';
import {Expand,ExternalLink,ImageOff,LoaderCircle,RefreshCw,X}from'lucide-react';
import ImageViewer from'./ImageViewer.jsx';
import {createProductStockReader}from'./product-stock-view.mjs';
import {createProductImageReader}from'./product-image-view.mjs';
import './product-details.css';

function platformUrl(value){
  try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='store.weixin.qq.com'&&!url.port&&!url.username&&!url.password?url.href:null;}catch{return null;}
}

function DetailImage({reader,accountId,productId,kind,index,revision,title,onOpen,hero=false}){
  const element=useRef(),[visible,setVisible]=useState(hero),[src,setSrc]=useState(''),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const label=kind==='main'?'商品主图':'商品详情图';
  useEffect(()=>{
    if(hero||typeof IntersectionObserver!=='function'){setVisible(true);return;}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect();}},{rootMargin:'180px'});
    if(element.current)observer.observe(element.current);return()=>observer.disconnect();
  },[hero]);
  useEffect(()=>{
    if(!visible)return;let active=true,objectUrl='';setSrc('');setError('');
    reader.read({accountId,productId,kind,index,revision,attempt}).then(value=>{if(active){objectUrl=URL.createObjectURL(value);setSrc(objectUrl);}}).catch(e=>{if(active)setError(e.message||'图片暂时加载失败。');});
    return()=>{active=false;if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[reader,accountId,productId,kind,index,revision,attempt,visible]);
  return <div ref={element} className={'product-detail-image '+(hero?'product-detail-image-hero':kind==='detail'?'product-detail-image-long':'product-detail-image-tile')}>
    {src?<button type="button" className="product-detail-image-open" aria-label={'放大查看'+label+(index+1)} onClick={()=>onOpen({src,name:title+' · '+label+(index+1)})}><img src={src} alt={title+' · '+label+(index+1)} onError={()=>{setSrc('');setError('图片显示失败，请重新加载。');}}/><span><Expand size={13}/>点击放大</span></button>:<div className="product-detail-image-placeholder">{error?<ImageOff size={25}/>:<LoaderCircle size={25} className={visible?'product-details-spinning':''}/>}<span>{error||label+(index+1)+(visible?' · 正在加载':' · 滚动后加载')}</span>{error&&<button type="button" onClick={()=>setAttempt(value=>value+1)}>重新加载图片</button>}</div>}
  </div>;
}

function SizeTable({chart}){
  const columns=Array.isArray(chart?.specifications)?chart.specifications:[],rows=Array.isArray(chart?.rows)?chart.rows:[];
  if(!chart?.available||!columns.length||!rows.length)return <p className="product-details-empty">店铺未提供可用的结构化尺码表，可继续查看下方商品详情图片中的尺码说明。</p>;
  return <div className="product-details-table-wrap"><table><caption>店铺商品尺码表</caption><thead><tr><th scope="col">尺码</th>{columns.map((column,index)=><th key={index} scope="col">{column.name}{column.unit?'（'+column.unit+'）':''}</th>)}</tr></thead><tbody>{rows.map((row,index)=><tr key={index}><th scope="row">{row.size}</th>{columns.map((column,columnIndex)=>{const value=row.measurements?.find(item=>item.name===column.name);return <td key={columnIndex}>{value?value.isRange?value.left+'–'+value.right:value.value:'未提供'}</td>;})}</tr>)}</tbody></table></div>;
}

const stockNumber=value=>Number.isSafeInteger(value)?String(value):'未核实';
export function ProductWarehouseStock({view,phase='idle',error='',onRefresh}){
  const busy=phase==='loading',rows=view?.rows||[];
  return <section className="product-warehouse-stock" aria-label="按颜色尺码查看仓库状态" aria-busy={busy}>
    <div className="product-warehouse-heading"><div><h4>仓库状态 · 按颜色和尺码</h4>{view&&<span className={'product-warehouse-badge stock-'+view.summary.code}>{view.summary.label}</span>}</div><button type="button" disabled={busy} onClick={onRefresh}><RefreshCw size={14}/>{busy?'查询中…':'刷新仓库库存'}</button></div>
    {busy?<p className="product-warehouse-message" role="status"><LoaderCircle size={15} className="product-details-spinning"/>正在读取各颜色、尺码的最新仓库库存…</p>:error?<p className="product-warehouse-message is-error" role="alert">{error} 当前库存未核实，请刷新重试。</p>:!view?<p className="product-warehouse-message">仓库库存尚未核实。</p>:<>
      <p className="product-warehouse-meta">{view.warehouse?'查询仓库：'+view.warehouse.name:'仓库尚未核实'}<span>查询时间：{new Date(view.checkedAt).toLocaleString('zh-CN')}</span></p>
      {rows.length?<div className="product-warehouse-table-wrap"><table><caption>每个颜色、尺码分别核对仓库状态</caption><thead><tr><th scope="col">颜色／完整规格</th><th scope="col">尺码</th><th scope="col">仓库状态</th><th scope="col">实际可用</th><th scope="col">锁定</th><th scope="col">总库存</th><th scope="col">销售设置</th></tr></thead><tbody>{rows.map((row,index)=><tr key={row.key+':'+index}><th scope="row">{row.color}{row.label&&<small className="product-warehouse-full-spec">{row.label}</small>}{row.merchantCode&&<small className="product-warehouse-code">规格编码 {row.merchantCode}</small>}</th><td className="product-warehouse-size">{row.size}</td><td><span className={'product-warehouse-badge stock-'+row.status.code}>{row.status.label}</span></td><td>{stockNumber(row.availableStock)}</td><td>{stockNumber(row.lockedStock)}</td><td>{stockNumber(row.totalStock)}</td><td>{row.salesType?<span>{row.salesType.label}{row.salesType.source&&<small>{row.salesType.source.includes('wechat')?'微信商品设置':row.salesType.source==='warehouse'?'仓库标记':'商品销售设置'}</small>}</span>:'未提供'}</td></tr>)}</tbody></table></div>:<p className="product-warehouse-message">尚未读取到可核实的颜色、尺码库存。</p>}
      {view.warnings.length>0&&<ul className="product-warehouse-warnings">{view.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}
      <small className="product-warehouse-note">打开详情时读取最新库存；页面可见时每30秒更新，也可手动刷新。实际发货以订单进度为准。</small>
    </>}
  </section>;
}

function DetailsForProduct({api,accountId,productId,title:initialTitle='商品详情',externalUrl,onClose,portalContainer}){
  const imageReader=useMemo(()=>createProductImageReader({api}),[api]);
  useEffect(()=>()=>imageReader.clear(),[imageReader]);
  const [data,setData]=useState(null),[busy,setBusy]=useState(true),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[mainLimit,setMainLimit]=useState(4),[detailLimit,setDetailLimit]=useState(4),[lightbox,setLightbox]=useState(null);
  const [stock,setStock]=useState({phase:'idle',data:null,error:''}),stockRefresh=useRef(null),stockReader=useRef(null),detailsReady=useRef(null);
  const dialog=useRef(),closeButton=useRef(),close=useRef(onClose),lightboxOpen=useRef(false),sectionPrefix=useRef('product-details-'+Math.random().toString(36).slice(2));
  close.current=onClose;lightboxOpen.current=!!lightbox;
  const canRead=typeof api==='function'&&typeof accountId==='string'&&!!accountId&&/^\d{1,32}$/.test(productId||'');
  useEffect(()=>{
    const focused=document.activeElement,previous=document.body.style.overflow;document.body.style.overflow='hidden';closeButton.current?.focus();
    const keys=event=>{
      if(lightboxOpen.current)return;
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close.current();return;}
      if(event.key==='Tab'){
        const controls=[...dialog.current.querySelectorAll('button:not(:disabled),a[href]')],first=controls[0],last=controls.at(-1);
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }
    };
    document.addEventListener('keydown',keys,true);
    return()=>{
      document.removeEventListener('keydown',keys,true);
      // A child image viewer restores its own scroll lock during unmount.
      // Restore the page after child cleanup when the complete panel is gone.
      queueMicrotask(()=>{if(!document.querySelector('.product-details-backdrop'))document.body.style.overflow=previous;});
      focused?.focus?.({preventScroll:true});
    };
  },[]);
  useEffect(()=>{
    let active=true;detailsReady.current=null;setBusy(true);setError('');
    if(!canRead){setData(null);setBusy(false);setError('商品尚未关联有效店铺，暂时无法读取详情。');return()=>{active=false;};}
    Promise.resolve().then(()=>api('/wechat/'+encodeURIComponent(accountId)+'/product-details/'+encodeURIComponent(productId))).then(value=>{
      if(!value||value.id!==productId||value.accountId!==accountId)throw Error('返回的商品或店铺不一致，请重新读取。');
      if(active){detailsReady.current={api,accountId,productId,attempt};setData(value);}
    }).catch(e=>{if(active){setData(null);setError(e.message||'商品详情暂时无法读取，请稍后重试。');}}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[api,accountId,productId,attempt,canRead]);
  useEffect(()=>{
    const ready=detailsReady.current;
    if(!canRead||!data||!ready||ready.api!==api||ready.accountId!==accountId||ready.productId!==productId||ready.attempt!==attempt){stockRefresh.current=null;setStock({phase:'idle',data:null,error:''});return;}
    const reader=createProductStockReader({api,onChange:setStock});reader.setScope({accountId,productId});
    const read=()=>reader.read();stockReader.current=reader;stockRefresh.current=read;read();
    const visible=()=>{if(document.visibilityState!=='hidden')read();};
    const timer=setInterval(visible,30000);window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
    return()=>{clearInterval(timer);window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);reader.dispose();if(stockReader.current===reader)stockReader.current=null;if(stockRefresh.current===read)stockRefresh.current=null;};
  },[api,accountId,productId,canRead,data,attempt]);
  function refreshDetails(){
    stockReader.current?.dispose();stockReader.current=null;stockRefresh.current=null;detailsReady.current=null;
    setStock({phase:'idle',data:null,error:''});setBusy(true);setAttempt(value=>value+1);
  }
  const title=data?.title||initialTitle,mainCount=Number.isInteger(data?.mainImageCount)?Math.min(8,Math.max(0,data.mainImageCount)):0,detailCount=Number.isInteger(data?.detailImageCount)?Math.min(40,Math.max(0,data.detailImageCount)):0;
  const attrs=Array.isArray(data?.attrs)?data.attrs:[],specs=Array.isArray(data?.skuAttributes)?data.skuAttributes:[],href=platformUrl(externalUrl),revision=data?.imageRevision||data?.checkedAt||attempt;
  const id=name=>sectionPrefix.current+'-'+name;
  const goTo=name=>document.getElementById(id(name))?.scrollIntoView({behavior:'smooth',block:'start'});
  const image=(kind,index,hero=false)=><DetailImage key={[kind,index,revision].join(':')} reader={imageReader} accountId={accountId} productId={productId} kind={kind} index={index} revision={revision} title={title} onOpen={setLightbox} hero={hero}/>;
  return createPortal(<div className="product-details-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget)close.current();}}>
    <section ref={dialog} className="product-details-dialog" role="dialog" aria-modal="true" aria-label="商品详情" aria-hidden={lightbox?true:undefined}>
      <header className="product-details-header"><div><small>店铺商品</small><h2>商品详情</h2></div><div className="product-details-header-actions"><button type="button" disabled={!canRead||busy} onClick={refreshDetails}><RefreshCw size={15}/>{busy?'读取中…':'刷新详情'}</button>{href&&<a href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={15}/>微信小店打开</a>}<button ref={closeButton} type="button" className="product-details-close" aria-label="关闭商品详情" onClick={()=>close.current()}><X size={21}/></button></div></header>
      <div className="product-details-content">
        {busy&&data&&<p className="product-details-hint" role="status">正在核对最新商品资料，已加载图片继续显示；仓库库存重新读取中。</p>}
        {busy&&!data?<div className="product-details-loading" role="status"><LoaderCircle size={28} className="product-details-spinning"/><strong>正在读取店铺商品详情</strong><span>商品图片、参数与尺码资料将在这里显示。</span></div>:error?<div className="product-details-failure" role="alert"><ImageOff size={30}/><strong>商品详情暂时无法读取</strong><p>{error}</p>{canRead&&<button type="button" onClick={refreshDetails}>重新读取详情</button>}</div>:data&&<>
          <div className="product-details-overview"><div className="product-details-cover">{mainCount?image('main',0,true):<div className="product-details-cover-empty"><ImageOff size={35}/><span>店铺未提供商品主图</span></div>}</div><div className="product-details-summary"><div className="product-details-status-line"><span className={'product-details-status '+(data.status===5?'is-on-sale':'is-off-sale')}>平台销售状态：{data.statusText||(data.status===5?'在售':'当前非在售')}</span><span className={'product-warehouse-badge stock-'+(stock.data?.summary.code||'unverified')} role="status">仓库：{stock.phase==='loading'?'正在查询':stock.data?.summary.label||'库存未核实'}</span></div><h3>{title}</h3><dl className="product-details-identity"><div><dt>商品 ID</dt><dd>{productId}</dd></div>{data.sku&&<div><dt>商家编码</dt><dd>{data.sku}</dd></div>}{data.checkedAt&&<div><dt>读取时间</dt><dd>{new Date(data.checkedAt).toLocaleString('zh-CN')}</dd></div>}</dl><ProductWarehouseStock view={stock.data} phase={stock.phase} error={stock.error} onRefresh={()=>stockRefresh.current?.()}/>{specs.length>0&&<div className="product-details-specs"><h4>平台商品规格</h4><div>{specs.map((spec,index)=><span key={index}><small>{spec.name}</small>{spec.value}</span>)}</div></div>}<p className="product-details-hint">点击图片可放大，滚轮缩放，按住鼠标左键拖动查看细节。</p></div></div>
          <nav className="product-details-navigation" aria-label="商品详情栏目"><button type="button" onClick={()=>goTo('pictures')}>商品图片{mainCount>0&&<small>{mainCount}</small>}</button><button type="button" onClick={()=>goTo('attributes')}>商品参数</button><button type="button" onClick={()=>goTo('sizes')}>尺码表</button><button type="button" onClick={()=>goTo('description')}>图文详情{detailCount>0&&<small>{detailCount}</small>}</button></nav>
          <section id={id('pictures')} className="product-details-section"><div className="product-details-section-title"><h3>商品图片</h3><span>{mainCount?mainCount+' 张主图':'暂无主图'}</span></div>{mainCount>1?<><div className="product-details-main-gallery">{Array.from({length:Math.min(mainCount,mainLimit)},(_,index)=>image('main',index))}</div>{mainLimit<mainCount&&<button className="product-details-load-more" type="button" onClick={()=>setMainLimit(value=>Math.min(mainCount,value+4))}>显示其余 {mainCount-mainLimit} 张主图</button>}</>:<p className="product-details-empty">{mainCount?'主图已展示在上方，可点击放大。':'店铺未提供商品主图。'}</p>}</section>
          <section id={id('attributes')} className="product-details-section"><div className="product-details-section-title"><h3>商品参数</h3></div>{attrs.length?<dl className="product-details-attributes">{attrs.map((attr,index)=><div key={index}><dt>{attr.name}</dt><dd>{attr.value}</dd></div>)}</dl>:<p className="product-details-empty">店铺暂未提供结构化商品参数。</p>}</section>
          <section id={id('sizes')} className="product-details-section"><div className="product-details-section-title"><h3>尺码表</h3></div><SizeTable chart={data.sizeChart}/></section>
          <section id={id('description')} className="product-details-section"><div className="product-details-section-title"><h3>图文详情</h3><span>{detailCount>0&&detailCount+' 张详情图'}</span></div>{typeof data.description==='string'&&data.description.trim()&&<p className="product-details-description">{data.description}</p>}{detailCount?<><div className="product-details-long-gallery">{Array.from({length:Math.min(detailCount,detailLimit)},(_,index)=>image('detail',index))}</div>{detailLimit<detailCount&&<button className="product-details-load-more" type="button" onClick={()=>setDetailLimit(value=>Math.min(detailCount,value+4))}>继续显示详情图（已显示 {Math.min(detailLimit,detailCount)}／{detailCount}）</button>}</>:!data.description&&<p className="product-details-empty">店铺未提供详情文字或详情图片。</p>}</section>
          {Array.isArray(data.warnings)&&data.warnings.length>0&&<details className="product-details-warnings"><summary>部分资料读取说明</summary>{data.warnings.map((warning,index)=><p key={index}>{warning}</p>)}</details>}
        </>}
      </div>
      <footer className="product-details-footer"><span>点击弹窗外的空白处或按 Esc 关闭</span><button type="button" onClick={()=>close.current()}>关闭详情</button></footer>
    </section>
    {lightbox&&<ImageViewer {...lightbox} portalContainer={portalContainer} onClose={()=>setLightbox(null)}/>}
  </div>,portalContainer?.isConnected?portalContainer:document.body);
}

export default function ProductDetails(props){return <DetailsForProduct key={props.accountId+':'+props.productId} {...props}/>;}
