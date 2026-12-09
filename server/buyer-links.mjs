import { matchProductReference } from './product-reference.mjs';

const MAX_LINKS = 5;
const MAX_TEXT = 12000;
const MAX_URL = 2048;
const DOUYIN_PRODUCT_PATH = '/ecommerce/trade/detail/index.html';
const nativeId = value => typeof value === 'string' && /^\d{1,32}$/.test(value) ? value : null;
const exists = (db, table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const clean = value => typeof value === 'string' ? value.trim() : '';
const account = (db, accountId, platform) => typeof accountId === 'string' && !!db.prepare('SELECT 1 FROM channel_accounts WHERE id=? AND platform=?').get(accountId, platform);
const exact = rows => rows.length === 1 ? { status: 'matched', productId: rows[0].id, title: rows[0].title } : { status: rows.length ? 'ambiguous' : 'unmatched' };

function officialWechatUrl(input) {
  if (typeof input !== 'string' || input.length > MAX_URL) return null;
  let url; try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'store.weixin.qq.com' || url.port || url.username || url.password) return null;
  url.hash = '';
  return url.href;
}

/** Called only with a link returned by the official product/h5url/get API. */
export function rememberVerifiedWechatLink(db, { accountId, nativeProductId, url } = {}) {
  const pid = nativeId(nativeProductId), address = officialWechatUrl(url);
  if (!pid || !address || !account(db, accountId, 'wechat')) return false;
  // A generated link is meaningful only for a product that this shop has
  // actually read through its authenticated product API.
  if (!db.prepare('SELECT 1 FROM wechat_products WHERE account_id=? AND product_id=?').get(accountId, pid)) return false;
  db.exec(`CREATE TABLE IF NOT EXISTS wechat_verified_product_links(
    account_id TEXT NOT NULL REFERENCES channel_accounts(id),
    url TEXT NOT NULL,product_id TEXT NOT NULL,updated_at TEXT NOT NULL,
    PRIMARY KEY(account_id,url)
  )`);
  const old = db.prepare('SELECT product_id FROM wechat_verified_product_links WHERE account_id=? AND url=?').get(accountId, address);
  // Conflicting official identities should not silently change an old link.
  if (old && old.product_id !== pid) return false;
  db.prepare('INSERT INTO wechat_verified_product_links VALUES (?,?,?,?) ON CONFLICT(account_id,url) DO UPDATE SET updated_at=excluded.updated_at')
    .run(accountId, address, pid, new Date().toISOString());
  return true;
}

/** Identify the local product, never copy catalog text into approved evidence. */
export function matchVerifiedWechatProduct(db, { accountId, nativeProductId, verifiedCard = null } = {}) {
  const pid = nativeId(nativeProductId);
  if (!pid || !account(db, accountId, 'wechat')) return { status: 'unmatched' };
  if (verifiedCard && (verifiedCard.accountId !== accountId || verifiedCard.id !== pid || verifiedCard.type !== 'product')) return { status: 'unmatched' };
  const mapped = db.prepare(`SELECT DISTINCT p.id,p.title FROM training_samples s
    JOIN training_sample_actions a ON a.sample_id=s.id JOIN products p ON p.id=s.product_id
    LEFT JOIN knowledge k ON k.id=s.knowledge_id
    LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id
    LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id,
    json_each(CASE WHEN json_valid(a.actions) THEN a.actions ELSE '[]' END) j
    WHERE s.status='approved' AND s.route IS NULL AND s.account_id=? AND p.status='active'
    AND (s.knowledge_id IS NULL OR (k.status='approved' AND k.product_id=p.id
      AND (ka.account_id IS NULL OR ka.account_id=?) AND (kp.platform_id IS NULL OR kp.platform_id='wechat')))
    AND j.type='object'
    AND json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.type')='product'
    AND json_extract(CASE WHEN j.type='object' THEN j.value ELSE '{}' END,'$.id')=?`).all(accountId, accountId, pid);
  if (mapped.length) return { ...exact(mapped), nativeProductId: pid, reason: '已审核的本店商品卡片关联' };

  let card;
  if (verifiedCard) {
    // Prevent another shop's verified card, a changed ID or an unsafe numeric
    // coercion from becoming this buyer's local product identity.
    card = verifiedCard;
  } else card = db.prepare('SELECT title,sku FROM wechat_products WHERE account_id=? AND product_id=?').get(accountId, pid);
  if (!card) return { status: 'unmatched', nativeProductId: pid };
  const sku = clean(card.sku), title = clean(card.title);
  if (sku && sku.length <= 100) {
    const matches = db.prepare("SELECT id,title FROM products WHERE status='active' AND sku=? COLLATE NOCASE").all(sku);
    if (matches.length) return { ...exact(matches), nativeProductId: pid, reason: '本店已核验商品款号精确匹配' };
  }
  if (title && title.length <= 300) {
    const matches = db.prepare("SELECT id,title FROM products WHERE status='active' AND title=?").all(title);
    if (matches.length) return { ...exact(matches), nativeProductId: pid, reason: '本店已核验商品完整名称精确匹配' };
  }
  return { status: 'unmatched', nativeProductId: pid };
}

function platformFor(host) {
  if (['haohuo.jinritemai.com', 'v.douyin.com', 'v.jinritemai.com', 'douyin.com', 'www.douyin.com', 'fxg.jinritemai.com'].includes(host)) return 'douyin';
  if (['store.weixin.qq.com', 'shop.weixin.qq.com', 'wxaurl.cn'].includes(host)) return 'wechat';
  if (['v.kuaishou.com', 'link.kuaishou.com', 'shop.kuaishou.com', 'www.kuaishou.com'].includes(host)) return 'kuaishou';
  if (['xhslink.com', 'xiaohongshu.com', 'www.xiaohongshu.com'].includes(host)) return 'xiaohongshu';
  if (['b2b.baidu.com', 'baijiahao.baidu.com', 'www.baidu.com'].includes(host)) return 'baidu';
  return 'unknown';
}

/**
 * Recognize bounded product references without fetching buyer-supplied URLs.
 * An opaque short link is not proof of a product ID, title, price or policy.
 * Any unresolved extra link blocks inheriting the previous conversation item.
 */
export function inspectBuyerLinks({ db, text, accountId = null } = {}) {
  const value = typeof text === 'string' ? text.normalize('NFKC') : '';
  const scanned = value.slice(0, MAX_TEXT), links = [], seen = new Set();
  let truncated = value.length > MAX_TEXT;
  for (const match of scanned.matchAll(/(?:https?:\/\/|www\.)[a-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/gi)) {
    const raw = match[0].replace(/[.,;!?)']+$/, '');
    let url; try { url = new URL(/^www\./i.test(raw) ? 'https://' + raw : raw); } catch {
      if (links.length === MAX_LINKS) { truncated = true; break; }
      links.push({ url: raw.slice(0, MAX_URL), label: '无法读取的链接', platform: 'unknown', status: 'unsupported' });
      continue;
    }
    const address = url.href;
    if (seen.has(address)) continue;
    seen.add(address);
    if (links.length === MAX_LINKS) { truncated = true; break; }
    const platform = platformFor(url.hostname), row = { url: address.slice(0, MAX_URL), label: url.hostname, platform, status: 'unsupported' };
    if (raw.length > MAX_URL || url.username || url.password || url.port || !['http:', 'https:'].includes(url.protocol)) {
      row.url = url.origin + url.pathname.slice(0, 200); // No embedded credential in the analysis result.
      links.push(row); continue;
    }
    if (platform === 'douyin') {
      const ids = url.searchParams.getAll('id');
      if (url.origin === 'https://haohuo.jinritemai.com' && url.pathname === DOUYIN_PRODUCT_PATH && ids.length && ids.every(id => /^\d{16,20}$/.test(id))) {
        const result = matchProductReference(db, address);
        Object.assign(row, { status: result?.status === 'matched' ? 'matched' : 'unresolved', ...(new Set(ids).size === 1 ? { productId: ids[0] } : {}), ...(result?.status === 'matched' ? { matchedProductId: result.productId, title: result.title } : {}) });
      } else row.status = 'unresolved';
    } else if (platform === 'wechat') {
      row.status = 'unresolved';
      const canonical = officialWechatUrl(address);
      if (canonical && account(db, accountId, 'wechat') && exists(db, 'wechat_verified_product_links')) {
        const mapped = db.prepare('SELECT product_id FROM wechat_verified_product_links WHERE account_id=? AND url=?').get(accountId, canonical);
        if (mapped) {
          const result = matchVerifiedWechatProduct(db, { accountId, nativeProductId: mapped.product_id });
          Object.assign(row, { productId: mapped.product_id, ...(result.status === 'matched' ? { status: 'matched', matchedProductId: result.productId, title: result.title } : {}) });
        }
      }
    } else if (platform !== 'unknown') row.status = 'unresolved';
    links.push(row);
  }
  const known = [...new Set(links.filter(link => link.status === 'matched').map(link => link.matchedProductId))];
  let productMatch = null;
  if (links.length || truncated) {
    if (truncated || known.length > 1 || known.length && links.some(link => link.status !== 'matched')) productMatch = { status: 'ambiguous' };
    else if (known.length === 1) {
      // Explicit text references still participate: a link for A plus SKU B
      // must never silently bind to either product.
      const remaining = scanned.replace(/(?:https?:\/\/|www\.)[a-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/gi, ' ');
      const explicit = matchProductReference(db, remaining);
      productMatch = explicit && (explicit.status !== 'matched' || explicit.productId !== known[0])
        ? { status: 'ambiguous' }
        : { status: 'matched', productId: known[0], title: links.find(link => link.matchedProductId === known[0]).title };
    } else productMatch = { status: 'unreadable-link' };
  }
  return { hasLinks: !!links.length || truncated, links, productMatch, ...(truncated ? { truncated: true } : {}) };
}
