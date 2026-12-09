import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../../server/app.mjs';

// Entirely synthetic, in-memory shops. Only the three explicitly reviewed
// upstream reads below are possible; no message or address writes are allowed.
export async function orderShippingAddressFixture(){
  let secrets={};const calls=[];
  const orderId='3700000000000000001',buyerId='shipping-address-synthetic-buyer';
  const order={order_id:orderId,openid:buyerId,status:20,create_time:1796284800,
    order_detail:{price_info:{order_price:19990},product_infos:[{product_id:'20001',sku_id:'30001',title:'合成地址测试外套',sku_cnt:1}],delivery_info:{deliver_method:0,ship_done_time:0,delivery_product_info:[],address_info:{user_name:'合**',tel_number:'138****5678',province_name:'合成省',city_name:'合成市',county_name:'合成区',detail_info:'合成路***'}}}};
  const decoded={errcode:0,errmsg:'ok',address_info:{user_name:'PRIVATE-SHIPPING-RECIPIENT',province_name:'PRIVATE-SHIPPING-PROVINCE',city_name:'PRIVATE-SHIPPING-CITY',county_name:'PRIVATE-SHIPPING-DISTRICT',detail_info:'PRIVATE-SHIPPING-DETAIL',tel_number:'13900001234',house_number:'PRIVATE-SHIPPING-ROOM'},virtual_number_info:{}};
  const state={order,decoded,onOrderRead:null,onDecode:null,orderReads:0,decodeReads:0};
  const app=createApp({dbPath:':memory:',apiKey:'',wechatDebounceMs:100000,enableHumanLearning:true,enableOrderAddressGuidance:true,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const path=new URL(url).pathname,payload=options.body?JSON.parse(options.body):null;calls.push({path,payload});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-shipping-address-token',expires_in:7200});
      if(path==='/channels/ec/order/get'){
        state.orderReads++;await state.onOrderRead?.(state.orderReads,payload);
        if(payload?.order_id!==state.order.order_id)return Response.json({errcode:10020000,errmsg:'PRIVATE-UPSTREAM-NOT-FOUND'});
        return Response.json({errcode:0,order:structuredClone(state.order)});
      }
      if(path==='/channels/ec/order/sensitiveinfo/decode'){
        state.decodeReads++;await state.onDecode?.(state.decodeReads,payload);
        assert.deepEqual(payload,{order_id:orderId},'decode must be limited to the verified order');
        return Response.json(structuredClone(state.decoded));
      }
      assert.fail('Unreviewed shipping-address platform request: '+path);
    }});
  try{
    app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
    const origin='http://127.0.0.1:'+app.server.address().port;
    async function request(path,method='GET',body,cookie=''){
      const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
      return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};
    }
    const setup=await request('/access/status');
    const owner=await request('/access/setup','POST',{setupToken:setup.data.setupToken,userId:'shipping_address_owner',displayName:'合成地址管理员',password:'synthetic-shipping-owner-password'});assert.equal(owner.status,201);
    const ownerActor=owner.data.user,ownerCookie=owner.cookie;
    const staff=await request('/access/users','POST',{userId:'shipping_address_staff',displayName:'合成地址客服',password:'synthetic-shipping-staff-password'},ownerCookie);assert.equal(staff.status,201);
    const staffLogin=await request('/access/login','POST',{userId:'shipping_address_staff',password:'synthetic-shipping-staff-password'});assert.equal(staffLogin.status,200);
    const supportActor=staff.data,supportCookie=staffLogin.cookie;
    const created=await request('/accounts','POST',{platform:'wechat',name:'收货信息隔离测试店'},ownerCookie);assert.equal(created.status,201);const aid=created.data.id;
    assert.equal((await request('/wechat/'+aid+'/setup','POST',{},ownerCookie)).status,200);
    assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticshippingssecret2026',relayUrl:'https://callback.example.com'},ownerCookie)).status,200);
    app.wechat.ingest(aid,{ToUserName:'gh_shipping_fixture',FromUserName:buyerId,CreateTime:1796284800,MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-shipping-order-card',msg_type:'order_share',order_share:{order_id:orderId}});
    const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
    const path='/conversations/'+cid+'/shipping-address';
    const lookup=(cookie=ownerCookie,body={orderId})=>request(path,'POST',body,cookie);
    const privateSnapshot=()=>JSON.stringify(app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(({name})=>{assert.match(name,/^[A-Za-z_][A-Za-z0-9_]*$/);return {name,rows:app.db.prepare('SELECT * FROM "'+name+'"').all()};}));
    return {...app,origin,request,lookup,path,orderId,buyerId,ownerActor,ownerCookie,supportActor,supportCookie,aid,cid,state,calls,order,decoded,privateSnapshot};
  }catch(error){await app.close();throw error;}
}
