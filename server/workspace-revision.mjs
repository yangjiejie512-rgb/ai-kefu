import {createHash,randomUUID} from 'node:crypto';

const runtimeState=state=>({
  currentActor:state.currentActor,
  agents:state.agents,
  provider:state.provider,
  appRelease:state.appRelease,
});

// Object key order is not a workspace change. Arrays retain their display order.
const canonical=value=>{
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
};

// data_version observes committed writes from other connections (the callback
// gateway can run in a separate process). total_changes observes this connection's
// writes. Neither depends on message counts, timestamps, or reading their bodies.
export function createWorkspaceRevision({db}={}){
  if(!db||typeof db.prepare!=='function')throw new Error('Workspace revisions require a database');
  const epoch=randomUUID();
  const dataVersion=db.prepare('PRAGMA data_version');
  const totalChanges=db.prepare('SELECT total_changes() AS total_changes');
  const counters=()=>[String(dataVersion.get().data_version),String(totalChanges.get().total_changes)];
  const revision=(versions,state)=>epoch+'.'+createHash('sha256').update(JSON.stringify(canonical([versions,state]))).digest('hex');
  const read=state=>revision(counters(),state);
  function capture(build,semanticState=runtimeState){
    // Capture counters first: an external commit during assembly must remain
    // observable on the next check even if its data was absent from this payload.
    const versions=counters(),payload=build();
    if(!payload||typeof payload!=='object'||Array.isArray(payload)||typeof payload.then==='function')throw new Error('Workspace snapshot builder must return a synchronous object');
    const state=typeof semanticState==='function'?semanticState(payload):semanticState;
    return {...payload,workspaceRevision:revision(versions,state)};
  }
  return {read,capture};
}
