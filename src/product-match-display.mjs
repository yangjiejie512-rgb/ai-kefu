const metaOf=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};

// Ingestion can only compare the buyer's code with local product files. Prefer
// the verified result of that exact turn once the live shop lookup completes.
export function messageProductMatch(message,messages=[]){
  const original=metaOf(message).productMatch;
  if(!original||original.officialVerified===true||message?.role!=='buyer'||!message.id)return original;
  const proof=messages.findLast(row=>{
    const meta=metaOf(row),match=meta.productMatch;
    return row.role==='assistant'&&meta.replyTo===message.id&&(!row.conversation_id||!message.conversation_id||row.conversation_id===message.conversation_id)
      &&!['cancelled','failed'].includes(meta.delivery)&&match?.officialVerified===true&&/^\d{1,32}$/u.test(match.nativeProductId||'')&&typeof match.title==='string'&&!!match.title.trim();
  });
  return proof?metaOf(proof).productMatch:original;
}
