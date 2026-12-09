import { AppError } from './assistant.mjs';
import { maskTrainingText } from './training-import.mjs';
import { conflictingFixedReplyIds } from './duplicate-content.mjs';
import { CHANNELS } from './channels.mjs';
import { immediateHandoffCategory } from '../shared/reception-policy.mjs';

const MAX_EXPORT_BYTES = 24 * 1024 * 1024;
const MAX_EXPORT_RECORDS = 50000;
const platformNames = new Map(CHANNELS.map(row => [row.id, row.name]));
const parseArray = value => { try { const parsed = JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };
const sortById = (a, b) => String(a.id).localeCompare(String(b.id), 'en');

function publicUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    if (/^(?:localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|\[?::1\]?|\[f[cd]|\[fe80:|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(url.hostname) || /\.(?:local|internal)$/i.test(url.hostname)) return null;
    if ([...url.searchParams.keys()].some(key => /(?:token|secret|signature|^sig$|sign$|credential|password|auth|expires|access.?key|api.?key|^code$|ticket|policy|openid|unionid|user.?id|buyer|customer|order|phone|email|address)/i.test(key))) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

// Read only approved text. Credentials, private links and customer identifiers can
// occur inside otherwise ordinary prose, so never rely on column names alone.
function safeText(value) {
  return maskTrainingText(String(value ?? '')
    .replace(/data:[^\s,]+(?:;base64)?,[^\s]+/gi, '[内嵌素材已排除]')
    .replace(/https?:\/\/[^\s<>"）)]+/gi, value => publicUrl(value) || '[私密链接已移除]')
    .replace(/\b[A-Za-z]:[\\/][^\s"<>]+/g, '[本机路径已移除]')
    .replace(/\/(?:Users|home|tmp|private|var)\/[^\s"<>]+/g, '[本机路径已移除]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[密钥已移除]')
    .replace(/((?:api[_ -]?key|app[_ -]?secret|access[_ -]?token|password|密码|密钥|校验\s*token)\s*[：:=]\s*)[^\s,，;；]+/gi, '$1[凭据已移除]')
    .replace(/((?:openid|unionid|external_userid|buyer[_ -]?id|user[_ -]?id|买家\s*id)\s*[：:=]\s*)[^\s,，;；]+/gi, '$1[用户标识已移除]'));
}

const safeName = value => safeText(String(value ?? '').split(/[\\/]/).at(-1) || '未命名素材');
const hardRules = [
  { id: 'approved-evidence', instruction: '优先使用已启用且无冲突的固定回答、已审核且适用当前店铺/平台/商品的知识；尺码表按已审核文字理解，不编造或改写数值。未审核、暂停、归档资料不能作为回答依据。' },
  { id: 'context-and-scope', instruction: '结合当前买家连续消息理解问题，不把不同买家的信息混用。平台通用、店铺私有、商品专属范围必须同时满足；全量导出不代表每条知识适用于全部店铺。' },
  { id: 'human-required', instruction: '买家明确要求人工、发票、修改地址/码数/款式/订单备注，以及退款、换货、补发等实际业务执行必须交人工，先发送等候提示并通知人工。已审核售后固定回答可解答适用的普通咨询，不能替代必须由人工执行的操作。' },
  { id: 'custom-handoff', instruction: '已批准的转人工关键词规则优先于普通自动回答，不能被固定回答、商品知识或一般指导绕过；自定义规则也不能取消必须转人工的边界。' },
  { id: 'missing-evidence', instruction: '没有适用且已审核的固定回答或商品知识、资料不足或相互冲突时，先提示买家等候，再转人工并提醒人工。一般指导只约束表达与流程，不能当成商品事实。' },
  { id: 'ordinary-conversation', instruction: '简单问候、询问身份/能力、询问是否AI等自行平和回答；单纯粗口或情绪不自动转人工。具体诉求触发人工规则时仍须转人工。' },
  { id: 'night-handoff', instruction: '按北京时间 Asia/Shanghai，23:00至次日08:00需要人工时先提示下班等候。23点后的售后提示：这个问题需要人工客服进一步核实和处理，目前人工客服已经下班，需要等明天早上8点才会回答。零点至8点表述为今天早上8点；仍创建人工接管提醒。' },
  { id: 'truthful-actions', instruction: '没有实时工具成功结果，不能声称查过物流、已经发货、完成退款/改地址/备注或其他操作。本文件不授予工具权限；工作台存在只读查询工具不代表AI已经能够自动调用。' },
  { id: 'media-and-migration', instruction: '素材清单只有元数据，不含图片、视频、文件原件；没有原件或能力验证不能声称已看过或已发送。此文件供下一个模型阅读或未来导入开发使用，本次没有实现自动导入或模型微调。' },
];

function markdown(snapshot) {
  const lines = ['# AI客服 · 已审核经验包', '', `生成时间：${snapshot.generatedAt}`, '',
    '此文件按原记录完整整理，未用AI压缩或改写。请先读强制边界，再按店铺、平台与商品范围选择资料；不要把全量资料当作全店通用答案。',
    '仅包含已生效/已审核内容；训练讨论、未确认提案、买家历史上下文、账号密码与模型密钥均不在本文件中。问答中的常见联系方式和私人长编号已脱敏。结构化JSON可作备份，当前不支持自动导入。', '',
    `导出范围：${snapshot.selection.description}`, '', '## 强制边界', ''];
  hardRules.forEach((rule, index) => lines.push(`${index + 1}. ${rule.instruction}`));
  lines.push('', '优先顺序：强制人工边界 → 已批准转人工关键词 → 适用且无冲突的固定回答 → 适用已审核知识/标准问答 → 一般表达指导；无法确认时先等候后转人工。', '', '## 当前表达偏好', '',
    `店铺名称：${snapshot.currentStyle.storeName || '未设置'}`, `语气：${snapshot.currentStyle.brandTone || '未设置'}`, `简短回复：${snapshot.currentStyle.shortReplies ? '是' : '否'}`, '', '## 已批准训练规则', '');
  const scope = row => {
    const s = row.scope;
    return [s.accountId ? `店铺：${s.accountName}（${s.accountId}）` : s.platformId ? `平台通用：${s.platformName}` : '公司通用',
      s.platformId && s.accountId ? `平台限制：${s.platformName}` : '', s.productId ? `商品：${s.productTitle}（${s.productId}）` : '商品：通用'].filter(Boolean).join('；');
  };
  const field = (label, value) => { if (value) lines.push(`${label}：`, '', String(value), ''); };
  for (const row of snapshot.scopedRules) {
    lines.push(`### ${row.title || row.type} · ${row.id}`, '', scope(row), '', `类型：${row.type}；版本：${row.version}`);
    if (row.type === 'handoff') lines.push('优先转人工规则，不能按普通自动回答绕过。');
    if (row.type === 'guidance') lines.push('表达/流程指导，不是商品事实。');
    if (row.knowledgeId) lines.push(`关联知识：${row.knowledgeId}；这是同一审核资料的引用，不是第二个独立答案。`, '');
    if (row.warning) lines.push(`**${row.warning}**`, '');
    if (row.mandatoryHandoffCategory) lines.push(`强制人工类别：${row.mandatoryHandoffCategory}；标准回答只作参考，不可替代人工。`, '');
    if (row.keywords.length) field('触发关键词', row.keywords.join('、'));
    field('规则', row.content); field('买家问法', row.question); field('标准回答', row.answer);
  }
  if (!snapshot.scopedRules.length) lines.push('暂无已批准规则。', '');
  lines.push('## 已启用固定回答', '');
  for (const row of snapshot.fixedReplies) {
    lines.push(`### ${row.id}`, '', '范围：公司通用', '', `匹配方式：${row.matchMode}`, `关键词：${row.keywords.join('、')}`, '');
    if (!row.authoritative) lines.push('**冲突：存在相同/关联关键词但回答不同的启用话术。本条不能作为确定答案，先核实或转人工。**', '');
    field('固定回答原文', row.reply);
  }
  if (!snapshot.fixedReplies.length) lines.push('暂无已启用固定回答。', '');
  lines.push('## 已审核商品知识与尺码表', '');
  for (const row of snapshot.knowledge) {
    lines.push(`### ${row.title} · ${row.id}`, '', scope(row), '', `类别：${row.kind}`, '');
    if (row.warning) lines.push(`**${row.warning}**`, '');
    field('已审核正文', row.body);
    if (row.sourceTrainingSampleId) lines.push('说明：本条来自已审核标准问答；历史买家前文已排除。', '');
  }
  if (!snapshot.knowledge.length) lines.push('暂无适用的已审核知识。', '');
  lines.push('## 已审核标准问答', '');
  for (const row of snapshot.trainingSamples) {
    lines.push(`### ${row.id}`, '', scope(row), '', `接待标记：${row.route || '依据资料回答'}`, '');
    if (row.route) lines.push('此样本要求人工接管；下列标准回答仅为学习参考，不能据此承诺已完成业务操作。', '');
    field('问题', row.question); field('标准回答', row.answer);
    if (row.actions.length) field('批准动作元数据（须验证渠道能力及原件）', JSON.stringify(row.actions, null, 2));
  }
  if (!snapshot.trainingSamples.length) lines.push('暂无适用的已审核问答。', '');
  lines.push('## 素材清单', '', '仅元数据，不含原件或可直接使用的签名链接。迁移时需另外提供原件并重新绑定。', '');
  for (const row of snapshot.mediaManifest) {
    lines.push(`- ${row.name}；类型：${row.kind}；MIME：${row.mimeType || '未知'}；字节数：${row.bytes ?? '未知'}；标识：${row.id}；引用：${row.references.map(ref => `${ref.source}/${ref.id}`).join('、')}${row.available ? '' : '；原件不可用'}`);
  }
  if (!snapshot.mediaManifest.length) lines.push('暂无已审核资料引用的素材。');
  if (snapshot.exclusions.length) {
    lines.push('', '## 排除记录', '', '以下记录因范围不成立或关联审核状态不一致而排除，未将其放宽为通用资料：', '');
    for (const row of snapshot.exclusions) lines.push(`- ${row.source}/${row.id}：${row.reason}`);
  }
  lines.push('', '## 数量核对', '', JSON.stringify(snapshot.summary, null, 2), '');
  return lines.join('\n');
}

export function createTrainingExperience({ db, isMember, clock = Date.now }) {
  const hasTable = table => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const select = (table, sql) => hasTable(table) ? db.prepare(sql).all() : [];
  function authorize(actor) {
    if (!actor || typeof actor.id !== 'string' || !hasTable('access_users')) throw new AppError('请先登录超级管理员账号。', 401);
    const stored = db.prepare('SELECT role,disabled FROM access_users WHERE id=?').get(actor.id);
    if (!stored || stored.disabled || stored.role !== 'owner' || typeof isMember !== 'function' || !isMember(actor.id)) throw new AppError('只有有效的超级管理员可以导出AI经验。', 403);
  }
  function exportExperience(input = {}, actor) {
    authorize(actor);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('导出参数格式不正确。');
    const format = input.format || 'markdown';
    if (!['markdown', 'json'].includes(format)) throw new AppError('导出格式仅支持 markdown 或 json。');
    const identifier = (value, label) => {
      if (value === undefined || value === null || value === '') return null;
      if (typeof value !== 'string' || value.length > 200 || !value.trim()) throw new AppError(label + '格式不正确。');
      return value.trim();
    };
    const accountId = identifier(input.accountId, '店铺编号'), productId = identifier(input.productId, '商品编号');
    const accounts = new Map(select('channel_accounts', 'SELECT id,platform,name FROM channel_accounts ORDER BY id').map(row => [row.id, row]));
    const products = new Map(select('products', 'SELECT id,title,sku,status FROM products ORDER BY id').map(row => [row.id, row]));
    if (accountId && !accounts.has(accountId)) throw new AppError('所选店铺不存在。', 404);
    if (productId && products.get(productId)?.status !== 'active') throw new AppError('所选商品不存在或已归档。', 404);
    const exclusions = [];
    function scoped(row, source) {
      // A filtered export must not reveal even exclusion metadata from another
      // store or an unrelated product.
      if (accountId && row.account_id && row.account_id !== accountId || productId && row.product_id && row.product_id !== productId) return null;
      const account = row.account_id ? accounts.get(row.account_id) : null;
      const product = row.product_id ? products.get(row.product_id) : null;
      if (row.account_id && !account || row.product_id && product?.status !== 'active' || row.platform_id && account && row.platform_id !== account.platform) {
        exclusions.push({ source, id: row.id, reason: '店铺/商品缺失、已归档或店铺与平台范围冲突' }); return null;
      }
      if (accountId && (row.account_id && row.account_id !== accountId || row.platform_id && row.platform_id !== accounts.get(accountId).platform)) return null;
      if (productId && row.product_id && row.product_id !== productId) return null;
      const platformId = row.platform_id || account?.platform || null;
      return { accountId: account?.id || null, accountName: account ? safeText(account.name) : null,
        platformId, platformName: platformId ? platformNames.get(platformId) || safeText(platformId) : null,
        productId: product?.id || null, productTitle: product ? safeText(product.title) : null, productSku: product ? safeText(product.sku) : null };
    }
    const media = new Map();
    function addMedia(row, reference) {
      const key = row.id;
      if (!media.has(key)) media.set(key, { id: key, name: safeName(row.name || row.caption || '未命名素材'), kind: ['image', 'video', 'file', 'audio', 'unknown'].includes(row.kind) ? row.kind : 'image',
        mimeType: row.mime_type ? safeText(row.mime_type) : null, bytes: row.bytes ?? null, available: !!row.available, references: [] });
      const refs = media.get(key).references;
      if (!refs.some(ref => ref.source === reference.source && ref.id === reference.id)) refs.push(reference);
    }
    function asset(id, reference) {
      if (typeof id !== 'string') return null;
      const row = hasTable('chat_images') ? db.prepare('SELECT id,name,mime_type,kind,length(image) AS bytes FROM chat_images WHERE id=?').get(id) : null;
      addMedia(row ? { ...row, available: true } : { id, name: '缺失素材', kind: 'unknown', available: false }, reference);
      return { type: 'asset', id, available: !!row };
    }
    function actions(value, reference, mustHandoff) {
      if (mustHandoff) return [];
      return parseArray(value).flatMap(action => {
        if (!action || typeof action !== 'object') return [];
        if (action.type === 'asset') { const result = asset(action.id, reference); return result ? [result] : []; }
        if (action.type === 'quote') return [{ type: 'quote' }];
        if (action.type === 'product' && typeof action.id === 'string') {
          const product = products.get(action.id);
          return product?.status === 'active' ? [{ type: 'product', id: product.id, title: safeText(product.title) }] : [];
        }
        if (action.type === 'link' && typeof action.url === 'string') {
          const url = publicUrl(action.url);
          return [{ type: 'link', ...(url ? { url: safeText(url) } : { unavailableReason: '私密或签名链接已排除，迁移后需重新配置' }) }];
        }
        return [];
      });
    }
    const samples = select('training_samples', "SELECT id,account_id,product_id,question,answer,status,route,knowledge_id FROM training_samples ORDER BY id");
    const samplesByKnowledge = new Map(samples.filter(row => row.knowledge_id).map(row => [row.knowledge_id, row]));
    const trainingSamples = samples.filter(row => row.status === 'approved').flatMap(row => {
      const scope = scoped(row, 'training-sample');
      if (!scope) return [];
      const actionRow = hasTable('training_sample_actions') ? db.prepare('SELECT actions FROM training_sample_actions WHERE sample_id=?').get(row.id) : null;
      const route = row.route ? (['manual', 'invoice', 'after-sales'].includes(row.route) ? row.route : 'human') : null;
      return [{ id: row.id, scope, question: safeText(row.question), answer: safeText(row.answer), route,
        answerIsReferenceOnly: !!route, actions: actions(actionRow?.actions, { source: 'training-sample', id: row.id }, !!route) }];
    });
    const accountScope = hasTable('knowledge_accounts') ? new Map(db.prepare('SELECT knowledge_id,account_id FROM knowledge_accounts').all().map(row => [row.knowledge_id, row.account_id])) : new Map();
    const platformScope = hasTable('knowledge_platforms') ? new Map(db.prepare('SELECT knowledge_id,platform_id FROM knowledge_platforms').all().map(row => [row.knowledge_id, row.platform_id])) : new Map();
    const knowledge = select('knowledge', "SELECT id,product_id,title,body,kind FROM knowledge WHERE status='approved' ORDER BY id").flatMap(row => {
      const scope = scoped({ ...row, account_id: accountScope.get(row.id), platform_id: platformScope.get(row.id) }, 'knowledge');
      if (!scope) return [];
      const sample = samplesByKnowledge.get(row.id);
      if (sample && (sample.status !== 'approved' || sample.route || sample.account_id !== scope.accountId || sample.product_id !== scope.productId)) {
        exclusions.push({ source: 'knowledge', id: row.id, reason: '关联训练问答审核状态或适用范围不一致' }); return [];
      }
      const body = sample ? `买家问法：${safeText(sample.question)}\n店主审核后的标准回答：${safeText(sample.answer)}\n来源：已审核标准问答；历史买家上下文不随经验包迁移。` : safeText(row.body.replace(/\n历史样本前文[^\n]*\n[\s\S]*?(?=\n来源：已审核|$)/g, '\n[历史买家上下文已排除]'));
      return [{ id: row.id, title: safeText(row.title), kind: safeText(row.kind), scope, body, ...(sample ? { sourceTrainingSampleId: sample.id } : {}) }];
    });
    const knowledgeById = new Map(knowledge.map(row => [row.id, row]));
    for (const row of select('knowledge_images', 'SELECT id,knowledge_id,caption,length(image) AS bytes FROM knowledge_images ORDER BY id')) {
      if (knowledgeById.has(row.knowledge_id)) addMedia({ ...row, kind: 'image', available: true }, { source: 'knowledge', id: row.knowledge_id });
    }
    for (const row of select('size_chart_images', 'SELECT id,knowledge_id,asset_id,caption,width,height FROM size_chart_images ORDER BY id')) {
      if (knowledgeById.has(row.knowledge_id)) asset(row.asset_id, { source: 'size-chart', id: row.knowledge_id });
    }
    const scopedRules = select('training_coach_rules', "SELECT id,type,title,content,keywords,question,answer,account_id,product_id,version,knowledge_id FROM training_coach_rules WHERE status='approved' ORDER BY id").flatMap(row => {
      if (!['guidance', 'handoff', 'qa'].includes(row.type)) { exclusions.push({ source: 'training-rule', id: row.id, reason: '未知规则类型' }); return []; }
      let scope = scoped(row, 'training-rule');
      if (!scope) return [];
      if (row.type === 'qa' && row.knowledge_id && !knowledgeById.has(row.knowledge_id)) {
        exclusions.push({ source: 'training-rule', id: row.id, reason: '关联知识未审核、范围不适用或已归档' }); return [];
      }
      let warning = null;
      if (row.type === 'qa' && row.knowledge_id) {
        const linked = knowledgeById.get(row.knowledge_id), ks = linked.scope;
        if (scope.accountId && ks.accountId && scope.accountId !== ks.accountId || scope.productId && ks.productId && scope.productId !== ks.productId || scope.platformId && ks.platformId && scope.platformId !== ks.platformId) {
          exclusions.push({ source: 'training-rule', id: row.id, reason: '规则与关联知识范围冲突' }); return [];
        }
        scope = scoped({ id: row.id, account_id: scope.accountId || ks.accountId, product_id: scope.productId || ks.productId, platform_id: ks.platformId || scope.platformId }, 'training-rule');
        if (!scope) return [];
        const mirror = safeText(`买家问题：${row.question}\n店主确认的标准回答：${row.answer}\n来源：超级管理员已确认的训练对话。仅在对应店铺和商品范围内使用。`);
        linked.sourceCoachRuleId = row.id;
        if (linked.body !== mirror) {
          warning = '关联训练问答与知识正文不同步，存在冲突；两种表述均不能作为确定答案，须先核实或转人工';
          linked.authoritative = false; linked.warning = warning;
        }
      }
      const mandatoryHandoffCategory = row.type === 'qa' ? immediateHandoffCategory(row.question) : null;
      return [{ id: row.id, type: row.type, title: safeText(row.title), content: safeText(row.content),
        keywords: parseArray(row.keywords).filter(word => typeof word === 'string').map(safeText), question: safeText(row.question), answer: safeText(row.answer),
        version: Number.isInteger(row.version) ? row.version : 1, scope, authoritative: !warning,
        ...(warning ? { warning } : {}), ...(mandatoryHandoffCategory ? { mandatoryHandoffCategory, answerIsReferenceOnly: true } : {}),
        ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}) }];
    });
    const conflicts = hasTable('fixed_replies') ? conflictingFixedReplyIds(db) : new Set();
    const fixedReplies = select('fixed_replies', 'SELECT id,keywords,reply,match_mode FROM fixed_replies WHERE enabled=1 ORDER BY id').map(row => ({
      id: row.id, scope: { accountId: null, platformId: null, productId: null }, keywords: parseArray(row.keywords).filter(word => typeof word === 'string').map(safeText),
      matchMode: row.match_mode, reply: safeText(row.reply), authoritative: !conflicts.has(row.id), ...(conflicts.has(row.id) ? { warning: '启用话术存在关键词关联冲突，不能作为确定答案；先核实或转人工' } : {}) }));
    const style = hasTable('settings') ? db.prepare("SELECT json_extract(value,'$.storeName') AS storeName,json_extract(value,'$.brandTone') AS brandTone,json_extract(value,'$.shortReplies') AS shortReplies FROM settings WHERE id=1").get() : null;
    const generatedAt = new Date(clock()).toISOString();
    const mediaManifest = [...media.values()].sort(sortById);
    const summary = { rules: scopedRules.length, fixedReplies: fixedReplies.length, knowledge: knowledge.length, trainingSamples: trainingSamples.length,
      mediaManifest: mediaManifest.length, conflicts: fixedReplies.filter(row => !row.authoritative).length + scopedRules.filter(row => !row.authoritative).length, excluded: exclusions.length, complete: true };
    if (summary.rules + summary.fixedReplies + summary.knowledge + summary.trainingSamples + summary.mediaManifest > MAX_EXPORT_RECORDS) throw new AppError('经验记录超过单次导出上限，请按店铺或商品分范围导出。未生成截断文件。', 413);
    const snapshot = { schemaVersion: 1, kind: 'ai-customer-service-approved-experience', generatedAt,
      selection: { accountId, productId, description: [accountId ? `指定店铺 ${safeText(accounts.get(accountId).name)}（包含适用通用资料）` : '全部店铺（逐条保留范围）', productId ? `指定商品 ${safeText(products.get(productId).title)}（包含通用资料）` : '全部在售商品及通用资料'].join('；') },
      hardRules, currentStyle: { storeName: safeText(style?.storeName), brandTone: safeText(style?.brandTone), shortReplies: style?.shortReplies !== 0 },
      scopedRules, fixedReplies, knowledge, trainingSamples, mediaManifest, exclusions, summary };
    const content = format === 'json' ? JSON.stringify(snapshot, null, 2) : markdown(snapshot);
    if (Buffer.byteLength(content, 'utf8') > MAX_EXPORT_BYTES) throw new AppError('经验文件超过24MB，请按店铺或商品分范围导出。未生成截断文件。', 413);
    const localStamp=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(generatedAt)).replace(/[-:]/g,'').replace(' ','-');
    return { filename: `AI客服-已审核经验-${localStamp}.${format === 'json' ? 'json' : 'md'}`,
      mimeType: format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8', content, summary };
  }
  return { export: exportExperience };
}
