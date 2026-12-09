/** Native dialog backdrops retarget the click to the dialog itself. Its inner
 * padding has the same target, so target equality alone is not enough. */
export function pointerIsOutside(element,event){
  if(!element||event.button!==undefined&&event.button!==0||event.isPrimary===false)return false;
  const path=event.composedPath?.()||[];
  if(String(element.tagName).toUpperCase()==='DIALOG'){
    if(event.target!==element&&(element.contains?.(event.target)||path.includes(element)))return false;
    const {clientX:x,clientY:y}=event;
    if(!Number.isFinite(x)||!Number.isFinite(y))return false;
    const bounds=element.getBoundingClientRect();
    return x<bounds.left||x>=bounds.right||y<bounds.top||y>=bounds.bottom;
  }
  return !element.contains?.(event.target)&&!path.includes(element);
}

export function visible(element){
  return !!element&&element.isConnected!==false&&
    (String(element.tagName).toUpperCase()!=='DIALOG'||element.open)&&
    (!element.getClientRects||element.getClientRects().length>0);
}

// Descendants beat their parents even though React runs child effects first.
// Other sibling layers follow their activation order.
export function topDismissLayer(layers,nativeDialog=null){
  const candidates=layers.filter(layer=>visible(layer.ref.current)&&(!nativeDialog||nativeDialog===layer.ref.current||nativeDialog.contains?.(layer.ref.current)));
  return candidates.reduce((top,layer)=>{
    if(!top)return layer;
    if(layer.ref.current.contains?.(top.ref.current))return top;
    return layer;
  },null);
}

