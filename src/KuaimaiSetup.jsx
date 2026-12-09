import React,{useEffect,useState} from 'react';

const statusLabels={
  'not-configured':'尚未配置授权',
  'identity-verified':'快麦身份已验证',
  'auth-expired':'授权已失效',
  'wrong-environment':'ERP 地址与授权不匹配',
  unverified:'授权待验证',
};
const checkedAt=value=>{
  const date=value?new Date(value):null;
  return date&&Number.isFinite(date.getTime())?date.toLocaleString('zh-CN'):'尚未验证';
};

export default function KuaimaiSetup({api}){
  const [setup,setSetup]=useState(null),[erpUrl,setErpUrl]=useState(''),[accessToken,setAccessToken]=useState('');
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  useEffect(()=>{
    let active=true;
    api('/erp/kuaimai').then(result=>{
      if(active){setSetup(result);setErpUrl(result.erpUrl||'');}
    }).catch(error=>{if(active)setError(error.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[api]);
  const locked=loading||busy,verified=setup?.status==='identity-verified';
  const identity=setup?.identity,statusLabel=loading?'正在读取授权状态':statusLabels[setup?.status]||'授权状态未确认';

  async function save(event){
    event.preventDefault();
    if(locked||!setup?.secretStorageAvailable||!accessToken.trim()||!erpUrl.trim())return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await api('/erp/kuaimai/config','PUT',{accessToken:accessToken.trim(),erpUrl:erpUrl.trim()});
      setSetup(result);setErpUrl(result.erpUrl||erpUrl.trim());setAccessToken('');
      if(result.status==='identity-verified')setNotice('已验证公司和员工身份，并加密保存授权。');
      else setError(result.error||'授权尚未验证通过，请核对 ERP 地址和授权。');
    }catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  async function check(){
    if(locked||!setup?.configured)return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await api('/erp/kuaimai/check','POST',{});setSetup(result);
      if(result.status==='identity-verified'){
        if(result.environmentRepaired)setErpUrl(result.erpUrl);
        setNotice(result.environmentRepaired?'已核对原公司和员工身份，并保存快麦提供的新 ERP 地址。':'已重新验证保存的公司和员工身份。');
      }else setError(result.error||'已保存的授权未通过验证，请核对授权和 ERP 地址。');
    }catch(error){setError(error.message);try{setSetup(await api('/erp/kuaimai'));}catch{}}
    finally{setBusy(false);}
  }
  return <section className="panel kuaimai-setup" aria-label="快麦 ERP 授权">
    <div className="panel-title"><h2>快麦 ERP · 员工授权</h2><span className={'badge '+(verified?'green':'amber')}>{statusLabel}</span></div>
    <p className="training-note">填写仓库提供的专用员工 Token，先验证对应的公司和员工身份。</p>
    {setup&&<div className="wechat-connection-status" aria-label="快麦授权状态">
      <span>授权凭据：{setup.configured?'已保存':'未保存'}</span>
      <span>最近验证：{checkedAt(setup.verifiedAt)}</span>
      {identity&&<>
        <span>{verified?'已验证公司':'上次验证公司'}：<strong>{identity.companyName||identity.companyId||'未返回名称'}</strong>{identity.companyName&&identity.companyId?`（${identity.companyId}）`:''}</span>
        <span>{verified?'已验证员工':'上次验证员工'}：<strong>{identity.name||identity.staffId||'未返回名称'}</strong>{identity.name&&identity.staffId?`（${identity.staffId}）`:''}</span>
      </>}
    </div>}
    <form className="training-form" onSubmit={save}>
      <label className="field"><span>快麦 ERP 地址</span><input type="url" required value={erpUrl} maxLength="2000" disabled={locked} onChange={event=>{setErpUrl(event.target.value);setNotice('');}} placeholder="粘贴您使用的快麦 ERP 网页地址" autoComplete="off"/><small>使用仓库登录的 ERP 地址，系统会核对它与授权是否一致。</small></label>
      <label className="field"><span>员工 Token{setup?.configured?'（已保存；更换时填写新 Token）':''}</span><input type="password" required value={accessToken} maxLength="16384" disabled={locked} onChange={event=>{setAccessToken(event.target.value);setNotice('');}} autoComplete="new-password" autoCapitalize="none" spellCheck={false}/><small>授权加密保存在客服后台，浏览器不保存。</small></label>
      {setup&&!setup.secretStorageAvailable&&<p className="training-error" role="alert">当前后台无法加密保存授权，请由管理员配置安全存储后再试。</p>}
      <div className="training-actions">
        <button className="button primary" type="submit" disabled={locked||!setup?.secretStorageAvailable||!erpUrl.trim()||!accessToken.trim()}>{busy?'正在验证…':'验证并保存授权'}</button>
        <button className="button" type="button" disabled={locked||!setup?.configured} onClick={check}>重新验证</button>
      </div>
      <p className="training-note">“重新验证”使用已保存的员工授权。快麦提供新地址时，会在确认公司和员工身份一致后保存该地址。验证通过后，可在下方绑定仓库或测试已绑定的库存。订单备注同步需另行接通。</p>
    </form>
    {loading&&<p role="status">正在读取快麦授权状态…</p>}
    {notice&&<p className="training-success" role="status">{notice}</p>}
    {(error||setup?.error)&&<p className="training-error" role="alert">{error||setup.error}</p>}
  </section>;
}
