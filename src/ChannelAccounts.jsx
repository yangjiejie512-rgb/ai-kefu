import React,{useState} from 'react';
import './training.css';
import WeChatSetup from './WeChatSetup.jsx';
import KuaimaiSetup from './KuaimaiSetup.jsx';
import KuaimaiInventorySetup from './KuaimaiInventorySetup.jsx';

export default function ChannelAccounts({channels,accounts,api,onChanged,initialPlatform='douyin',onOpenAccount}){
  const [platform,setPlatform]=useState(initialPlatform);
  const [name,setName]=useState(''),[externalId,setExternalId]=useState(''),[notes,setNotes]=useState('');
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  async function save(event){
    event.preventDefault();setBusy(true);setError('');setMessage('');
    try{
      await api('/accounts','POST',{platform,name,externalId,notes});
      setName('');setExternalId('');setNotes('');
      await onChanged();
      setMessage('店铺已登记，可用于训练样本归属。下一步需验证平台授权与消息权限。');
    }catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  return <div className="training-workspace">
    <KuaimaiSetup api={api}/>
    <KuaimaiInventorySetup api={api} accounts={accounts}/>
    <WeChatSetup accounts={accounts} api={api} onChanged={onChanged} onOpenAccount={onOpenAccount}/>
    <section className="panel">
      <div className="panel-title"><h2>店铺客服渠道</h2><span className="badge amber">真实收发待授权验证</span></div>
      <p className="training-note">这些店铺共用客服工作台。每家店铺需要完成应用权限、消息接收、回复发送和人工接管验证后，才能开始真实接待。</p>
      <div className="channel-grid">{channels.map(channel=><article className="channel-card" key={channel.id}>
        <h3>{channel.name}</h3>
        <p>{channel.note}</p>
        <span className="badge amber">待授权与接入验证</span>
        <div className="channel-links"><a href={channel.url} target="_blank" rel="noreferrer">平台后台</a><a href={channel.documentation} target="_blank" rel="noreferrer">官方文档</a></div>
        {accounts.filter(account=>account.platform===channel.id).map(account=><button type="button" className="channel-account channel-account-button" key={account.id} onClick={()=>onOpenAccount(account)}><strong>{account.name}</strong><small>{account.external_id||'平台店铺编号待补充'}</small><span>进入客服消息 →</span><small>消息收发、人工接管待验证</small></button>)}
      </article>)}</div>
    </section>
    <section className="panel">
      <div className="panel-title"><h2>登记店铺账号</h2></div>
      <form className="training-form" onSubmit={save}>
        <div className="form-grid">
          <label className="field"><span>平台</span><select value={platform} onChange={event=>setPlatform(event.target.value)}>{channels.map(channel=><option value={channel.id} key={channel.id}>{channel.name}</option>)}</select></label>
          <label className="field"><span>店铺名称</span><input required maxLength="80" value={name} onChange={event=>setName(event.target.value)}/></label>
        </div>
        <label className="field"><span>平台店铺编号（可稍后补充）</span><input maxLength="100" value={externalId} onChange={event=>setExternalId(event.target.value)}/></label>
        <label className="field"><span>接入进度或备注</span><textarea rows="3" maxLength="1000" value={notes} onChange={event=>setNotes(event.target.value)} placeholder="例如：应用审核中；客服消息权限待申请"/></label>
        <button className="button primary" disabled={busy}>{busy?'正在登记…':'保存店铺'}</button>
      </form>
      {message&&<p className="training-success" role="status">{message}</p>}
      {error&&<p className="training-error" role="alert">{error}</p>}
    </section>
  </div>;
}
