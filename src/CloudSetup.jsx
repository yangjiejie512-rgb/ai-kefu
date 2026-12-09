import React,{useState}from'react';

export default function CloudSetup({api,onDone}){
  const[code,setCode]=useState(''),[username,setUsername]=useState(''),[name,setName]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(event){
    event.preventDefault();if(busy)return;setError('');
    if(password!==confirm){setError('两次密码不一致。');return;}
    setBusy(true);
    try{await api('/access/setup','POST',{setupToken:code.trim(),username,displayName:name,password});setPassword('');setConfirm('');setCode('');await onDone();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <main className="access-login cloud-setup"><section className="panel"><div className="access-brand">AI客服</div><h1>初始化超级管理员</h1><p>首次部署由服务器管理员提供初始化口令。完成后，你可以配置模型、店铺并邀请员工共同接待。</p><form onSubmit={submit}>
    <label className="field"><span>服务器初始化口令</span><input type="password" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" required minLength="43" maxLength="43"/><small>仅首次初始化使用；请勿把口令发给普通员工。</small></label>
    <label className="field"><span>超级管理员用户ID</span><input value={username} onChange={e=>setUsername(e.target.value)} autoComplete="username" required minLength="3" maxLength="40"/><small>3至40位英文字母、数字、点、下划线或短横线。</small></label>
    <label className="field"><span>管理员昵称</span><input value={name} onChange={e=>setName(e.target.value)} maxLength="80"/></label>
    <label className="field"><span>设置密码</span><input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="new-password" required minLength="12" maxLength="128"/></label>
    <label className="field"><span>确认密码</span><input type="password" value={confirm} onChange={e=>setConfirm(e.target.value)} autoComplete="new-password" required minLength="12" maxLength="128"/></label>
    {error&&<p className="access-error" role="alert">{error}</p>}<button className="button primary" disabled={busy||!username.trim()||!code||!password}>{busy?'正在建立账号…':'建立超级管理员并登录'}</button>
  </form><p className="access-note">已有后台数据会保留原管理员；该入口不能覆盖已有账号。员工需在初始化完成后注册，由你邀请加入。</p></section></main>;
}
