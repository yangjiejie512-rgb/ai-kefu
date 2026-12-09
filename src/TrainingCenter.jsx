import React,{useEffect,useRef,useState} from 'react';
import './training.css';
import ReplyActionEditor from './ReplyActionEditor.jsx';
import {ChatImages,ChatText} from './ChatMedia.jsx';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import TrainingCoach from './TrainingCoach.jsx';
import TrainingRepair from './TrainingRepair.jsx';
import CodeRepair from './CodeRepair.jsx';
import MessageProductCards from './MessageProductCards.jsx';
import HumanLearning from './HumanLearning.jsx';

const statusNames={draft:'待审核',approved:'已启用',paused:'已暂停'};
const scopeName=(accounts,id)=>accounts.find(account=>account.id===id)?.name||'公司通用';

function ScopeFields({accounts,products,accountId,productId,onAccount,onProduct}){
  return <div className="form-grid">
    <label className="field"><span>适用店铺</span><select value={accountId} onChange={event=>onAccount(event.target.value)}><option value="">公司通用 · 所有店铺</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
    <label className="field"><span>适用商品</span><select value={productId} onChange={event=>onProduct(event.target.value)}><option value="">全店通用问题</option>{productId&&!products.some(product=>product.id===productId)&&<option value={productId}>原商品已归档</option>}{products.map(product=><option key={product.id} value={product.id}>{product.title}</option>)}</select></label>
  </div>;
}

function SampleEditor({sample,accounts,products,onSave,onClose,api}){
  const dialog=useRef();
  const [question,setQuestion]=useState(sample.question),[answer,setAnswer]=useState(sample.answer);
  const [accountId,setAccount]=useState(sample.account_id||''),[productId,setProduct]=useState(sample.product_id||'');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [actions,setActions]=useState(sample.actions||[]),[uploading,setUploading]=useState(false);
  useOutsideDismiss({ref:dialog,disabled:busy||uploading,onDismiss:onClose});
  useEffect(()=>{dialog.current.showModal();},[]);
  async function save(status){
    setBusy(true);setError('');
    try{await onSave(sample.id,{question,answer,accountId,productId,status,actions});onClose();}
    catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  return <dialog ref={dialog} className="training-editor" onCancel={event=>{event.preventDefault();if(!busy&&!uploading)onClose();}}>
    <header><h2>{sample.id?'审核训练样本':'新增回复动作示范'}</h2><button type="button" className="button" disabled={busy||uploading} onClick={onClose}>关闭</button></header>
    <ScopeFields accounts={accounts} products={products} accountId={accountId} productId={productId} onAccount={setAccount} onProduct={setProduct}/>
    <label className="field"><span>买家问题</span><textarea rows="3" required maxLength="2000" value={question} onChange={event=>setQuestion(event.target.value)}/></label>
    <label className="field"><span>核实后的标准回答</span><textarea rows="6" required maxLength="3000" value={answer} onChange={event=>setAnswer(event.target.value)}/></label>
    <ReplyActionEditor key={accountId+':'+productId} api={api} account={accounts.find(a=>a.id===accountId)} actions={actions} onChange={setActions} onInsert={value=>setAnswer(previous=>(previous+' '+value).slice(0,3000))} busy={busy||uploading} onBusy={setUploading}/>
    <p className="training-note">启用前核实回答可重复使用，并确认商品、店铺和时效。售后、发票及改单样本按强制人工规则处理。</p>
    {error&&<p role="alert" className="training-error">{error}</p>}
    <div className="modal-actions"><button type="button" className="button" disabled={busy||uploading||!question.trim()||!answer.trim()} onClick={()=>save('draft')}>保存为待审核</button><button type="button" className="button primary" disabled={busy||uploading||!question.trim()||!answer.trim()} onClick={()=>save('approved')}>保存并启用</button></div>
  </dialog>;
}

async function readTextFile(file){
  if(file.size>8*1024*1024)throw new Error(file.name+'超过8MB，请拆成多批导入。');
  const buffer=await file.arrayBuffer(),bytes=new Uint8Array(buffer);
  if(bytes[0]===255&&bytes[1]===254)return new TextDecoder('utf-16le').decode(buffer);
  if(bytes[0]===254&&bytes[1]===255)return new TextDecoder('utf-16be').decode(buffer);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(buffer);}
  catch{return new TextDecoder('gb18030',{fatal:true}).decode(buffer);}
}

export default function TrainingCenter(props){
  const [tab,setTab]=useState('coach'),[editing,setEditing]=useState(false),[coachSessionId,setCoachSessionId]=useState(''),[codePrefill,setCodePrefill]=useState(null);
  const canRepairCode=props.actor?.role==='owner'&&!props.actor?.legacyLocal;
  const canManageLearning=props.actor?.role==='owner';
  function openCodeRepair(value){if(!canRepairCode)return;setCoachSessionId(value.sessionId||'');setCodePrefill({id:globalThis.crypto?.randomUUID?.()||String(Date.now()),actorId:props.actor?.id||'owner',description:value.description||'',attachmentCount:value.attachmentCount||0});setEditing(false);setTab('code-repair');}
  const {onEditingChange}=props;
  useEffect(()=>{onEditingChange(editing);return()=>onEditingChange(false);},[editing,onEditingChange]);
  return <div className="training-center"><nav className="training-mode-tabs" aria-label="AI训练方式">
    <button type="button" className={tab==='coach'?'selected':''} disabled={editing&&tab!=='coach'} onClick={()=>setTab('coach')}>对话教AI</button>
    <button type="button" className={tab==='repair'?'selected':''} disabled={editing&&tab!=='repair'} onClick={()=>setTab('repair')}>自检与纠错</button>
    <button type="button" className={tab==='samples'?'selected':''} disabled={editing&&tab!=='samples'} onClick={()=>setTab('samples')}>真实对话样本</button>
    {canManageLearning&&<button type="button" className={tab==='human-learning'?'selected':''} disabled={editing&&tab!=='human-learning'} onClick={()=>setTab('human-learning')}>人工经验学习</button>}
    {canRepairCode&&<button type="button" className={tab==='code-repair'?'selected':''} disabled={editing&&tab!=='code-repair'} onClick={()=>setTab('code-repair')}>程序修复</button>}
  </nav>{tab==='coach'?(props.coachEnabled?<TrainingCoach api={props.api} accounts={props.accounts} products={props.products} actor={props.actor} onChanged={props.onChanged} onEditingChange={setEditing} initialSessionId={coachSessionId} onOpenCodeRepair={openCodeRepair}/>:<section className="panel"><h2>训练对话已准备好</h2><p>请重新启动客服后台后使用本次新增的训练对话和经验导出。原有“真实对话样本”仍可使用。</p></section>):tab==='human-learning'?<HumanLearning api={props.api} accounts={props.accounts} actor={props.actor} onCoach={()=>setTab('coach')}/>:tab==='repair'?<TrainingRepair {...props} onEditingChange={setEditing} onOpenSession={id=>{setCoachSessionId(id);setTab('coach');}} onCoach={()=>setTab('coach')}/>:tab==='code-repair'?<CodeRepair api={props.api} actor={props.actor} onChanged={props.onChanged} onEditingChange={setEditing} prefill={codePrefill} onPrefillConsumed={id=>setCodePrefill(previous=>previous?.id===id?null:previous)} onBack={()=>{setEditing(false);setTab('coach');}}/>:<TrainingSamples {...props} onEditingChange={setEditing}/>}</div>;
}

function TrainingSamples({api,accounts,products,channels,onChanged,onChannels,onEditingChange}){
  const [records,setRecords]=useState({samples:[],batches:[],summary:[],total:0});
  const [status,setStatus]=useState(''),[search,setSearch]=useState(''),[batchId,setBatch]=useState(''),[offset,setOffset]=useState(0);
  const [files,setFiles]=useState([]),[pasted,setPasted]=useState(''),[platform,setPlatform]=useState('douyin');
  const [accountId,setAccount]=useState(''),[productId,setProduct]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [selected,setSelected]=useState(new Set()),[editing,setEditing]=useState(null),[test,setTest]=useState(null);
  const listVersion=useRef(0),importForm=useRef();
  useEffect(()=>{
    onEditingChange(!!editing);
    return()=>onEditingChange(false);
  },[editing,onEditingChange]);
  async function reload(){
    const version=++listVersion.current;
    const params=new URLSearchParams({status,search,batchId,offset:String(offset)});
    const result=await api('/training/samples?'+params);
    if(version===listVersion.current){setRecords(result);setOffset(result.offset);setSelected(new Set());}
  }
  useEffect(()=>{reload().catch(error=>setError(error.message));return()=>{listVersion.current++;};},[status,search,batchId,offset]);
  async function action(operation){
    setBusy(true);setError('');setMessage('');
    try{await operation();}
    catch(error){setError(error.message);}
    finally{
      try{await reload();await onChanged();}catch(error){setError(previous=>previous||error.message);}
      setBusy(false);
    }
  }
  async function importFiles(event){
    event.preventDefault();
    await action(async()=>{
      const sources=[];
      for(const file of files){
        if(!/\.(?:csv|tsv|json|jsonl|txt)$/i.test(file.name))throw new Error('请使用CSV、TSV、JSON、JSONL或TXT文件。Excel可另存为CSV。');
        sources.push({filename:file.name,text:await readTextFile(file)});
      }
      if(pasted.trim())sources.push({filename:'粘贴的真实对话.txt',text:pasted});
      if(!sources.length)throw new Error('请选择对话文件或粘贴聊天内容。');
      const reports=[];
      for(const source of sources){
        const result=await api('/training/import','POST',{...source,platform,accountId,productId});
        reports.push(source.filename+'：'+(result.reused?'该批次已导入':result.imported+'条新增，'+result.duplicates+'条重复，'+result.rejected+'条无效')+(result.errors?.length?'；'+result.errors.map(row=>'第'+row.row+'组'+row.reason).join('；'):''));
        setMessage(reports.join('\n'));
      }
      setMessage(reports.join('\n'));setFiles([]);setPasted('');
      importForm.current.reset();
    });
  }
  async function saveSample(id,value){
    await api('/training/samples'+(id?'/'+id:''),id?'PUT':'POST',value);
    await reload();await onChanged();
    setMessage('样本已保存。已启用的普通问答会立即参与相应范围的回复。');
  }
  async function review(ids,nextStatus){
    await action(async()=>{
      await api('/training/review','POST',{ids,status:nextStatus});
      setMessage('已将'+ids.length+'条样本设为'+statusNames[nextStatus]+'。');
    });
  }
  async function exportData(){
    await action(async()=>{
      const token=document.querySelector('meta[name="local-token"]').content;
      const response=await fetch('/api/training/export',{headers:{'X-Local-Token':token}});
      if(!response.ok)throw new Error('训练集导出失败。');
      const blob=await response.blob(),url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url;link.download='客服训练集.jsonl';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setMessage('已导出审核启用的训练样本，可用于后续模型微调准备。');
    });
  }
  async function testSample(sample){
    await action(async()=>{
      const result=await api('/preview','POST',{question:sample.question,productId:sample.product_id,accountId:sample.account_id});
      setTest({question:sample.question,result});
    });
  }
  const totals=Object.fromEntries(records.summary.map(row=>[row.status,row.count]));
  return <div className="training-workspace">
    <section className="panel">
      <div className="panel-title"><h2>从真实对话学习</h2><div><button className="button primary" type="button" onClick={()=>setEditing({id:null,question:'',answer:'',account_id:accountId,product_id:productId,actions:[]})}>新增回复动作示范</button><button className="button" type="button" onClick={onChannels}>管理来源店铺</button></div></div>
      <p className="training-note">导入后会整理为问答样本，保留买家的分条消息及前文。审核启用后，问答进入对应店铺、商品的知识库，后续回答可直接引用。</p>
      <div className="training-counts">{['draft','approved','paused'].map(key=><div key={key}><strong>{totals[key]||0}</strong><span>{statusNames[key]}</span></div>)}</div>
      <form ref={importForm} className="training-form" onSubmit={importFiles}>
        <label className="field"><span>对话来源平台</span><select value={platform} onChange={event=>setPlatform(event.target.value)}>{channels.map(channel=><option value={channel.id} key={channel.id}>{channel.name}</option>)}<option value="other">其他来源</option></select></label>
        <ScopeFields accounts={accounts} products={products} accountId={accountId} productId={productId} onAccount={setAccount} onProduct={setProduct}/>
        <p className="training-note">商品专属答案请选择对应商品。公司通用样本应适用于所有选定范围内的商品和店铺。</p>
        <label className="field"><span>上传聊天记录</span><input type="file" accept=".csv,.tsv,.json,.jsonl,.txt" multiple onChange={event=>setFiles(Array.from(event.target.files||[]))}/><small>支持批量文件，每个文件最多8MB、5000组问答。CSV可使用“问题、回答”列，消息记录可使用“会话ID、角色、内容”列。</small></label>
        <label className="field"><span>也可以粘贴聊天内容</span><textarea rows="5" value={pasted} onChange={event=>setPasted(event.target.value)} placeholder={'买家：140多斤\n买家：穿几个加\n客服：这款建议参考XL，也就是一加。'}/></label>
        <p className="training-note">导入和样本整理在本机完成，会遮蔽常见手机号、邮箱、长编号及带标签的收件信息。启用前请复核内容。测试回复会调用当前模型，可能产生费用。</p>
        <div className="training-actions"><button className="button primary" disabled={busy}>{busy?'正在处理…':'导入并整理样本'}</button><button className="button" type="button" disabled={busy||!totals.approved} onClick={exportData}>导出训练集</button></div>
      </form>
    </section>
    {message&&<p className="training-success" role="status">{message}</p>}
    {error&&<p className="training-error" role="alert">{error}</p>}
    {test&&<section className="panel"><div className="panel-title"><h2>学习效果测试</h2><button className="button" onClick={()=>setTest(null)}>收起</button></div><p>{test.question}</p>{test.result.quoteLatest&&<blockquote className="chat-quote">引用当前买家：{test.question}</blockquote>}<p className="training-test-reply"><ChatText text={test.result.reply}/></p><ChatImages images={test.result.images} api={api}/><MessageProductCards meta={test.result} api={api}/><small>{test.result.action==='handoff'?'需要人工接管':test.result.mode==='learned-actions'?'已匹配审核动作示范':'已生成测试结果'} · 引用{test.result.sources.length}条已审核资料 · 仅预览，不发送给买家</small></section>}
    <section className="panel">
      <div className="panel-title"><h2>训练样本</h2><span>{records.total}条</span></div>
      <div className="training-filters">
        <input aria-label="搜索训练样本" value={search} onChange={event=>{setSearch(event.target.value);setOffset(0);}} placeholder="搜索买家问法或标准回答"/>
        <select aria-label="训练样本状态" value={status} onChange={event=>{setStatus(event.target.value);setOffset(0);}}><option value="">所有状态</option>{Object.entries(statusNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
        <select aria-label="导入批次" value={batchId} onChange={event=>{setBatch(event.target.value);setOffset(0);}}><option value="">所有批次</option>{records.batches.map(batch=><option key={batch.id} value={batch.id}>{batch.filename}</option>)}</select>
      </div>
      {records.samples.length>0&&<div className="training-actions">
        <label><input type="checkbox" checked={selected.size===records.samples.length} onChange={event=>setSelected(event.target.checked?new Set(records.samples.map(sample=>sample.id)):new Set())}/> 选择本页</label>
        <button className="button" disabled={busy||!selected.size} onClick={()=>review([...selected],'approved')}>启用所选 {selected.size||''}</button>
        <button className="button" disabled={busy||!selected.size} onClick={()=>review([...selected],'paused')}>暂停所选</button>
      </div>}
      {!records.samples.length?<p className="training-note">这里还没有符合条件的样本。导入真实对话后，可逐条检查和启用。</p>:<div className="training-samples">{records.samples.map(sample=><article key={sample.id} className="training-sample">
        <div className="training-sample-heading"><label><input type="checkbox" checked={selected.has(sample.id)} onChange={event=>setSelected(previous=>{const next=new Set(previous);if(event.target.checked)next.add(sample.id);else next.delete(sample.id);return next;})}/><strong>{sample.question}</strong></label><span className={'badge '+(sample.status==='approved'?'green':'amber')}>{statusNames[sample.status]}</span></div>
        <p className="training-answer">{sample.answer}</p>
        {!!sample.actions?.length&&<p className="training-note">附带{sample.actions.length}个回复动作：{sample.actions.map(a=>({asset:'素材',product:'商品卡片',quote:'引用买家',link:'链接'})[a.type]).join('、')}</p>}
        <div className="training-sample-scope"><span>{scopeName(accounts,sample.account_id)}</span><span>{sample.product_id?(products.find(product=>product.id===sample.product_id)?.title||'原商品已归档'):'全店通用'}</span><span>{sample.filename}</span>{sample.route&&<strong>按规则交人工</strong>}</div>
        {sample.context.length>0&&<details><summary>查看前文</summary>{sample.context.map((entry,index)=><p key={index}>{entry.role==='buyer'?'买家':'客服'} · {entry.body}</p>)}</details>}
        <div className="training-actions"><button className="button" disabled={busy} onClick={()=>setEditing(sample)}>编辑审核</button><button className="button" disabled={busy} onClick={()=>review([sample.id],sample.status==='approved'?'paused':'approved')}>{sample.status==='approved'?'暂停使用':'审核并启用'}</button><button className="button" disabled={busy} onClick={()=>testSample(sample)}>测试此问法</button></div>
      </article>)}</div>}
      <div className="training-pagination"><button className="button" disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-50))}>上一页</button><span>{records.total?offset+1:0}–{Math.min(offset+50,records.total)} / {records.total}</span><button className="button" disabled={busy||offset+50>=records.total} onClick={()=>setOffset(offset+50)}>下一页</button></div>
    </section>
    {editing&&<SampleEditor sample={editing} accounts={accounts} products={products} api={api} onSave={saveSample} onClose={()=>setEditing(null)}/>}
  </div>;
}
