const externalIdPattern = /^[0-9]{16,20}$/;
const productPage = '/ecommerce/trade/detail/index.html';
const shortLinkHosts = new Set(['v.douyin.com', 'v.jinritemai.com']);

export function isDoudianId(value) {
  return typeof value === 'string' && externalIdPattern.test(value);
}

export function matchProductReference(db, question) {
  const externalIds = new Set();
  const skus = new Set();
  let unreadableLink = false;
  let malformedId = false;
  const text = question.normalize('NFKC').replace(/https?:\/\/[a-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/gi, link => {
    const address = link.replace(/[.,;!?)'\]]+$/, '');
    if (!URL.canParse(address)) return ' ';
    const url = new URL(address);
    if (shortLinkHosts.has(url.hostname)) unreadableLink = true;
    if (url.hostname === 'haohuo.jinritemai.com' || url.pathname === productPage) {
      const ids = url.searchParams.getAll('id');
      const exactProductPage = url.origin === 'https://haohuo.jinritemai.com' && url.pathname === productPage;
      if (exactProductPage && !url.username && !url.password && ids.length && ids.every(isDoudianId)) {
        for (const id of ids) externalIds.add(id);
      } else {
        unreadableLink = true;
      }
    }
    return ' ';
  }).trim();

  if (isDoudianId(text)) externalIds.add(text);
  else if (/^[0-9]{5,15}$/.test(text)) skus.add(text);
  for (const [,value] of text.matchAll(/商品\s*ID\s*(?:是\s*)?[:=#]?\s*([0-9][a-z0-9_-]*)/gi)) {
    if (isDoudianId(value)) externalIds.add(value);
    else malformedId = true;
  }
  for (const match of text.matchAll(/(?:款[号號]|货号|貨號)\s*(?:是\s*)?[:=#]?\s*([a-z0-9][a-z0-9_-]{0,59})(?![\w-])/gi)) {
    skus.add(match[1].toUpperCase());
  }
  for (const match of text.matchAll(/(?<![\w-])([a-z0-9][a-z0-9_-]{0,59})\s*(?:是|为|為)\s*(?:款[号號]|货号|貨號)/gi)) {
    skus.add(match[1].toUpperCase());
  }
  for (const match of text.matchAll(/(?<![\w-])([a-z0-9][a-z0-9_-]{0,59})\s*(?:(?:这|那)(?:一|个)?款|款(?![号號])|这件|那件)/gi)) {
    const value = match[1].toUpperCase();
    if (isDoudianId(value) && !skus.has(value)) externalIds.add(value);
    else skus.add(value);
  }
  if (!externalIds.size && !skus.size) {
    if (unreadableLink) return { status: 'unreadable-link' };
    return malformedId ? { status: 'unmatched' } : null;
  }

  const byExternalId = db.prepare("SELECT id,title FROM products WHERE status='active' AND doudian_id=?");
  const bySku = db.prepare("SELECT id,title FROM products WHERE status='active' AND sku=? COLLATE NOCASE");
  const candidates = new Map();
  let missing = 0;
  const matchesByReference = [...[...externalIds].map(id => byExternalId.all(id)), ...[...skus].map(sku => bySku.all(sku))];
  for (const matches of matchesByReference) {
    if (!matches.length) missing++;
    for (const product of matches) candidates.set(product.id, product);
  }
  const references = externalIds.size + skus.size;
  if (candidates.size > 1 || (references > 1 && missing) || unreadableLink || malformedId) return { status: 'ambiguous' };
  if (!candidates.size) return { status: 'unmatched' };
  const product = candidates.values().next().value;
  return { status: 'matched', productId: product.id, title: product.title };
}
