import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {AppError} from '../server/assistant.mjs';
import {createAftersaleEvidence,MAX_AFTERSALE_EVIDENCE_BYTES,MAX_AFTERSALE_EVIDENCE_COUNT} from '../server/aftersale-evidence.mjs';

const orderId='3700000000000000001',aftersaleId='9000000000000000001';
const otherOrderId='3700000000000000002',otherAftersaleId='9000000000000000002';
const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(16)]);
const jpeg=Buffer.from('ffd8ffd9','hex');
const gif=Buffer.concat([Buffer.from('GIF89a','ascii'),Buffer.alloc(7)]);
const webp=Buffer.alloc(16);webp.write('RIFF');webp.writeUInt32LE(8,4);webp.write('WEBP',8);webp.write('VP8 ',12);
const mp4=Buffer.alloc(24);mp4.writeUInt32BE(24);mp4.write('ftyp',4);mp4.write('isom',8);mp4.write('isom',16);mp4.write('mp42',20);
const file=(overrides={})=>({aftersaleId,orderId,name:'拆包.png',mimeType:'image/png',data:png.toString('base64'),description:'收到退件后拆包核对。',...overrides});

function fixture(t,{maxStoredBytes}={}){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE access_users(id TEXT PRIMARY KEY,username TEXT,display_name TEXT,role TEXT,disabled INTEGER);
    CREATE TABLE channel_accounts(id TEXT PRIMARY KEY,platform TEXT);
    CREATE TABLE conversations(id TEXT PRIMARY KEY,mode TEXT,version INTEGER);
    CREATE TABLE conversation_accounts(conversation_id TEXT PRIMARY KEY,account_id TEXT);
    CREATE TABLE wechat_buyers(conversation_id TEXT PRIMARY KEY,account_id TEXT,open_id TEXT);
    INSERT INTO access_users VALUES ('owner','owner_login','店主','owner',0),('staff','staff_login','值班客服','support',0),('disabled','disabled_login','停用客服','support',1),('outsider','outsider_login','未入店','support',0),('other-role','other_login','其他角色','other',0);
    INSERT INTO channel_accounts VALUES ('shop','wechat'),('other-shop','wechat'),('not-wechat','other');
    INSERT INTO conversations VALUES ('chat','human',0),('same-shop-chat','ai',0),('other-chat','human',0);
    INSERT INTO conversation_accounts VALUES ('chat','shop'),('same-shop-chat','shop'),('other-chat','other-shop');
    INSERT INTO wechat_buyers VALUES ('chat','shop','buyer'),('same-shop-chat','shop','buyer'),('other-chat','other-shop','other-buyer');`);
  const members=new Set(['owner','staff']),calls=[],assigneeCalls=[],actor={id:'staff',role:'owner',displayName:'伪造名称'};
  const state={onValidate:null,validationError:null,wrongScope:false,buyerOverride:null,assignee:'staff'};
  const getBuyer=cid=>state.buyerOverride||db.prepare('SELECT account_id,open_id FROM wechat_buyers WHERE conversation_id=?').get(cid);
  const api=createAftersaleEvidence({db,getBuyer,isMember:id=>members.has(id),clock:()=>Date.parse('2026-12-04T04:00:00Z'),maxStoredBytes,
    assertAssignee:(cid,value)=>{assigneeCalls.push({cid,id:value.id});if(value.id!==state.assignee)throw new AppError('请先认领当前会话。',409);},
    validateCase:async(cid,ids,value)=>{
      calls.push({cid,...ids,actorId:value.id});
      const buyer=getBuyer(cid),verified={accountId:buyer.account_id,openId:buyer.open_id,...ids};
      await state.onValidate?.({cid,...ids});
      if(state.validationError)throw state.validationError;
      if(ids.aftersaleId!==aftersaleId||ids.orderId!==orderId||buyer.account_id!=='shop'||buyer.open_id!=='buyer')throw new AppError('该售后单或订单不属于当前买家。',403);
      return state.wrongScope?{...verified,accountId:'other-shop'}:verified;
    }});
  const upload=(input=file(),value=actor,cid='chat')=>api.upload(cid,input,value);
  const list=(value=actor,cid='chat',aid=aftersaleId,oid=orderId)=>api.list(cid,aid,oid,value);
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM aftersales_evidence').get().n;
  return {api,db,state,calls,assigneeCalls,members,actor,getBuyer,upload,list,count};
}

test('staff upload derives merchant identity and keeps immutable local bytes outside messages or platform writes',async t=>{
  const f=fixture(t),result=await f.upload(file({source:'buyer',purpose:'refund',uploadedBy:{id:'other',name:'forged'},id:'client-fixed-id'}));
  assert.equal(result.kind,'image');assert.equal(result.label,'拆包图片');assert.equal(result.source,'merchant');assert.equal(result.purpose,'unpacking');assert.equal(result.local,true);
  assert.deepEqual(result.uploadedBy,{id:'staff',name:'值班客服'});assert.equal(result.createdAt,'2026-12-04T04:00:00.000Z');assert.equal(result.bytes,png.length);
  assert.equal(result.description,'收到退件后拆包核对。');assert.equal(result.data,undefined);assert.notEqual(result.id,'client-fixed-id');assert.equal(f.count(),1);
  const row=f.db.prepare('SELECT * FROM aftersales_evidence WHERE id=?').get(result.id);
  assert.equal(row.account_id,'shop');assert.equal(row.buyer_open_id,'buyer');assert.equal(row.aftersale_id,aftersaleId);assert.equal(row.order_id,orderId);assert.deepEqual(Buffer.from(row.media),png);
  const read=await f.api.read('chat',result.id,f.actor);assert.deepEqual(read,{kind:'image',mimeType:'image/png',name:'拆包.png',bytes:png.length,data:png.toString('base64')});
  assert.deepEqual(await f.list(),[result]);assert.equal(f.calls.length,3,'Upload, read and list each revalidate the current official case');
  const duplicate=await f.upload(file({id:result.id}));assert.notEqual(duplicate.id,result.id);assert.equal(f.count(),2);assert.deepEqual(Buffer.from(f.db.prepare('SELECT media FROM aftersales_evidence WHERE id=?').get(result.id).media),png);
});

test('owner and assigned support may upload while reads remain available without taking over AI reception',async t=>{
  const f=fixture(t);f.state.assignee='owner';const result=await f.upload(file(),{id:'owner',role:'support'});
  assert.deepEqual(result.uploadedBy,{id:'owner',name:'店主'});
  f.db.prepare("UPDATE conversations SET mode='ai',version=version+1 WHERE id='chat'").run();
  assert.equal((await f.list()).length,1);assert.equal((await f.api.read('chat',result.id,f.actor)).kind,'image');
  await assert.rejects(f.upload(),error=>error.status===409);assert.equal(f.count(),1);
});

test('anonymous, missing, disabled, non-member or wrong-role users cannot upload, list or read evidence',async t=>{
  const f=fixture(t),saved=await f.upload();f.calls.length=0;
  for(const actor of [null,{}, {id:'missing',role:'owner'},{id:'disabled',role:'owner'},{id:'outsider',role:'owner'},{id:'other-role',role:'owner'}]){
    await assert.rejects(f.upload(file(),actor),error=>error.status===401);
    await assert.rejects(f.list(actor),error=>error.status===401);
    await assert.rejects(f.api.read('chat',saved.id,actor),error=>error.status===401);
  }
  assert.equal(f.calls.length,0);assert.equal(f.count(),1);
});

test('upload requires the current assignee and never borrows claimed identity from the client',async t=>{
  const f=fixture(t);f.state.assignee='owner';
  await assert.rejects(f.upload(file({uploadedBy:'owner',actorId:'owner'})),error=>error.status===409);
  assert.equal(f.calls.length,0);assert.equal(f.count(),0);
});

test('other conversations, tenants and orders cannot obtain local media or metadata',async t=>{
  const f=fixture(t),saved=await f.upload();f.calls.length=0;
  for(const cid of ['same-shop-chat','other-chat']){
    await assert.rejects(f.api.read(cid,saved.id,f.actor),error=>error.status===404);
  }
  assert.equal(f.calls.length,0,'A foreign media ID is rejected before an official case read');
  assert.deepEqual(await f.list(f.actor,'same-shop-chat'),[]);
  await assert.rejects(f.list(f.actor,'other-chat'),error=>error.status===403);
  await assert.rejects(f.list(f.actor,'chat',otherAftersaleId,otherOrderId),error=>error.status===403);
  assert.equal(f.count(),1);
});

test('database conversation, platform and buyer records must agree with the current getter',async t=>{
  const changes=[f=>{f.state.buyerOverride={account_id:'other-shop',open_id:'buyer'};},f=>f.db.prepare("UPDATE conversation_accounts SET account_id='other-shop' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE channel_accounts SET platform='other' WHERE id='shop'").run(),f=>f.db.prepare("DELETE FROM wechat_buyers WHERE conversation_id='chat'").run()];
  for(const change of changes){const f=fixture(t);change(f);await assert.rejects(f.list(),error=>error.status===409);assert.equal(f.calls.length,0);assert.equal(f.count(),0);}
});

test('canonical base64, file magic, MIME, names and description limits are checked before official validation',async t=>{
  const f=fixture(t);
  const invalid=[{data:''},{data:'data:image/png;base64,'+png.toString('base64')},{data:png.toString('base64')+'\n'},{data:'Zh=='},{data:'////?'},{data:'AAAA'},{mimeType:'video/mp4'},{mimeType:'text/html'},{name:''},{name:'../proof.png'},{name:'a'.repeat(101)},{description:'a'.repeat(501)},{description:'bad\u0000note'},{data:Buffer.alloc(24).toString('base64')}];
  for(const value of invalid)await assert.rejects(f.upload(file(value)),error=>[400,413,415,422].includes(error.status));
  assert.equal(f.calls.length,0);assert.equal(f.count(),0);
  await assert.rejects(f.upload(file({data:'A'.repeat(4*Math.ceil(MAX_AFTERSALE_EVIDENCE_BYTES/3)+4)})),error=>error.status===413);
  assert.equal(f.calls.length,0);
});

test('supported image and MP4 magic produces only the detected evidence kind',async t=>{
  const f=fixture(t),files=[['image/jpeg','proof.jpg',jpeg],['image/png','proof.png',png],['image/gif','proof.gif',gif],['image/webp','proof.webp',webp],['video/mp4','proof.mp4',mp4]];
  for(const [mimeType,name,bytes] of files){
    const item=await f.upload(file({mimeType,name,data:bytes.toString('base64'),kind:'forged'}));
    assert.equal(item.kind,mimeType==='video/mp4'?'video':'image');assert.equal(item.label,item.kind==='video'?'拆包视频':'拆包图片');
    assert.equal((await f.api.read('chat',item.id,f.actor)).mimeType,mimeType);
  }
  const mov=Buffer.from(mp4);mov.write('qt  ',8);mov.write('qt  ',16);mov.write('qt  ',20);
  await assert.rejects(f.upload(file({mimeType:'video/mp4',name:'spoof.mp4',data:mov.toString('base64')})),error=>error.status===415);
});

test('at most thirty files can be stored per shop and case even through another conversation',async t=>{
  const f=fixture(t);
  for(let i=0;i<MAX_AFTERSALE_EVIDENCE_COUNT;i++)await f.upload();
  assert.equal(f.count(),30);await assert.rejects(f.upload(),error=>error.status===409&&/最多保存30/u.test(error.message));
  f.db.prepare("UPDATE conversations SET mode='human' WHERE id='same-shop-chat'").run();
  await assert.rejects(f.upload(file(),f.actor,'same-shop-chat'),error=>error.status===409&&/最多保存30/u.test(error.message));
  assert.equal(f.count(),30);assert.equal((await f.list()).length,30);
});

test('the total stored-byte budget accepts equality, rejects overflow and never prunes existing evidence',async t=>{
  const f=fixture(t,{maxStoredBytes:2*png.length});
  const first=await f.upload(),second=await f.upload();assert.equal(f.count(),2);
  const total=f.db.prepare('SELECT SUM(length(media)) AS n FROM aftersales_evidence').get().n;
  assert.equal(total,2*png.length);
  await assert.rejects(f.upload(),error=>error.status===409&&/存储空间不足/u.test(error.message)&&/不会自动删除/u.test(error.message));
  assert.equal(f.count(),2);assert.equal((await f.api.read('chat',first.id,f.actor)).data,png.toString('base64'));
  assert.deepEqual((await f.list()).map(row=>row.id).sort(),[first.id,second.id].sort());
  const under=fixture(t,{maxStoredBytes:png.length-1});
  await assert.rejects(under.upload(),error=>error.status===409&&/容量上限/u.test(error.message));assert.equal(under.count(),0);
});

test('an exactly thirty-megabyte MP4 payload is supported while one byte over is rejected',async t=>{
  const f=fixture(t),bytes=Buffer.alloc(MAX_AFTERSALE_EVIDENCE_BYTES);mp4.copy(bytes);
  const item=await f.upload(file({name:'boundary.mp4',mimeType:'video/mp4',data:bytes.toString('base64')}));
  assert.equal(item.bytes,MAX_AFTERSALE_EVIDENCE_BYTES);assert.equal(item.kind,'video');assert.equal(f.count(),1);
  const tooLarge=Buffer.alloc(MAX_AFTERSALE_EVIDENCE_BYTES+1);mp4.copy(tooLarge);
  await assert.rejects(f.upload(file({name:'oversize.mp4',mimeType:'video/mp4',data:tooLarge.toString('base64')})),error=>error.status===413);
  assert.equal(f.count(),1);
});

test('case validation errors propagate and mismatched verified identities never authorize storage',async t=>{
  const f=fixture(t),upstream=new AppError('合成平台暂未核实售后单。',502);f.state.validationError=upstream;
  await assert.rejects(f.upload(),error=>error===upstream);await assert.rejects(f.list(),error=>error===upstream);assert.equal(f.count(),0);
  f.state.validationError=null;f.state.wrongScope=true;await assert.rejects(f.upload(),error=>error.status===409);assert.equal(f.count(),0);
  for(const ids of [{aftersaleId:'bad'},{orderId:Number(orderId)},{aftersaleId:'9'.repeat(33)}])await assert.rejects(f.upload(file(ids)),error=>error.status===400);
});

test('actor membership, role, buyer, shop, mode, version and assignment are fenced across validation awaits',async t=>{
  const changes=[f=>f.members.delete('staff'),f=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='staff'").run(),f=>f.db.prepare("UPDATE access_users SET role='owner' WHERE id='staff'").run(),f=>f.db.prepare("UPDATE wechat_buyers SET open_id='changed' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE conversation_accounts SET account_id='other-shop' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat'").run(),f=>f.db.prepare("UPDATE conversations SET version=version+1 WHERE id='chat'").run()];
  for(const method of ['upload','list','read'])for(const change of changes){
    const f=fixture(t),saved=method==='read'?await f.upload():null;f.state.onValidate=()=>change(f);
    const action=method==='upload'?f.upload():method==='list'?f.list():f.api.read('chat',saved.id,f.actor);
    await assert.rejects(action,error=>[401,409].includes(error.status));assert.equal(f.count(),saved?1:0);
  }
  const f=fixture(t);f.state.onValidate=()=>{f.state.assignee='owner';};await assert.rejects(f.upload(),error=>error.status===409);assert.equal(f.count(),0);
});

test('a media case rebound during validation and damaged stored media are rejected before bytes are returned',async t=>{
  const f=fixture(t),saved=await f.upload();
  f.state.onValidate=()=>f.db.prepare('UPDATE aftersales_evidence SET order_id=? WHERE id=?').run(otherOrderId,saved.id);
  await assert.rejects(f.api.read('chat',saved.id,f.actor),error=>error.status===409);
  f.state.onValidate=null;f.db.prepare('UPDATE aftersales_evidence SET order_id=?,media=? WHERE id=?').run(orderId,Buffer.alloc(png.length),saved.id);
  await assert.rejects(f.api.read('chat',saved.id,f.actor),error=>error.status===409);
});

test('internal listVerified returns scoped metadata without a second network read and still checks current actor/context',async t=>{
  const f=fixture(t),saved=await f.upload(),verified={accountId:'shop',openId:'buyer',aftersaleId,orderId};f.calls.length=0;
  assert.deepEqual(f.api.listVerified('chat',verified,f.actor),[saved]);assert.equal(f.calls.length,0);
  assert.throws(()=>f.api.listVerified('chat',{...verified,accountId:'other-shop'},f.actor),error=>error.status===409);
  f.members.delete('staff');assert.throws(()=>f.api.listVerified('chat',verified,f.actor),error=>error.status===401);
});

test('a revoked request session cannot commit evidence after validation or before the transaction completes',async t=>{
  for(const stage of [2,3,4]){
    const f=fixture(t);let guards=0;
    await assert.rejects(f.api.upload('chat',file(),f.actor,{assertCurrent:()=>{
      guards++;
      if(guards===stage){const error=new AppError('登录会话已失效。',401);error.isAccessError=true;error.code='AUTH_REQUIRED';throw error;}
    }}),error=>error.status===401&&error.code==='AUTH_REQUIRED');
    assert.equal(f.count(),0,'A failed request guard must leave no locally committed upload');
    assert.equal(f.db.isTransaction,false);assert.equal(guards,stage);
  }
  const f=fixture(t);await assert.rejects(f.api.upload('chat',file(),f.actor,{assertCurrent:async()=>{}}),/must be synchronous/u);
  assert.equal(f.count(),0);assert.equal(f.calls.length,0);
});
