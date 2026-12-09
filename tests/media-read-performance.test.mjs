import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAftersaleDetails} from '../server/aftersale-details.mjs';
import {createAftersalePlatformMedia} from '../server/aftersale-platform-media.mjs';
import {createProductDetailsView} from '../server/product-details-view.mjs';
import {createProductImageReader} from '../src/product-image-view.mjs';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const imageUrl='https://mmecimage.qpic.cn/performance/image.png';
const videoUrl='https://channels.weixin.qq.com/shop/media?ticket=SYNTHETIC-PERFORMANCE';

function caseFixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);t.after(()=>db.close());
  for(const uid of ['alpha','beta'])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(uid,uid,uid,'support','synthetic-not-a-login',0,now(),now());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop','wechat','shop','','',now(),now());
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('chat','合成买家',null,'seat-presale','human',0,now());
  db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('chat','shop');
  const state={calls:[],member:true,buyer:{account_id:'shop',open_id:'buyer'},onCall:async()=>{},onLocal:async()=>[],onPlatform:async()=>({}),onLogistics:async()=>({items:[],state:'available',warnings:[]}),
    afterSale:{after_sale_order_id:'200',order_id:'100',openid:'buyer',type:'RETURN',status:'MERCHANT_WAIT_RECEIPT',details:{media_files:[{type:2,video:{ticket_url:videoUrl}}]},return_info:{delivery_name:'合成快递',waybill_id:'RETURN-SYNTHETIC-1'}},order:{order_id:'100',openid:'buyer'}};
  const service=createAftersaleDetails({db,isMember:()=>state.member,getBuyer:()=>state.buyer,platformCall:async(aid,path)=>{
    state.calls.push(path);await state.onCall(path);return path==='order/get'?{order:structuredClone(state.order)}:{after_sale_order:structuredClone(state.afterSale)};
  },listEvidence:(...args)=>state.onLocal(...args),readPlatformEvidence:(...args)=>state.onPlatform(...args),readReturnLogistics:(...args)=>state.onLogistics(...args)});
  const actor={id:'alpha'},input={aftersaleId:'200',orderId:'100'};
  return {db,state,service,actor,input,read:extra=>service.read('chat',{...input,...extra},actor),validate:other=>service.validateCase('chat',input,other||actor)};
}

test('twelve concurrent same-actor case checks make two platform reads, while a later refresh rechecks current status',async t=>{
  const f=caseFixture(t),gate=Promise.withResolvers();f.state.onCall=path=>path==='aftersale/getaftersaleorder'?gate.promise:undefined;
  const tasks=Array.from({length:12},()=>f.validate());assert.deepEqual(f.state.calls,['aftersale/getaftersaleorder']);
  gate.resolve();const results=await Promise.all(tasks);assert.equal(f.state.calls.length,2);
  results[0].afterSale.status='mutated-only-by-first-consumer';assert.equal(results[1].afterSale.status,'MERCHANT_WAIT_RECEIPT');
  f.state.afterSale.status='REFUND_SUCCEED';assert.equal((await f.validate()).afterSale.status,'REFUND_SUCCEED');assert.equal(f.state.calls.length,4);
});

test('concurrent case verification never shares another actor or survives membership changes and failures',async t=>{
  const f=caseFixture(t),gate=Promise.withResolvers();f.state.onCall=path=>path==='aftersale/getaftersaleorder'?gate.promise:undefined;
  const first=f.validate(),second=f.validate({id:'beta'});assert.equal(f.state.calls.length,2,'different authenticated actors have separate pending reads');
  gate.resolve();await Promise.all([first,second]);assert.equal(f.state.calls.length,4);
  const denied=caseFixture(t),hold=Promise.withResolvers();denied.state.onCall=()=>hold.promise;
  const pending=Promise.allSettled([denied.validate(),denied.validate()]);denied.state.member=false;hold.resolve();
  assert.ok((await pending).every(value=>value.status==='rejected'&&value.reason.status===401));assert.equal(denied.state.calls.length,1);
  denied.state.member=true;denied.state.onCall=()=>{};await denied.validate();assert.equal(denied.state.calls.length,3,'failed shared work is not cached');
});

test('independent local evidence, platform records and return tracking start together after ownership is verified',async t=>{
  const f=caseFixture(t),local=Promise.withResolvers(),platform=Promise.withResolvers(),logistics=Promise.withResolvers(),started=[];
  f.state.onLocal=()=>{started.push('local');return local.promise;};
  f.state.onPlatform=()=>{started.push('platform');return platform.promise;};
  f.state.onLogistics=()=>{started.push('logistics');return logistics.promise;};
  const pending=f.read();await flush();assert.deepEqual(started,['local','platform','logistics']);
  platform.resolve({items:[],state:'available'});logistics.resolve({items:[],state:'not-returned',warnings:[]});local.resolve([]);
  const result=await pending;assert.equal(result.id,'200');assert.equal(result.platformEvidence.state,'available');
});

test('the fast detail response returns the real known waybill without waiting for optional courier tracking',async t=>{
  const f=caseFixture(t);let tracks=0;
  f.state.onLogistics=()=>{tracks++;throw Error('A deferred return lookup must not start from the initial detail request');};
  const result=await f.read({includeReturnLogistics:false});assert.equal(tracks,0);assert.equal(result.returnLogisticsState,'deferred');
  assert.deepEqual(result.returnLogistics,[{company:'合成快递',waybillId:'RETURN-SYNTHETIC-1'}]);
  assert.equal(result.platformEvidence.previewAvailable,false);assert.equal(f.state.calls.length,2);
});

function mediaFixture(t,options={}){
  let clock=100000;const allowed=new Set(['alpha','beta']),actor={id:'alpha'};
  const verified={accountId:'shop',openId:'buyer',orderId:'100',aftersaleId:'200',afterSale:{after_sale_order_id:'200',order_id:'100',openid:'buyer',details:{media_files:[{type:2,video:{ticket_url:videoUrl}},{type:1,picture:{ticket_url:imageUrl}}]}}};
  const state={validations:0,downloads:0,onValidate:async()=>{},onDownload:async()=>{}};
  const guard=(cid,who,scope)=>{if(!allowed.has(who?.id))throw Object.assign(Error('合成账号权限已失效'),{status:401});if(cid!=='chat'||scope.accountId!==verified.accountId||scope.openId!==verified.openId)throw Object.assign(Error('合成范围已变化'),{status:409});};
  const service=createAftersalePlatformMedia({clock:()=>clock,referenceLifetimeMs:1000,assertCurrent:guard,validateCase:async(cid,input,who)=>{
    state.validations++;guard(cid,who,verified);await state.onValidate();guard(cid,who,verified);return structuredClone(verified);
  },platformCall:()=>assert.fail('base media needs no complaint query'),downloader:{download:async(url,kind)=>{state.downloads++;await state.onDownload();return {bytes:Buffer.from('synthetic-media-bytes'),mimeType:kind==='video'?'video/mp4':'image/png'};}},...options});
  t.after(()=>service.close());
  return {service,state,verified,actor,allowed,advance:ms=>{clock+=ms;},refs:()=>service.readVerified('chat',verified,actor),read:(ref,who=actor)=>service.read('chat',ref,who)};
}

test('platform media rechecks each reader but coalesces repeated downloads and briefly reuses the same verified case source',async t=>{
  const f=mediaFixture(t),ref=(await f.refs()).items[0].id,gate=Promise.withResolvers();f.state.onDownload=()=>gate.promise;
  const readers=Array.from({length:12},()=>f.read(ref));await flush();assert.equal(f.state.validations,12);assert.equal(f.state.downloads,1);
  gate.resolve();await Promise.all(readers);const freshRef=(await f.refs()).items[0].id;assert.notEqual(ref,freshRef);
  await f.read(freshRef);assert.equal(f.state.validations,13);assert.equal(f.state.downloads,1,'a new opaque ID for the same still-current source does not redownload the movie');
  await f.read(freshRef,{id:'beta'});assert.equal(f.state.downloads,2,'another actor cannot use the first actor cache');
  f.allowed.delete('alpha');await assert.rejects(f.read(freshRef),error=>error.status===401);assert.equal(f.state.downloads,2);
});

test('opaque media revisions remain stable only for the same freshly verified actor, case and media source',async t=>{
  const f=mediaFixture(t),one=await f.refs(),two=await f.refs();
  assert.notEqual(one.items[0].id,two.items[0].id);assert.match(one.items[0].mediaRevision,/^[a-f0-9]{64}$/);
  assert.equal(one.items[0].mediaRevision,two.items[0].mediaRevision);
  const beta=await f.service.readVerified('chat',f.verified,{id:'beta'});assert.notEqual(beta.items[0].mediaRevision,one.items[0].mediaRevision);
  assert.notEqual(one.items[0].mediaRevision,one.items[1].mediaRevision);
  f.verified.afterSale.details.media_files[0].video.ticket_url='https://channels.weixin.qq.com/shop/changed?ticket=SYNTHETIC-CHANGED';
  const changed=await f.refs();assert.notEqual(changed.items[0].mediaRevision,one.items[0].mediaRevision);
  assert.equal(JSON.stringify(changed).includes('ticket='),false);assert.equal(JSON.stringify(changed).includes('https://'),false);
});

test('expired, replaced or removed media sources never return old cached content',async t=>{
  const f=mediaFixture(t),ref=(await f.refs()).items[0].id;await f.read(ref);
  f.verified.afterSale.details.media_files[0].video.ticket_url='https://channels.weixin.qq.com/shop/new?ticket=SYNTHETIC-NEW';
  await assert.rejects(f.read(ref),error=>error.status===410);assert.equal(f.state.downloads,1);
  const next=(await f.refs()).items[0].id;await f.read(next);assert.equal(f.state.downloads,2);
  f.advance(1000);await assert.rejects(f.read(next),error=>error.status===410);assert.equal(f.state.downloads,2);
  const current=(await f.refs()).items[0].id;await f.read(current);assert.equal(f.state.downloads,3);
});

test('large files bypass bounded memory storage and media cannot finish after expiry or revocation',async t=>{
  const f=mediaFixture(t,{maxCachedMediaBytes:8}),ref=(await f.refs()).items[0].id;
  await f.read(ref);await f.read(ref);assert.equal(f.state.downloads,2);
  const g=mediaFixture(t),other=(await g.refs()).items[0].id;g.state.onDownload=()=>g.advance(1000);
  await assert.rejects(g.read(other),error=>error.status===410);
  const h=mediaFixture(t),third=(await h.refs()).items[0].id;h.state.onDownload=()=>h.allowed.delete('alpha');
  await assert.rejects(h.read(third),error=>error.status===401);
});

test('product details refresh metadata while stable gallery fingerprints preserve unchanged binary images',async()=>{
  let checked=0,downloads=0,currentUrl=imageUrl;
  const service=createProductDetailsView({readProduct:async(aid,pid)=>({accountId:aid,id:pid,details:{accountId:aid,id:pid,title:'Title '+(++checked),checkedAt:String(checked),mainImages:[currentUrl],detailImages:[]}}),fetchImpl:async()=>{downloads++;return new Response(picture);}});
  const one=await service.details('shop','100'),image=await service.imageContent('shop','100','main',0),two=await service.details('shop','100');
  assert.notEqual(one.checkedAt,two.checkedAt);assert.equal(one.imageRevision,two.imageRevision);assert.notEqual(one.title,two.title);
  assert.ok(Buffer.isBuffer(image.bytes));assert.deepEqual(image.bytes,picture);assert.equal(image.mimeType,'image/png');
  assert.equal('data'in image,false);assert.equal((await service.image('shop','100','main',0)).data,picture.toString('base64'));assert.equal(downloads,1);
  currentUrl='https://mmecimage.qpic.cn/performance/new.png';const three=await service.details('shop','100');assert.notEqual(three.imageRevision,two.imageRevision);
  await service.imageContent('shop','100','main',0);assert.equal(downloads,2);
});

test('a mounted product reader requests binary images once per verified source and clears them with the dialog',async()=>{
  const requests=[],api=async(...args)=>{requests.push(args);return new Blob([picture],{type:'image/png'});};
  const reader=createProductImageReader({api}),scope={accountId:'shop',productId:'100',kind:'main',index:0,revision:'gallery-fingerprint'};
  const first=reader.read(scope),second=reader.read(scope);assert.equal(first,second);await first;assert.equal(requests.length,1);
  assert.match(requests[0][0],/\/product-image\/100\/main\/0\?format=blob$/);assert.equal(requests[0][3].responseFormat,'blob');
  await reader.read(scope);assert.equal(requests.length,1);await reader.read({...scope,revision:'changed-gallery'});assert.equal(requests.length,2);
  reader.clear();await reader.read(scope);assert.equal(requests.length,3);
  await createProductImageReader({api}).read(scope);assert.equal(requests.length,4,'a new dialog performs its own authenticated request');
  await reader.read({...scope,accountId:'other-shop'});assert.equal(requests.length,5);
});

test('a failed or oversized product image is not retained, while cache byte limits force bounded reuse',async()=>{
  let calls=0;const api=async()=>{calls++;return new Blob([picture],{type:calls===1?'text/html':'image/png'});};
  const scope={accountId:'shop',productId:'100',kind:'main',index:0},reader=createProductImageReader({api,maxCachedBytes:8});
  await assert.rejects(reader.read(scope));await reader.read(scope);await reader.read(scope);assert.equal(calls,3);
  await assert.rejects(reader.read({...scope,productId:'not-an-id'}));assert.equal(calls,3);
});
