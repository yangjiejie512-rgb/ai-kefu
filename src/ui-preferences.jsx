import React,{useEffect,useState} from 'react';
import './ui-preferences.css';

export const UI_DENSITY_KEY='zhiyu.ui-density.v1';
const sizes=[['standard','标准'],['comfortable','舒适'],['large','大字']];
const normalize=value=>sizes.some(([key])=>key===value)?value:'comfortable';

export function readUiDensity(){
  try{return normalize(globalThis.localStorage?.getItem(UI_DENSITY_KEY));}catch{return 'comfortable';}
}

export function applyUiDensity(value,{remember=false}={}){
  const density=normalize(value);
  if(typeof document!=='undefined')document.documentElement.dataset.uiDensity=density;
  if(remember){try{globalThis.localStorage?.setItem(UI_DENSITY_KEY,density);}catch{}}
  return density;
}

// Run during module evaluation, before React paints the workspace. The CSS
// default is also comfortable when storage or JavaScript is unavailable.
if(typeof document!=='undefined')applyUiDensity(readUiDensity());

export function TextSizeControl(){
  const [density,setDensity]=useState(()=>typeof document==='undefined'?'comfortable':normalize(document.documentElement.dataset.uiDensity));
  useEffect(()=>{
    const synchronize=event=>{if(event.key===UI_DENSITY_KEY||event.key===null)setDensity(applyUiDensity(event.key===null?'comfortable':event.newValue));};
    window.addEventListener('storage',synchronize);return()=>window.removeEventListener('storage',synchronize);
  },[]);
  function change(value){setDensity(applyUiDensity(value,{remember:true}));}
  return <div className="ui-text-size-control" role="group" aria-label="工作台字号"><span className="ui-text-size-label">字号</span><div className="ui-text-size-options">{sizes.map(([value,label])=><button key={value} type="button" aria-label={label+'字号'} aria-pressed={density===value} className={density===value?'selected':''} onClick={()=>change(value)}>{label}</button>)}</div></div>;
}

export default TextSizeControl;
