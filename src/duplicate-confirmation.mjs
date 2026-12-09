/** A single native confirmation host can sit above any editor's native dialog.
 * Queue concurrent requests so one confirmation can never approve another save. */
export function createDuplicateConfirmationQueue(){
  const pending=[],listeners=new Set();
  const notify=()=>{for(const listener of listeners)listener();};
  return {
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},
    snapshot(){return pending[0]||null;},
    request(details){
      if(!listeners.size)return Promise.reject(new Error('重复确认窗口尚未就绪，请重新保存。'));
      return new Promise(resolve=>{pending.push({details,resolve,id:Symbol('duplicate-confirmation')});notify();});
    },
    settle(id,accepted){const first=pending[0];if(!first||first.id!==id)return false;pending.shift();first.resolve(accepted===true);notify();return true;},
    cancelAll(){const entries=pending.splice(0);for(const entry of entries)entry.resolve(false);notify();},
  };
}

export const duplicateConfirmationQueue=createDuplicateConfirmationQueue();
const duplicateDetails=error=>{
  const value=error?.details?.details||error?.details;
  return error?.code==='DUPLICATE_CONTENT'&&value&&typeof value.confirmationToken==='string'&&Array.isArray(value.duplicates)?value:null;
};

export function withDuplicateConfirmation(api,{confirm=details=>duplicateConfirmationQueue.request(details)}={}){
  return async function checkedApi(path,method='GET',body,options={}){
    let current=body;
    for(let review=0;;review++){
      try{return await api(path,method,current,options);}
      catch(error){
        const details=duplicateDetails(error);
        if(!details||!['POST','PUT','PATCH'].includes(method)||!body||typeof body!=='object'||Array.isArray(body)||options.raw||review>=3)throw error;
        const accepted=await confirm(details);
        if(!accepted){const cancelled=new Error('已取消保存，修改内容仍保留。');cancelled.code='DUPLICATE_CANCELLED';throw cancelled;}
        // A new DUPLICATE_CONTENT response requires a fresh visible review. Do
        // not automatically reuse a prior choice if another entry has changed.
        current={...body,duplicationConfirmation:details.confirmationToken};
      }
    }
  };
}
