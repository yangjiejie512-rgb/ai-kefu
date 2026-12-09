import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {supportRouteAllowed} from '../server/access.mjs';

const ids={order:'3740446668582734337',after:'18446744073709551615',product:'20001',sku:'30001'};
async function fixture(t){
  let secrets={},onVideo=()=>{},onLookup=()=>{};const calls=[];
  const after={after_sale_order_id:ids.after,order_id:ids.order,openid:'synthetic-detail-buyer',type:'RETURN',status:'MERCHANT_WAIT_RECEIPT',product_info:{product_id:ids.product,sku_id:ids.sku,count:1},details:{desc:'退回商品待核对'},refund_info:{amount:9900}};
  const order={order_id:ids.order,openid:after.openid,status:30,order_detail:{price_info:{order_price:9900},product_infos:[{product_id:ids.product,sku_id:ids.sku,title:'隔离测试外套',sku_cnt:1,real_price:9900}]}};
  const videoBytes=Buffer.alloc(32);videoBytes.writeUInt32BE(24,0);videoBytes.write('ftypisom',4);videoBytes.write('isomiso2',16);
  const complaint={after_sale_order_id:ids.after,order_id:ids.order,history:[{time:1700000000,content:'合成平台协商记录',media_infos:[{type:2,video:{ticket_url:'https://channels.weixin.qq.com/shop/synthetic-platform-video?ticket=PRIVATE-HTTP-TICKET'},video_play_length:12}]}]};
  const app=createApp({dbPath:':memory:',wechatDebounceMs:100000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const path=new URL(url).pathname;calls.push(path);
      if(path==='/shop/synthetic-platform-video'){await onVideo();return new Response(videoBytes,{headers:{'Content-Type':'video/mp4'}});}
      if(path==='/channels/ec/aftersale/getaftersaleorder')await onLookup();
      const value=path==='/cgi-bin/stable_token'?{access_token:'synthetic-detail-token',expires_in:7200}:path==='/channels/ec/aftersale/getaftersaleorder'?{errcode:0,after_sale_order:after}:path==='/channels/ec/order/get'?{errcode:0,order}:path==='/channels/ec/aftersale/getcomplaintorder'?{errcode:0,...complaint}:null;
      assert.ok(value,'No buyer-send or financial writes are permitted: '+path);
      return Response.json(value);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,body,cookie='',method=body===undefined?'GET':'POST',format='json'){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response[response.ok?format:'json'](),cookie:response.headers.get('set-cookie')?.split(';')[0],mimeType:response.headers.get('content-type')};
  }
  const setup=await request('/access/status');
  const owner=await request('/access/setup',{setupToken:setup.data.setupToken,userId:'detail_owner',displayName:'拆包管理员',password:'synthetic-detail-owner-password'});assert.equal(owner.status,201);
  const staff=await request('/access/users',{userId:'detail_staff',displayName:'拆包客服',password:'synthetic-detail-staff-password'},owner.cookie);assert.equal(staff.status,201);
  const login=await request('/access/login',{userId:'detail_staff',password:'synthetic-detail-staff-password'});assert.equal(login.status,200);
  const account=await request('/accounts',{platform:'wechat',name:'隔离售后详情店'},owner.cookie);assert.equal(account.status,201);const aid=account.data.id;
  await request('/wechat/'+aid+'/setup',{},owner.cookie);
  assert.equal((await request('/wechat/'+aid+'/config',{appId:'wx0123456789abcdef',appSecret:'syntheticDetailSecret2026',relayUrl:'https://callback.example.com'},owner.cookie,'PUT')).status,200);
  app.wechat.ingest(aid,{ToUserName:'gh_detail',FromUserName:after.openid,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-detail-order',msg_type:'order_share',order_share:{order_id:ids.order}});
  const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  const snapshot=()=>JSON.stringify({plans:app.db.prepare('SELECT * FROM aftersales_plans').all(),outbox:app.db.prepare('SELECT * FROM wechat_outbox').all()});
  return {...app,request,calls,cid,after,complaint,videoBytes,onVideo:fn=>{onVideo=fn;},onLookup:fn=>{onLookup=fn;},owner:owner.cookie,staff:login.cookie,snapshot,base:'/conversations/'+cid+'/aftersales'};
}

test('staff can read case details in AI mode without financial or buyer-message writes',async t=>{
  const f=await fixture(t),input={aftersaleId:ids.after,orderId:ids.order},before=f.snapshot();
  assert.equal((await f.request(f.base+'/details',input)).status,401);
  const result=await f.request(f.base+'/details',input,f.staff);assert.equal(result.status,200);
  assert.equal(result.data.id,ids.after);assert.equal(result.data.buyerDescription,'退回商品待核对');assert.deepEqual(result.data.evidence,[]);
  assert.equal(f.snapshot(),before);
  assert.equal(supportRouteAllowed('POST','/api'+f.base+'/details'),true);
  assert.equal(supportRouteAllowed('POST','/api'+f.base+'/evidence'),true);
  assert.equal(supportRouteAllowed('GET','/api'+f.base+'/evidence/asset-id'),true);
  assert.equal(supportRouteAllowed('POST','/api'+f.base+'/execute'),false);
});

test('a scoped MP4 upload larger than the default JSON limit is shared after reopening and stays local',async t=>{
  const f=await fixture(t),before=f.snapshot();
  const bytes=Buffer.alloc(80*1024);bytes.writeUInt32BE(24,0);bytes.write('ftypisom',4);bytes.write('isomiso2',16);
  const input={aftersaleId:ids.after,orderId:ids.order,kind:'video',name:'拆包.mp4',mimeType:'video/mp4',data:bytes.toString('base64'),description:'检查包裹内商品与吊牌'};
  assert.equal((await f.request(f.base+'/evidence',input,f.staff)).status,409);
  assert.equal((await f.request('/conversations/'+f.cid+'/takeover',{mode:'human'},f.staff)).status,200);
  const saved=await f.request(f.base+'/evidence',input,f.staff);assert.equal(saved.status,200);assert.equal(saved.data.evidence.kind,'video');
  assert.equal(saved.data.evidence.uploadedBy.name,'拆包客服');
  const reopened=await f.request(f.base+'/details',{aftersaleId:ids.after,orderId:ids.order},f.owner);assert.equal(reopened.status,200);
  assert.equal(reopened.data.evidence[0].id,saved.data.evidence.id);assert.equal(reopened.data.evidence[0].description,input.description);
  const media=await f.request(f.base+'/evidence/'+saved.data.evidence.id,undefined,f.owner);assert.equal(media.status,200);assert.equal(media.data.mimeType,'video/mp4');assert.equal(media.data.data,input.data);
  assert.equal((await f.request(f.base+'/evidence/'+saved.data.evidence.id)).status,401);
  assert.equal(f.snapshot(),before);
});

test('foreign platform cases and unsafe file content cannot be stored through the HTTP upload route',async t=>{
  const f=await fixture(t);assert.equal((await f.request('/conversations/'+f.cid+'/takeover',{mode:'human'},f.staff)).status,200);
  const input={aftersaleId:ids.after,orderId:ids.order,kind:'video',name:'fake.mp4',mimeType:'video/mp4',data:Buffer.from('<script>alert(1)</script>').toString('base64')};
  assert.equal((await f.request(f.base+'/evidence',input,f.staff)).status,415);
  f.after.openid='another-buyer';
  assert.equal((await f.request(f.base+'/details',{aftersaleId:ids.after,orderId:ids.order},f.staff)).status,403);
  assert.equal((await f.request(f.base+'/evidence',input,f.staff)).status>=400,true);
  assert.equal(f.db.prepare('SELECT count(*) n FROM aftersales_evidence').get().n,0);
});

test('an authenticated colleague can read an existing WeChat negotiation video without uploading or sending a buyer message',async t=>{
  const f=await fixture(t);f.after.complaint_id='30001';const before=f.snapshot();
  const detail=await f.request(f.base+'/details',{aftersaleId:ids.after,orderId:ids.order},f.staff);assert.equal(detail.status,200);
  const video=detail.data.platformEvidence.items[0];assert.equal(video.kind,'video');assert.equal(video.source,'platform');assert.equal(video.previewAvailable,true);
  assert.equal(detail.data.platformEvidence.records[0].content,'合成平台协商记录');
  assert.equal(JSON.stringify(detail.data).includes('PRIVATE-HTTP-TICKET'),false);
  const path=f.base+'/platform-media/'+video.id;
  assert.equal((await f.request(path)).status,401);
  const media=await f.request(path,undefined,f.staff,'GET','arrayBuffer');assert.equal(media.status,200);assert.equal(media.mimeType,'video/mp4');assert.deepEqual(Buffer.from(media.data),f.videoBytes);
  assert.equal(supportRouteAllowed('GET','/api'+path),true);assert.equal(supportRouteAllowed('POST','/api'+f.base+'/execute'),false);
  f.after.openid='foreign-buyer';assert.equal((await f.request(path,undefined,f.staff)).status,403);
  assert.equal(f.snapshot(),before);assert.equal(f.db.prepare('SELECT count(*) n FROM aftersales_evidence').get().n,0);
});

test('logging out during a held platform video download prevents binary bytes from reaching the old session',async t=>{
  const f=await fixture(t);f.after.complaint_id='30001';
  const detail=await f.request(f.base+'/details',{aftersaleId:ids.after,orderId:ids.order},f.staff);
  const video=detail.data.platformEvidence.items[0];let started,release;
  const began=new Promise(resolve=>{started=resolve;}),held=new Promise(resolve=>{release=resolve;});
  f.onVideo(async()=>{started();await held;});
  const pending=f.request(f.base+'/platform-media/'+video.id,undefined,f.staff,'GET','arrayBuffer');
  await began;assert.equal((await f.request('/access/logout',{},f.staff)).status,200);release();
  const result=await pending;assert.equal(result.status,401);assert.match(result.mimeType,/application\/json/);assert.equal(result.data instanceof ArrayBuffer,false);assert.equal(JSON.stringify(result.data).includes('PRIVATE'),false);
});

test('case details and independent return refresh retain the complete return waybill without inventing courier scans',async t=>{
  const f=await fixture(t),input={aftersaleId:ids.after,orderId:ids.order},before=f.snapshot();
  const waybill='00001234567890123456789012345678901234567890';
  f.after.return_info={delivery_id:'YTO',delivery_name:'圆通速递',waybill_id:waybill};
  assert.equal((await f.request(f.base+'/return-logistics',input)).status,401);
  assert.equal(supportRouteAllowed('POST','/api'+f.base+'/return-logistics'),true);
  const detail=await f.request(f.base+'/details',input,f.staff);assert.equal(detail.status,200);
  assert.equal(detail.data.returnLogistics[0].waybillId,waybill);
  assert.equal(detail.data.returnLogistics[0].company,'圆通速递');
  assert.equal(detail.data.returnLogisticsState,'partial');
  const refreshed=await f.request(f.base+'/return-logistics',input,f.staff);assert.equal(refreshed.status,200);
  assert.equal(refreshed.data.aftersaleId,ids.after);assert.equal(refreshed.data.orderId,ids.order);
  assert.equal(refreshed.data.items[0].waybillId,waybill);assert.deepEqual(refreshed.data.items[0].events,[]);
  assert.equal(refreshed.data.items[0].latest,null);assert.equal(refreshed.data.items[0].state,'unavailable');
  assert.equal(f.calls.some(path=>/ewaybill/.test(path)),false);
  f.after.openid='foreign-buyer';assert.equal((await f.request(f.base+'/return-logistics',input,f.staff)).status,403);
  assert.equal(f.snapshot(),before);
});

test('logout while return logistics verification is in flight prevents return shipment data from reaching the old session',async t=>{
  const f=await fixture(t);f.after.return_info={delivery_id:'YTO',waybill_id:'SYNTHETIC-PRIVATE-RETURN'};
  let started,release;const began=new Promise(resolve=>{started=resolve;}),held=new Promise(resolve=>{release=resolve;});
  f.onLookup(async()=>{started();await held;});
  const pending=f.request(f.base+'/return-logistics',{aftersaleId:ids.after,orderId:ids.order},f.staff);
  await began;assert.equal((await f.request('/access/logout',{},f.staff)).status,200);release();
  const result=await pending;assert.equal(result.status,401);
  assert.equal(JSON.stringify(result.data).includes('SYNTHETIC-PRIVATE-RETURN'),false);
});
