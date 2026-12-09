const normalize=value=>String(value||'').normalize('NFKC');
const canonical=value=>{const v=value.toUpperCase();return v==='XXL'?'2XL':v==='XXXL'?'3XL':v==='XXXXL'?'4XL':v;};

// An explicit merchant SKU weight interval is a reference, not permission to
// upsize from a buyer's body shape without measurements. Keep the model's
// normal reply unless it adds a size outside that stated interval.
export function guardOfficialSizeReference({question,history=[],reply,sources=[]}){
  const current=normalize(question);
  if(!/穿.{0,8}(?:大|码|加)|选.{0,4}码|买.{0,4}(?:大|码)|尺码.*(?:推荐|建议)|\b(?:size|fit)\b/i.test(current)||/对比|区别|各个码|各码|全部尺码/.test(current))return null;
  const rows=[];
  for(const source of sources){
    if(source.source!=='wechat-official-online-product'||!Array.isArray(source.skuAttributes))continue;
    for(const attr of source.skuAttributes){
      if(!/尺码|尺寸|size/i.test(attr.name||''))continue;
      const match=normalize(attr.value).match(/^\s*(XS|S|M|L|XL|XXL|XXXL|XXXXL|[2-6]XL)\s*\(\s*(\d+(?:\.\d+)?)\s*[-—–~～至到]\s*(\d+(?:\.\d+)?)\s*(斤|公斤|千克|kg)\s*\)/i);
      if(!match)continue;const low=Number(match[2]),high=Number(match[3]);if(low>high)continue;
      rows.push({size:canonical(match[1]),low,high,unit:match[4].toLowerCase(),sourceId:source.id});
    }
  }
  if(!rows.length)return null;
  const buyerText=[...history.filter(m=>m.role==='buyer').slice(-12).map(m=>m.body||''),question].map(normalize).join('\n');
  const weights=[...buyerText.matchAll(/(\d+(?:\.\d+)?)\s*(斤|公斤|千克|kg)/gi)];
  let value,weightUnit,confirmed=true;
  if(weights.length){const last=weights.at(-1);value=Number(last[1]);weightUnit=last[2].toLowerCase();}
  else {const implied=[...buyerText.matchAll(/(?:体重|重)\s*(?:是|为|约|大概|大约)?\s*(\d{2,3})(?!\d)/g)].at(-1);if(!implied||!rows.every(r=>r.unit==='斤'))return null;value=Number(implied[1]);weightUnit='斤';confirmed=false;}
  if(!(value>0))return null;
  const kilograms=(number,unit)=>unit==='斤'?number/2:number;
  const kg=kilograms(value,weightUnit);
  const matches=rows.filter(row=>kg>=kilograms(row.low,row.unit)&&kg<=kilograms(row.high,row.unit));
  if(!matches.length)return null;
  const allowed=new Set(matches.map(row=>row.size));
  const mentioned=[...normalize(reply).matchAll(/(?<![a-z0-9])(?:[2-6]XL|XXXXL|XXXL|XXL|XL|XS|S|M|L)(?![a-z0-9])/gi)].map(match=>canonical(match[0]));
  if(!mentioned.some(size=>!allowed.has(size))&&!/(?:加大一|大一|升一)(?:个)?码/.test(reply))return null;
  const references=[...new Map(matches.map(row=>[row.size,row])).values()];
  const reference=references.map(row=>`${row.size}（${row.low}–${row.high}${row.unit}）`).join('或');
  const ask=/肚子|腹|腰|胖/.test(buyerText)?'您提到有肚子，方便说一下平时的腰围、喜欢合身还是宽松吗？':'您平时喜欢合身还是宽松？我再结合这款的尺寸帮您看。';
  const prefix=confirmed?'':`您说的${value}是斤对吗？如果是，`;
  return {action:'clarify',answerScope:'knowledge',knowledgeCoverage:'needs-buyer-info',reply:`${prefix}按这款线上规格标注，${value}${weightUnit}可先参考${reference}。${ask}`,reason:'按当前商品明确标注的体重档给参考，补问体型信息，避免无依据升码。',sourceIds:[...new Set(references.map(row=>row.sourceId))],sizeReferenceGuard:true};
}
