import {once} from 'node:events';
import {createApp} from '../../server/app.mjs';

export async function orderNotesFixture({port=0,distPath='dist',orderId='10001',applyWrites=true}={}){
  let secrets={},onOrderRead;const writes=[];
  const order={order_id:orderId,openid:'synthetic-order-buyer',status:20,order_detail:{price_info:{order_price:18990},product_infos:[{product_id:'100000001',sku_id:'100000002',title:'订单备注测试商品',sku_cnt:1}],ext_info:{merchant_notes:'原商家备注',merchant_notes_tag_color:3}},delivery_info:{phone:'PRIVATE-FIXTURE-PHONE',address:'PRIVATE-FIXTURE-ADDRESS'}};
  const app=createApp({dbPath:':memory:',distPath,apiKey:'',wechatDebounceMs:100000,channelSecretStore:{available:true,load:()=>secrets,save:next=>{secrets=structuredClone(next);}},fetchImpl:async(url,options)=>{
    const path=new URL(url).pathname;
    if(path==='/cgi-bin/stable_token')return new Response(JSON.stringify({access_token:'synthetic-order-token',expires_in:7200}));
    if(path==='/channels/ec/order/get'){
      await onOrderRead?.();
      return new Response(JSON.stringify({errcode:0,order:{...structuredClone(order),order_id:JSON.parse(options.body).order_id}}));
    }
    if(path==='/channels/ec/order/merchantnotes/update'){const body=JSON.parse(options.body);writes.push(body);if(applyWrites)order.order_detail.ext_info.merchant_notes=body.merchant_notes;return new Response(JSON.stringify({errcode:0}));}
    throw Error('No external service allowed in order-note fixture');
  }});
  app.server.listen(port,'127.0.0.1');await once(app.server,'listening');
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body,cookie=''){
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const setup=await request('/access/status');
  const owner=await request('/access/setup','POST',{setupToken:setup.data.setupToken,username:'order_fixture_owner',displayName:'订单备注测试管理员',password:'synthetic-order-fixture-password'});
  const ownerCookie=owner.cookie,ownerActor=owner.data.user;
  const account=await request('/accounts','POST',{platform:'wechat',name:'订单备注隔离测试店'},ownerCookie),aid=account.data.id;
  await request('/wechat/'+aid+'/setup','POST',{},ownerCookie);
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticordersecret2026',relayUrl:'https://callback.example.com'},ownerCookie);
  app.wechat.ingest(aid,{ToUserName:'gh_synthetic_shop',FromUserName:order.openid,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-note-order-card',msg_type:'order_share',order_share:{order_id:order.order_id}});
  const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  app.db.prepare("UPDATE conversations SET buyer='订单备注测试买家',mode='human' WHERE id=?").run(cid);
  app.assignments.heartbeat(ownerActor,{status:'online'});app.assignments.claim(cid,ownerActor);
  return {...app,base,request,cid,aid,ownerActor,ownerCookie,order,writes,onOrderRead:fn=>{onOrderRead=fn;}};
}
