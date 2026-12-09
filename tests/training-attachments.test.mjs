import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {crc32} from 'node:zlib';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {AppError} from '../server/assistant.mjs';
import {createTrainingAttachments,MAX_TRAINING_ATTACHMENT_BYTES,MAX_TRAINING_ATTACHMENT_CONTEXT} from '../server/training-attachments.mjs';
import {validateSizeChartImage} from '../server/size-charts.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGN89uEXAwMDEwMYQCkANbAC1jAV+VQAAAAASUVORK5CYII=','base64');
const status=code=>error=>error.status===code;
function fixture(t,options={}){
  const db=openStore(':memory:');createAccessControl(db);
  for(const [id,role] of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'synthetic-unused-hash',0,now(),now());
  for(const id of ['shop-one','shop-two'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  let member=true;const owner={id:'owner'},support={id:'support'},isMember=()=>member;
  const coach=createTrainingCoach({db,consult:async()=>({reply:'待审核',proposals:[]}),isMember});
  const api=createTrainingAttachments({db,isMember,...options});
  const start=(input={})=>coach.createSession(input,owner).session.id;
  const save=(sid,name='指导.txt',text='问候可以直接回应',actor=owner)=>api.save(sid,{name},Buffer.from(text),actor);
  const message=(sid,id='user-one',role='user')=>{db.prepare('INSERT INTO training_coach_messages(id,session_id,role,content,state,request_id,meta,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id,sid,role,'测试','completed',id,'{}',now());return id;};
  t.after(async()=>{await api.close();db.close();});
  return {db,api,coach,owner,support,start,save,message,membership:value=>{member=value;}};
}

test('training originals and extracted text require the actual active owner membership',async t=>{
  const f=fixture(t),sid=f.start(),{attachment}=await f.save(sid);
  assert.throws(()=>f.api.get(sid,attachment.id,null),status(401));
  assert.throws(()=>f.api.get(sid,attachment.id,{...f.support,role:'owner'}),status(403));
  await assert.rejects(f.save(sid,'指导.txt','内容',f.support),status(403));
  f.membership(false);assert.throws(()=>f.api.read(sid,attachment.id,f.owner),status(403));
  f.membership(true);f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run();
  assert.throws(()=>f.api.get(sid,attachment.id,f.owner),status(401));
});

test('training storage preserves originals and long product IDs while masking personal data in extracted copies',async t=>{
  const f=fixture(t),sid=f.start(),original='商品ID 1000179963132\n订单号 003740376021448671232\n胸围105cm 建议90-110斤\n电话13800138000 邮箱 test@example.com API Key: sk-syntheticsecret00000000 密码：synthetic-password';
  const chatAssets=()=>f.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_images'").get()?f.db.prepare('SELECT count(*) n FROM chat_images').get().n:null,before=chatAssets();
  const {attachment}=await f.save(sid,'尺码说明.txt',original);
  assert.equal(attachment.status,'ready');assert.equal(attachment.kind,'text');assert.equal(attachment.mimeType,'text/plain');
  for(const value of ['1000179963132','003740376021448671232','105cm','90-110斤'])assert.ok(attachment.text.includes(value));
  for(const secret of ['13800138000','test@example.com','sk-syntheticsecret','synthetic-password'])assert.equal(attachment.text.includes(secret),false);
  assert.equal(f.api.read(sid,attachment.id,f.owner).bytes.toString(),original);
  assert.equal(chatAssets(),before);
  assert.equal('text' in f.api.select(sid,[attachment.id],f.owner)[0],false);
});

test('validated screenshots are read through the injected image extractor, never chat assets',async t=>{
  const calls=[],f=fixture(t,{extractImage:async input=>{calls.push(input);return {text:'商品ID 1000179963132，M 胸围105cm',warnings:[],model:'synthetic-vision',coverage:{images:1}};}}),sid=f.start();
  const {attachment}=await f.api.save(sid,{name:'截图.png',mimeType:'image/png'},png,f.owner);
  assert.equal(attachment.kind,'image');assert.equal(attachment.status,'ready');assert.equal(attachment.model,'synthetic-vision');
  assert.deepEqual(calls[0].bytes,png);assert.equal(calls[0].extension,'png');assert.ok(calls[0].signal instanceof AbortSignal);
  assert.deepEqual(f.api.read(sid,attachment.id,f.owner).bytes,png);
  for(const [name,mimeType,bytes] of [['伪造.png','image/png',Buffer.from('<script>')],['错格式.jpg','image/jpeg',png],['错声明.png','image/jpeg',png]]){
    await assert.rejects(f.api.save(sid,{name,mimeType},bytes,f.owner));
  }
  assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_attachments').get().n,1);
});

test('unsupported, empty and oversized uploads are rejected before persistence',async t=>{
  const f=fixture(t),sid=f.start();
  await assert.rejects(f.save(sid,'程序.exe','content'),status(415));
  await assert.rejects(f.save(sid,'空白.txt',''),status(413));
  await assert.rejects(f.api.save(sid,{name:'大文件.txt'},Buffer.alloc(MAX_TRAINING_ATTACHMENT_BYTES+1,65),f.owner),status(413));
  assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_attachments').get().n,0);
});

test('training screenshots can exceed 5MB while the existing size chart default remains unchanged',async t=>{
  const chunk=Buffer.alloc(6*1024*1024);chunk.writeUInt32BE(chunk.length-12);chunk.write('tEXt',4,'ascii');chunk.fill(65,8,chunk.length-4);chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
  const bytes=Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
  assert.throws(()=>validateSizeChartImage({name:'大截图.png',mimeType:'image/png',data:bytes.toString('base64')}),status(413));
  const f=fixture(t,{extractImage:async()=>({text:'大图读取成功',warnings:[]})}),sid=f.start(),{attachment}=await f.api.save(sid,{name:'大截图.png'},bytes,f.owner);
  assert.equal(attachment.status,'ready');assert.equal(attachment.bytes,bytes.length);assert.deepEqual(f.api.read(sid,attachment.id,f.owner).bytes,bytes);
});

test('failed parsing preserves the private original and retries without leaking raw provider errors',async t=>{
  let fail=true;const f=fixture(t,{extractDocument:async()=>{if(fail)throw Error('PRIVATE-PROVIDER-KEY-AND-STACK');return {text:'已重新读取',warnings:[],kind:'document'};}}),sid=f.start();
  const {attachment}=await f.save(sid,'指导.docx','synthetic original');
  assert.equal(attachment.status,'failed');assert.equal(attachment.text,'');assert.equal(JSON.stringify(attachment).includes('PRIVATE-'),false);
  assert.equal(f.api.read(sid,attachment.id,f.owner).bytes.toString(),'synthetic original');
  assert.throws(()=>f.api.select(sid,[attachment.id],f.owner),status(409));
  fail=false;const retried=await f.api.retry(sid,attachment.id,f.owner);assert.equal(retried.attachment.status,'ready');assert.equal(retried.attachment.kind,'document');
});

test('unreadable or unconfigured image attachments cannot be passed as read training material',async t=>{
  const f=fixture(t),sid=f.start(),result=await f.api.save(sid,{name:'截图.png'},png,f.owner);
  assert.equal(result.attachment.status,'failed');assert.match(result.attachment.warnings.join(''),/图像识别/);
  const blank=fixture(t,{extractDocument:async()=>({kind:'pdf',text:'',warnings:['扫描PDF没有可复制文字'],coverage:{pages:2}})}),blankSid=blank.start();
  const {attachment}=await blank.save(blankSid,'扫描.pdf','%PDF-synthetic');
  assert.equal(attachment.status,'failed');assert.match(attachment.warnings.join(''),/未读取到/);assert.throws(()=>blank.api.context(blankSid,[attachment.id],blank.owner),status(409));
});

test('owner permissions and session scope are checked again after an asynchronous extraction',async t=>{
  for(const revoke of [f=>f.membership(false),f=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run(),(f,sid)=>f.db.prepare('UPDATE training_coach_sessions SET account_id=? WHERE id=?').run('shop-two',sid)]){
    let f,sid;f=fixture(t,{extractDocument:async()=>{revoke(f,sid);return {text:'PRIVATE EXTRACTED RESPONSE',warnings:[]};}});sid=f.start({accountId:'shop-one'});
    await assert.rejects(f.save(sid),error=>[401,403,409].includes(error.status));
    const stored=f.db.prepare('SELECT extraction_status,extracted_text FROM training_coach_attachments').get();
    assert.equal(stored.extraction_status,'failed');assert.equal(stored.extracted_text,'');
  }
});

test('selection enforces same session, distinct IDs, readiness and at most six files',async t=>{
  const f=fixture(t),sid=f.start(),other=f.start(),{attachment}=await f.save(sid);
  assert.throws(()=>f.api.get(other,attachment.id,f.owner),status(404));
  assert.throws(()=>f.api.select(sid,[attachment.id,attachment.id],f.owner),status(400));
  assert.throws(()=>f.api.select(sid,Array.from({length:7},(_,i)=>'file-'+i),f.owner),status(400));
  assert.throws(()=>f.api.select(sid,'file',f.owner),status(400));
  assert.equal(f.api.select(sid,[],f.owner).length,0);
});

test('attachments can be reused by subsequent user messages but bound originals cannot be deleted',async t=>{
  const f=fixture(t),sid=f.start(),other=f.start(),{attachment}=await f.save(sid),first=f.message(sid),second=f.message(sid,'user-two'),foreign=f.message(other,'foreign'),assistant=f.message(sid,'assistant','assistant');
  for(const id of [foreign,assistant,'missing'])assert.throws(()=>f.api.bind(sid,[attachment.id],id,f.owner),status(409));
  f.db.exec('BEGIN IMMEDIATE');f.api.bind(sid,[attachment.id],first,f.owner);f.db.exec('COMMIT');
  f.api.bind(sid,[attachment.id],second,f.owner);f.api.bind(sid,[attachment.id],second,f.owner);
  assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_attachment_messages').get().n,2);
  assert.equal(f.api.get(sid,attachment.id,f.owner).attachment.messageId,first);
  assert.throws(()=>f.api.remove(sid,attachment.id,f.owner),status(409));
  const draft=await f.save(sid,'草稿.txt','可以删除的草稿');assert.equal(f.api.remove(sid,draft.attachment.id,f.owner).ok,true);
  assert.throws(()=>f.api.get(sid,draft.attachment.id,f.owner),status(404));
});

test('context preserves table labels and IDs and marks partially read and entirely omitted attachments',async t=>{
  const f=fixture(t,{extractDocument:async({bytes})=>({text:bytes.toString(),kind:'table',warnings:[],coverage:{sheets:['尺码(cm/斤)']}})}),sid=f.start();
  const text='[工作表：尺码(cm/斤)]\n商品ID\t尺码\t胸围cm\t建议体重斤\n1000179963132\tM\t105\t90-110\n';
  const one=(await f.save(sid,'尺码.csv',text)).attachment;
  const short=f.api.context(sid,[one.id],f.owner);assert.equal(short.coverage.complete,true);assert.equal(short.attachments[0].text,text);assert.match(short.text,/1000179963132/);
  const two=(await f.save(sid,'大量数据.csv','a'.repeat(23900))).attachment,three=(await f.save(sid,'补充.csv','b'.repeat(500))).attachment,four=(await f.save(sid,'未读.csv','c'.repeat(500))).attachment;
  const result=f.api.context(sid,[one.id,two.id,three.id,four.id],f.owner);
  assert.ok(result.text.length<=MAX_TRAINING_ATTACHMENT_CONTEXT);assert.ok(result.attachments.reduce((n,a)=>n+a.text.length,0)<=MAX_TRAINING_ATTACHMENT_CONTEXT);
  assert.equal(result.attachments.length,4);assert.equal(result.coverage.complete,false);assert.equal(result.coverage.truncated,true);
  assert.equal(result.attachments.at(-1).text,'');assert.equal(result.attachments.at(-1).truncated,true);assert.match(result.attachments.at(-1).warnings.join(''),/未进入模型/);
});

test('oversized extracted text and parser partial coverage never imply a full read',async t=>{
  const f=fixture(t,{extractDocument:async()=>({text:'X'.repeat(25000),warnings:[],truncated:true,coverage:{pageCount:200,nested:{private:'never returned'}}})}),sid=f.start(),{attachment}=await f.save(sid);
  assert.equal(attachment.text.length,24000);assert.equal(attachment.truncated,true);assert.match(attachment.warnings.join(''),/部分/);assert.equal('nested' in attachment.coverage,false);
  assert.equal(f.api.context(sid,[attachment.id],f.owner).coverage.complete,false);
});

test('incomplete extractor coverage remains explicit even when extracted text fits the context',async t=>{
  const f=fixture(t,{extractDocument:async()=>({text:'第1页可见文字',warnings:[],truncated:false,coverage:{complete:false,readPages:1,totalPages:3}})}),sid=f.start(),{attachment}=await f.save(sid);
  assert.equal(attachment.status,'ready');assert.equal(attachment.truncated,true);assert.equal(attachment.coverage.complete,false);assert.match(attachment.warnings.join(''),/未读取/);
  assert.equal(f.api.context(sid,[attachment.id],f.owner).coverage.complete,false);
});

test('only two extraction tasks run concurrently and deleting processing originals is blocked',async t=>{
  const pending=[];let active=0,peak=0;const f=fixture(t,{extractDocument:async()=>{active++;peak=Math.max(peak,active);return await new Promise(resolve=>pending.push(()=>{active--;resolve({text:'已读取',warnings:[]});}));}}),sid=f.start();
  const tasks=[f.save(sid,'a.txt'),f.save(sid,'b.txt'),f.save(sid,'c.txt')];
  assert.equal(active,2);assert.equal(pending.length,2);
  const first=f.db.prepare('SELECT id FROM training_coach_attachments ORDER BY rowid LIMIT 1').get();assert.throws(()=>f.api.remove(sid,first.id,f.owner),status(409));
  pending.shift()();await setImmediate();assert.equal(active,2);pending.shift()();pending.shift()();
  const results=await Promise.all(tasks);assert.equal(peak,2);assert.ok(results.every(result=>result.attachment.status==='ready'));
});

test('shutdown aborts running extractors, drains queued work and preserves originals as failed drafts',async t=>{
  const f=fixture(t,{extractDocument:async({signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new AppError('读取已取消。',503)),{once:true}))}),sid=f.start();
  const tasks=[f.save(sid,'a.txt'),f.save(sid,'b.txt'),f.save(sid,'c.txt')];await f.api.close();
  const results=await Promise.allSettled(tasks);assert.ok(results.every(result=>result.status==='fulfilled'&&result.value.attachment.status==='failed'));
  assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_attachments').get().n,3);
  await assert.rejects(f.save(sid),status(503));
});

test('interrupted processing rows are recoverable after restart with their original bytes',async t=>{
  const f=fixture(t),sid=f.start(),{attachment}=await f.save(sid);f.db.prepare("UPDATE training_coach_attachments SET extraction_status='processing' WHERE id=?").run(attachment.id);
  const restarted=createTrainingAttachments({db:f.db});const recovered=restarted.get(sid,attachment.id,f.owner).attachment;
  assert.equal(recovered.status,'failed');assert.match(recovered.warnings.join(''),/中断/);assert.equal(restarted.read(sid,attachment.id,f.owner).bytes.toString(),'问候可以直接回应');
  assert.equal((await restarted.retry(sid,attachment.id,f.owner)).attachment.status,'ready');await restarted.close();
});
