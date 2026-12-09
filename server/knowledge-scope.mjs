import { AppError } from './assistant.mjs';
import { CHANNELS } from './channels.mjs';

const platforms = new Set(CHANNELS.map(channel => channel.id));
const scopeKeys = ['scopeType', 'platformId', 'accountId'];
const fail = message => { throw new AppError(message); };

// Scope is stored separately so existing account-scoped and global entries keep
// their meaning. Adding the table never converts or widens an existing entry.
export function ensureKnowledgeScopes(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_platforms (
    knowledge_id TEXT PRIMARY KEY REFERENCES knowledge(id),
    platform_id TEXT NOT NULL
  );`);
}

export function getKnowledgeScope(db, knowledgeId) {
  const row = db.prepare(`SELECT ka.account_id,kp.platform_id,ca.platform AS account_platform
    FROM knowledge k LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id
    LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id
    LEFT JOIN channel_accounts ca ON ca.id=ka.account_id WHERE k.id=?`).get(knowledgeId);
  if (!row) throw new AppError('知识条目不存在。',404);
  if (row.account_id) return { scopeType: 'account', platformId: row.account_platform || row.platform_id || '', accountId: row.account_id };
  if (row.platform_id) return { scopeType: 'platform', platformId: row.platform_id, accountId: '' };
  return { scopeType: 'global', platformId: '', accountId: '' };
}

export function validateKnowledgeScope(db, input = {}, previous = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('知识适用范围格式不正确。');
  const explicit = scopeKeys.some(key => Object.prototype.hasOwnProperty.call(input,key));
  if (!explicit && previous) return validateKnowledgeScope(db,previous);
  for (const key of scopeKeys) if (key in input && input[key] != null && (typeof input[key] !== 'string' || input[key].length > 100)) fail('知识适用范围格式不正确。');
  const accountId = input.accountId?.trim() || '', platformId = input.platformId?.trim() || '';
  const scopeType = input.scopeType || (accountId ? 'account' : platformId ? 'platform' : 'global');
  if (!['global','platform','account'].includes(scopeType)) fail('请选择公司通用、渠道通用或指定店铺账号。');
  if (scopeType === 'global') {
    if (accountId || platformId) fail('公司通用知识不能同时指定渠道或店铺账号。');
    return { scopeType, platformId: '', accountId: '' };
  }
  if (scopeType === 'platform') {
    if (!platforms.has(platformId)) fail('请选择有效的适用渠道。');
    if (accountId) fail('渠道通用知识不能同时指定某个店铺账号。');
    return { scopeType, platformId, accountId: '' };
  }
  if (!accountId) fail('请选择知识适用的店铺账号。');
  const account = db.prepare('SELECT id,platform FROM channel_accounts WHERE id=?').get(accountId);
  if (!account) fail('所选店铺账号不存在。');
  if (platformId && platformId !== account.platform) fail('所选账号不属于这个渠道。');
  if (!platforms.has(account.platform)) fail('所选账号的渠道不受支持。');
  return { scopeType, platformId: account.platform, accountId };
}

export function saveKnowledgeScope(db, knowledgeId, input = {}) {
  const previous = getKnowledgeScope(db,knowledgeId);
  const scope = validateKnowledgeScope(db,input,previous);
  if (!scopeKeys.some(key => Object.prototype.hasOwnProperty.call(input,key))) return scope;
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM knowledge_accounts WHERE knowledge_id=?').run(knowledgeId);
    db.prepare('DELETE FROM knowledge_platforms WHERE knowledge_id=?').run(knowledgeId);
    if (scope.scopeType === 'account') db.prepare('INSERT INTO knowledge_accounts(knowledge_id,account_id) VALUES (?,?)').run(knowledgeId,scope.accountId);
    if (scope.scopeType === 'platform') db.prepare('INSERT INTO knowledge_platforms(knowledge_id,platform_id) VALUES (?,?)').run(knowledgeId,scope.platformId);
    if (ownTransaction) db.exec('COMMIT');
    return scope;
  } catch (error) {
    if (ownTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

// Keep both scope predicates even if a legacy/corrupt row happens to have both
// associations: an inconsistent scope must exclude content, never widen it.
export function applicableKnowledge(db, { productId = null, accountId = null } = {}) {
  return db.prepare(`SELECT k.*,ka.account_id,kp.platform_id
    FROM knowledge k LEFT JOIN products p ON p.id=k.product_id
    LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id
    LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id
    WHERE k.status='approved' AND (k.product_id=? OR k.product_id IS NULL)
    AND (p.id IS NULL OR p.status='active')
    AND (ka.account_id IS NULL OR ka.account_id=?)
    AND (kp.platform_id IS NULL OR kp.platform_id=(SELECT platform FROM channel_accounts WHERE id=?))`)
    .all(productId ?? null,accountId ?? null,accountId ?? null);
}

export function readApprovedKnowledgeImage(db, imageId, accountId = null) {
  return db.prepare(`SELECT i.image,'image/png' AS mime_type,'image' AS kind,'资料.png' AS name
    FROM knowledge_images i JOIN knowledge k ON k.id=i.knowledge_id
    LEFT JOIN products p ON p.id=k.product_id
    LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id
    LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id
    WHERE i.id=? AND k.status='approved' AND (p.id IS NULL OR p.status='active')
    AND (ka.account_id IS NULL OR ka.account_id=?)
    AND (kp.platform_id IS NULL OR kp.platform_id=(SELECT platform FROM channel_accounts WHERE id=?))`)
    .get(imageId,accountId ?? null,accountId ?? null);
}
