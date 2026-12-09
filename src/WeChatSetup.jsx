import React, { useState } from 'react';

const stamp = value => value ? new Date(value).toLocaleString('zh-CN') : '尚未验证';

export default function WeChatSetup({ accounts, api, onChanged, onOpenAccount }) {
  const [selected, setSelected] = useState(''), [setup, setSetup] = useState(null);
  const [appId, setAppId] = useState(''), [relayUrl, setRelayUrl] = useState(''), [secret, setSecret] = useState('');
  const [callbackUrl,setCallbackUrl]=useState(''),[serverCallback,setServerCallback]=useState(''),[serverRelay,setServerRelay]=useState('');
  const [showCallbackParameters,setShowCallbackParameters]=useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [checked, setChecked] = useState(false);
  const shops = accounts.filter(account => account.platform === 'wechat');
  async function run(work) { setBusy(true); setError(''); setNotice(''); try { await work(); } catch (error) { setError(error.message); } finally { setBusy(false); } }
  async function open(aid) {
    setSelected(aid); setSetup(null); setSecret(''); setChecked(false); setShowCallbackParameters(false);
    if (!aid) return;
    await run(async () => { const config = await api(`/wechat/${aid}/setup`, 'POST'); setSetup(config); setAppId(config.appId || shops.find(shop => shop.id === aid)?.external_id || ''); setRelayUrl(config.relayUrl);setCallbackUrl(config.callbackUrl);setServerCallback('');setServerRelay(''); });
  }
  async function update(operation, method = 'POST', body) {
    const config = await api(`/wechat/${selected}/${operation}`, method, body);
    setSetup(old => ({ ...old, ...config }));
    await onChanged(); return config;
  }
  function downloadEnvironment() {
    const url = URL.createObjectURL(new Blob([setup.gatewayEnv], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'wechat-gateway.env'; link.click(); URL.revokeObjectURL(url);
    setNotice('已导出 VPS 回调服务配置。请放到服务器的受保护目录；配置中不包含店铺 AppSecret。');
  }
  async function copy(value) { await navigator.clipboard.writeText(value); setNotice('已复制，请粘贴到微信小店对应的配置项。'); }
  return <section className="panel wechat-setup">
    <div className="panel-title"><h2>微信小店 · 自研客服对接</h2><span className="badge amber">先验证，再启用</span></div>
    <p className="training-note">回调服务接收微信消息，客服后台负责解密、AI 回复和人工接管。部署在云服务器后，由服务器持续接待；客服电脑打开工作台即可处理消息和接收提醒。已正常接待的店铺无需重新填写授权。</p>
    {!shops.length ? <p>先在下方登记“视频号 / 微信小店”账号，再配置连接。</p> : <label className="field"><span>选择店铺进行配置</span><select value={selected} disabled={busy} onChange={event => open(event.target.value)}><option value="">请选择店铺</option>{shops.map(shop => <option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>}
    {setup && <>
      <div className="wechat-connection-status">
        <span><strong>{setup.enabled ? '真实接待已启用' : '真实接待未启用'}</strong></span>
        <span>店铺凭据：{setup.credentialOk ? '验证通过' : '待验证'}</span><span>公网中继：{setup.relayOk ? '连通' : '待验证'}</span>
        <span>微信回调校验：{stamp(setup.callbackVerifiedAt)}</span><span>最近收消息：{stamp(setup.receivedAt)}</span><span>最近发消息：{stamp(setup.sentAt)}</span>
        <span>待发送 {setup.queued} 条 · 发送失败 {setup.failed} 条</span>
      </div>
      <div className="wechat-actions"><button type="button" className="button" disabled={busy||setup.enabled} onClick={()=>run(async()=>{
        const options=await api(`/wechat/${selected}/managed-options`,'POST');
        setRelayUrl(options.relayUrl);setCallbackUrl(options.callbackUrl);
        setNotice('已填写本服务器接入地址，尚未保存或启用。请依次：保存连接配置 → 验证凭据和中继 → 复制本店微信回调参数 → 由超级管理员在微信后台切换 → 完成收发消息测试。');
      })}>使用本服务器接入</button></div>
      <form className="training-form" onSubmit={event => { event.preventDefault(); run(async () => { const config=await update('config', 'PUT', { appId: appId.trim(), relayUrl: relayUrl.trim(), callbackUrl:callbackUrl.trim(), appSecret: secret.trim() }); setSecret(''); setNotice(config.hasSecret?'配置已加密保存，真实接待仍未启用。':'连接地址已保存，小店密钥尚未填写，真实接待保持关闭。'); }); }}>
        <div className="form-grid"><label className="field"><span>小店 AppID</span><input required value={appId} disabled={busy || setup.enabled} maxLength="18" onChange={event => setAppId(event.target.value)} placeholder="wx…" autoComplete="off"/></label>
        <label className="field"><span>加密中继地址</span><input type="url" required value={relayUrl} disabled={busy || setup.enabled} onChange={event => setRelayUrl(event.target.value)} placeholder="https://服务器IP:8443" autoComplete="off"/></label></div>
        <label className="field"><span>微信消息回调地址（80或443端口）</span><input type="url" required value={callbackUrl} disabled={busy||setup.enabled} onChange={event=>setCallbackUrl(event.target.value)} placeholder="http://服务器IP/wechat/callback" autoComplete="off"/></label>
        <p className="training-note">微信回调接收平台加密消息；公网中继使用HTTPS，可使用8443端口。“使用本服务器接入”会检查服务器是否已启用多店接收服务，再填写接入地址。选择后仍需保存和验证，已启用店铺请保持原配置。</p>
        <label className="field"><span>AppSecret{setup.hasSecret ? '（已保存；留空保留原值）' : '（直接在本机填写）'}</span><input type="password" value={secret} maxLength="128" disabled={busy || setup.enabled} onChange={event => setSecret(event.target.value)} autoComplete="new-password"/></label>
        <p className="training-note">AppSecret 使用当前 Windows 用户加密保存，不会发送到 VPS。若已有 ERP 等业务使用小店密钥，请先找回现有密钥；重置会影响使用旧密钥的服务。</p>
        <button className="button primary" disabled={busy || setup.enabled}>加密保存连接配置</button>
      </form>
      <details><summary>使用服务器生成的令牌</summary><p>服务器已生成令牌时，可在这里配对。本店消息解密密钥仍保存在本机。</p>
        <label className="field"><span>服务器回调 Token</span><input type="password" autoComplete="new-password" value={serverCallback} disabled={busy||setup.enabled} onChange={event=>setServerCallback(event.target.value)}/></label>
        <label className="field"><span>服务器中继访问令牌</span><input type="password" autoComplete="new-password" value={serverRelay} disabled={busy||setup.enabled} onChange={event=>setServerRelay(event.target.value)}/></label>
        <button type="button" className="button" disabled={busy||setup.enabled||!serverCallback||!serverRelay} onClick={()=>run(async()=>{await update('keys','PUT',{callbackToken:serverCallback.trim(),relayToken:serverRelay.trim()});setServerCallback('');setServerRelay('');setNotice('服务器令牌已在本机加密保存，请重新验证消息推送配置。');})}>加密保存服务器令牌</button>
      </details>
      <details><summary>部署回调服务与微信后台配置</summary>
        <p>先在 VPS 部署独立回调服务并配置 HTTPS，再将以下三项填到“服务市场 → 经营工具 → 自研 → 消息推送”。</p>
        <button type="button" className="button" aria-pressed={showCallbackParameters} onClick={()=>setShowCallbackParameters(value=>!value)}>{showCallbackParameters?'隐藏回调参数':'显示回调参数'}</button>
        {[['服务器地址', setup.callbackUrl], ['Token 令牌', setup.callbackToken], ['消息密钥 EncodingAESKey', setup.aesKey]].map(([label, value]) => <label className="field wechat-copy" key={label}><span>{label}</span><div><input readOnly autoComplete="off" type={label === '服务器地址'||showCallbackParameters ? 'text' : 'password'} value={value || ''}/><button type="button" className="button" disabled={!value || busy} onClick={() => run(() => copy(value))}>复制</button></div></label>)}
        <button className="button" type="button" disabled={busy} onClick={downloadEnvironment}>下载 VPS 专用配置</button>
        <p className="training-note">该文件包含中继访问令牌，请放在服务器受保护目录。公网回调与本地管理后台使用独立服务端口。</p>
      </details>
      <div className="wechat-actions"><button type="button" className="button" disabled={busy} onClick={() => run(async () => { await update('relay-check'); setNotice('公网中继连接正常。店铺凭据及微信消息推送需分别完成验证。'); })}>只验证公网中继</button><button type="button" className="button" disabled={busy} onClick={() => run(async () => { await update('check'); setNotice('已检查店铺凭据和中继连通性。回调校验需在微信小店后台提交消息推送配置后完成。'); })}>验证凭据和中继</button>
      <button type="button" className="button" disabled={busy} onClick={() => run(async () => { await update('sync'); setNotice('已拉取消息与连接状态。'); })}>拉取消息和刷新状态</button>
      <button type="button" className="button" onClick={() => onOpenAccount(shops.find(shop => shop.id === selected))}>进入这家店铺的客服消息</button></div>
      <div className="wechat-enable">
        {!setup.enabled && <><p><strong>正式启用前，先用备用或测试店铺完成收发消息和人工接管验证。</strong>微信小店切换到自研客服后，新增咨询将由此系统处理，原平台工作台将不再接待这些新增咨询。平台切换需要超级管理员授权。</p>
        <label><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)}/>我已完成测试，并确认由此系统接待这家店铺的新咨询</label></>}
        <button type="button" className={'button ' + (setup.enabled ? '' : 'primary')} disabled={busy || (!setup.enabled && (!checked || !setup.credentialOk || !setup.relayOk || !setup.callbackVerifiedAt))} onClick={() => run(async () => { const config = await update('enabled', 'POST', { enabled: !setup.enabled }); setNotice(config.enabled ? '已启用本机真实接待。平台侧仍需超级管理员完成自研客服切换。' : '本机已暂停真实接待，请确认平台侧有人继续处理新咨询。'); })}>{setup.enabled ? '暂停本机真实接待' : '启用本机真实接待'}</button>
      </div>
      {setup.error && <p className="training-error" role="alert">{setup.error}</p>}
    </>}
    {busy && <p role="status">正在处理连接配置…</p>}{notice && <p className="training-success" role="status">{notice}</p>}{error && <p className="training-error" role="alert">{error}</p>}
  </section>;
}
