import test from 'node:test';
import assert from 'node:assert/strict';
import {createAftersalePlatformMedia} from '../server/aftersale-platform-media.mjs';

const url='https://channels.weixin.qq.com/shop/media?ticket=PRIVATE-TICKET';
function fixture(){
  let clock=100000,member=true,account='shop',buyer='buyer',hook=()=>{},downloadHook=()=>{};
  const calls=[],downloads=[];
  const verified={accountId:'shop',openId:'buyer',orderId:'100',aftersaleId:'200',afterSale:{after_sale_order_id:'200',order_id:'100',openid:'buyer',details:{media_files:[{type:2,video:{ticket_url:url},video_play_length:15}]},merchant_update_detail:{merchant_update_desc:'仓库已补充核验凭证',media_files:[{type:1,picture:{ticket_url:'https://mmecimage.qpic.cn/photo?ticket=PRIVATE-IMAGE'}}]}}};
  let complaint={after_sale_order_id:'200',order_id:'100',history:[{time:1700000000,content:'平台协商内容',media_list:[{type:2,video:{ticket_url:'https://channels.weixin.qq.com/history?ticket=PRIVATE-HISTORY'}}]}]};
  const error=(message,status)=>Object.assign(new Error(message),{status,isAccessError:[401,403].includes(status)});
  function assertCurrent(cid,actor,value){if(!member||actor?.id!=='staff')throw error('登录已失效',401);if(cid!=='chat'||account!==value.accountId||buyer!==value.openId)throw error('范围已变化',409);}
  const service=createAftersalePlatformMedia({
    clock:()=>clock,referenceLifetimeMs:1000,maxReferences:20,
    assertCurrent,
    validateCase:async(cid,input,actor)=>{calls.push({path:'validateCase',cid,input});assertCurrent(cid,actor,verified);await hook('validateCase');assertCurrent(cid,actor,verified);return {...verified};},
    platformCall:async(aid,path,payload)=>{calls.push({aid,path,payload});await hook(path);return structuredClone(complaint);},
    downloader:{download:async(source,kind)=>{downloads.push({source,kind});await downloadHook();return {bytes:Buffer.from('synthetic playable media'),mimeType:kind==='video'?'video/mp4':'image/png'};}},
  });
  return {service,verified,calls,downloads,read:()=>service.readVerified('chat',verified,{id:'staff'}),media:id=>service.read('chat',id,{id:'staff'}),advance:ms=>{clock+=ms;},revoke:()=>{member=false;},rebind:()=>{account='other-shop';},switchBuyer:()=>{buyer='other-buyer';},onRead:fn=>{hook=fn;},onDownload:fn=>{downloadHook=fn;},setComplaint:value=>{complaint=value;}};
}

test('platform videos and merchant proof get opaque scoped references and never expose tickets',async()=>{
  const f=fixture(),value=await f.read();
  assert.equal(value.state,'available');assert.equal(value.items.length,2);assert.equal(value.items[0].kind,'video');
  assert.equal(value.items[0].source,'buyer');assert.equal(value.items[1].source,'merchant');assert.equal(value.items[0].durationSeconds,15);
  assert.equal(value.items[0].previewAvailable,true);assert.equal(value.records[0].content,'仓库已补充核验凭证');
  assert.equal(JSON.stringify(value).includes('PRIVATE'),false);assert.equal(JSON.stringify(value).includes('https:'),false);
  const media=await f.media(value.items[0].id);assert.equal(media.kind,'video');assert.equal(media.mimeType,'video/mp4');
  assert.deepEqual(f.downloads,[{source:url,kind:'video'}]);
  assert.deepEqual(f.calls,[{path:'validateCase',cid:'chat',input:{aftersaleId:'200',orderId:'100'}}]);
});

test('complaint history is appended only after exact order and aftersale identity checks',async()=>{
  const f=fixture();f.verified.afterSale.complaint_id='300';const result=await f.read();
  assert.equal(result.complaintState,'available');assert.equal(result.items.length,3);
  const record=result.records.find(row=>row.id.startsWith('history:'));assert.equal(record.content,'平台协商内容');assert.equal(record.evidenceIds.length,1);
  assert.equal(result.items.find(row=>row.id===record.evidenceIds[0]).source,'platform');
  assert.deepEqual(f.calls,[{aid:'shop',path:'aftersale/getcomplaintorder',payload:{complaint_id:'300'}}]);
  for(const foreign of [{order_id:'999',after_sale_order_id:'200'},{order_id:'100',after_sale_order_id:'999'}]){
    f.setComplaint({...foreign,history:[{content:'FOREIGN-PRIVATE',media_list:[{type:2,video:{ticket_url:url}}]}]});
    const value=await f.read();assert.equal(value.complaintState,'unavailable');assert.equal(value.state,'partial');assert.equal(value.items.length,2);assert.equal(JSON.stringify(value).includes('FOREIGN'),false);
  }
});

test('unavailable complaint records do not hide usable base case video evidence',async()=>{
  const f=fixture();f.verified.afterSale.complaint_id='300';f.onRead(()=>{throw Error('PRIVATE backend URL details');});
  const value=await f.read();assert.equal(value.items.length,2);assert.equal(value.state,'partial');assert.equal(JSON.stringify(value).includes('PRIVATE'),false);
});

test('absent and explicitly empty new media fields have different states',async()=>{
  const f=fixture();delete f.verified.afterSale.details;delete f.verified.afterSale.merchant_update_detail;
  assert.equal((await f.read()).state,'not-returned');f.verified.afterSale.details={media_files:[]};assert.equal((await f.read()).state,'empty');
});

test('unsafe platform ticket URLs stay unavailable and cannot be submitted as client URLs',async()=>{
  const f=fixture();f.verified.afterSale.details.media_files[0].video.ticket_url='https://attacker.example/video';
  const value=await f.read(),item=value.items[0];assert.equal(item.previewAvailable,false);assert.ok(item.previewError);
  await assert.rejects(f.media(item.id),e=>e.status===410);await assert.rejects(f.media('https://channels.weixin.qq.com/raw'),e=>e.status===410);assert.equal(f.downloads.length,0);
});

test('expired, cross-conversation and shop-rebound references never start a download',async()=>{
  const f=fixture(),value=await f.read(),ref=value.items[0].id;
  await assert.rejects(f.service.read('another-chat',ref,{id:'staff'}),e=>e.status===410);
  f.advance(1000);await assert.rejects(f.media(ref),e=>e.status===410);assert.equal(f.downloads.length,0);
  const g=fixture(),fresh=await g.read();g.rebind();await assert.rejects(g.media(fresh.items[0].id),e=>e.status===409);assert.equal(g.downloads.length,0);
});

test('membership, buyer scope and login changes while awaiting reads cannot return media',async()=>{
  for(const mutate of [f=>f.revoke(),f=>f.switchBuyer(),f=>f.rebind()]){
    const f=fixture(),value=await f.read();f.onRead(()=>mutate(f));await assert.rejects(f.media(value.items[0].id),e=>[401,409].includes(e.status));assert.equal(f.downloads.length,0);
    const g=fixture(),other=await g.read();g.onDownload(()=>mutate(g));await assert.rejects(g.media(other.items[0].id),e=>[401,409].includes(e.status));
  }
});

test('membership revocation during complaint query cannot return even base metadata',async()=>{
  const f=fixture();f.verified.afterSale.complaint_id='300';f.onRead(()=>f.revoke());await assert.rejects(f.read(),e=>e.status===401);
});

test('closing the service drops platform references and refuses new reads',async()=>{
  const f=fixture(),value=await f.read();await f.service.close();await assert.rejects(f.media(value.items[0].id),e=>e.status===503);await assert.rejects(f.read(),e=>e.status===503);
});
