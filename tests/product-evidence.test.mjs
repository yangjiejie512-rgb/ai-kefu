import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOfficialProductEvidence } from '../server/wechat/product-evidence.mjs';

const pid = '10001795346085', at = '2026-11-27T09:00:00.000Z';
const product = (overrides = {}) => ({
  product_id: pid, title: '04325测试裤子', status: 5, spu_code: '04325',
  attrs: [{ attr_key: '面料材质', attr_value: '涤纶' }],
  desc_info: { desc: '手工测量可能存在误差。', imgs: ['https://mmecimage.cn/product/detail.png'] },
  size_chart: { enable: true, specification_list: [
    { name: '腰围', unit: 'cm', is_range: false, value_list: [{ key: 'M', value: '70' }, { key: 'L', value: '74' }] },
    { name: '建议体重', unit: '斤', is_range: true, value_list: [{ key: 'M', left: '90', right: '110' }, { key: 'L', left: '110', right: '130' }] },
  ] },
  skus: [{ status: 5, sku_attrs: [{ attr_key: '尺码', attr_value: 'M' }] }],
  ...overrides,
});
const format = (value = product(), overrides = {}) => formatOfficialProductEvidence({ accountId: 'shop-a', verifiedAccountId: 'shop-a', nativeProductId: pid, product: value, fetchedAt: at, ...overrides });

test('online product evidence preserves structured sizing columns, row keys, units and exact provenance', () => {
  const evidence = format();
  assert.equal(evidence.source, 'wechat-official-online-product');
  assert.equal(evidence.accountId, 'shop-a');
  assert.equal(evidence.nativeProductId, pid);
  assert.equal(evidence.fetchedAt, at);
  assert.equal(evidence.dataType, 1);
  assert.equal(evidence.sizeChart.available, true);
  assert.deepEqual(evidence.sizeChart.rows.map(row => row.size), ['M', 'L']);
  assert.deepEqual(evidence.sizeChart.rows[1].measurements, [
    { name: '腰围', unit: 'cm', isRange: false, value: '74', sourcePath: 'product.size_chart.specification_list[0].value_list[1]' },
    { name: '建议体重', unit: '斤', isRange: true, left: '110', right: '130', sourcePath: 'product.size_chart.specification_list[1].value_list[1]' },
  ]);
  assert.match(evidence.body, /L \| 74 \| 110–130/);
  assert.match(evidence.body, /腰围（cm）/);
  assert.match(evidence.body, /建议体重（斤）/);
  assert.equal(evidence.description, '手工测量可能存在误差。');
  assert.ok(evidence.sourcePaths.includes('product.attrs[0]'));
  assert.ok(evidence.sourcePaths.includes('product.desc_info.desc'));
  assert.equal(evidence.detailImageCount, 1);
  assert.deepEqual(evidence.detailImages,['https://mmecimage.cn/product/detail.png']);
  assert.equal(evidence.truncated, false);
});

test('unverified accounts, different product IDs, drafts and historical off-sale data never become current facts', () => {
  for (const options of [{ verifiedAccountId: 'shop-b' }, { verifiedAccountId: undefined }, { accountId: '' }, { nativeProductId: '9999' }, { dataType: 2 }, { fetchedAt: 'invalid' }]) assert.equal(format(product(), options), null);
  for (const value of [product({ product_id: '9999' }), product({ product_id: Number.MAX_SAFE_INTEGER + 1 }), product({ status: 11 }), product({ status: 0 }), product({ status: '5' }), product({ title: '' }), null]) assert.equal(format(value), null);
});

test('disabled structured charts cannot supply residual numbers or weight labels', () => {
  const p = product({ size_chart: { enable: false, specification_list: [{ name: '体重', unit: '斤', is_range: false, value_list: [{ key: 'L(110-130斤)', value: '130' }] }] }, skus: [] });
  const evidence = format(p);
  assert.equal(evidence.sizeChart.available, false);
  assert.deepEqual(evidence.sizeChart.specifications, []);
  assert.deepEqual(evidence.sizeChart.rows, []);
  assert.ok(evidence.missingFields.includes('product.size_chart.enable'));
  assert.doesNotMatch(evidence.body, /110-130|130/);
  assert.equal(evidence.skuAttributes.length, 0);
});

test('explicit online SKU size labels remain separate evidence when an optional measurement chart is disabled', () => {
  const evidence = format(product({ size_chart: { enable: false }, skus: [
    { status: 5, sku_attrs: [{ attr_key: '尺码', attr_value: 'L(110-130斤)' }, { attr_key: '颜色分类', attr_value: '黑色' }] },
    { status: 0, sku_attrs: [{ attr_key: '尺码', attr_value: 'L(110-130斤)' }] },
    { status: 11, sku_attrs: [{ attr_key: '尺码', attr_value: '旧规格(200-300斤)' }] },
  ] }));
  assert.equal(evidence.sizeChart.available, false);
  assert.deepEqual(evidence.skuAttributes.map(attr => attr.value), ['L(110-130斤)', '黑色']);
  assert.match(evidence.body, /尺码：L\(110-130斤\)/);
  assert.doesNotMatch(evidence.body, /旧规格|200-300/);
  assert.ok(evidence.sourcePaths.includes('product.skus[0].sku_attrs[0]'));
  // A formatter must not fabricate a body measurement or convert weight units.
  assert.doesNotMatch(evidence.body, /公斤|kg|胸围/);
});

test('missing units, values and rows are disclosed rather than converted or filled from another size', () => {
  const evidence = format(product({ size_chart: { enable: true, specification_list: [
    { name: '腰围', is_range: false, value_list: [{ key: 'M', value: '70' }, { key: 'L', value: '' }] },
    { name: '衣长', unit: 'cm', is_range: false, value_list: [{ key: 'L', value: '60' }] },
  ] } }));
  assert.equal(evidence.sizeChart.specifications[0].unit, null);
  assert.ok(evidence.missingFields.includes('product.size_chart.specification_list[0].unit'));
  assert.match(evidence.body, /腰围（单位未提供）/);
  assert.match(evidence.body, /M \| 70 \| 未提供/);
  assert.match(evidence.body, /L \| 未提供 \| 60/);
  assert.ok(evidence.warnings.some(warning => warning.includes('value_list[1]')));
});

test('malformed values and conflicting columns or attribute values are excluded', () => {
  const evidence = format(product({ attrs: [{ attr_key: '材质', attr_value: '涤纶' }, { attr_key: '材质', attr_value: '棉' }, { attr_key: '腰型', attr_value: {} }], size_chart: { enable: true, specification_list: [
    { name: '腰围', unit: 'cm', is_range: false, value_list: [{ key: 'M', value: '70' }] },
    { name: '腰围', unit: 'cm', is_range: false, value_list: [{ key: 'M', value: '90' }] },
    { name: '体重', unit: '斤', is_range: true, value_list: [{ key: 'M', left: '90' }] },
    { name: '肩宽', unit: 'cm', is_range: 'false', value_list: [{ key: 'M', value: '40' }] },
    { name: '衣长', unit: 'cm', is_range: false, value_list: [{ key: 'M', value: { invented: 60 } }] },
    { name: '身高', unit: 'cm', is_range: true, value_list: [{ key: 'M', left: '170', right: '150' }] },
    { name: '臀围', unit: 'cm', is_range: false, value_list: [{ key: 'M', value: '待核实' }] },
  ] } }));
  assert.deepEqual(evidence.attrs, []);
  assert.equal(evidence.sizeChart.available, false);
  assert.deepEqual(evidence.sizeChart.rows, []);
  assert.ok(evidence.missingFields.includes('product.size_chart.usable_values'));
  assert.ok(evidence.warnings.length > 0);
  assert.doesNotMatch(evidence.body, /棉|涤纶|invented|M \|/);
});

test('absent product details explicitly report missing fields without turning title claims into parameters', () => {
  const evidence = format(product({ title: '保证合身厚棉裤', attrs: undefined, size_chart: undefined, skus: undefined, desc_info: undefined }));
  assert.deepEqual(evidence.attrs, []);
  assert.equal(evidence.description, '');
  assert.equal(evidence.sizeChart.available, false);
  assert.deepEqual(evidence.missingFields.sort(), ['product.attrs', 'product.desc_info.desc', 'product.size_chart', 'product.skus'].sort());
  assert.match(evidence.body, /商品名称（用于识别）/);
  assert.equal(evidence.sourcePaths.length, 0);
});

test('large official responses disclose their extraction budget and do not copy arbitrary extra fields', () => {
  const evidence = format(product({ attrs: Array.from({ length: 100 }, (_, index) => ({ attr_key: '属性' + index, attr_value: '已提供值' })), internalSecret: 'must-not-copy', desc_info: { desc: 'x'.repeat(12001), imgs: Array.from({ length: 35 }, () => 'https://mmecimage.cn/detail.png') } }));
  assert.equal(evidence.truncated, true);
  assert.equal(evidence.attrs.length, 40);
  assert.equal(evidence.description, '');
  assert.equal(evidence.detailImageCount, 35);
  assert.ok(evidence.warnings.some(warning => warning.includes('预算')));
  assert.ok(evidence.body.length <= 24000);
  assert.equal(JSON.stringify(evidence).includes('must-not-copy'), false);
});

test('chart candidates prioritize safe official main and active SKU images without changing detail-image semantics',()=>{
  const main='https://mmecimage.cn/product/main.png',sku='https://mmbiz.qpic.cn/sku/photo/0',detail='https://mmecimage.cn/product/detail.png';
  const evidence=format(product({head_imgs:[main.replace('https:','http:')+'#ignored',main,'https://arbitrary.example/chart.png','http://127.0.0.1/secret'],skus:[
    {status:5,thumb_img:main,sku_attrs:[]},{status:0,thumb_img:sku,sku_attrs:[]},{status:11,thumb_img:'https://mmecimage.cn/product/offline.png'},
    {status:5,thumb_img:'https://user:secret@mmecimage.cn/image'},{status:5,thumb_img:'https://mmecimage.cn.evil.example/image'},
  ]}));
  assert.deepEqual(evidence.chartImageCandidates,[main,sku,detail]);assert.equal(evidence.chartImageCandidateCount,3);
  assert.deepEqual(evidence.detailImages,[detail]);assert.equal(evidence.detailImageCount,1);
  assert.equal(evidence.sizeChart.available,true);assert.equal(evidence.chartImageCandidates.some(url=>/offline|arbitrary|secret|evil/.test(url)),false);
});

test('candidate storage caps at sixty and retains the complete safe deduplicated count for scan budgets',()=>{
  const head=Array.from({length:9},(_,index)=>`https://mmecimage.cn/main/${index}`);
  const sku=Array.from({length:61},(_,index)=>({status:5,thumb_img:`https://mmecimage.cn/sku/${index}`}));
  const detail=Array.from({length:40},(_,index)=>`https://mmecimage.cn/detail/${index}`);
  const evidence=format(product({head_imgs:[...head,head[0]],skus:sku,desc_info:{desc:'详情',imgs:detail}}));
  assert.equal(evidence.chartImageCandidateCount,110);assert.equal(evidence.chartImageCandidates.length,60);
  assert.deepEqual(evidence.chartImageCandidates.slice(0,9),head);assert.equal(evidence.chartImageCandidates.at(-1),sku[50].thumb_img);
  assert.equal(evidence.detailImageCount,40);assert.deepEqual(evidence.detailImages,detail);assert.equal(evidence.truncated,true);assert.ok(evidence.warnings.some(value=>/候选图片超过60张/.test(value)));
});
