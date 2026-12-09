import test from 'node:test';
import assert from 'node:assert/strict';
import {projectAftersalePlatformEvidence} from '../server/wechat/aftersale-platform-evidence.mjs';
import {AFTERSALE_EVIDENCE_MAX_BYTES,AFTERSALE_PLATFORM_VIDEO_MAX_BYTES,aftersaleDetailScope,checkedAftersaleDetail,localAftersaleEvidence,platformAftersaleEvidence,platformAftersaleRecords,platformEvidenceStateMessage,returnLogisticsItems,checkedReturnLogistics,returnLogisticsStateMessage,checkedPlatformMediaBlob,createPlatformMediaLease,evidenceProvenance,aftersaleUploadFile,aftersaleDetailMoney,aftersaleDetailCount,aftersaleRemainingTime} from '../src/aftersale-detail-view.mjs';

test('detail identity is bound to the requested case and order with full identifier precision',()=>{
  const value={id:'9223372036854775807',orderId:'18446744073709551615'};
  assert.equal(checkedAftersaleDetail(value,{aftersaleId:value.id,orderId:value.orderId}),value);
  for(const patch of [{id:'2'},{orderId:'3'},{orderId:18446744073709551615},{}])if(Object.keys(patch).length)assert.throws(()=>checkedAftersaleDetail({...value,...patch},{aftersaleId:value.id,orderId:value.orderId}),/对应详情/);
});

test('scope changes for a different account, buyer conversation, actor, order or case',()=>{
  const source={conversation:{id:'chat',account_id:'shop'},actor:{id:'user'},aftersaleId:'100',orderId:'200'},base=aftersaleDetailScope(source);
  for(const patch of [{conversation:{id:'other',account_id:'shop'}},{conversation:{id:'chat',account_id:'other'}},{actor:{id:'other'}},{aftersaleId:'101'},{orderId:'201'}])assert.notEqual(aftersaleDetailScope({...source,...patch}),base);
});

test('only explicit local merchant image and video metadata are previewed and unpacking provenance is not invented',()=>{
  const good={id:'local-1',local:true,source:'merchant',kind:'video',purpose:'unpacking'};
  assert.deepEqual(localAftersaleEvidence([good,{...good,id:'other',source:'buyer'},{...good,id:'remote',local:false,url:'https://example.test/video.mp4'},{...good,id:'bad',kind:'file'},{...good,id:'../escape'}]),[good]);
  assert.equal(evidenceProvenance(good),'商家上传 · 拆包凭证');assert.equal(evidenceProvenance({...good,purpose:''}),'商家上传凭证');assert.equal(evidenceProvenance({source:'unknown'}),'平台未注明来源的凭证');
});

test('local evidence files have a strict MIME, kind and 30MB bound before the upload request',()=>{
  assert.deepEqual(aftersaleUploadFile({name:'拆包.mp4',type:'video/mp4',size:AFTERSALE_EVIDENCE_MAX_BYTES},'video'),{kind:'video',mimeType:'video/mp4',name:'拆包.mp4',bytes:AFTERSALE_EVIDENCE_MAX_BYTES});
  for(const type of ['image/jpeg','image/png','image/webp','image/gif'])assert.equal(aftersaleUploadFile({name:'凭证',type,size:1},'image').kind,'image');
  for(const file of [{name:'test',type:'video/quicktime',size:1},{name:'fake.jpg',type:'text/html',size:10},{name:'test.mp4',type:'video/mp4',size:0},{name:'test.mp4',type:'video/mp4',size:AFTERSALE_EVIDENCE_MAX_BYTES+1},{name:'',type:'image/png',size:10}])assert.throws(()=>aftersaleUploadFile(file),/上传|文件/);
  assert.throws(()=>aftersaleUploadFile({name:'image.png',type:'image/png',size:10},'video'),/上传/);
  assert.throws(()=>aftersaleUploadFile({name:'a'.repeat(101),type:'image/png',size:10}),/100字/);
});

test('platform deadline seconds remain a duration rather than an invented calendar deadline',()=>{
  assert.equal(aftersaleRemainingTime(3661),'1小时1分钟1秒');assert.equal(aftersaleRemainingTime(86400),'1天');assert.equal(aftersaleRemainingTime(0),'0秒');
  for(const value of [undefined,null,'3600',-1,NaN])assert.equal(aftersaleRemainingTime(value),'平台未提供');
});

test('missing read-only money and count values remain unknown rather than becoming a zero claim',()=>{
  assert.equal(aftersaleDetailMoney(10990),'¥109.90');assert.equal(aftersaleDetailMoney(0),'¥0.00');assert.equal(aftersaleDetailCount(1),'1');
  for(const value of [null,undefined,-1,NaN,'100',Number.MAX_SAFE_INTEGER+1]){assert.equal(aftersaleDetailMoney(value),'平台未提供');assert.equal(aftersaleDetailCount(value),'平台未提供');}
});

const platformId='8f89ab71-4fd2-40ae-ae32-e7767d714289';
test('platform media stays separate from local uploads and does not guess unpacking or uploader provenance',()=>{
  const buyer={id:platformId,kind:'video',source:'buyer',label:'买家补充视频',previewAvailable:true,durationSeconds:12,createdAt:'2026-12-04T02:00:00Z',url:'https://secret.example/ticket'};
  const items=platformAftersaleEvidence([buyer,{...buyer},{...buyer,id:'../path'},{...buyer,id:'8f89ab71-4fd2-40ae-ae32-e7767d714280',local:true},{...buyer,id:'8f89ab71-4fd2-40ae-ae32-e7767d714281',kind:'file'}]);
  assert.equal(items.length,1);assert.equal(items[0].id,platformId);assert.equal(items[0].url,undefined);assert.equal(items[0].previewAvailable,true);assert.equal(evidenceProvenance(items[0]),'微信平台 · 买家凭证');assert.deepEqual(localAftersaleEvidence(items),[]);
  const merchant=platformAftersaleEvidence([{...buyer,source:'merchant',purpose:'unpacking'}])[0];assert.equal(evidenceProvenance(merchant),'微信平台 · 商家凭证');assert.equal(merchant.purpose,undefined);
  const unknown=platformAftersaleEvidence([{...buyer,source:'not-reported',previewAvailable:'true'}])[0];assert.equal(unknown.source,'platform');assert.equal(unknown.previewAvailable,false);assert.equal(evidenceProvenance(unknown),'微信平台凭证 · 上传方未注明');
});

test('platform negotiation records link only returned evidence and distinguish an empty result from unreturned data',()=>{
  const items=platformAftersaleEvidence([{id:platformId,kind:'video',source:'platform',previewAvailable:false}]);
  const records=platformAftersaleRecords([{id:'record1',content:'  平台协商说明  ',source:'not-reported',evidenceIds:[platformId,platformId,'other-id']},{id:'record1',content:'duplicate'},{id:'../bad',content:'invalid'},{id:'empty',content:''}],items);
  assert.deepEqual(records,[{id:'record1',createdAt:null,content:'平台协商说明',source:'platform',evidenceIds:[platformId]}]);
  assert.match(platformEvidenceStateMessage('empty'),/返回.*为空/);assert.match(platformEvidenceStateMessage('not-returned'),/不能据此判断是否已经上传/);assert.match(platformEvidenceStateMessage('partial'),/仅返回部分/);assert.doesNotMatch(platformEvidenceStateMessage('empty',{itemCount:1}),/为空/);
});

test('actual platform projection history IDs and merchant records survive the public evidence-ID mapping',()=>{
  const video={type:2,video:{ticket_url:'https://media.invalid/synthetic-video'},video_play_length:15};
  const projected=projectAftersalePlatformEvidence({merchant_update_detail:{merchant_update_desc:'商家补充说明',media_files:[video]}},{history:[{time:1800000000,content:'请核对买家补充视频',media_list:[video]},{time:1800000060,content:'后续纯文字说明',media_list:[]}]});
  const ids=[platformId,'8f89ab71-4fd2-40ae-ae32-e7767d714280'],byLocator=new Map(projected.items.map((item,index)=>[item.locator,ids[index]]));
  const items=platformAftersaleEvidence(projected.items.map(item=>({...item,id:byLocator.get(item.locator),previewAvailable:true})));
  const records=platformAftersaleRecords(projected.records.map(record=>({...record,evidenceIds:record.evidenceLocators.map(locator=>byLocator.get(locator))})),items);
  assert.deepEqual(records.map(record=>record.id),['merchant-update','history:0','history:1']);
  assert.equal(records[0].source,'merchant');assert.equal(records[0].content,'商家补充说明');assert.deepEqual(records[0].evidenceIds,[ids[0]]);
  assert.equal(records[1].source,'platform');assert.equal(records[1].content,'请核对买家补充视频');assert.equal(records[1].createdAt,new Date(1800000000*1000).toISOString());assert.deepEqual(records[1].evidenceIds,[ids[1]]);
  assert.equal(records[2].content,'后续纯文字说明');assert.deepEqual(records[2].evidenceIds,[]);
  assert.equal(JSON.stringify(records).includes('ticket_url'),false);assert.equal(JSON.stringify(records).includes('ticketUrl'),false);
  assert.deepEqual(platformAftersaleRecords([{id:'history:../0',content:'wrong'},{id:'history:0\n',content:'wrong'},{id:'a'.repeat(129),content:'wrong'}],items),[]);
});

test('authenticated platform preview rejects executable, mistyped, empty and oversized blobs before making an object URL',()=>{
  for(const type of ['video/mp4','video/webm','video/quicktime']){const blob=new Blob(['media'],{type});assert.equal(checkedPlatformMediaBlob(blob,'video'),blob);}
  for(const type of ['image/jpeg','image/png','image/webp','image/gif'])assert.doesNotThrow(()=>checkedPlatformMediaBlob(new Blob(['image'],{type}),'image'));
  for(const [blob,kind] of [[new Blob(['<html>'],{type:'text/html'}),'video'],[new Blob(['x'],{type:'image/svg+xml'}),'image'],[new Blob([],{type:'video/mp4'}),'video'],[new Blob(['x'],{type:'image/png'}),'video'],[new Blob(['x'],{type:'video/mp4'}),'image'],[{size:1,type:'video/mp4'},'video']])assert.throws(()=>checkedPlatformMediaBlob(blob,kind),/核实|格式/);
  // A Blob subclass exercises size boundaries without allocating 100MB.
  class SizedBlob extends Blob{constructor(size,type){super(['x'],{type});this.reportedSize=size;}get size(){return this.reportedSize;}}
  assert.doesNotThrow(()=>checkedPlatformMediaBlob(new SizedBlob(AFTERSALE_PLATFORM_VIDEO_MAX_BYTES,'video/mp4'),'video'));
  assert.throws(()=>checkedPlatformMediaBlob(new SizedBlob(AFTERSALE_PLATFORM_VIDEO_MAX_BYTES+1,'video/mp4'),'video'),/100MB/);
  assert.doesNotThrow(()=>checkedPlatformMediaBlob(new SizedBlob(AFTERSALE_EVIDENCE_MAX_BYTES,'image/png'),'image'));
  assert.throws(()=>checkedPlatformMediaBlob(new SizedBlob(AFTERSALE_EVIDENCE_MAX_BYTES+1,'image/png'),'image'),/30MB/);
});

test('platform preview URL lease revokes replacement, playback error, retry and unmount resources and ignores a late response',()=>{
  const created=[],revoked=[],urlApi={createObjectURL(blob){created.push(blob);return 'blob:preview-'+created.length;},revokeObjectURL(src){revoked.push(src);}},lease=createPlatformMediaLease(urlApi),blob=new Blob(['video'],{type:'video/mp4'});
  assert.equal(lease.replace(blob,'video'),'blob:preview-1');assert.equal(lease.replace(blob,'video'),'blob:preview-2');assert.deepEqual(revoked,['blob:preview-1']);
  lease.clear();lease.clear();assert.deepEqual(revoked,['blob:preview-1','blob:preview-2']);assert.equal(lease.replace(blob,'video'),'blob:preview-3');
  lease.dispose();lease.dispose();assert.deepEqual(revoked,['blob:preview-1','blob:preview-2','blob:preview-3']);assert.equal(lease.replace(blob,'video'),'');assert.equal(created.length,3);
  const another=createPlatformMediaLease(urlApi);assert.throws(()=>another.replace(new Blob(['bad'],{type:'text/html'}),'video'),/格式/);assert.equal(created.length,3);another.dispose();
});

test('return logistics preserves the full string waybill for display and copy without turning aftersale status into delivery progress',()=>{
  const waybillId='0001234567890123456789012345678901234567890';
  const [legacy]=returnLogisticsItems([{company:'合成退货快递',waybillId,status:'MERCHANT_REFUND_SUCCESS',refundStatus:'SUCCESS',signed:true}]);
  assert.equal(legacy.waybillId,waybillId);assert.equal(legacy.company,'合成退货快递');assert.equal(legacy.statusText,'');assert.equal(legacy.latest,null);assert.deepEqual(legacy.events,[]);assert.equal(legacy.state,'');assert.equal(legacy.signed,undefined);
  const numeric=returnLogisticsItems([{company:'合成快递',waybillId:12345678901234567890}]);assert.equal(numeric[0].waybillId,'');
  assert.match(returnLogisticsStateMessage('available',1),/买家寄回/);assert.match(returnLogisticsStateMessage('not-returned'),/不能据此判断是否已寄回/);assert.match(returnLogisticsStateMessage('failed',1),/运单信息仍保留/);
});

test('return logistics response remains bound to the exact order and aftersale identifiers and orders actual scans by time',()=>{
  const request={aftersaleId:'9223372036854775807',orderId:'18446744073709551615'};
  const value={...request,state:'available',checkedAt:'2026-12-04T05:00:00Z',warnings:['平台仅返回部分轨迹'],items:[{company:'合成退货快递',carrierId:'carrier',waybillId:'RET0000123',state:'available',statusText:'运输中',latest:{time:'2026-12-04T04:00:00Z',description:'到达合成转运中心'},events:[{time:'2026-12-04T04:00:00Z',description:'到达合成转运中心'},{time:'2026-12-03T09:00:00Z',description:'合成快递已揽收'},{time:null,description:'平台未标明时间的记录'},{time:'2026-12-04T04:00:00Z',description:''}],checkedAt:'2026-12-04T05:00:00Z'}]};
  const result=checkedReturnLogistics(value,request);assert.equal(result.items[0].waybillId,'RET0000123');assert.equal(result.items[0].carrierId,'carrier');assert.equal(result.items[0].statusText,'运输中');assert.equal(result.items[0].latest.description,'到达合成转运中心');assert.deepEqual(result.items[0].events.map(row=>row.description),['合成快递已揽收','到达合成转运中心','平台未标明时间的记录']);assert.deepEqual(result.warnings,['平台仅返回部分轨迹']);
  for(const changed of [{aftersaleId:'3'},{orderId:'4'},{orderId:18446744073709551615},{items:null}])assert.throws(()=>checkedReturnLogistics({...value,...changed},request),/对应的退货物流/);
  assert.deepEqual(value.items[0].events.map(row=>row.description),['到达合成转运中心','合成快递已揽收','平台未标明时间的记录','']);
});
