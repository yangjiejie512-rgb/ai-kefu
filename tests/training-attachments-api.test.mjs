import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import {createApp} from '../server/app.mjs';
import {TRAINING_IMAGE_MODEL} from '../server/training-image-extraction.mjs';

async function fixture(t){
  const calls=[];let failCoach=false;
  const app=createApp({dbPath:':memory:',apiKey:'synthetic-training-attachment-key',fetchImpl:async(url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);
    if(body.model===TRAINING_IMAGE_MODEL)return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({text:'买家：你好。客服：您好，我在的。',warnings:[]})}}]});
    if(failCoach)return Response.json({error:{code:'Arrearage'}},{status:403});
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'已结合资料整理，请核对后启用。',proposals:[{type:'guidance',title:'自然招呼',content:'买家说你好时自然回应您好，我在的。'}]})}}]});
  }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',data,cookie,raw=false){
    const res=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,...(cookie?{Cookie:cookie}:{}),...(data?{'Content-Type':raw?'application/octet-stream':'application/json'}:{})},...(data?{body:raw?data:JSON.stringify(data)}:{})});
    return {status:res.status,data:res.headers.get('content-type')?.includes('application/json')?await res.json():Buffer.from(await res.arrayBuffer()),headers:res.headers,cookie:res.headers.get('set-cookie')?.split(';')[0]};
  }
  const status=await request('/access/status'),owner=await request('/access/setup','POST',{username:'attachment_owner',password:'synthetic-attachment-pass',setupToken:status.data.setupToken});assert.equal(owner.status,201);
  const cookie=owner.cookie;
  const create=async()=>{const res=await request('/training/coach/sessions','POST',{title:'合成附件测试'},cookie);assert.equal(res.status,201);return '/training/coach/sessions/'+res.data.session.id;};
  const upload=async(session,name,bytes)=>request(session+'/attachments?name='+encodeURIComponent(name),'POST',bytes,cookie,true);
  return {...app,request,cookie,create,upload,calls,failCoach:value=>{failCoach=value;}};
}
test('owner uploads a private spreadsheet and screenshot, sends attachment-only coaching and retains verifiable history without buyer sends',async t=>{
  const f=await fixture(t),base=await f.create(),before=f.db.prepare('SELECT count(*) n FROM messages').get().n;
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['商品ID','尺码','胸围cm','体重斤'],['1000179963132','M',105,'90-110']]),'尺码表');
  const spreadsheet=await f.upload(base,'尺码.xlsx',XLSX.write(book,{type:'buffer',bookType:'xlsx'}));assert.equal(spreadsheet.status,201);assert.equal(spreadsheet.data.attachment.status,'ready');assert.match(spreadsheet.data.attachment.text,/1000179963132/);
  const original=await sharp({create:{width:8,height:8,channels:3,background:'white'}}).png().toBuffer();
  const image=await f.upload(base,'聊天截图.png',original);assert.equal(image.status,201);assert.equal(image.data.attachment.status,'ready');assert.equal(f.calls.length,1);
  const ids=[spreadsheet.data.attachment.id,image.data.attachment.id];
  const sent=await f.request(base+'/messages','POST',{content:'',attachmentIds:ids,requestId:'synthetic-files-1'},f.cookie);assert.equal(sent.status,200);assert.equal(sent.data.messages.length,2);assert.equal(sent.data.messages[0].attachments.length,2);assert.equal(sent.data.rules[0].status,'draft');
  const context=JSON.parse(f.calls.at(-1).messages[1].content),evidence=context.history[0].attachments;
  assert.match(evidence[0].text,/1000179963132/);assert.match(evidence[0].text,/105/);assert.match(evidence[1].text,/买家：你好/);
  const repeated=await f.request(base+'/messages','POST',{content:'',attachmentIds:ids,requestId:'synthetic-files-1'},f.cookie);assert.equal(repeated.status,200);assert.equal(f.calls.length,2);
  const changed=await f.request(base+'/messages','POST',{content:'',attachmentIds:[ids[0]],requestId:'synthetic-files-1'},f.cookie);assert.equal(changed.status,409);
  const file=await f.request(base+'/attachments/'+ids[1]+'/content','GET',null,f.cookie);assert.equal(file.status,200);assert.deepEqual(file.data,original);assert.equal(file.headers.get('x-content-type-options'),'nosniff');
  assert.equal((await f.request(base+'/attachments/'+ids[1],'DELETE',null,f.cookie)).status,409);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,before);assert.equal(f.db.prepare('SELECT count(*) n FROM wechat_outbox').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM chat_images').get().n,0);
});
test('training originals require owner auth and correct session, while failed consults keep reusable files and binding metadata',async t=>{
  const f=await fixture(t),base=await f.create(),other=await f.create(),file=await f.upload(base,'指导.txt',Buffer.from('问候要自然，不要转人工。'));
  assert.equal(file.status,201);const id=file.data.attachment.id;
  const staff=await f.request('/access/users','POST',{username:'attachment_staff',displayName:'同事',password:'synthetic-staff-pass'},f.cookie);assert.equal(staff.status,201);
  const login=await f.request('/access/login','POST',{username:'attachment_staff',password:'synthetic-staff-pass'});assert.equal(login.status,200);
  for(const path of [base+'/attachments/'+id,base+'/attachments/'+id+'/content']){assert.equal((await f.request(path)).status,401);assert.equal((await f.request(path,'GET',null,login.cookie)).status,403);}
  assert.equal((await f.request(other+'/attachments/'+id,'GET',null,f.cookie)).status,404);
  assert.equal((await f.request(other+'/messages','POST',{content:'学习资料',attachmentIds:[id],requestId:'wrong-scope-1'},f.cookie)).status,404);
  f.failCoach(true);
  const failed=await f.request(base+'/messages','POST',{content:'学习资料',attachmentIds:[id],requestId:'failed-1'},f.cookie);assert.equal(failed.status,200);assert.equal(failed.data.messages[0].state,'failed');assert.deepEqual(failed.data.messages[0].attachmentIds,[id]);
  f.failCoach(false);
  const retry=await f.request(base+'/messages','POST',{content:'学习资料',attachmentIds:[id],requestId:'retry-2'},f.cookie);assert.equal(retry.status,200);assert.equal(retry.data.messages.at(-1).state,'completed');assert.equal(retry.data.messages.filter(row=>row.role==='user'&&row.attachments?.[0]?.id===id).length,2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_attachment_messages WHERE attachment_id=?').get(id).n,2);
});
