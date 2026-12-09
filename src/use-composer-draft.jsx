import {useMemo,useRef,useState} from 'react';
import {createComposerDraftStore} from './composer-drafts.mjs';

export default function useComposerDraft(actorId,conversationId){
  const store=useMemo(()=>createComposerDraftStore({actorId}),[actorId]);
  const [state,setState]=useState(()=>({actorId,conversationId,value:store.load(conversationId)}));
  const value=state.actorId===actorId&&state.conversationId===conversationId?state.value:store.load(conversationId);
  const current=useRef();current.current={actorId,conversationId,value};
  const field=name=>next=>{
    // Async work for an old buyer must not edit the newly selected buyer's draft.
    if(current.current.actorId!==actorId||current.current.conversationId!==conversationId)return;
    const previous=current.current.value;
    const changed={...previous,[name]:typeof next==='function'?next(previous[name]):next};
    store.save(conversationId,changed);
    current.current={actorId,conversationId,value:changed};setState(current.current);
  };
  function clear(cid){
    store.remove(cid);
    if(current.current.actorId===actorId&&current.current.conversationId===cid){
      const next={actorId,conversationId:cid,value:store.load(cid)};current.current=next;setState(next);
    }
  }
  return {...value,setText:field('text'),setImages:field('images'),setQuote:field('quote'),setProductCard:field('productCard'),clear};
}
