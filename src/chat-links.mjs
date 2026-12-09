export function safeChatUrl(value) {
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export function chatTextParts(text = '') {
  const parts = []; let from = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>，。！？；、]+/g)) {
    const value = match[0].replace(/[，。！？；、,.!?;)\]）}]+$/u,'');
    const href = safeChatUrl(value); if (!href) continue;
    if (match.index > from) parts.push({ text: text.slice(from,match.index) });
    parts.push({ text:value, href }); from = match.index + value.length;
  }
  if (from < text.length) parts.push({ text:text.slice(from) });
  return parts;
}
