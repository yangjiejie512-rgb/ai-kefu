export const orderNoteCharacters=value=>typeof value==='string'?Array.from(value).length:0;
const validText=value=>typeof value==='string'&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
  &&!Array.from(value).some(character=>character.length===1&&/[\ud800-\udfff]/.test(character));
const comparisonLines=value=>value.replace(/\r\n?/g,'\n');

function containsCompleteNote(existing,addition){
  // Append uses newline boundaries. Compare complete contiguous line blocks;
  // "请勿加急" or "加急发货" must not swallow a separate "加急" note.
  // Whitespace outside the complete block and CRLF spelling are insignificant
  // for deduplication only; neither draft is rewritten or normalized.
  const incoming=comparisonLines(addition).trim(),lines=comparisonLines(existing).split('\n');
  const width=incoming.split('\n').length;
  for(let start=0;start+width<=lines.length;start++)if(lines.slice(start,start+width).join('\n').trim()===incoming)return true;
  return false;
}

/** Prepare a platform draft only. Saving each target remains an explicit UI action. */
export function appendInternalNoteToPlatformDraft({internalDraft,platformDraft,platformText='',limit=500}={}){
  // An explicitly empty platform draft is an operator edit, not permission to
  // restore the older platform snapshot. Only an absent draft uses the base.
  const original=platformDraft===undefined?platformText:platformDraft;
  const state={ok:false,internalDraft,platformDraft:original,changed:false,alreadyIncluded:false,characters:orderNoteCharacters(original),limit,issue:null};
  const problem=(code,message,extra={})=>({...state,issue:{code,message,...extra}});
  if(!Number.isSafeInteger(limit)||limit<1||limit>500)return problem('INVALID_NOTE_LIMIT','微信备注字数上限须为1～500字。');
  if(!validText(internalDraft)||!validText(original))return problem('INVALID_NOTE_TEXT','备注须为有效文字，不含控制字符；原草稿已保留。');
  if(!internalDraft.trim())return problem('EMPTY_INTERNAL_NOTE','请先填写需要追加的内部备注。');
  const alreadyIncluded=containsCompleteNote(original,internalDraft);
  const separator=original&&!/[\r\n]$/.test(original)?'\n':'';
  const proposed=alreadyIncluded?original:original+separator+internalDraft,characters=orderNoteCharacters(proposed);
  if(characters>limit)return {...problem('PLATFORM_NOTE_TOO_LONG',`追加后微信备注共${characters}字，超过${limit}字，请手动精简后再核对；原草稿已保留。`,{characters,limit}),alreadyIncluded};
  return {...state,ok:true,platformDraft:proposed,changed:proposed!==original,alreadyIncluded,characters};
}
