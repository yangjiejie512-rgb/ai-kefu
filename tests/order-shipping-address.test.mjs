import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createOrderShippingAddress} from '../server/order-shipping-address.mjs';

const orderId='3700000000000000001',clock=()=>Date.parse('2026-12-03T08:00:00Z');
function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE access_users(id TEXT PRIMARY KEY,role TEXT,disabled INTEGER);
    CREATE TABLE channel_accounts(id TEXT PRIMARY KEY,platform TEXT);
    CREATE TABLE conversations(id TEXT PRIMARY KEY,mode TEXT,version INTEGER);
    CREATE TABLE conversation_accounts(conversation_id TEXT PRIMARY KEY,account_id TEXT);
    CREATE TABLE wechat_buyers(conversation_id TEXT PRIMARY KEY,account_id TEXT,open_id TEXT);
    INSERT INTO access_users VALUES ('owner','owner',0),('staff','support',0),('disabled','support',1),('outsider','support',0);
    INSERT INTO channel_accounts VALUES ('shop','wechat'),('other','wechat'),('not-wechat','other');
    INSERT INTO conversations VALUES ('chat','ai',0),('other-chat','human',0);
    INSERT INTO conversation_accounts VALUES ('chat','shop'),('other-chat','other');
    INSERT INTO wechat_buyers VALUES ('chat','shop','buyer'),('other-chat','other','other-buyer');`);
  const members=new Set(['owner','staff']),calls=[],actor={id:'staff',role:'support'};
  const data={order:{order_id:orderId,openid:'buyer',status:20,update_time:1796284800,order_detail:{delivery_info:{deliver_method:0,address_info:{user_name:'原名**',province_name:'合成省',city_name:'合成市',county_name:'合成区',detail_info:'旧地址***',tel_number:'138****0000',hash_code:'opaque-address-hash'}}}},decoded:{errcode:0,errmsg:'ok',address_info:{user_name:'合成收件人',province_name:'合成省',city_name:'合成市',county_name:'合成区',detail_info:'PRIVATE-ACTUAL-ADDRESS',house_number:'A101',tel_number:'13800000000'},virtual_number_info:{virtual_number:'950130000000',extension:'1234',expiration:Math.floor(clock()/1000)+3600}},onCall:null,buyerOverride:null,error:null,responseError:null};
  const api=createOrderShippingAddress({db,clock,isMember:id=>members.has(id),getBuyer:cid=>data.buyerOverride||db.prepare('SELECT * FROM wechat_buyers WHERE conversation_id=?').get(cid),platformCall:async(aid,path,payload)=>{
    calls.push({aid,path,payload:structuredClone(payload)});await data.onCall?.({aid,path,payload,count:calls.length});
    if(data.error)throw data.error;
    if(data.responseError)return structuredClone(data.responseError);
    if(path==='order/get')return {errcode:0,order:structuredClone(data.order)};
    if(path==='order/sensitiveinfo/decode')return structuredClone(data.decoded);
    assert.fail('Unexpected platform request '+path);
  }});
  const lookup=(input={orderId},value=actor)=>api.lookup('chat',input,value);
  return {api,db,data,calls,actor,members,lookup};
}

test('staff manual lookup verifies recipient ownership around the official decode and returns only documented fields',async t=>{
  const f=fixture(t);f.data.decoded.token='PRIVATE-TOKEN';f.data.decoded.address_info.extra='PRIVATE-EXTRA';
  const changes=f.db.prepare('SELECT total_changes() n').get().n,result=await f.lookup();
  assert.deepEqual(f.calls.map(call=>[call.aid,call.path,call.payload]),[['shop','order/get',{order_id:orderId}],['shop','order/sensitiveinfo/decode',{order_id:orderId}],['shop','order/get',{order_id:orderId}]]);
  assert.equal(result.orderId,orderId);assert.equal(result.accountId,'shop');assert.equal(result.writeEnabled,false);assert.equal(result.source,'wechat-sensitiveinfo-decode');
  assert.equal(result.current.recipientName,'合成收件人');assert.equal(result.current.detail,'PRIVATE-ACTUAL-ADDRESS');assert.equal(result.current.houseNumber,'A101');
  assert.equal(result.current.phone,'13800000000');assert.equal(result.current.phoneType,'platform-returned');assert.equal(result.current.completeness,'platform-returned');
  assert.deepEqual(result.current.virtualPhone,{number:'950130000000',extension:'1234',expiresAt:'2026-12-03T09:00:00.000Z',expired:false});
  assert.equal(result.pending,null);assert.equal(JSON.stringify(result).includes('PRIVATE-TOKEN'),false);assert.equal(JSON.stringify(result).includes('PRIVATE-EXTRA'),false);
  assert.equal(f.db.prepare('SELECT total_changes() n').get().n,changes);assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get('chat').mode,'ai');
});

test('a verified staff member can inspect a human-mode conversation without changing reception mode',async t=>{
  const f=fixture(t);f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat'").run();
  const result=await f.lookup();assert.equal(result.current.phone,'13800000000');
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get('chat').mode,'human');
});

test('masked values and the virtual number remain distinct and pending addresses are explicitly not effective',async t=>{
  const f=fixture(t);f.data.decoded.address_info.tel_number='138****0000';f.data.decoded.address_info.detail_info='平台**地址';
  f.data.order.order_detail.delivery_info.address_apply_time=Math.floor(clock()/1000)-60;
  f.data.order.order_detail.delivery_info.address_under_review={user_name:'待审收件人',province_name:'新省',city_name:'新市',county_name:'新区',detail_info:'PENDING-ONLY-ADDRESS',tel_number:'139****9999',tel_number_ext_info:{real_tel_number:'139****9999',virtual_tel_number:'950130000001',virtual_tel_expire_time:Math.floor(clock()/1000)+7200}};
  const result=await f.lookup();
  assert.equal(result.current.phone,'138****0000');assert.equal(result.current.phoneType,'masked');assert.equal(result.current.masked,true);assert.equal(result.current.fieldMasks.phone,true);assert.equal(result.current.fieldMasks.detail,true);
  assert.equal(result.current.virtualPhone.number,'950130000000');assert.equal(result.current.completeness,'partial');
  assert.equal(result.pending.status,'pending-review');assert.equal(result.pending.effective,false);assert.equal(result.pending.source,'wechat-order-get');assert.equal(result.pending.address.detail,'PENDING-ONLY-ADDRESS');
  assert.notEqual(result.current.detail,result.pending.address.detail);assert.ok(result.warnings.some(warning=>warning.includes('尚未生效')));
});

test('opaque contact tokens and short addresses are never labelled real or complete',async t=>{
  const f=fixture(t);f.data.decoded.address_info={user_name:'***',detail_info:'短地址',tel_number:'opaque_encrypted_phone_token'};
  f.data.decoded.virtual_number_info={virtual_number:'encrypted_number_token',expiration:0};
  const result=await f.lookup();assert.equal(result.current.phone,'');assert.equal(result.current.virtualPhone,null);
  assert.equal(result.current.completeness,'partial');assert.equal(result.current.masked,true);assert.doesNotMatch(result.current.phoneType,/real|full/);
  assert.equal(result.current.phoneType,'masked');assert.equal(result.current.fieldMasks.phone,true);
  assert.ok(result.warnings.some(warning=>warning.includes('未返回可展示的联系电话')));assert.equal(JSON.stringify(result).includes('encrypted_phone_token'),false);
});

test('x and X telephone placeholders remain visible as masked platform values rather than disappearing',async t=>{
  for(const phone of ['138xxxx0000','138XXXX0000']){
    const f=fixture(t);f.data.decoded.address_info.tel_number=phone;
    const result=await f.lookup();assert.equal(result.current.phone,phone);assert.equal(result.current.phoneType,'masked');assert.equal(result.current.fieldMasks.phone,true);assert.equal(result.current.completeness,'partial');
  }
});

test('an expired platform virtual phone is labelled expired without obtaining a real number or renewing it',async t=>{
  const f=fixture(t);f.data.decoded.virtual_number_info.expiration=Math.floor(clock()/1000)-1;
  const result=await f.lookup();assert.equal(result.current.virtualPhone.expired,true);assert.ok(result.warnings.some(warning=>warning.includes('已过期')));assert.equal(f.calls.length,3);
});

test('anonymous, disabled, non-member and forged staff actors are rejected before an upstream read',async t=>{
  for(const actor of [null,{}, {id:'missing',role:'owner'},{id:'disabled',role:'owner'},{id:'outsider',role:'owner'}]){
    const f=fixture(t);await assert.rejects(f.lookup({orderId},actor),error=>error.status===401&&error.code==='SHIPPING_ADDRESS_PERMISSION');assert.deepEqual(f.calls,[]);
  }
});

test('the actual database buyer/shop/platform must match the getter and caller-supplied identities never override them',async t=>{
  for(const alter of [f=>{f.data.buyerOverride={account_id:'other',open_id:'buyer'};},f=>f.db.prepare("UPDATE wechat_buyers SET open_id='changed' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE conversation_accounts SET account_id='other' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE channel_accounts SET platform='other' WHERE id='shop'").run()]){
    const f=fixture(t);alter(f);
    // The changed DB buyer is paired with a stale getter in this case.
    if(f.db.prepare("SELECT open_id FROM wechat_buyers WHERE conversation_id='chat'").get().open_id==='changed')f.data.buyerOverride={account_id:'shop',open_id:'buyer'};
    await assert.rejects(f.lookup({orderId,accountId:'other',openid:'other-buyer'}),error=>error.status===409);assert.deepEqual(f.calls,[]);
  }
});

test('foreign orders, missing recipient identity and gift-giver-only ownership never authorize a decode',async t=>{
  for(const identity of [{openid:'other-buyer'},{openid:undefined,present_giver_openid:'buyer',is_present:true},{openid:'gift-recipient',present_giver_openid:'buyer',is_present:true}]){
    const f=fixture(t);Object.assign(f.data.order,identity);
    await assert.rejects(f.lookup(),error=>error.status===403&&error.code==='SHIPPING_ADDRESS_PERMISSION');assert.deepEqual(f.calls.map(call=>call.path),['order/get']);
  }
});

test('only a full precision-preserving string order ID is accepted and returned IDs must match',async t=>{
  for(const value of [null,{},'',1,3700000000000000001,'bad-id','9'.repeat(33)]){
    const f=fixture(t);await assert.rejects(f.lookup({orderId:value}),error=>error.status===400);assert.deepEqual(f.calls,[]);
  }
  for(const value of ['3700000000000000002',3700000000000000001]){
    const f=fixture(t);f.data.order.order_id=value;await assert.rejects(f.lookup(),error=>error.status===502);assert.equal(f.calls.length,1);
  }
});

test('role, membership, buyer, shop, mode and version are rechecked after every awaited upstream stage',async t=>{
  const mutations=[f=>f.members.delete('staff'),f=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='staff'").run(),f=>f.db.prepare("UPDATE access_users SET role='owner' WHERE id='staff'").run(),f=>f.db.prepare("UPDATE wechat_buyers SET open_id='changed' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE conversation_accounts SET account_id='other' WHERE conversation_id='chat'").run(),f=>f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat'").run(),f=>f.db.prepare("UPDATE conversations SET version=version+1 WHERE id='chat'").run()];
  for(const stage of [1,2,3])for(const mutation of mutations){
    const f=fixture(t);f.data.onCall=call=>{if(call.count===stage)mutation(f);};
    await assert.rejects(f.lookup(),error=>[401,409].includes(error.status)&&error.code.startsWith('SHIPPING_ADDRESS_'));
    assert.equal(f.calls.length,stage);
  }
});

test('order address, pending application, update time and ownership changes during decode discard all recipient details',async t=>{
  const mutations=[f=>{f.data.order.order_detail.delivery_info.address_info.detail_info='CHANGED-PRIVATE-ADDRESS';},f=>{f.data.order.order_detail.delivery_info.address_under_review={detail_info:'NEW-PRIVATE-PENDING'};},f=>{f.data.order.order_detail.delivery_info.address_apply_time=1796284800;},f=>{f.data.order.update_time++;},f=>{f.data.order.openid='other-buyer';}];
  for(const mutation of mutations){const f=fixture(t);f.data.onCall=call=>{if(call.path==='order/sensitiveinfo/decode')mutation(f);};await assert.rejects(f.lookup(),error=>[403,409].includes(error.status)&&!error.message.includes('PRIVATE-'));assert.equal(f.calls.length,3);}
});

test('issuing documented virtual-phone metadata does not masquerade as an address change',async t=>{
  const f=fixture(t);f.data.onCall=call=>{if(call.path==='order/sensitiveinfo/decode'){
    const address=f.data.order.order_detail.delivery_info.address_info;
    address.use_tel_number=1;address.tel_number_ext_info={real_tel_number:'138****0000',virtual_tel_number:'950130000000',virtual_tel_expire_time:Math.floor(clock()/1000)+3600,get_virtual_tel_cnt:1};
  }};
  const result=await f.lookup();assert.equal(result.current.detail,'PRIVATE-ACTUAL-ADDRESS');assert.equal(result.current.virtualPhone.number,'950130000000');assert.equal(f.calls.length,3);
});

test('platform quota, gift, privacy, state and opaque upstream failures use safe codes without raw payloads or retries',async t=>{
  const cases=[[10020123,429,'SHIPPING_ADDRESS_LIMIT'],[10020198,429,'SHIPPING_ADDRESS_LIMIT'],[10020248,403,'SHIPPING_ADDRESS_PERMISSION'],[10020124,409,'SHIPPING_ADDRESS_PERMISSION'],[10020503,409,'SHIPPING_ADDRESS_PERMISSION'],[10020501,403,'SHIPPING_ADDRESS_PERMISSION'],[10020502,403,'SHIPPING_ADDRESS_PERMISSION'],[10020506,403,'SHIPPING_ADDRESS_PERMISSION'],[999999,502,'SHIPPING_ADDRESS_UNAVAILABLE']];
  for(const [wechatCode,status,code] of cases)for(const thrown of [false,true]){
    const f=fixture(t);f.data.onCall=call=>{if(call.path==='order/sensitiveinfo/decode'){if(thrown)f.data.error=Object.assign(new Error('PRIVATE-UPSTREAM-TOKEN AND ADDRESS'),{wechatCode});else f.data.responseError={errcode:wechatCode,errmsg:'PRIVATE-UPSTREAM-TOKEN AND ADDRESS'};}};
    await assert.rejects(f.lookup(),error=>error.status===status&&error.code===code&&!/PRIVATE|TOKEN|ADDRESS/.test(error.message));assert.equal(f.calls.length,2);
  }
  const f=fixture(t);f.data.error=new Error('PRIVATE-RAW-ADDRESS');await assert.rejects(f.lookup(),error=>error.status===502&&error.code==='SHIPPING_ADDRESS_UNAVAILABLE'&&!error.message.includes('PRIVATE'));assert.equal(f.calls.length,1);
});

test('missing documented decode data is rejected instead of reusing the masked order payload',async t=>{
  const f=fixture(t);f.data.decoded={errcode:0,errmsg:'ok',arbitrary:{recipient:'PRIVATE-UNTRUSTED'}};
  await assert.rejects(f.lookup(),error=>error.status===502&&!error.message.includes('PRIVATE'));assert.equal(f.calls.length,2);
});
