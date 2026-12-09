const pick=(row,names)=>names.map(name=>row[name]).find(value=>value!==undefined&&value!==null);

export function maskTrainingText(value) {
  return String(value??'')
    .replace(/\b1[3-9]\d{9}\b/g,'[手机号]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[邮箱]')
    .replace(/\b\d{12,}[\dXx]?\b/g,'[长编号]')
    .replace(/(?:收货地址|收件地址|收货人|收件人|身份证号|身份证|详细地址)\s*[：:]\s*[^\n]+/g,'[收件信息]')
    .trim();
}

function csvRows(text) {
  const delimiter=text.split(/\r?\n/,1)[0].includes('\t')?'\t':',';
  const rows=[];
  let row=[],field='',quoted=false;
  for(let index=0;index<text.length;index++){
    const char=text[index];
    if(char==='"'){
      if(quoted&&text[index+1]==='"'){field+='"';index++;}
      else quoted=!quoted;
    }else if(!quoted&&(char===delimiter||char==='\n')){
      row.push(field.replace(/\r$/,''));field='';
      if(char==='\n'){rows.push(row);row=[];}
    }else field+=char;
  }
  if(quoted)throw new Error('CSV引号未闭合，请检查导出文件。');
  row.push(field.replace(/\r$/,''));
  if(row.some(value=>value.trim()))rows.push(row);
  const headers=rows.shift()?.map(value=>value.trim())??[];
  if(new Set(headers).size!==headers.length)throw new Error('表格列名存在重复。');
  return rows.filter(values=>values.some(value=>value.trim())).map(values=>Object.fromEntries(headers.map((header,index)=>[header,values[index]??''])));
}

function messageRole(value) {
  if(/^(?:buyer|user|customer|买家|用户|顾客|客户)$/i.test(value))return 'buyer';
  if(/^(?:assistant|agent|human|seller|客服|商家|卖家|人工客服|机器人)$/i.test(value))return 'assistant';
  return null;
}

function chatPairs(messages) {
  const pairs=[];
  const history=[];
  let questions=[],answers=[],context=[];
  function flush(){
    if(questions.length&&answers.length)pairs.push({question:questions.join('\n'),answer:answers.join('\n'),context});
    questions=[];answers=[];context=[];
  }
  for(const message of messages){
    const role=messageRole(String(pick(message,['role','sender','角色','发送方'])??''));
    const content=String(pick(message,['content','body','text','内容','消息内容'])??'').trim();
    if(!role||!content)continue;
    if(role==='buyer'){
      if(answers.length)flush();
      if(!questions.length)context=history.slice(-8);
      questions.push(content);
    }else if(questions.length)answers.push(content);
    history.push({role,body:content});
  }
  flush();
  return pairs;
}

function fromObjects(rows) {
  const result=[];
  const conversations=new Map();
  for(const row of rows){
    if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('每条记录需要是问答对象或消息对象。');
    if(Array.isArray(row.messages)){
      result.push(...chatPairs(row.messages));
      continue;
    }
    const question=pick(row,['question','prompt','问题','买家问题','客户问题']);
    const answer=pick(row,['answer','response','回答','回复','客服回复','标准回答']);
    if(question!==undefined||answer!==undefined){
      result.push({question,answer,context:Array.isArray(row.context)?row.context:[]});
      continue;
    }
    const role=pick(row,['role','sender','角色','发送方']);
    if(role===undefined)throw new Error('未找到问题/回答列，或角色/内容列。');
    const cid=String(pick(row,['conversation_id','conversationId','session_id','会话ID','会话编号'])??'single');
    if(!conversations.has(cid))conversations.set(cid,[]);
    conversations.get(cid).push(row);
  }
  for(const messages of conversations.values())result.push(...chatPairs(messages));
  return result;
}

export function parseTrainingText(text,filename) {
  const clean=text.replace(/^\uFEFF/,'').trim();
  if(!clean)throw new Error('导入内容为空。');
  let pairs;
  if(/\.jsonl$/i.test(filename)){
    pairs=fromObjects(clean.split(/\r?\n/).filter(line=>line.trim()).map((line,index)=>{
      try{return JSON.parse(line);}catch{throw new Error('JSONL第'+(index+1)+'行格式不正确。');}
    }));
  }else if(/\.json$/i.test(filename)||/^[\[{]/.test(clean)){
    let value;
    try{value=JSON.parse(clean);}catch{throw new Error('JSON文件格式不正确。');}
    const rows=Array.isArray(value)?value:value?.conversations??value?.samples??(value&&typeof value==='object'?[value]:null);
    if(!Array.isArray(rows))throw new Error('JSON应包含问答数组、messages或conversations。');
    pairs=fromObjects(rows);
  }else if(/\.(?:csv|tsv)$/i.test(filename)){
    pairs=fromObjects(csvRows(clean));
  }else{
    const messages=[];
    for(const line of clean.split(/\r?\n/)){
      const match=line.match(/^\s*(买家|用户|顾客|客户|客服|商家|卖家|人工客服|buyer|user|customer|assistant|agent)\s*[：:]\s*(.*)$/i);
      if(match)messages.push({role:match[1],content:match[2]});
      else if(messages.length)messages.at(-1).content+='\n'+line;
    }
    pairs=chatPairs(messages);
  }
  if(!pairs.length)throw new Error('未提取到完整问答。请使用“问题/回答”列，或“买家：… 客服：…”的文本格式。');
  if(pairs.length>5000)throw new Error('单批最多导入5000组问答，请将文件拆成多批。');
  const errors=[];
  const samples=[];
  pairs.forEach((pair,index)=>{
    const question=maskTrainingText(pair.question);
    const answer=maskTrainingText(pair.answer);
    if(!question||!answer||question.length>2000||answer.length>3000){
      errors.push({row:index+1,reason:'问题或回答为空，或超过2000/3000字。'});
      return;
    }
    const context=pair.context.slice(-8).map(message=>({
      role:messageRole(String(message.role??''))??'buyer',
      body:maskTrainingText(message.body??message.content).slice(0,1500),
    }));
    samples.push({question,answer,context});
  });
  return {samples,errors,total:pairs.length};
}
