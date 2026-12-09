const PREFIX='ai-kefu:chat-draft:v1:';
const MAX_AGE=12*60*60*1000;
const memory=new Map();
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const empty=()=>({text:'',images:[],quote:null,productCard:null});
const short=(value,max)=>typeof value==='string'?value.slice(0,max):'';

export function cleanComposerDraft(value){
  const draft=empty();if(!value||typeof value!=='object')return draft;
  draft.text=short(value.text,2000);
  draft.images=(Array.isArray(value.images)?value.images:[]).filter(asset=>asset&&validId(asset.id)).slice(0,4).map(asset=>({
    id:asset.id,name:short(asset.name,255),kind:['image','video','audio','file'].includes(asset.kind)?asset.kind:'image',
    bytes:Number.isSafeInteger(asset.bytes)&&asset.bytes>=0?asset.bytes:0,
  }));
  if(value.quote&&validId(value.quote.id))draft.quote={id:value.quote.id,body:short(value.quote.body,120)};
  if(value.productCard&&validId(value.productCard.id))draft.productCard={id:value.productCard.id,title:short(value.productCard.title,255)};
  return draft;
}

export function hasComposerDraft(value){return !!(value?.text||value?.images?.length||value?.quote||value?.productCard);}

// Drafts stay in this browser tab and are isolated by login account and buyer.
// Uploaded attachments are referenced by ID; no file bytes, keys or login tokens.
export function createComposerDraftStore({actorId,storage,clock=()=>Date.now()}={}){
  const scope=validId(actorId)?actorId:actorId==='legacy-local'?'legacy-local':null;
  if(storage===undefined){try{storage=globalThis.sessionStorage;}catch{storage=null;}}
  const key=cid=>scope&&validId(cid)?PREFIX+scope+':'+cid:null;
  function remove(cid){const id=key(cid);if(!id)return;memory.delete(id);try{storage?.removeItem(id);}catch{}}
  function load(cid){
    const id=key(cid);if(!id)return empty();
    let raw=memory.get(id);if(raw===undefined){try{raw=storage?.getItem(id);}catch{}}
    if(typeof raw!=='string'||raw.length>16000)return empty();
    try{
      const entry=JSON.parse(raw),age=clock()-entry.at;
      if(!Number.isFinite(entry.at)||age<0||age>MAX_AGE){remove(cid);return empty();}
      return cleanComposerDraft(entry.draft);
    }catch{remove(cid);return empty();}
  }
  function save(cid,value){
    const id=key(cid);if(!id)return;
    const draft=cleanComposerDraft(value);if(!hasComposerDraft(draft)){remove(cid);return;}
    const raw=JSON.stringify({at:clock(),draft});memory.set(id,raw);try{storage?.setItem(id,raw);}catch{}
  }
  return {load,save,remove};
}
