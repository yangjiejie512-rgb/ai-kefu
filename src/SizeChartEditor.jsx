import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Expand, FileText, ImagePlus, LoaderCircle, Ruler, Save, ScanText, ShieldCheck, Trash2, X } from 'lucide-react';
import ImageViewer from './ImageViewer.jsx';
import { knowledgeCreationScope } from './KnowledgeDirectory.jsx';
import { prepareSizeChartImage } from './size-chart-upload.mjs';
import {useOutsideDismiss} from './use-outside-dismiss.mjs';
import './size-charts.css';

function creationScope(scope, accounts) {
  const value = scope?.level ? knowledgeCreationScope(scope) : scope || knowledgeCreationScope();
  if (value.scopeType === 'account') return { scopeType: 'account', platformId: value.platformId || accounts.find(account => account.id === value.accountId)?.platform || '', accountId: value.accountId || '' };
  if (value.scopeType === 'platform') return { scopeType: 'platform', platformId: value.platformId || '', accountId: '' };
  return { scopeType: 'global', platformId: '', accountId: '' };
}

const imagePayload = image => ({ data: image.data, mimeType: image.mimeType, name: image.name });
const defaultTitle = product => product ? (product.title + ' · 尺码表').slice(0, 100) : '商品尺码表';
const readableWarnings = warnings => (Array.isArray(warnings) ? warnings : warnings ? [warnings] : []).filter(value => typeof value === 'string' && value.trim());

export default function SizeChartEditor({ api, data = {}, initialProductId = '', scope, onSaved, onClose }) {
  const products = data.products || [], accounts = data.accounts || [], channels = data.channels || [];
  const [productId, setProductId] = useState(initialProductId);
  const [title, setTitle] = useState(() => defaultTitle(products.find(product => product.id === initialProductId)));
  const [image, setImage] = useState(null), [text, setText] = useState(''), [confirmed, setConfirmed] = useState(false);
  const [preparing, setPreparing] = useState(false), [extracting, setExtracting] = useState(false), [saving, setSaving] = useState('');
  const [error, setError] = useState(''), [extractionError, setExtractionError] = useState(''), [warnings, setWarnings] = useState([]);
  const [pendingText, setPendingText] = useState(''), [model, setModel] = useState(''), [previewOpen, setPreviewOpen] = useState(false), [saved, setSaved] = useState(null);
  const dialog = useRef(null), productInput = useRef(null), fileInput = useRef(null), textInput = useRef(null);
  const mounted = useRef(true), busy = useRef({ preparing: false, extracting: false, saving: false });
  const textRef = useRef(''), textRevision = useRef(0), titleEdited = useRef(false), actions = useRef({});
  const headingId = useId(), helpId = useId(), reviewId = useId();
  const ownScope = creationScope(scope, accounts), selectedProduct = products.find(product => product.id === productId);
  const account = accounts.find(account => account.id === ownScope.accountId), channel = channels.find(channel => channel.id === ownScope.platformId);
  const scopeLabel = ownScope.scopeType === 'account' ? account?.name || '指定店铺账号' : ownScope.scopeType === 'platform' ? (channel?.name || '指定渠道') + '通用' : '公司通用';
  const scopeInvalid = ownScope.scopeType === 'account' && (!ownScope.accountId || !ownScope.platformId) || ownScope.scopeType === 'platform' && !ownScope.platformId;
  const locked = preparing || !!saving || !!saved, working = locked || extracting;
  const preview = image ? 'data:' + image.mimeType + ';base64,' + image.data : '';
  const canSave = !!image && !!selectedProduct && !!title.trim() && !scopeInvalid && !working;
  const canApprove = canSave && confirmed && !!text.trim();

  actions.current = { previewOpen, close: () => { if (!busy.current.saving && !busy.current.preparing) onClose?.(); } };
  useOutsideDismiss({ref:dialog,disabled:preparing||!!saving,onDismiss:()=>actions.current.close()});
  useEffect(() => {
    mounted.current = true;
    const focused = document.activeElement, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    productInput.current?.focus({ preventScroll: true });
    const keydown = event => {
      if (actions.current.previewOpen) return;
      if (event.key === 'Escape') { event.preventDefault(); actions.current.close(); }
      if (event.key === 'Tab') {
        const controls = [...(dialog.current?.querySelectorAll('button:not(:disabled),input:not(:disabled):not([type=hidden]),select:not(:disabled),textarea:not(:disabled),summary,a[href]') || [])].filter(element => element.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || !dialog.current?.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !dialog.current?.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', keydown);
    return () => { mounted.current = false; document.body.style.overflow = overflow; document.removeEventListener('keydown', keydown); focused?.focus?.({ preventScroll: true }); };
  }, []);

  function updateText(value) {
    textRef.current = value; textRevision.current++; setText(value); setConfirmed(false);
  }

  async function extract(currentImage) {
    if (!currentImage || busy.current.extracting || busy.current.saving) return;
    busy.current.extracting = true; setExtracting(true); setExtractionError(''); setWarnings([]); setPendingText(''); setConfirmed(false);
    const revision = textRevision.current, hadText = !!textRef.current.trim();
    try {
      const result = await api('/size-charts/extract', 'POST', { image: imagePayload(currentImage) }, { timeoutMs: 120000 });
      if (!mounted.current) return;
      const extracted = typeof result?.text === 'string' ? result.text.trim() : '';
      setWarnings(readableWarnings(result?.warnings || result?.warning)); setModel(typeof result?.model === 'string' ? result.model : '');
      if (!extracted) { setExtractionError('未识别到可用文字。请放大图片核对，也可以直接手动录入尺码表。'); return; }
      if (hadText || revision !== textRevision.current) setPendingText(extracted);
      else updateText(extracted);
    } catch (failure) {
      if (mounted.current) setExtractionError('识别未完成：' + (failure.message || '请稍后重试。') + ' 你可以对照图片手动录入，再核对审核。');
    } finally {
      busy.current.extracting = false; if (mounted.current) setExtracting(false);
    }
  }

  async function chooseImage(file) {
    if (!file || busy.current.preparing || busy.current.extracting || busy.current.saving || saved) return;
    busy.current.preparing = true; setPreparing(true); setError(''); setConfirmed(false);
    try {
      const next = await prepareSizeChartImage(file);
      if (!mounted.current) return;
      setImage(next); setPendingText(''); setWarnings([]); setExtractionError(''); setModel('');
      busy.current.preparing = false; setPreparing(false);
      await extract(next);
    } catch (failure) { if (mounted.current) setError(failure.message || '图片读取失败，请重新选择。'); }
    finally { busy.current.preparing = false; if (mounted.current) setPreparing(false); }
  }

  function pasteImage(event) {
    if (previewOpen || saved) return;
    const item = [...(event.clipboardData?.items || [])].find(value => value.kind === 'file' && value.type.startsWith('image/'));
    const file = item?.getAsFile();
    if (file) { event.preventDefault(); chooseImage(file); }
  }

  async function save(status) {
    if (busy.current.preparing || busy.current.extracting || busy.current.saving || saved) return;
    setError('');
    if (!selectedProduct) { setError('请先选择这张尺码表对应的商品。'); productInput.current?.focus(); return; }
    if (scopeInvalid) { setError('当前目录的适用范围不完整，请关闭窗口后重新选择目录。'); return; }
    if (!image) { setError('请先上传或粘贴尺码表图片。'); return; }
    if (!title.trim()) { setError('请填写尺码表标题。'); return; }
    if (status === 'approved' && (!confirmed || !text.trim())) { setError('请填写尺码表文字，并逐项核对后勾选确认。'); textInput.current?.focus(); return; }
    busy.current.saving = true; setSaving(status);
    try {
      const result = await api('/size-charts', 'POST', { productId, ...ownScope, title: title.trim(), text: text.trim(), image: imagePayload(image), status, confirmed: status === 'approved' && confirmed });
      if (!mounted.current) return;
      setSaved(result || { status });
      try { await onSaved?.(result); if (mounted.current) onClose?.(); }
      catch (failure) { if (mounted.current) setError('尺码表已保存，但列表暂未同步。请关闭窗口后刷新列表，避免重复保存。' + (failure.message ? ' ' + failure.message : '')); }
    } catch (failure) { if (mounted.current) setError(failure.code==='DUPLICATE_CANCELLED'?'':failure.message || '保存失败，图片和文字仍保留，请稍后重试。'); }
    finally { busy.current.saving = false; if (mounted.current) setSaving(''); }
  }

  return createPortal(<>
    <div className="size-chart-backdrop" onPaste={pasteImage}>
      <section ref={dialog} className="size-chart-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId} aria-describedby={helpId} aria-busy={!!saving}>
        <header className="size-chart-header"><div><span className="size-chart-eyebrow"><Ruler size={15}/>商品知识</span><h2 id={headingId}>添加尺码表</h2><p id={helpId}>上传图片，核对转写文字后保存为一条新的商品资料。</p></div><button type="button" className="icon-button" aria-label="关闭添加尺码表" disabled={preparing && !extracting || !!saving} onClick={() => actions.current.close()}><X size={20}/></button></header>
        <form onSubmit={event => { event.preventDefault(); save('draft'); }}>
          <div className="size-chart-content">
            <div className="size-chart-context"><label className="field"><span>对应商品 <em>必选</em></span><select ref={productInput} value={productId} disabled={locked} onChange={event => { const next = event.target.value; setProductId(next); setConfirmed(false); if (!titleEdited.current) setTitle(defaultTitle(products.find(product => product.id === next))); }}><option value="">请选择商品</option>{products.map(product => <option key={product.id} value={product.id}>{product.title}{product.sku ? ' · ' + product.sku : ''}</option>)}</select>{!products.length && <small>请先关闭窗口并添加商品，再录入对应尺码表。</small>}</label><div className="size-chart-scope"><span>当前适用范围</span><strong>{scopeLabel}</strong><small>{ownScope.scopeType === 'account' ? '仅当前店铺账号引用' : ownScope.scopeType === 'platform' ? '本渠道的店铺账号共同引用' : '所有渠道和店铺账号共同引用'}</small></div></div>
            <label className="field size-chart-title"><span>资料标题</span><input value={title} disabled={locked} maxLength={100} onChange={event => { titleEdited.current = true; setTitle(event.target.value); setConfirmed(false); }} placeholder="例如：春款衬衫 · 尺码表"/></label>
            <div className="size-chart-columns">
              <section className="size-chart-image-column" aria-labelledby={headingId + '-image'}>
                <div className="size-chart-section-heading"><h3 id={headingId + '-image'}><ImagePlus size={17}/>尺码表图片</h3><span>PNG / JPEG / WebP · 最大 5MB</span></div>
                <p className="size-chart-cost">上传后自动使用千问识别，可能产生模型费用；先核对再审核。识别失败也可手动录入。</p>
                <input ref={fileInput} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="选择尺码表图片" disabled={working} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; chooseImage(file); }}/>
                <div className={'size-chart-upload' + (image ? ' has-image' : '')} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); chooseImage(event.dataTransfer.files?.[0]); }}>
                  {image ? <><button type="button" className="size-chart-image-open" aria-label="放大核对尺码表原图" onClick={() => setPreviewOpen(true)}><img src={preview} alt={image.name}/><span><Expand size={15}/>放大核对图片</span></button><div className="size-chart-image-info"><strong title={image.name}>{image.name}</strong><small>{image.width} × {image.height} 像素 · {(image.bytes / 1024 / 1024).toFixed(2)} MB</small>{image.resized && <small>大图已从 {image.originalWidth} × {image.originalHeight} 等比缩至最长边 2000 像素，请放大确认数字清晰。</small>}</div></> : <button type="button" className="size-chart-empty-upload" disabled={working} onClick={() => fileInput.current?.click()}><ImagePlus size={30}/><strong>{preparing ? '正在读取图片…' : '选择或拖入尺码表图片'}</strong><span>也可在本窗口按 Ctrl+V 粘贴截图</span></button>}
                </div>
                <div className="size-chart-image-actions"><button type="button" className="button" disabled={working} onClick={() => fileInput.current?.click()}><ImagePlus size={15}/>{image ? '更换图片' : '选择图片'}</button>{image && <><button type="button" className="button" disabled={working} onClick={() => extract(image)}>{extracting ? <LoaderCircle size={15} className="spin"/> : <ScanText size={15}/>}重新识别</button><button type="button" className="size-chart-remove" disabled={working} onClick={() => { setImage(null); setPendingText(''); setWarnings([]); setExtractionError(''); setConfirmed(false); }}><Trash2 size={14}/>移除</button></>}</div>
                <small className="size-chart-image-hint">建议裁剪到完整尺码表，保留表头、单位和备注。小图保留原文件，大图仅等比缩放；保存后仍可放大查看。</small>
              </section>
              <section className="size-chart-text-column" aria-labelledby={headingId + '-text'}>
                <div className="size-chart-section-heading"><h3 id={headingId + '-text'}><FileText size={17}/>尺码表文字</h3><span>{extracting ? '千问识别中…' : model ? '千问转写 · 请人工核对' : '可直接手动录入'}</span></div>
                {extracting && <p className="size-chart-extract-status" role="status"><LoaderCircle size={15} className="spin"/>正在识别图片，你可以先手动填写。识别结果不会覆盖正在编辑的文字。</p>}
                <label className="size-chart-text-label"><span className="size-chart-sr-only">核对并编辑尺码表文字</span><textarea ref={textInput} value={text} disabled={!!saving || !!saved} rows={13} maxLength={5000} onChange={event => updateText(event.target.value)} placeholder={'识别结果会显示在这里，也可以直接手动填写。\n\n请保留原表的尺码、胸围、衣长、建议体重、单位及备注。\n看不清的数字请注明“待确认”，不要猜测。'}/></label>
                <small className="size-chart-text-hint">AI 按这里的文字回答尺码问题；图片会一并关联。转写文字留空时只能保存待审核。</small>
                {pendingText && <details className="size-chart-pending"><summary>识别完成 · 现有文字已保留，点击对比新结果</summary><pre>{pendingText}</pre><button type="button" className="button" disabled={working} onClick={() => { updateText(pendingText); setPendingText(''); textInput.current?.focus(); }}>用本次识别结果替换文字</button></details>}
                {extractionError && <p className="size-chart-warning" role="status"><AlertCircle size={16}/><span>{extractionError}</span></p>}
                {!!warnings.length && <div className="size-chart-warning" role="status"><AlertCircle size={16}/><div>{warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div></div>}
              </section>
            </div>
            <details className="size-chart-help"><summary>如何核对尺码表</summary><p>逐行核对尺码名称及对应数值，检查胸围、衣长等测量项目；确认是平铺尺寸还是围度，单位是厘米、英寸、斤还是公斤。建议体重与成衣尺寸应按原表分别保留。若原图没有写明某项或数字模糊，请标注“待确认”，核实后再审核；不要补猜数字或换算单位。</p></details>
            <label className={'size-chart-review' + (confirmed ? ' checked' : '')}><input type="checkbox" checked={confirmed} disabled={working || !image || !text.trim() || !selectedProduct} onChange={event => setConfirmed(event.target.checked)} aria-describedby={reviewId}/><span><strong>我已对照图片，逐项核对尺码、数值、单位和备注</strong><small id={reviewId}>核对后可“审核并启用”。新尺码表会独立新增，不会覆盖已有的已审核知识。</small></span><ShieldCheck size={20}/></label>
            {scopeInvalid && <p className="size-chart-error" role="alert">当前目录的适用范围不完整，请关闭窗口后重新选择目录。</p>}
            {error && <p className="size-chart-error" role="alert"><AlertCircle size={16}/>{error}</p>}
            {saved && <p className="size-chart-saved" role="status"><CheckCircle2 size={16}/>尺码表已{saved.status === 'approved' ? '审核并启用' : '保存待审核'}。</p>}
          </div>
          <footer className="size-chart-footer"><small>{!text.trim() ? '图片可先保存待审核，补齐文字后才能启用。' : '待审核资料不会用于 AI 回答。'}</small><div><button type="button" className="button" disabled={!!saving || preparing && !extracting} onClick={() => actions.current.close()}>{saved ? '关闭' : '取消'}</button>{!saved && <><button type="submit" className="button" disabled={!canSave}>{saving === 'draft' ? <LoaderCircle size={15} className="spin"/> : <Save size={15}/>}保存待审核</button><button type="button" className="button primary" disabled={!canApprove} title={!text.trim() ? '请先填写尺码表文字' : !confirmed ? '请先逐项核对并勾选确认' : undefined} onClick={() => save('approved')}>{saving === 'approved' ? <LoaderCircle size={15} className="spin"/> : <ShieldCheck size={15}/>}审核并启用</button></>}</div></footer>
        </form>
      </section>
    </div>
    {previewOpen && image && <ImageViewer src={preview} name={image.name} onClose={() => setPreviewOpen(false)}/>}
  </>, document.body);
}
