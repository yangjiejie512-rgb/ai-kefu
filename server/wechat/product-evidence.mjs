import {safeProductThumb} from './catalog.mjs';
import {formatProductInventory} from './product-stock-evidence.mjs';

// Only call this with a product/get(data_type=1) response obtained through the
// named shop's authenticated API. It projects facts; it never creates knowledge
// or changes a local review status. Native IDs and local product IDs differ.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null;
const identifier = value => typeof value === 'number' && !Number.isSafeInteger(value) ? null
  : typeof value === 'string' || typeof value === 'number' ? /^\d{1,32}$/.test(String(value)) ? String(value) : null : null;
const cell = value => String(value).replace(/\|/g, '\\|').replace(/[\r\n]/g, ' ');
const decimal = value => /^[+-]?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
const unknownValue = value => /^(?:[-—–?]+|待核实|待确认|未知|暂无|不详|n\/?a)$/i.test(value || '');

export function formatOfficialProductEvidence({ accountId, verifiedAccountId, nativeProductId, product, dataType = 1, fetchedAt = new Date().toISOString(),stockResponse,stockError,viewOnly=false } = {}) {
  const displayOnly=viewOnly===true;
  const pid = identifier(nativeProductId), title = text(product?.title, 300);
  if (!text(accountId, 100) || verifiedAccountId !== accountId || !pid || !object(product)
    || identifier(product.product_id) !== pid || (displayOnly?!(Number.isInteger(product.status)&&product.status>=0):product.status!==5) || dataType !== 1 || !title
    || typeof fetchedAt !== 'string' || !Number.isFinite(Date.parse(fetchedAt))) return null;
  const warnings = [], missingFields = [], sourcePaths = [], attrs = [], skuAttributes = [];
  let truncated = false;
  const warn = path => warnings.push(`${path}格式无效或存在冲突，未作为依据。`);
  const bounded = (values, max, path) => {
    if (values.length > max) { truncated = true; warnings.push(`${path}超过读取预算，仅提供前${max}项。`); }
    return values.slice(0, max);
  };

  if (Array.isArray(product.attrs)) {
    const names = new Set(), conflicts = new Set();
    for (const [index, attr] of bounded(product.attrs, 40, 'product.attrs').entries()) {
      const path = `product.attrs[${index}]`, name = text(attr?.attr_key, 100), value = text(attr?.attr_value, 1000);
      if (!object(attr) || !name || !value) { warn(path); continue; }
      if (names.has(name)) {
        if (!attrs.some(item => item.name === name && item.value === value)) conflicts.add(name);
        continue;
      }
      names.add(name); attrs.push({ name, value, sourcePath: path });
    }
    for (let index = attrs.length - 1; index >= 0; index--) if (conflicts.has(attrs[index].name)) { warn(attrs[index].sourcePath); attrs.splice(index, 1); }
  } else missingFields.push('product.attrs');

  const sizeChart = { enabled: product.size_chart?.enable === true, available: false, specifications: [], rows: [] };
  if (!object(product.size_chart)) missingFields.push('product.size_chart');
  else if (product.size_chart.enable !== true) {
    missingFields.push('product.size_chart.enable');
    warnings.push(product.size_chart.enable === false ? '官方结构化尺码表未启用；不使用其中的残留行或空值。' : '官方尺码表启用状态无效，未作为依据。');
  } else if (!Array.isArray(product.size_chart.specification_list) || !product.size_chart.specification_list.length) missingFields.push('product.size_chart.specification_list');
  else {
    const names = new Set(), conflicts = new Set();
    for (const [index, spec] of bounded(product.size_chart.specification_list, 20, 'product.size_chart.specification_list').entries()) {
      const path = `product.size_chart.specification_list[${index}]`, name = text(spec?.name, 100);
      if (!object(spec) || !name || typeof spec.is_range !== 'boolean' || !Array.isArray(spec.value_list)) { warn(path); continue; }
      if (names.has(name)) { conflicts.add(name); warn(path); continue; }
      names.add(name);
      const unit = text(spec.unit, 40), values = [], keys = new Set();
      if (!unit) { missingFields.push(path + '.unit'); warnings.push(`${path}.unit未提供；不能推定厘米、斤或公斤。`); }
      let conflict = false;
      for (const [valueIndex, value] of bounded(spec.value_list, 60, path + '.value_list').entries()) {
        const valuePath = `${path}.value_list[${valueIndex}]`, size = text(value?.key, 100);
        const scalar = text(value?.value, 100), left = text(value?.left, 100), right = text(value?.right, 100);
        if (!object(value) || !size || (spec.is_range
          ? !left || !right || !decimal(left) || !decimal(right) || Number(left) > Number(right)
          : !scalar || unknownValue(scalar))) { warn(valuePath); continue; }
        if (keys.has(size)) { conflict = true; warn(valuePath); continue; }
        keys.add(size);
        values.push({ size, ...(spec.is_range ? { left, right } : { value: scalar }), sourcePath: valuePath });
      }
      if (values.length && !conflict) sizeChart.specifications.push({ name, unit, isRange: spec.is_range, values, sourcePath: path });
      else if (!values.length) missingFields.push(path + '.value_list');
    }
    sizeChart.specifications = sizeChart.specifications.filter(spec => !conflicts.has(spec.name));
    const rows = new Map();
    for (const spec of sizeChart.specifications) for (const value of spec.values) {
      if (!rows.has(value.size)) rows.set(value.size, { size: value.size, measurements: [] });
      const { size, ...measurement } = value;
      rows.get(size).measurements.push({ name: spec.name, unit: spec.unit, isRange: spec.isRange, ...measurement });
    }
    sizeChart.rows = [...rows.values()]; sizeChart.available = sizeChart.rows.length > 0;
    if (!sizeChart.available) missingFields.push('product.size_chart.usable_values');
  }

  // SKU labels are separate from the optional measurement chart. A label such
  // as L(110-130斤) is retained verbatim; disabled chart rows never supply it.
  if (Array.isArray(product.skus)) {
    const seen = new Set();
    for (const [index, sku] of bounded(product.skus, 200, 'product.skus').entries()) {
      if (!object(sku) || (sku.status !== undefined && !(displayOnly&&product.status!==5?[0,5,11,21]:[0,5]).includes(sku.status))) continue;
      if (!Array.isArray(sku.sku_attrs)) continue;
      for (const [attrIndex, attr] of bounded(sku.sku_attrs, 20, `product.skus[${index}].sku_attrs`).entries()) {
        const name = text(attr?.attr_key, 100), value = text(attr?.attr_value, 200);
        const path = `product.skus[${index}].sku_attrs[${attrIndex}]`;
        if (!object(attr) || !name || !value) { warn(path); continue; }
        const key = JSON.stringify([name, value]);
        if (seen.has(key)) continue;
        if (skuAttributes.length >= 100) { truncated = true; continue; }
        seen.add(key); skuAttributes.push({ name, value, sourcePath: path });
      }
    }
  } else missingFields.push('product.skus');

  const description = text(product.desc_info?.desc, 12000);
  if (!description) missingFields.push('product.desc_info.desc');
  if (typeof product.desc_info?.desc === 'string' && product.desc_info.desc.length > 12000) { truncated = true; warnings.push('product.desc_info.desc超过文字预算，未作为依据。'); }
  const detailImages=Array.isArray(product.desc_info?.imgs)?[...new Set(product.desc_info.imgs.map(safeProductThumb).filter(Boolean))].slice(0,40):[];
  if(Array.isArray(product.desc_info?.imgs)&&product.desc_info.imgs.length>40){truncated=true;warnings.push('商品详情图片超过40张，自动读取范围受限。');}
  // Size charts can be published as a main or SKU image, not just in the
  // description. These are inspection candidates, never an assertion that a
  // photo contains a chart. Keep detailImages' original meaning unchanged.
  const officialImages=[
    ...(Array.isArray(product.head_imgs)?product.head_imgs:[]),
    ...(Array.isArray(product.skus)?product.skus.filter(sku=>object(sku)&&(sku.status===undefined||[0,5].includes(sku.status))).map(sku=>sku.thumb_img):[]),
    ...(Array.isArray(product.desc_info?.imgs)?product.desc_info.imgs:[]),
  ];
  const candidateImages=[...new Set(officialImages.map(safeProductThumb).filter(Boolean))];
  const chartImageCandidateCount=candidateImages.length,chartImageCandidates=candidateImages.slice(0,60);
  if(chartImageCandidateCount>60){truncated=true;warnings.push('官方商品尺码表识别候选图片超过60张，仅保留优先的60张，未提供全部图片。');}
  sourcePaths.push(...attrs.map(item => item.sourcePath), ...skuAttributes.map(item => item.sourcePath));
  for (const spec of sizeChart.specifications) sourcePaths.push(spec.sourcePath, ...spec.values.map(value => value.sourcePath));
  if (description) sourcePaths.push('product.desc_info.desc');

  const sections = [`[微信本店线上商品资料]\n商品ID：${pid}\n商品名称（用于识别）：${title}\n以下字段为线上商品原文，不能把标题或缺失字段推测为商品事实。`];
  if (sizeChart.available) {
    const columns = sizeChart.specifications;
    sections.push('[官方结构化尺码表]\n尺码 | ' + columns.map(spec => cell(spec.name) + `（${cell(spec.unit || '单位未提供')}）`).join(' | ')
      + '\n' + sizeChart.rows.map(row => cell(row.size) + ' | ' + columns.map(spec => {
        const value = row.measurements.find(item => item.name === spec.name);
        return value ? cell(value.isRange ? `${value.left}–${value.right}` : value.value) : '未提供';
      }).join(' | ')).join('\n'));
  }
  if (skuAttributes.length) sections.push('[官方SKU规格原文，仅代表明确标注的规格]\n' + skuAttributes.map(item => `${item.name}：${item.value}`).join('\n'));
  if (attrs.length) sections.push('[官方商品参数原文]\n' + attrs.map(item => `${item.name}：${item.value}`).join('\n'));
  if (description) sections.push('[官方商品详情文字]\n' + description);
  if (missingFields.length) sections.push('[未提供或不可用的字段]\n' + missingFields.join('\n'));
  let body = sections.join('\n\n');
  if (body.length > 24000) { body = body.slice(0, 23960) + '\n[资料超过预算，未提供全部内容]'; truncated = true; }
  return {
    // Historical display data has a different source type. It must never be
    // accepted as current on-sale evidence by the assistant or sender guards.
    id: `${displayOnly?'wechat-product-view':'wechat-online'}:${accountId}:${pid}`, source: displayOnly?'wechat-product-view':'wechat-official-online-product', accountId, nativeProductId: pid,
    title: `${title} · 微信线上商品资料`, body, fetchedAt: new Date(fetchedAt).toISOString(), dataType: 1, status: product.status,
    sourcePaths, attrs, sizeChart, skuAttributes, description: description || '',
    inventory:formatProductInventory(product,{stockResponse,stockError}),
    missingFields: [...new Set(missingFields)], warnings: [...new Set(warnings)].slice(0, 40), truncated,
    detailImageCount: Array.isArray(product.desc_info?.imgs) ? product.desc_info.imgs.length : 0,
    detailImages,
    chartImageCandidateCount,chartImageCandidates,
  };
}
