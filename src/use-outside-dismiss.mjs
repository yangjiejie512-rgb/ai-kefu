import {useEffect,useRef} from 'react';
import {pointerIsOutside,visible,topDismissLayer} from './outside-dismiss.mjs';
export {pointerIsOutside,visible,topDismissLayer} from './outside-dismiss.mjs';

const documents=new WeakMap();
const DEFAULT_IGNORE='.image-viewer-backdrop';

function activeLayer(state){
  // A native dialog opened by another component still protects everything
  // behind it. Portal image viewers use their own zoom/drag and Escape logic.
  const native=[...state.document.querySelectorAll('dialog[open]')].filter(visible).at(-1)||null;
  const layer=topDismissLayer(state.layers,native);
  if(!layer)return null;
  const ignore=layer.current.current.ignoreSelector;
  if(ignore){
    const ignored=state.document.querySelector(ignore);
    if(visible(ignored)&&!layer.ref.current.contains?.(ignored))return null;
  }
  return layer;
}

function register(document,layer){
  let state=documents.get(document);
  if(!state){
    state={document,layers:[]};
    state.pointer=event=>{
      if(event.defaultPrevented)return;
      const top=activeLayer(state);
      if(top&&!top.current.current.disabled&&pointerIsOutside(top.ref.current,event))top.current.current.onDismiss?.(event);
    };
    state.key=event=>{
      if(event.key!=='Escape'||event.defaultPrevented)return;
      const top=activeLayer(state);
      if(!top||top.current.current.escape===false)return;
      event.preventDefault();event.stopPropagation();if(!top.current.current.disabled)top.current.current.onDismiss?.(event);
    };
    document.addEventListener('pointerdown',state.pointer,true);
    document.addEventListener('keydown',state.key,true);
    documents.set(document,state);
  }
  state.layers.push(layer);
  return()=>{
    state.layers=state.layers.filter(value=>value!==layer);
    if(!state.layers.length){
      document.removeEventListener('pointerdown',state.pointer,true);
      document.removeEventListener('keydown',state.key,true);
      documents.delete(document);
    }
  };
}

/** Dismiss just the top active overlay on an exterior primary pointer-down or
 * Escape. A drag beginning inside never counts as an exterior click. Set
 * disabled during persistence to keep the busy layer blocking its parent;
 * include a popover's trigger in its ref container. */
export function useOutsideDismiss({ref,onDismiss,enabled=true,disabled=false,escape=true,ignoreSelector=DEFAULT_IGNORE}){
  const current=useRef();current.current={onDismiss,disabled,escape,ignoreSelector};
  useEffect(()=>{
    if(!enabled)return;
    const document=ref.current?.ownerDocument;
    if(!document)return;
    return register(document,{ref,current});
  },[ref,enabled]);
}
