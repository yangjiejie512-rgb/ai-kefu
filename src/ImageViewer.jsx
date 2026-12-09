import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Download,Minus,Plus,RotateCcw,X} from 'lucide-react';
import {MIN_IMAGE_SCALE,MAX_IMAGE_SCALE,fitImageScale,imageView,panImageBy,zoomImageAt,wheelImageScale} from './image-viewer-geometry.mjs';
import './media-viewer.css';
import './image-viewer-interaction.css';

function ImageForSource({src,name='图片',onClose,portalContainer}){
  const [natural,setNatural]=useState({width:0,height:0}),[viewport,setViewport]=useState({width:1,height:1});
  const [position,setPosition]=useState({zoom:null,x:null,y:null}),[error,setError]=useState(false),[dragging,setDragging]=useState(false);
  const dialog=useRef(),stage=useRef(),closeButton=useRef(),drag=useRef(null),close=useRef(onClose),viewRef=useRef(),actions=useRef();
  close.current=onClose;
  const fit=fitImageScale(natural.width,natural.height,viewport.width,viewport.height);
  const view=imageView({naturalWidth:natural.width,naturalHeight:natural.height,viewportWidth:viewport.width,viewportHeight:viewport.height,scale:position.zoom??fit,x:position.x,y:position.y});
  viewRef.current=view;

  function finishDrag(event){
    const active=drag.current;if(!active||event&&event.pointerId!==undefined&&active.pointerId!==event.pointerId)return;
    drag.current=null;setDragging(false);
    try{if(stage.current?.hasPointerCapture?.(active.pointerId))stage.current.releasePointerCapture(active.pointerId);}catch{}
  }
  function changeZoom(scale,point){
    if(!natural.width||error)return;
    finishDrag();
    const next=zoomImageAt(viewRef.current,scale,point);
    // Update the current mathematical view immediately so a burst of native
    // wheel events composes correctly even before React commits the next frame.
    viewRef.current=next;setPosition({zoom:next.scale,x:next.x,y:next.y});
  }
  function fitWindow(){
    finishDrag();setPosition({zoom:null,x:null,y:null});
  }
  actions.current={
    larger:()=>changeZoom(viewRef.current.scale*1.25),smaller:()=>changeZoom(viewRef.current.scale/1.25),
    original:()=>changeZoom(1),fit:fitWindow,
    wheel:event=>{
      event.preventDefault();
      if(!natural.width||error||!event.deltaY)return;
      const bounds=stage.current.getBoundingClientRect(),current=viewRef.current;
      changeZoom(wheelImageScale(current.scale,event.deltaY,event.deltaMode,current.viewportHeight),{x:event.clientX-bounds.left-stage.current.clientLeft,y:event.clientY-bounds.top-stage.current.clientTop});
    },
  };

  useEffect(()=>{
    const focused=document.activeElement,previous=document.body.style.overflow;
    document.body.style.overflow='hidden';closeButton.current?.focus();
    const keys=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close.current();return;}
      if(!event.ctrlKey&&!event.metaKey&&!event.altKey){
        const action=({'=':'larger','+':'larger','-':'smaller','0':'fit','1':'original'})[event.key];
        if(action){event.preventDefault();actions.current?.[action]();return;}
      }
      if(event.key==='Tab'){
        const controls=[...dialog.current.querySelectorAll('button:not(:disabled),a[href]')],first=controls[0],last=controls.at(-1);
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }
    };
    document.addEventListener('keydown',keys,true);
    return()=>{document.body.style.overflow=previous;document.removeEventListener('keydown',keys,true);focused?.focus?.({preventScroll:true});};
  },[]);
  useEffect(()=>{
    const element=stage.current;
    const measure=()=>{if(element)setViewport(previous=>previous.width===element.clientWidth&&previous.height===element.clientHeight?previous:{width:element.clientWidth,height:element.clientHeight});};
    measure();const observer=typeof ResizeObserver==='function'?new ResizeObserver(measure):null;
    observer?.observe(element);window.addEventListener('resize',measure);
    return()=>{observer?.disconnect();window.removeEventListener('resize',measure);};
  },[]);
  useEffect(()=>{
    const element=stage.current,wheel=event=>actions.current?.wheel(event);
    // React's delegated wheel listener may be passive; install this listener on
    // the viewing stage so wheel zoom cannot scroll or zoom the page behind it.
    element.addEventListener('wheel',wheel,{passive:false});
    return()=>element.removeEventListener('wheel',wheel);
  },[]);

  function startDrag(event){
    if(event.button!==0||event.isPrimary===false||!natural.width||error)return;
    finishDrag();event.preventDefault();
    drag.current={pointerId:event.pointerId,clientX:event.clientX,clientY:event.clientY,view:viewRef.current};
    try{event.currentTarget.setPointerCapture(event.pointerId);}catch{}
    setDragging(true);
  }
  function moveDrag(event){
    const active=drag.current;if(!active||active.pointerId!==event.pointerId)return;
    if(event.pointerType==='mouse'&&!(event.buttons&1)){finishDrag(event);return;}
    event.preventDefault();
    const next=panImageBy({...active.view,viewportWidth:viewRef.current.viewportWidth,viewportHeight:viewRef.current.viewportHeight},event.clientX-active.clientX,event.clientY-active.clientY);
    viewRef.current=next;setPosition({zoom:next.scale,x:next.x,y:next.y});
  }
  const unloaded=!natural.width||error;
  return createPortal(<div className="image-viewer-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget)close.current();}}>
    <section ref={dialog} className="image-viewer" role="dialog" aria-modal="true" aria-label="查看图片详情">
      <header><div><strong>{name}</strong><small>{natural.width?natural.width+' × '+natural.height+' 像素 · ':''}滚轮缩放 · 按住鼠标左键拖动查看</small></div><button ref={closeButton} type="button" aria-label="关闭图片详情" onClick={()=>close.current()}><X size={20}/></button></header>
      <div className="image-viewer-toolbar">
        <button type="button" aria-label="缩小图片" disabled={unloaded||view.scale<=MIN_IMAGE_SCALE} onClick={()=>actions.current.smaller()}><Minus size={17}/></button>
        <output aria-label="图片缩放比例">{Math.round(view.scale*100)}%</output>
        <button type="button" aria-label="放大图片" disabled={unloaded||view.scale>=MAX_IMAGE_SCALE} onClick={()=>actions.current.larger()}><Plus size={17}/></button>
        <button type="button" disabled={unloaded} onClick={()=>actions.current.original()}>原始大小</button>
        <button type="button" disabled={unloaded} onClick={()=>actions.current.fit()}><RotateCcw size={15}/>适应窗口</button>
        <a href={src} download={name}><Download size={16}/>保存图片</a>
      </div>
      <div ref={stage} className="image-viewer-scroll" data-dragging={dragging?'true':'false'} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}>
        <div className="image-viewer-canvas">{error?<p className="image-viewer-error" role="alert">图片无法显示，请关闭后重新加载。</p>:<img src={src} alt={name} draggable="false" onLoad={event=>setNatural({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight})} onError={()=>{finishDrag();setError(true);}} style={natural.width?{transform:'translate('+view.x+'px,'+view.y+'px)',width:view.width,height:view.height,maxWidth:'none',maxHeight:'none'}:{visibility:'hidden'}}/>}</div>
      </div>
      <footer>滚轮向上放大、向下缩小 · 按住鼠标左键拖动 · Esc关闭 · ＋／－缩放 · 0适应窗口 · 1原始大小</footer>
    </section>
  </div>,portalContainer?.isConnected?portalContainer:document.body);
}

// A changed source must never inherit the previous picture's dimensions, zoom,
// error, drag pointer, or position while the new picture is loading.
export function ImageViewer(props){return <ImageForSource key={props.src} {...props}/>;}
export default ImageViewer;
