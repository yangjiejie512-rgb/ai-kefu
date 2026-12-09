const IMAGE_TYPES=new Set(['image/jpeg','image/png','image/gif','image/webp']);
const LOOKAHEAD_PX=140;
const REQUEST_LIMIT=4;
const MAX_CACHE_ENTRIES=32;
const MAX_CACHE_BYTES=3*1024*1024;

// Owned by one mounted picker for one shop. A detail check can update the
// catalog timestamp without changing the image revision.
export function createProductThumbnailLoader({api,accountId,getRoot,Observer=globalThis.IntersectionObserver}){
  const cards=new Map(),nearby=new Set(),requests=new Map(),cache=new Map();
  let root,observer,scheduled=false,cachedBytes=0;

  function remember(key,blob){
    cache.set(key,blob);
    cachedBytes+=blob.size;
    while(cache.size>MAX_CACHE_ENTRIES||cachedBytes>MAX_CACHE_BYTES){
      const oldest=cache.keys().next().value;
      cachedBytes-=cache.get(oldest).size;
      cache.delete(oldest);
    }
  }
  function publish(card,result){
    card.displayed=!!result;
    card.notify(result);
  }
  function schedule(){
    if(!root||scheduled)return;
    scheduled=true;
    queueMicrotask(()=>{scheduled=false;if(root)pump();});
  }
  function setNearby(card,near){
    if(near)nearby.add(card);
    else{
      nearby.delete(card);
      if(card.displayed)publish(card,null);
    }
  }
  function load(card,prefetch){
    const request={prefetch};
    const {key,productId}=card;
    requests.set(key,request);
    const path='/wechat/'+encodeURIComponent(accountId)+'/product-thumb/'+encodeURIComponent(productId)+'?format=picker';
    const show=result=>{if(requests.get(key)===request)for(const item of nearby)if(item.key===key)publish(item,result);};
    Promise.resolve().then(()=>api(path,'GET',undefined,{responseFormat:'blob'})).then(blob=>{
      if(!(blob instanceof Blob)||!IMAGE_TYPES.has(blob.type)||blob.size<=0||blob.size>MAX_CACHE_BYTES)throw new Error('商品缩略图无效。');
      if(requests.get(key)!==request)return;
      remember(key,blob);
      show({blob});
    }).catch(()=>show({failed:true})).finally(()=>{
      if(requests.get(key)===request){requests.delete(key);schedule();}
    });
  }
  function pump(){
    const bounds=root.getBoundingClientRect();
    if(!observer)for(const card of cards.values()){
      const rect=card.element.getBoundingClientRect();
      setNearby(card,rect.bottom>bounds.top-LOOKAHEAD_PX&&rect.top<bounds.bottom+LOOKAHEAD_PX);
    }
    const visible=[],prefetch=[];
    for(const card of nearby){
      if(card.displayed||requests.has(card.key))continue;
      const blob=cache.get(card.key);
      if(blob){cache.delete(card.key);cache.set(card.key,blob);publish(card,{blob});continue;}
      const rect=card.element.getBoundingClientRect();
      (rect.bottom>bounds.top&&rect.top<bounds.bottom?visible:prefetch).push(card);
    }
    for(const card of visible){
      if(requests.size>=REQUEST_LIMIT)break;
      if(!requests.has(card.key))load(card,false);
    }
    // Leave the other request slots available when the user scrolls.
    if(prefetch.length&&requests.size<REQUEST_LIMIT&&![...requests.values()].some(request=>request.prefetch)){
      const card=prefetch.find(item=>!requests.has(item.key));
      if(card)load(card,true);
    }
  }
  function watch(element,{productId,revision},notify){
    const list=getRoot();
    if(!element||!list)return()=>{};
    if(!root){
      root=list;
      if(typeof Observer==='function')observer=new Observer(entries=>{
        for(const entry of entries){
          const card=cards.get(entry.target);
          if(card)setNearby(card,entry.isIntersecting);
        }
        schedule();
      },{root,rootMargin:LOOKAHEAD_PX+'px 0px'});
      root.addEventListener('scroll',schedule,{passive:true});
    }
    const card={element,productId,key:JSON.stringify([productId,revision]),notify,displayed:false};
    cards.set(element,card);
    if(observer)observer.observe(element);
    else schedule();
    return()=>{
      if(cards.get(element)!==card)return;
      observer?.unobserve(element);
      cards.delete(element);
      nearby.delete(card);
    };
  }
  function clear(){
    observer?.disconnect();observer=undefined;
    root?.removeEventListener('scroll',schedule);root=undefined;
    cards.clear();nearby.clear();requests.clear();cache.clear();cachedBytes=0;
  }
  return {watch,clear};
}
