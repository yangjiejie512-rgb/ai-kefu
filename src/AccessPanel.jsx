import React, { useCallback, useEffect, useRef, useState } from 'react';
import './access.css';
import AgentAvatar from './AgentAvatar.jsx';
import AgentAvatarEditor from './AgentAvatarEditor.jsx';
import CloudSetup from './CloudSetup.jsx';
import StorageHealth from './StorageHealth.jsx';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';

function LoginForm({ api, onDone, registerAllowed=false }) {
  const [username,setUsername]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState(''),[name,setName]=useState(''),[register,setRegister]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(event){event.preventDefault();if(busy)return;setBusy(true);setError('');try{if(register&&password!==confirm)throw Error('两次密码不一致。');await api(register?'/access/register':'/access/login','POST',register?{userId:username,displayName:name,password}:{username,password});setPassword('');setConfirm('');await onDone();}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <main className="access-login"><section className="panel"><div className="access-brand">AI客服</div><h1>{register?'员工注册':'登录工作台'}</h1><p>{register?'注册自己的唯一用户ID。收到超级管理员邀请并接受后，才能进入店铺。':'使用自己的用户ID登录，店铺资料仅对已加入人员开放。'}</p><form onSubmit={submit}><label className="field"><span>用户ID（登录账号）</span><input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} minLength="3" maxLength="40" required/><small>3至40位英文字母、数字、点、下划线或短横线；不能重复注册。</small></label>{register&&<label className="field"><span>昵称（店内显示）</span><input value={name} onChange={e=>setName(e.target.value)} maxLength="80"/></label>}<label className="field"><span>密码</span><input type="password" autoComplete={register?'new-password':'current-password'} value={password} onChange={e=>setPassword(e.target.value)} minLength={register?12:undefined} maxLength="256" required/>{register&&<small>12至128个字符。</small>}</label>{register&&<label className="field"><span>确认密码</span><input type="password" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} minLength="12" maxLength="256" required/></label>}{error&&<p className="access-error" role="alert">{error}</p>}<button className="button primary" disabled={busy||!username.trim()||!password}>{busy?'正在处理…':register?'注册并等待邀请':'登录'}</button></form>{registerAllowed&&<button type="button" className="access-mode-switch" disabled={busy} onClick={()=>{setRegister(value=>!value);setPassword('');setConfirm('');setError('');}}>{register?'已有账号，返回登录':'员工注册账号'}</button>}</section></main>;
}

function MembershipGate({api,status,onDone}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false);
  const invited=status.membership?.status==='invited',userId=status.user?.userId||status.user?.username;
  async function act(path){setBusy(true);setError('');try{await api(path,'POST',{});await onDone();}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <main className="access-login"><section className="panel"><div className="access-brand">AI客服 · 员工账户</div><h1>{invited?'收到店铺邀请':'等待店铺邀请'}</h1><p>当前用户：{status.user?.displayName||userId}</p><div className="access-user-id"><small>将此用户ID交给超级管理员</small><strong>{userId}</strong><button type="button" className="button" onClick={async()=>{try{await navigator.clipboard.writeText(userId);setCopied(true);}catch{setError('无法自动复制，请手动选择上方用户ID。');}}}>{copied?'已复制':'复制用户ID'}</button></div><p>{invited?'超级管理员已邀请你共同管理此店铺。接受后可查看共享会话并参与客服接待。':status.membership?.status==='revoked'?'你的店铺权限已被撤销。如需重新加入，请联系超级管理员。':'注册完成。超级管理员邀请此用户ID后，你才能加入店铺；此页会自动更新邀请状态。'}</p>{error&&<p role="alert" className="access-error">{error}</p>}<div className="access-invitation-actions">{invited&&<button type="button" className="button primary" disabled={busy} onClick={()=>act('/access/invitations/accept')}>接受邀请并进入店铺</button>}<button type="button" className="button" disabled={busy} onClick={()=>onDone().catch(e=>setError(e.message))}>刷新邀请</button><button type="button" className="button" disabled={busy} onClick={()=>act('/access/logout')}>退出登录</button></div></section></main>;
}

// Root API client should dispatch this event on a 401, rather than retrying a write.
export function AccessGate({ api, children, onAccessChange, reloadKey = 0 }) {
  const [status, setStatus] = useState(null), [error, setError] = useState('');
  const onAccessRef=useRef(onAccessChange);onAccessRef.current=onAccessChange;
  const reload = useCallback(async () => { const value = await api('/access/status'); setStatus(value); setError(''); onAccessRef.current?.(value); return value; }, [api]);
  useEffect(() => { let active = true; reload().catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [reload, reloadKey]);
  useEffect(() => { const expired = () => setStatus(previous => ({ ...(previous || {}), configured: true, user: null })); window.addEventListener('zhiyu-auth-required', expired); return () => window.removeEventListener('zhiyu-auth-required', expired); }, []);
  useEffect(()=>{if(!status?.configured||!status?.user)return;let active=true,inFlight=false;const check=async()=>{if(inFlight)return;inFlight=true;try{const value=await api('/access/status');if(active){setStatus(value);onAccessRef.current?.(value);}}catch{}finally{inFlight=false;}};const timer=setInterval(check,3000);window.addEventListener('zhiyu-membership-changed',check);return()=>{active=false;clearInterval(timer);window.removeEventListener('zhiyu-membership-changed',check);};},[api,status?.configured,status?.user?.id]);
  if (!status) return <main className="access-login"><section className="panel"><h1>正在连接客服后台</h1>{error ? <><p className="access-error" role="alert">{error}</p><button className="button" onClick={() => reload().catch(e => setError(e.message))}>重试连接</button></> : <p role="status">正在检查登录状态…</p>}</section></main>;
  if(!status.configured&&status.setupMode==='protected-remote')return <CloudSetup api={api} onDone={reload}/>;
  if (status.configured && !status.user) return <LoginForm api={api} onDone={reload} registerAllowed={status.registerAllowed}/>;
  if(status.configured&&status.user&&status.storeAccess===false)return <MembershipGate api={api} status={status} onDone={reload}/>;
  return typeof children === 'function' ? children({ status, reload }) : children;
}


function NicknameEditor({api,user,disabled=false,onChanged}){
  const [value,setValue]=useState(user?.displayName||''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  useEffect(()=>{setValue(user?.displayName||'');setError('');},[user?.id,user?.displayName]);
  async function save(event){
    event.preventDefault();if(saving||disabled)return;setSaving(true);setError('');
    try{await api('/access/users/'+encodeURIComponent(user.id)+'/profile','PUT',{displayName:value});await onChanged?.();}
    catch(e){setError(e.message);}finally{setSaving(false);}
  }
  return <form className="access-nickname-form" onSubmit={save}><label className="field"><span>昵称（全店同事可见）</span><input aria-label={(user?.displayName||user?.username||'我的')+'的昵称'} value={value} onChange={event=>setValue(event.target.value)} maxLength="80" required disabled={disabled||saving}/></label><button type="submit" className="button" disabled={disabled||saving||!value.trim()||value.trim()===user?.displayName}>{saving?'保存中…':'保存昵称'}</button>{error&&<p className="access-error" role="alert">{error}</p>}</form>;
}

export default function AccessPanel({ api, status: suppliedStatus, agents = [], onChanged = () => {} }) {
  const [status, setStatus] = useState(suppliedStatus || null), [users, setUsers] = useState([]), [releases, setReleases] = useState([]);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const [username, setUsername] = useState(''), [name, setName] = useState(''), [initialPassword, setInitialPassword] = useState('');
  const [inviteId,setInviteId]=useState(''),[pendingDelete,setPendingDelete]=useState(null);
  const deleteDialog=useRef(null);
  useOutsideDismiss({ref:deleteDialog,enabled:!!pendingDelete,disabled:busy,onDismiss:()=>setPendingDelete(null)});
  const [currentPassword, setCurrentPassword] = useState(''), [newPassword, setNewPassword] = useState('');
  const [version, setVersion] = useState(''), [notes, setNotes] = useState(''), [artifactSha, setArtifactSha] = useState(''), [releaseFiles, setReleaseFiles] = useState([]), [releaseFilename, setReleaseFilename] = useState('');
  async function reload() {
    const next = await api('/access/status'); setStatus(next);
    if (next.user) {
      setReleases(await api('/access/releases'));
      if (next.user.role === 'owner') setUsers(await api('/access/users?includeDeleted=1')); else setUsers([]);
    } else { setUsers([]); setReleases([]); }
    await onChanged(next); return next;
  }
  useEffect(() => { reload().catch(e => setError(e.message)); }, [api]);
  useEffect(() => { if (suppliedStatus) setStatus(suppliedStatus); }, [suppliedStatus]);
  useEffect(()=>{if(status?.user?.role!=='owner')return;let active=true,inFlight=false;const timer=setInterval(async()=>{if(inFlight)return;inFlight=true;try{const rows=await api('/access/users?includeDeleted=1');if(active)setUsers(rows);}catch{}finally{inFlight=false;}},3000);return()=>{active=false;clearInterval(timer);};},[api,status?.user?.id,status?.user?.role]);
  async function action(operation, success) {
    setBusy(true); setError(''); setMessage('');
    try { await operation(); await reload(); setMessage(success); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function setup(event) {
    event.preventDefault(); await action(async () => { await api('/access/setup', 'POST', { setupToken: status.setupToken, username, displayName: name, password: initialPassword }); setUsername(''); setName(''); setInitialPassword(''); }, '店主账号已建立；以后需要登录才能进入后台。');
  }
  async function inviteUser(event){event.preventDefault();await action(async()=>{await api('/access/invitations','POST',{userId:inviteId.trim()});setInviteId('');},'邀请已发出，员工接受后才能进入店铺。');}
  async function changePassword(event) {
    event.preventDefault(); await action(async () => { await api('/access/password', 'POST', { currentPassword, newPassword }); setCurrentPassword(''); setNewPassword(''); }, '密码已更改，其他设备上的登录已退出。');
  }
  async function selectArtifact(event) {
    const file = event.target.files?.[0]; if (!file) return; setBusy(true); setError('');
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error('此入口只计算100MB以内发布包的校验值。');
      if (!globalThis.crypto?.subtle) throw new Error('当前浏览器不能计算文件校验值，请在HTTPS或本机地址使用新版浏览器。');
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      setArtifactSha(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')); setReleaseFilename(file.name);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function selectManifest(event) {
    const file = event.target.files?.[0]; if (!file) return; setError('');
    try { if (file.size > 2 * 1024 * 1024) throw Error('清单请控制在2MB以内。'); const value = JSON.parse(await file.text()); if (!Array.isArray(value.files)) throw Error('请提供含files数组的应用发布清单。'); setReleaseFiles(value.files); }
    catch (e) { setReleaseFiles([]); setError(e.message); }
  }
  async function registerRelease(event) {
    event.preventDefault(); await action(async () => { await api('/access/releases', 'POST', { version, notes, artifactSha256: artifactSha, files: releaseFiles }); setVersion(''); setNotes(''); setArtifactSha(''); setReleaseFilename(''); setReleaseFiles([]); }, '版本记录已登记。实际服务版本须由店主部署后更新。');
  }
  async function deleteAccount(){
    const target=pendingDelete;if(!target||busy)return;
    await action(async()=>{await api('/access/users/'+encodeURIComponent(target.id),'DELETE');setPendingDelete(null);},'子账号已删除，已退出登录；待接待会话已释放，历史聊天和署名保留。');
  }
  const activeUsers=users.filter(user=>!user.deleted),deletedUsers=users.filter(user=>user.deleted);
  const avatarFor=user=>agents.find(agent=>agent.id===user?.id)?.avatar||null;
  const fields = <><label className="field"><span>登录账号</span><input value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" required minLength="3" maxLength="40" placeholder="英文或数字，至少3位" /></label><label className="field"><span>昵称（店内显示）</span><input value={name} onChange={e => setName(e.target.value)} autoComplete="off" maxLength="80" /></label><label className="field"><span>初始密码</span><input type="password" autoComplete="new-password" value={initialPassword} onChange={e => setInitialPassword(e.target.value)} minLength="12" maxLength="256" required /><small>12至128个字符；密码不会显示在账号列表或交接包里。</small></label></>;
  return <div className="access-workspace">
    {status?.user?.role==='owner'&&<StorageHealth api={api}/>}
    {pendingDelete&&<div className="access-confirm-backdrop"><section ref={deleteDialog} className="access-confirm panel" role="alertdialog" aria-modal="true" aria-labelledby="delete-account-title"><h2 id="delete-account-title">删除子账号“{pendingDelete.displayName}”</h2><p>用户ID：{pendingDelete.userId||pendingDelete.username}</p><p>该账号会立即退出登录并失去店铺权限，未结束的接待会话会释放到待分配。历史聊天、头像和署名保留；误删后可在“已删除子账号”中恢复。</p><div><button type="button" className="button" disabled={busy} onClick={()=>setPendingDelete(null)}>取消</button><button type="button" className="button danger" disabled={busy} onClick={deleteAccount}>{busy?'删除中…':'确认删除子账号'}</button></div>{error&&<p className="access-error" role="alert">{error}</p>}</section></div>}
    {error && <p className="access-error" role="alert">{error}</p>}{message && <p className="access-success" role="status">{message}</p>}
    {!status ? <section className="panel"><p>正在读取账号设置…</p></section> : !status.configured ? <section className="panel"><h2>建立店主账号</h2><p className="access-note">当前保留本机使用方式。设置后，你和同事都需各自登录；只有店主能管理资料、接入配置和发布记录。</p>{status.setupAllowed ? <form onSubmit={setup} className="access-form">{fields}<button className="button primary" disabled={busy}>建立店主账号并登录</button></form> : <p>请在运行服务的电脑上，通过本机地址完成首次设置。</p>}<p className="access-note">同事共用的公网地址尚需部署服务器和HTTPS。不会因为建立账号就自动开放这台电脑。</p></section> : <>
      <section className="panel"><div className="panel-title"><h2>当前登录</h2><button className="button" disabled={busy} onClick={() => action(() => api('/access/logout', 'POST'), '已退出登录。')}>退出登录</button></div><div className="access-own-identity"><AgentAvatar api={api} userId={status.user?.id} name={status.user?.displayName||status.user?.username} avatar={avatarFor(status.user)} size={44}/><p>{status.user?.displayName} · {status.user?.username} · {status.user?.role === 'owner' ? '店主 · 唯一发布者' : '客服'}</p></div><NicknameEditor api={api} user={status.user} onChanged={reload} disabled={busy}/><AgentAvatarEditor api={api} user={status.user} avatar={avatarFor(status.user)} onChanged={reload} disabled={busy} showPreview={false}/><p className="access-note">昵称和工作头像会同步显示给管理此店铺的所有同事，包括负责人和共享操作记录。</p><p className="access-note">所有人连接同一套后台和聊天记录；客服账号可接管和回复买家，资料审核、配置和发布由店主管理。</p></section>
      {status.user?.role==='owner'&&<section className="panel"><h2>邀请员工加入店铺</h2><p className="access-note">员工先自行注册，将唯一用户ID交给你。只有超级管理员能发出邀请；员工接受后，才可查看和管理店铺。</p><form className="access-invite-form" onSubmit={inviteUser}><label className="field"><span>已注册的用户ID</span><input value={inviteId} onChange={e=>setInviteId(e.target.value)} maxLength="40" required autoComplete="off" placeholder="例如 staff_xiaolin"/></label><button className="button primary" disabled={busy||!inviteId.trim()}>发送店铺邀请</button></form><div className="access-users">{activeUsers.map(user=><article key={user.id}><div className="access-user-identity"><AgentAvatar api={api} userId={user.id} name={user.displayName||user.username} avatar={avatarFor(user)} size={36}/><span><strong>{user.displayName}</strong><small>用户ID：{user.userId||user.username} · {user.role==='owner'?'超级管理员':user.disabled?'账号已停用':({pending:'等待邀请',invited:'邀请待接受',active:'已加入店铺',revoked:'已撤销店铺权限'})[user.membership?.status]||'待核对'}</small></span></div>{user.role!=='owner'&&<div>{!user.disabled&&['pending','revoked'].includes(user.membership?.status)&&<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api('/access/invitations','POST',{userId:user.userId||user.username}),'邀请已发出，等待员工接受。')}>邀请加入</button>}{['invited','active'].includes(user.membership?.status)&&<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api('/access/invitations/'+encodeURIComponent(user.id)+'/revoke','POST',{}),'店铺邀请或权限已撤销。')}>{user.membership?.status==='invited'?'取消邀请':'移出店铺'}</button>}<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api('/access/users/'+encodeURIComponent(user.id)+'/revoke','POST',{disabled:!user.disabled}),user.disabled?'账号已恢复，店铺权限以邀请状态为准。':'账号已停用，所有登录已退出。')}>{user.disabled?'恢复账号':'停用账号'}</button><button type="button" className="button danger" disabled={busy} onClick={()=>setPendingDelete(user)}>删除子账号</button>{!user.disabled&&<button type="button" className="button" disabled={busy} onClick={()=>action(()=>api('/access/users/'+encodeURIComponent(user.id)+'/revoke','POST',{disabled:false}),'已退出该账号的所有设备。')}>退出所有设备</button>}</div>}{user.id!==status.user.id&&<details className="access-person-settings"><summary>设置昵称与头像</summary><NicknameEditor api={api} user={user} onChanged={reload} disabled={busy}/>{!user.disabled&&user.membership?.status==='active'&&<AgentAvatarEditor api={api} user={user} avatar={avatarFor(user)} onChanged={reload} disabled={busy} showPreview={false} compact/>}</details>}</article>)}</div>{deletedUsers.length>0&&<details className="access-deleted-users"><summary>已删除子账号（{deletedUsers.length}）</summary><p className="access-note">历史聊天、昵称和用户ID仍保留。恢复后需要重新邀请加入店铺。</p><div className="access-users">{deletedUsers.map(user=><article key={user.id}><span><strong>{user.displayName}</strong><small>用户ID：{user.userId||user.username} · 已删除</small></span><button type="button" className="button" disabled={busy} onClick={()=>action(()=>api('/access/users/'+encodeURIComponent(user.id)+'/restore','POST',{}),'子账号已恢复，请重新邀请员工加入店铺。')}>恢复子账号</button></article>)}</div></details>}</section>}
      <section className="panel"><h2>修改自己的密码</h2><form className="access-form" onSubmit={changePassword}><label className="field"><span>当前密码</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} required /></label><label className="field"><span>新密码</span><input type="password" autoComplete="new-password" value={newPassword} onChange={e => setNewPassword(e.target.value)} minLength="12" maxLength="256" required /></label><button className="button" disabled={busy}>保存新密码</button></form></section>
    </>}
    <section className="panel"><h2>版本与统一更新</h2><p>当前程序版本：<strong>{status?.currentVersion || '0.1.0'}</strong></p><p className="access-note">使用同一后台时，店主更新服务器一次，同事重新加载页面即可使用新版。以下入口登记版本与校验值，不会下载或执行更新程序。</p>{status?.user?.role === 'owner' && <details><summary>登记应用发布版本（仅店主）</summary><form className="access-form" onSubmit={registerRelease}><label className="field"><span>版本号</span><input value={version} onChange={e => setVersion(e.target.value)} placeholder="1.0.0" required maxLength="60" /></label><label className="field"><span>更新说明</span><textarea rows="4" value={notes} onChange={e => setNotes(e.target.value)} required maxLength="4000" /></label><label className="field"><span>应用发布包（仅计算校验，不上传）</span><input type="file" accept=".zip,.tar,.gz" onChange={selectArtifact} disabled={busy} />{releaseFilename && <small>{releaseFilename}</small>}</label><label className="field"><span>发布包SHA256</span><input value={artifactSha} onChange={e => setArtifactSha(e.target.value)} required maxLength="64" spellCheck="false" /></label><label className="field"><span>应用文件清单（可选）</span><input type="file" accept=".json" onChange={selectManifest} disabled={busy} /><small>只接收应用文件清单；密钥、登录态和客户数据库不属于通用更新包。已选择{releaseFiles.length}项。</small></label><button className="button primary" disabled={busy || !artifactSha || !version || !notes.trim()}>登记版本记录</button></form></details>}{releases.length > 0 && <div className="access-releases">{releases.map(release => <article key={release.id}><strong>{release.version}</strong><small>{new Date(release.createdAt).toLocaleString('zh-CN')}</small><p>{release.notes}</p><code>{release.artifactSha256}</code></article>)}</div>}</section>
  </div>;
}
