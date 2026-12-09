import React, { useState } from 'react';
import { BookOpen, ChevronRight, Globe, Network, Plus, Store } from 'lucide-react';
import './knowledge-directory.css';

export const ROOT_KNOWLEDGE_SCOPE = { level: 'root', platform: '', accountId: '' };
const globalScope = { level: 'global', platform: '', accountId: '' };
const channelScope = platform => ({ level: 'channel', platform, accountId: '' });
const commonScope = platform => ({ level: 'channel-common', platform, accountId: '' });
const accountScope = account => ({ level: 'account', platform: account.platform, accountId: account.id });

function entryScope(entry, accounts) {
  if (entry.account_id) {
    const account = accounts.find(row => row.id === entry.account_id);
    return { scopeType: 'account', platformId: account?.platform || entry.platform_id || '', accountId: entry.account_id };
  }
  if (entry.platform_id) return { scopeType: 'platform', platformId: entry.platform_id, accountId: '' };
  return { scopeType: 'global', platformId: '', accountId: '' };
}

export function knowledgeCreationScope(scope = ROOT_KNOWLEDGE_SCOPE) {
  if (scope.level === 'account') return { scopeType: 'account', platformId: scope.platform || '', accountId: scope.accountId || '' };
  if (['channel','channel-common'].includes(scope.level)) return { scopeType: 'platform', platformId: scope.platform || '', accountId: '' };
  return { scopeType: 'global', platformId: '', accountId: '' };
}

function entriesAtScope(data, scope) {
  return data.knowledge.filter(entry => {
    const own = entryScope(entry,data.accounts);
    if (scope.level === 'global') return own.scopeType === 'global';
    if (scope.level === 'channel-common') return own.scopeType === 'global' || (own.scopeType === 'platform' && own.platformId === scope.platform);
    if (scope.level === 'account') return own.scopeType === 'global' || (own.scopeType === 'platform' && own.platformId === scope.platform) || (own.scopeType === 'account' && own.accountId === scope.accountId && own.platformId === scope.platform);
    return false;
  });
}

export function KnowledgeScopeBadge({ entry, accounts = [], channels = [], currentScope }) {
  const scope = entryScope(entry,accounts);
  const channel = channels.find(row => row.id === scope.platformId);
  const account = accounts.find(row => row.id === scope.accountId);
  const inherited = currentScope && ((currentScope.level === 'account' && scope.scopeType !== 'account') || (currentScope.level === 'channel-common' && scope.scopeType === 'global'));
  const label = scope.scopeType === 'account' ? account?.name || '指定店铺账号' : scope.scopeType === 'platform' ? (channel?.name || '指定渠道') + '通用' : '公司通用';
  return <span className={'knowledge-scope-badge '+(inherited?'inherited':'')} title={scope.scopeType === 'global'?'供所有渠道和账号共同使用':scope.scopeType === 'platform'?'仅供本渠道的账号共同使用':'仅供这个店铺账号使用'}>{inherited?'继承 · ':''}{label}</span>;
}

// FormData-compatible fields. Existing scope always wins over the directory
// selection when editing; changing a title must never turn a shop entry global.
export function KnowledgeScopeFields({ entry, scope, accounts = [], channels = [] }) {
  const initial = entry?.id ? entryScope(entry,accounts) : scope?.level ? knowledgeCreationScope(scope) : scope || knowledgeCreationScope();
  const [scopeType,setType] = useState(initial.scopeType || 'global');
  const [platformId,setPlatform] = useState(initial.platformId || '');
  const [accountId,setAccount] = useState(initial.accountId || '');
  const available = accounts.filter(account => account.platform === platformId);
  const selectedAccount = accounts.find(account => account.id === accountId);
  function changeType(value) {
    setType(value);
    if (value === 'account' && !platformId && selectedAccount) setPlatform(selectedAccount.platform);
  }
  return <section className="knowledge-scope-fields">
    <div className="form-grid">
      <label className="field"><span>知识适用范围</span><select name="scopeType" value={scopeType} onChange={event=>changeType(event.target.value)}>
        <option value="global">公司通用 · 所有渠道和账号</option><option value="platform">渠道通用 · 本渠道所有账号</option><option value="account">指定店铺账号</option>
      </select></label>
      {scopeType !== 'global' ? <label className="field"><span>适用渠道</span><select name="platformId" required value={platformId} onChange={event=>{setPlatform(event.target.value);setAccount('');}}>
        <option value="">请选择渠道</option>{channels.map(channel=><option key={channel.id} value={channel.id}>{channel.name}</option>)}
      </select></label> : <input type="hidden" name="platformId" value=""/>}
    </div>
    {scopeType === 'account' ? <label className="field"><span>店铺 / 子账号</span><select name="accountId" required value={accountId} onChange={event=>setAccount(event.target.value)}>
      <option value="">请选择本渠道的店铺账号</option>{available.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}
      {accountId&&!available.some(account=>account.id===accountId)&&<option value={accountId}>原账号不可用，请重新选择</option>}
    </select></label> : <input type="hidden" name="accountId" value=""/>}
    <p className="knowledge-directory-note">{scopeType==='global'?'公司通用资料会供所有渠道使用，请确认内容适用于所有店铺。':scopeType==='platform'?'本渠道的店铺账号共同使用这条资料，其他渠道不会引用。':'这条资料仅供所选店铺账号使用；公司通用和渠道通用资料仍可继承使用。'}</p>
  </section>;
}

export default function KnowledgeDirectory({ data, scope = ROOT_KNOWLEDGE_SCOPE, onScope, onCreate, children }) {
  const channel = data.channels.find(row => row.id === scope.platform);
  const account = data.accounts.find(row => row.id === scope.accountId);
  const globalEntries = data.knowledge.filter(row=>entryScope(row,data.accounts).scopeType==='global');
  const channelEntries = platform => data.knowledge.filter(row=>{const own=entryScope(row,data.accounts);return own.scopeType==='platform'&&own.platformId===platform;});
  const accountEntries = id => data.knowledge.filter(row=>row.account_id===id);
  const breadcrumbs = <nav className="knowledge-breadcrumbs" aria-label="商品知识位置">
    <button type="button" onClick={()=>onScope({...ROOT_KNOWLEDGE_SCOPE})}>全部渠道</button>
    {scope.level==='global'&&<><ChevronRight size={14}/><strong>公司通用</strong></>}
    {scope.platform&&<><ChevronRight size={14}/><button type="button" onClick={()=>onScope(channelScope(scope.platform))}>{channel?.name || '原渠道'}</button></>}
    {scope.level==='channel-common'&&<><ChevronRight size={14}/><strong>渠道通用</strong></>}
    {scope.level==='account'&&<><ChevronRight size={14}/><strong>{account?.name || '原账号不可用'}</strong></>}
  </nav>;
  function card({ key, icon: Icon, title, detail, count, next, inherit }) {
    return <button key={key} type="button" className="knowledge-directory-card" onClick={()=>onScope(next)}>
      <Icon size={22}/><strong>{title}</strong><small>{detail}</small><span>{count} 条专属资料</span>{inherit&&<small>{inherit}</small>}<span className="knowledge-card-link">查看知识 <ChevronRight size={15}/></span>
    </button>;
  }
  if (scope.level==='root') return <section className="panel knowledge-directory">
    <div className="panel-title"><h2>选择知识渠道</h2><span className="badge">渠道 → 通用知识 / 店铺账号</span></div>
    <p className="knowledge-directory-note">公司通用供全部渠道使用；渠道通用供本渠道所有账号使用；店铺资料仅供对应账号使用。</p>
    <div className="knowledge-directory-grid">
      {card({key:'global',icon:Globe,title:'公司通用知识',detail:'所有渠道和店铺账号共同使用',count:globalEntries.length,next:globalScope})}
      {data.channels.map(channel=>{const accounts=data.accounts.filter(row=>row.platform===channel.id);return card({key:channel.id,icon:Network,title:channel.name,detail:accounts.length+' 个店铺账号 · '+channelEntries(channel.id).length+' 条渠道通用',count:channelEntries(channel.id).length+accounts.reduce((sum,row)=>sum+accountEntries(row.id).length,0),next:channelScope(channel.id)});})}
    </div>
  </section>;
  if (scope.level==='channel') {
    const accounts = data.accounts.filter(row=>row.platform===scope.platform);
    return <section className="panel knowledge-directory">{breadcrumbs}<div className="panel-title"><h2>{channel?.name || '渠道'} · 商品知识</h2><BookOpen size={20}/></div>
      <p className="knowledge-directory-note">先选择本渠道通用知识，或进入某个店铺 / 子账号。账号沿用“渠道接入”中的登记。</p>
      <div className="knowledge-directory-grid">
        {card({key:'common',icon:Globe,title:'本渠道通用知识',detail:'本渠道所有账号共同使用',count:channelEntries(scope.platform).length,next:commonScope(scope.platform),inherit:'另继承公司通用 '+globalEntries.length+' 条'})}
        {accounts.map(account=>card({key:account.id,icon:Store,title:account.name,detail:account.external_id||'店铺 / 子账号',count:accountEntries(account.id).length,next:accountScope(account),inherit:'另继承公司通用 '+globalEntries.length+' 条、渠道通用 '+channelEntries(scope.platform).length+' 条'}))}
      </div>{!accounts.length&&<p className="knowledge-directory-note">此渠道尚未登记店铺账号，可先维护渠道通用资料，再到“渠道接入”添加账号。</p>}
    </section>;
  }
  const valid = scope.level==='global' || (scope.level==='channel-common' && !!channel) || (scope.level==='account' && account?.platform===scope.platform);
  if (!valid) return <section className="panel knowledge-directory">{breadcrumbs}<p>这个知识目录已不可用，请返回选择有效的渠道和账号。</p></section>;
  const visible = entriesAtScope(data,scope);
  const ownScope = knowledgeCreationScope(scope);
  const direct = visible.filter(row=>{const own=entryScope(row,data.accounts);return own.scopeType===ownScope.scopeType&&(own.scopeType==='global'||own.scopeType==='platform'&&own.platformId===ownScope.platformId||own.scopeType==='account'&&own.accountId===ownScope.accountId);});
  const inheritedCount = visible.length-direct.length;
  const title = scope.level==='global'?'公司通用知识':scope.level==='channel-common'?(channel.name+' · 渠道通用知识'):(account.name+' · 商品知识');
  const scopedData = {...data,knowledge:visible,knowledgeScope:scope};
  return <div className="knowledge-directory-workspace"><section className="panel knowledge-directory-location">{breadcrumbs}<div className="knowledge-location-row"><div><h2>{title}</h2><p>{direct.length} 条专属资料{inheritedCount?' · 继承 '+inheritedCount+' 条公司 / 渠道通用资料':''}</p></div>{onCreate&&<button type="button" className="button primary" onClick={()=>onCreate(ownScope)}><Plus size={16}/>在此新增知识</button>}</div>
    {inheritedCount>0&&<p className="knowledge-directory-note">卡片会标明资料来源。编辑继承资料会影响其原适用范围，保存时会保留原范围。</p>}
  </section>{typeof children==='function'?children({data:scopedData,creationScope:ownScope,inheritedCount}):children}</div>;
}
