import React,{useEffect,useId,useRef,useState} from 'react';
import {ArrowRight,ArrowUpRight,Check,KeyRound,LoaderCircle,ShieldCheck} from 'lucide-react';
import {MODEL_CATALOG,NON_CHAT_MODELS,CATALOG_CHECKED_AT,getModel,modelProfile} from '../shared/model-catalog.mjs';
import {PROVIDERS,providerForModel,isValidCustomModelId} from '../shared/model-providers.mjs';
import './model-settings.css';

const CUSTOM_MODEL='__custom__';
const effortLabels={low:'较短 · 建议起步',medium:'适中',high:'较充分',xhigh:'较充分',max:'最高'};

function Button({children,icon:Icon,busy=false,variant='',...props}){
  return <button className={'button '+variant} {...props} disabled={props.disabled||busy}>{busy?<LoaderCircle size={16} className="spin"/>:Icon?<Icon size={16}/>:null}{children}</button>;
}
function Badge({children,tone=''}){return <span className={'badge '+tone}>{children}</span>;}
function Field({label,hint,children}){return <label className="field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;}

function savedProvider(data){return data.settings.provider||data.provider.selectedProvider||providerForModel(data.settings.model)?.id||'qwen';}
function catalogProvider(model){return model.provider||providerForModel(model.id)?.id||'qwen';}
function selections(settings,providers,catalog){
  const selected=settings.provider||providerForModel(settings.model)?.id||'qwen';
  return Object.fromEntries(providers.map(provider=>{
    const model=provider.id===selected?settings.model:provider.defaultModel||catalog.find(entry=>catalogProvider(entry)===provider.id)?.id||'';
    return [provider.id,catalog.some(entry=>entry.id===model&&catalogProvider(entry)===provider.id)?model:CUSTOM_MODEL];
  }));
}
function initialProfiles(settings){return {...settings.modelProfiles,[settings.model]:modelProfile(settings)};}

export default function ModelSettings({data,busy,mutate,onTest}){
  const providers=data.provider.providerCatalog?.length?data.provider.providerCatalog:PROVIDERS;
  const catalog=data.provider.modelCatalog?.length?data.provider.modelCatalog:MODEL_CATALOG;
  const activeProvider=savedProvider(data);
  const [provider,setProvider]=useState(activeProvider);
  const [choices,setChoices]=useState(()=>selections(data.settings,providers,catalog));
  const [customModels,setCustomModels]=useState(()=>({[activeProvider]:data.settings.model}));
  const [profiles,setProfiles]=useState(()=>initialProfiles(data.settings));
  const [secrets,setSecrets]=useState({});
  const [remembered,setRemembered]=useState({});
  const [semantic,setSemantic]=useState(data.settings.semanticFixedReplies??true);
  const [localError,setLocalError]=useState('');
  const [saving,setSaving]=useState(false);
  const dirty=useRef(false),formId=useId();

  const providerInfo=providers.find(entry=>entry.id===provider)||providers[0];
  const providerStatus=id=>data.provider.providers?.[id]||(id===activeProvider?data.provider:{configured:false});
  const status=providerStatus(provider);
  const providerModels=catalog.filter(entry=>catalogProvider(entry)===provider);
  const choice=choices[provider]??providerInfo.defaultModel??providerModels[0]?.id??CUSTOM_MODEL;
  const custom=choice===CUSTOM_MODEL;
  const model=custom?(customModels[provider]||'').trim():choice;
  const info=providerModels.find(entry=>entry.id===model)||getModel(model,provider);
  const profile=profiles[model]??modelProfile({},model);
  const thinking=info?.thinking==='required'||(info?.thinking!=='none'&&profile.enableThinking);
  const thinkingControl=info?.thinkingControl||'none';
  const efforts=info?.reasoningEfforts||['low','medium','xhigh'];
  const effort=efforts.includes(profile.reasoningEffort)?profile.reasoningEffort:efforts[0];
  const secret=secrets[provider]||'';
  const remember=remembered[provider]??!!status.keyPersistenceAvailable;
  const groups=[...new Set(providerModels.map(entry=>entry.group||'模型版本'))];
  const locked=busy||saving;
  const switching=provider!==activeProvider||model!==data.settings.model;
  const allProvidersSupported=!!data.provider.providers;
  const invalidModel=custom&&!isValidCustomModelId(model,provider);
  const selectedSummary=providers.find(entry=>entry.id===activeProvider)?.name||activeProvider;

  function edit(action){dirty.current=true;setLocalError('');action();}
  function updateProfile(patch){edit(()=>setProfiles(previous=>({...previous,[model]:{...profile,...patch}})));}
  function reset(settings){
    const nextProvider=settings.provider||providerForModel(settings.model)?.id||'qwen';
    setProvider(nextProvider);setChoices(selections(settings,providers,catalog));
    setCustomModels({[nextProvider]:settings.model});setProfiles(initialProfiles(settings));
    setSemantic(settings.semanticFixedReplies??true);setSecrets({});setRemembered({});
  }
  useEffect(()=>{if(!dirty.current)reset(data.settings);},[data.settings]);

  async function save(event){
    event.preventDefault();
    if(locked)return;
    if(invalidModel){setLocalError(provider==='doubao'?'请填写火山方舟中的 ep- 接入点 ID 或官方文字模型 ID，仅填 ID。':'请填写 Kimi 官方模型 ID，仅填 ID。');return;}
    if(!allProvidersSupported){setLocalError('请重新启动客服，启用多厂商模型设置后再保存。');return;}
    const payload={provider,model,enableThinking:!!thinking,thinkingBudget:profile.thinkingBudget,reasoningEffort:effort,semanticFixedReplies:semantic};
    if(secret.trim()){payload.apiKey=secret.trim();payload.remember=remember;}
    setSaving(true);setLocalError('');
    try{
      const result=await mutate('/model-config','PUT',payload,'已保存模型与回复设置'+(payload.apiKey?'，并更新该厂商连接':''));
      dirty.current=false;reset(result?.settings||{...data.settings,...payload,modelProfiles:{...data.settings.modelProfiles,[model]:{enableThinking:!!thinking,thinkingBudget:profile.thinkingBudget,reasoningEffort:effort}}});
    }catch{}finally{setSaving(false);}
  }

  async function clearKey(){
    if(locked)return;
    setSaving(true);setLocalError('');
    try{
      await mutate('/model/key','POST',{provider,apiKey:'',remember:false},'已清除'+providerInfo.name+'的本机密钥');
      setSecrets(previous=>({...previous,[provider]:''}));
    }catch{}finally{setSaving(false);}
  }

  return <form id={formId} className="settings-layout model-settings" onSubmit={save}>
    <section className="panel">
      <div className="panel-title"><h2>客服文字模型</h2><Badge tone="green">官方 API</Badge></div>
      <div className="model-active-summary" role="status"><span>当前已保存并使用</span><strong>{selectedSummary}</strong><code>{data.settings.model}</code><small>{getModel(data.settings.model,activeProvider)?.thinking==='unknown'?'思考能力以实际底模为准':data.settings.enableThinking?'思考模式':'非思考模式'} · {providerStatus(activeProvider).configured?'密钥已配置，调用结果以问答测试为准':'尚未配置密钥'}</small></div>
      <Field label="模型厂商" hint="切换厂商和版本只是在编辑，点击保存后才会切换实际调用。"><select aria-label="模型厂商" value={provider} disabled={locked} onChange={event=>edit(()=>setProvider(event.target.value))}>{providers.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></Field>
      <Field label="模型版本" hint={provider==='doubao'?'选择完整模型 ID，或填写你在火山方舟创建的 ep- 接入点 ID。':'完整型号与版本 ID 如下；实际调用权限以该厂商账户为准。'}><select aria-label="模型版本" value={choice} disabled={locked} onChange={event=>edit(()=>setChoices(previous=>({...previous,[provider]:event.target.value})))}>{groups.map(group=><optgroup key={group} label={group}>{providerModels.filter(entry=>(entry.group||'模型版本')===group).map(entry=><option key={entry.id} value={entry.id}>{entry.id}{entry.thinking==='required'?' · 仅思考':''}</option>)}</optgroup>)}{providerInfo.customModels&&<option value={CUSTOM_MODEL}>{provider==='doubao'?'自定义 ep- 接入点 ID':'自定义模型 ID'}</option>}</select></Field>
      {custom&&<Field label={provider==='doubao'?'火山方舟接入点或模型 ID':'自定义模型 ID'} hint={(providerInfo.customModelNote||'请填写控制台中的模型 ID。')+' 仅填写 ID，不能填写网址。'}><input aria-label="自定义模型 ID" aria-invalid={invalidModel&&!!model} value={customModels[provider]||''} placeholder={providerInfo.customModelPlaceholder||'ep-…'} disabled={locked} maxLength={128} required onChange={event=>edit(()=>setCustomModels(previous=>({...previous,[provider]:event.target.value})))}/></Field>}
      {custom&&model&&invalidModel&&<p className="model-settings-error" role="alert">{provider==='doubao'?'请填写以 ep- 或 doubao- 开头的文字模型 ID。':'请填写以 kimi- 或 moonshot- 开头的官方模型 ID。'}仅支持小写英文字母、数字、点和连字符。</p>}
      <p className="model-choice-note">{info?.note||(custom?'接入点的模型版本与思考能力由火山方舟控制台配置决定。':'请选择此厂商支持的模型版本。')}{info?.version&&<small>版本：{info.version}</small>}</p>
      <div className="provider-line"><span>服务地域</span><strong>{status.region||providerInfo.region}</strong></div>
      {(info?.thinking==='none'||!info||info.thinking==='unknown')?<div className="model-capability-note">{info?.thinking==='none'?'此型号不提供思考模式。':'自定义型号或接入点的能力由实际底模决定，不额外发送思考控制参数。'}</div>:<>
        <label className="toggle-row"><div><strong>开启思考模式{info?.thinking==='required'?' · 此型号必须开启':''}</strong><small>{info?.thinking==='required'?'此型号始终使用思考模式。':'每个型号分别记住开关和思考设置，切回来时自动恢复。'} 固定话术直接匹配时不调用模型。</small></div><input type="checkbox" role="switch" aria-label="开启思考模式" checked={!!thinking} disabled={locked||info?.thinking==='required'} onChange={event=>updateProfile({enableThinking:event.target.checked})}/></label>
        {thinkingControl==='effort'&&<Field label="思考力度" hint="力度越高通常等待越久、费用越多；它不是 Token 或费用上限。"><select aria-label="思考力度" value={effort} disabled={!thinking||locked} onChange={event=>updateProfile({reasoningEffort:event.target.value})}>{efforts.map(value=><option value={value} key={value}>{value} · {effortLabels[value]||value}</option>)}</select></Field>}
        {thinkingControl==='budget'&&<Field label="思考长度上限" hint="每次调用的思考预算，不是每日费用上限。一般客服可先用 1024。"><select aria-label="思考长度上限" value={profile.thinkingBudget} disabled={!thinking||locked} onChange={event=>updateProfile({thinkingBudget:Number(event.target.value)})}><option value={512}>512 Token · 较短</option><option value={1024}>1024 Token · 建议起步</option><option value={2048}>2048 Token · 较充分</option></select></Field>}
      </>}
      <label className="toggle-row"><div><strong>同类问题优先使用固定回答</strong><small>直接匹配不花模型费用；未直接匹配时，AI 理解同义问法，选中后按固定原文回复。识别过程会产生用量，需用实际问法验证。</small></div><input type="checkbox" role="switch" aria-label="同类问题优先使用固定回答" checked={semantic} disabled={locked} onChange={event=>edit(()=>setSemantic(event.target.checked))}/></label>
      {switching&&<p className="model-pending-note" role="status">待保存：{providerInfo.name} · <code>{model||'请填写接入点 ID'}</code>。当前仍使用上方已保存的型号。</p>}
      {!allProvidersSupported&&<p className="model-disclosure">多厂商设置需要重新启动客服后启用，当前已配置的连接可继续使用。</p>}
      {localError&&<p className="model-settings-error" role="alert">{localError}</p>}
      <Button type="submit" variant="primary" icon={Check} busy={locked} disabled={invalidModel||!allProvidersSupported}>保存模型与回复设置</Button>
      <p className="model-save-hint">所选厂商、型号、思考设置和新填写的密钥会一起保存。留空密钥会保留该厂商原有连接。</p>
    </section>
    <section className="panel model-provider-panel">
      <div className="panel-title"><h2>连接{providerInfo.name}账户</h2><KeyRound size={19}/></div>
      <div className="model-provider-statuses" aria-label="各厂商密钥状态">{providers.map(entry=>{
        const configured=providerStatus(entry.id).configured;
        return <div className={'model-provider-status'+(entry.id===provider?' selected':'')} key={entry.id}><strong>{entry.name}</strong><span className={configured?'configured':''}>{configured?<><span aria-hidden="true">•••••••• </span>已配置</>:'未配置'}</span>{entry.id===activeProvider&&<small>正在使用</small>}</div>;
      })}</div>
      <div className="provider-line"><span>{providerInfo.name}密钥状态</span><strong>{status.keyStorage||(status.configured?'本次运行已配置密钥':'尚未配置密钥')}</strong></div>
      {status.keyStorageWarning&&<p className="model-disclosure" role="alert">{status.keyStorageWarning}</p>}
      <Field label={providerInfo.name+' API Key'} hint="密钥只保存在服务端，不回显，也不写入浏览器存储；切换厂商时分开填写。"><input type="password" name={provider+'-api-key'} aria-label={providerInfo.name+' API Key'} autoComplete="off" spellCheck="false" value={secret} maxLength={300} disabled={locked} placeholder={status.configured?'更换密钥时填写，留空保留现有密钥':'输入该厂商的 API Key'} onChange={event=>edit(()=>setSecrets(previous=>({...previous,[provider]:event.target.value})))}/></Field>
      {status.keyPersistenceAvailable?<label className="toggle-row"><div><strong>在这台电脑加密保存新密钥</strong><small>使用当前 Windows 账户加密，重启后自动恢复。该选项只在填写新密钥时生效。</small></div><input type="checkbox" role="switch" aria-label="在这台电脑加密保存新密钥" checked={remember} disabled={locked} onChange={event=>edit(()=>setRemembered(previous=>({...previous,[provider]:event.target.checked})))}/></label>:<p className="model-save-hint">当前运行环境只支持本次连接，重启后需要重新填写密钥。</p>}
      {secret.trim()&&status.keyPersistenceAvailable&&!remember&&<p className="model-save-hint">仅本次连接：保存会替换该厂商已保存的旧密钥，重启后需要重填。</p>}
      {secret.trim()&&<p className="model-key-pending" role="status">已填写{providerInfo.name}新密钥，点击“保存模型与回复设置”后生效。</p>}
      <div className="text-links"><a href={providerInfo.consoleUrl||providerInfo.url} target="_blank" rel="noreferrer">{providerInfo.name}控制台 <ArrowUpRight size={14}/></a>{providerInfo.docsUrl&&<a href={providerInfo.docsUrl} target="_blank" rel="noreferrer">官方模型文档 <ArrowUpRight size={14}/></a>}</div>
      {(status.configured||status.keyStorageWarning)&&<button type="button" className="model-clear-key" disabled={locked} onClick={clearKey}>清除{providerInfo.name}密钥</button>}
      <p className="model-save-hint">各厂商密钥分别保存。清除只针对当前选择的厂商。语音识别与语音回复仍使用千问连接。</p>
      <div className="model-disclosure"><ShieldCheck size={18}/><p>问答测试或自动回复会调用已保存的模型，可能产生费用；相关问题、上下文和已审核资料会发送至所选厂商。</p></div>
      <Button type="button" icon={ArrowRight} onClick={onTest}>前往问答测试</Button>
      {provider==='qwen'&&<details className="model-scope"><summary>哪些千问型号不能直接切换来做文字客服？</summary><p>以下型号需要不同用途或接口：</p><ul>{NON_CHAT_MODELS.map(entry=><li key={entry.id}><strong>{entry.id}</strong><span>{entry.reason}</span></li>)}</ul><p>Token Plan 专用型号不适用于这里的普通按量接口。千问目录核对日期：{CATALOG_CHECKED_AT}。</p></details>}
    </section>
  </form>;
}
