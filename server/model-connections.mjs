import {AppError} from './assistant.mjs';

const ids=['qwen','kimi','doubao'];
const storageText=state=>state.source==='encrypted'?'已加密保存到服务器 · 重启自动恢复':state.source==='environment'?'启动环境配置':state.source==='session'?'仅本次运行 · 重启后需重填':'尚未配置密钥';

// Keys remain scoped to one provider. Public state never contains credentials.
export function createModelConnections({stores,apiKeys={}}){
  const states={};
  for(const id of ids){
    const initial=apiKeys[id]||'';
    states[id]={key:initial,source:initial?'environment':'none',warning:''};
    try{const saved=stores[id]?.load();if(saved){states[id].key=saved.disabled?'':saved.apiKey;states[id].source=states[id].key?'encrypted':'none';}}
    catch{states[id]={key:'',source:'none',warning:'无法读取本机保存的密钥，请在此重新输入并保存。原加密文件未被覆盖。'};}
  }
  const checked=id=>{if(!ids.includes(id))throw new AppError('请选择支持的模型服务商。');return states[id];};
  function status(id){const state=checked(id);return {configured:!!state.key,keySource:state.source,keyPersistenceAvailable:!!stores[id]?.available,keyStorageWarning:state.warning,keyStorage:storageText(state)};}
  function prepare(id,input){
    checked(id);
    if(!Object.hasOwn(input,'apiKey'))return {persist(){},activate(){},changed:false};
    if(typeof input.apiKey!=='string'||input.apiKey.length>300)throw new AppError('请填写完整的 API Key，最多300个字符。');
    const next=input.apiKey.trim();
    if(next&&next.length<20)throw new AppError('密钥长度不正确，请从对应服务商控制台复制完整 API Key。');
    if('remember'in input&&typeof input.remember!=='boolean')throw new AppError('开关参数必须是布尔值。');
    const remember=input.remember??false,store=stores[id];
    if(next&&remember&&!store?.available)throw new AppError('此运行环境暂不支持加密保存，请使用仅本次连接。');
    return {changed:true,persist(){try{if(next&&remember)store.save(next);else store?.clear();}catch{throw new AppError('无法保存密钥设置，原连接保持不变。请检查本机文件权限后重试。',500);}},activate(){states[id]={key:next,source:next?(remember?'encrypted':'session'):'none',warning:''};}};
  }
  return {key:id=>checked(id).key,status,allStatus:()=>Object.fromEntries(ids.map(id=>[id,status(id)])),prepare};
}
