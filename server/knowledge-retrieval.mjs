import { applicableKnowledge } from './knowledge-scope.mjs';

export const KNOWLEDGE_RETRIEVAL_LIMITS = Object.freeze({ maxItems: 80, maxChars: 48000 });
const normalize = value => String(value ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const grams = value => {
  const chars = [...normalize(value)];
  return new Set(chars.length === 1 ? chars : chars.slice(0, -1).map((char, index) => char + chars[index + 1]));
};
const sizing = /尺码|尺寸|选码|多大码|穿.{0,4}码|几个[加x]|几加|身高|体重|胸围|腰围|臀围|肩宽|衣长|袖长|袖口|领围|领口|领子|下摆|裤长|裤腰|大腿围|试穿|松紧|宽松|合身|\d\s*(?:斤|公斤|kg|厘米|cm)|\b(?:xxxl|xxl|xl|[sml])\b/i;
const sizeTable = /尺码表识别文本|尺码表|尺寸表|建议体重|推荐体重|参考体重|试穿表/;
const explicitTopic = /尺码|尺寸|选码|身高|体重|领子|领口|胸围|腰围|肩宽|衣长|袖长|面料|材质|成分|厚薄|弹性|洗护|洗涤|清洗|机洗|手洗|缩水|掉色|起球|发货|到货|物流|快递|运费|退货|退款|售后|换货|发票|价格|多少钱|优惠|库存|有货|颜色|色差|款式|口袋|拉链/;

function queryContext(question, history) {
  const current = String(question ?? '').slice(0, 2000);
  // Buyer facts and references are useful for follow-ups; prior AI replies are
  // never evidence. Keep the most recent buyer messages and cap scoring work.
  const recent = (Array.isArray(history) ? history : []).slice(-24)
    .filter(message => message?.role === 'buyer').slice(-6).reverse()
    .map(message => {
      let meta = {};
      try { meta = typeof message.meta === 'string' ? JSON.parse(message.meta) : message.meta ?? {}; } catch {}
      return [message.body ?? message.content ?? '', meta.reference?.text ?? ''].join(' ').slice(0, 1000);
    });
  return {
    current: grams(current),
    recent: recent.map(grams),
    // An explicit new topic must not inherit an old sizing consultation.
    sizing: sizing.test(current) || (!explicitTopic.test(current) && recent.some(text => sizing.test(text))),
  };
}

function overlap(text, tokens) {
  if (!tokens.size) return 0;
  let matches = 0;
  for (const token of tokens) if (text.includes(token)) matches++;
  return matches / tokens.size;
}

function relevance(text, context) {
  const normalized = normalize(text);
  const current = overlap(normalized, context.current);
  // Context contributes at most 20, so a matching current topic dominates it.
  const recent = context.recent.reduce((score, tokens, index) => Math.max(score, overlap(normalized, tokens) / (index + 1)), 0);
  const sizeMatch = context.sizing && sizing.test(text);
  return current * 100 + recent * 20 + (sizeMatch ? 30 : 0) + (context.sizing && sizeTable.test(text) ? 25 : 0);
}

function excerpt(body, limit, context) {
  if (body.length <= limit) return body;
  const marker = '[资料节选，未包含全文]\n';
  if (limit <= marker.length) return marker.slice(0, limit);
  const chunks = [];
  for (let start = 0; start < body.length;) {
    let end = Math.min(start + 700, body.length);
    const newline = body.lastIndexOf('\n', end);
    if (newline >= start + 350) end = newline + 1;
    const text = body.slice(start, end);
    chunks.push({ start, text, score: relevance(text, context) });
    start = end;
  }
  chunks.sort((a, b) => b.score - a.score || a.start - b.start);
  const selected = [], separator = '\n[…]\n';
  let remaining = limit - marker.length;
  for (const chunk of chunks) {
    const available = remaining - (selected.length ? separator.length : 0);
    if (available <= 0 || (selected.length && available < 150)) break;
    let text = chunk.text;
    if (text.length > available) {
      // Keep the matching portion even when the budget is smaller than a
      // chunk. This also finds OCR size tables at the end of a long import.
      let anchor = -1;
      for (const token of context.current) {
        const index = text.toLowerCase().indexOf(token);
        if (index >= 0) { anchor = index; break; }
      }
      if (anchor < 0 && context.sizing) anchor = text.search(sizeTable);
      if (anchor < 0 && context.sizing) anchor = text.search(sizing);
      const offset = Math.max(0, Math.min(text.length - available, anchor < 0 ? 0 : anchor - Math.floor(available / 3)));
      text = text.slice(offset, offset + available);
    }
    selected.push({ start: chunk.start, text });
    remaining -= text.length + (selected.length > 1 ? separator.length : 0);
  }
  return marker + selected.sort((a, b) => a.start - b.start).map(chunk => chunk.text).join(separator);
}

/**
 * Retrieve only approved, applicable evidence. Small libraries are returned in
 * full, rather than dropping everything after the first five lexical matches.
 * The array's non-enumerable `coverage` property must be forwarded explicitly
 * to the model/UI: a bounded excerpt is not proof that missing facts do not exist.
 */
export function retrieveApprovedKnowledge(db, question, productId, accountId = null, history = []) {
  const context = queryContext(question, history);
  const rows = applicableKnowledge(db, { productId, accountId }).map((row, index) => ({
    ...row,
    score: relevance(`${row.title}\n${row.body}`, context),
    retrievalOrder: index,
  })).sort((a, b) => b.score - a.score
    || Number(b.product_id === productId && productId != null) - Number(a.product_id === productId && productId != null)
    || a.retrievalOrder - b.retrievalOrder);
  const { maxItems, maxChars } = KNOWLEDGE_RETRIEVAL_LIMITS;
  const desired = rows.slice(0, maxItems);
  const cost = row => row.title.length + row.body.length;
  // Reserve enough space for every selected entry, including short entries
  // ranked below a large import. Higher relevance gets the remaining budget.
  let reserve = desired.reduce((sum, row) => sum + Math.min(400, cost(row)), 0);
  let remaining = maxChars;
  const selected = [], excerptedIds = [];
  for (const row of desired) {
    reserve -= Math.min(400, cost(row));
    const allowance = remaining - reserve;
    let title = row.title, body = row.body;
    if (cost(row) > allowance) {
      // Titles are metadata, not a reason to crowd the approved body out.
      title = title.slice(0, Math.min(200, Math.floor(allowance / 4)));
      body = excerpt(body, Math.max(0, allowance - title.length), context);
      excerptedIds.push(row.id);
    }
    const { retrievalOrder, ...source } = row;
    selected.push({ ...source, title, body, ...(cost(row) > allowance ? { excerpted: true } : {}) });
    remaining -= title.length + body.length;
  }
  const omitted = rows.slice(selected.length);
  Object.defineProperty(selected, 'coverage', { value: {
    total: rows.length,
    included: selected.length,
    omitted: omitted.length,
    complete: !omitted.length && !excerptedIds.length,
    includedChars: maxChars - remaining,
    maxItems,
    maxChars,
    excerptedIds,
    omittedRelevantCount: omitted.filter(row => row.score > 0).length,
    reason: omitted.length || excerptedIds.length ? 'budget' : null,
  } });
  return selected;
}
