import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../../server/app.mjs';

// In-memory shop and authenticated HTTP sessions. Every platform request is
// intercepted; this fixture cannot read real shops or send buyer messages.
export async function orderLogisticsFixture({orderId='3700000000000000001',distPath='dist',port=0,enableOrderAddressGuidance=false}={}){
  let secrets={};const calls=[],writes=[];
  const order={order_id:orderId,openid:'synthetic-logistics-buyer',status:21,create_time:1795650000,
    order_detail:{price_info:{order_price:37980},product_infos:[{product_id:'20001',sku_id:'30001',title:'物流测试大衣',sku_cnt:2,sku_attrs:[{attr_key:'尺码',attr_value:'XL'}]}],
      delivery_info:{address_info:{user_name:'PRIVATE-RECEIVER',tel_number:'PRIVATE-PHONE',detail_info:'PRIVATE-ADDRESS'},
        deliver_method:0,ship_done_time:0,delivery_product_info:[{waybill_id:'ZTO-SYNTHETIC-001',delivery_id:'ZTO',delivery_name:'中通快递',delivery_time:1795650600,deliver_type:1,product_infos:[{product_id:'20001',sku_id:'30001',product_cnt:1}]}]}}};
  const state={order,onOrderRead:null,onWaybillRead:null,onOrderListRead:null,orderList:[],numericIdentifiers:false};
  const platformResponse=value=>state.numericIdentifiers
    ? new Response(JSON.stringify(value).replace(/"(order_id|ec_order_id|ewaybill_order_id|product_id|sku_id)":"(\d+)"/g,'"$1":$2'),{headers:{'Content-Type':'application/json'}})
    : Response.json(value);
  const app=createApp({dbPath:':memory:',distPath,apiKey:'',wechatDebounceMs:100000,enableOrderAddressGuidance,
    channelSecretStore:{available:true,load:()=>secrets,save:next=>{secrets=structuredClone(next);}},
    fetchImpl:async(url,options={})=>{
      const path=new URL(url).pathname,payload=options.body?JSON.parse(options.body):null;
      calls.push({path,payload:structuredClone(payload)});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-logistics-token',expires_in:7200});
      if(path==='/channels/ec/order/list/get'){
        await state.onOrderListRead?.();
        return Response.json({errcode:0,order_id_list:state.orderList,has_more:false,next_key:''});
      }
      if(path==='/channels/ec/order/get'){
        await state.onOrderRead?.();
        if(payload.order_id!==state.order.order_id)return Response.json({errcode:10020000,errmsg:'synthetic order not found'});
        return platformResponse({errcode:0,order:structuredClone(state.order)});
      }
      if(path==='/channels/ec/logistics/ewaybill/biz/order/get'){
        await state.onWaybillRead?.();
        return platformResponse({errcode:0,order_info:{
        ewaybill_order_id:payload.ewaybill_order_id,waybill_id:'ZTO-SYNTHETIC-001',delivery_id:'ZTO',
        ec_order_list:[{ec_order_id:state.order.order_id}],
        sender:{name:'PRIVATE-SENDER',mobile:'PRIVATE-SENDER-PHONE'},receiver:{name:'PRIVATE-RECEIVER',mobile:'PRIVATE-PHONE'},
        path_info:[{status:1,update_time:1795651200,desc:'快递已揽收'},{status:2,update_time:1795654800,desc:'快件到达测试分拨中心'}]}});
      }
      if(path==='/channels/ec/order/deliverycompanylist/new/get')return Response.json({errcode:0,company_list:[{delivery_id:'ZTO',delivery_name:'中通快递'}]});
      writes.push({path,payload});assert.fail('Unexpected platform call in logistics fixture: '+path);
    }});
  try{
    app.server.listen(port,'127.0.0.1');await once(app.server,'listening');
    const origin='http://127.0.0.1:'+app.server.address().port;
    async function request(path,method='GET',body,cookie=''){
      const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
      return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
    }
    const status=await request('/access/status');
    const owner=await request('/access/setup','POST',{setupToken:status.data.setupToken,userId:'logistics_fixture_owner',displayName:'物流测试管理员',password:'synthetic-logistics-owner-password'});
    assert.equal(owner.status,201);
    const ownerCookie=owner.cookie,ownerActor=owner.data.user;
    const staff=await request('/access/users','POST',{userId:'logistics_fixture_staff',displayName:'物流测试客服',password:'synthetic-logistics-staff-password'},ownerCookie);
    assert.equal(staff.status,201);
    const staffLogin=await request('/access/login','POST',{userId:'logistics_fixture_staff',password:'synthetic-logistics-staff-password'});
    assert.equal(staffLogin.status,200);
    const supportActor=staff.data,supportCookie=staffLogin.cookie;
    const account=await request('/accounts','POST',{platform:'wechat',name:'物流隔离测试店'},ownerCookie);assert.equal(account.status,201);
    const aid=account.data.id;
    assert.equal((await request('/wechat/'+aid+'/setup','POST',{},ownerCookie)).status,200);
    assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticlogisticssecret2026',relayUrl:'https://callback.example.com'},ownerCookie)).status,200);
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_shop',FromUserName:order.openid,CreateTime:1795650000,MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-logistics-order-card',msg_type:'order_share',order_share:{order_id:order.order_id}});
    const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
    app.db.prepare("UPDATE conversations SET buyer='物流测试买家',mode='ai' WHERE id=?").run(cid);
    const addCallback=(event,{accountId=aid,fingerprint='synthetic-logistics-callback'}={})=>app.db.prepare("INSERT INTO wechat_callbacks(account_id,fingerprint,payload,status,received_at) VALUES (?,?,?,'processed',?)").run(accountId,fingerprint,JSON.stringify(event),'2026-11-26T08:00:00.000Z');
    const snapshot=()=>JSON.stringify({
      conversation:app.db.prepare('SELECT * FROM conversations WHERE id=?').get(cid),
      assignment:app.db.prepare('SELECT * FROM conversation_assignments WHERE conversation_id=?').get(cid),
      messages:app.db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid').all(cid),
      outbox:app.db.prepare('SELECT * FROM wechat_outbox WHERE conversation_id=? ORDER BY rowid').all(cid),
      notes:app.db.prepare('SELECT * FROM order_notes ORDER BY account_id,order_id').all(),
    });
    return {...app,origin,request,ownerActor,ownerCookie,supportActor,supportCookie,aid,cid,state,order,calls,writes,addCallback,snapshot};
  }catch(error){await app.close();throw error;}
}
