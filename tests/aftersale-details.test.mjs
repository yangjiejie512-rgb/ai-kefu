import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAftersaleDetails} from '../server/aftersale-details.mjs';

const copy=value=>structuredClone(value);

function fixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);t.after(()=>db.close());
  for(const [uid,role]of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(uid,uid,uid,role,'synthetic-never-used-for-login',0,now(),now());
  for(const [aid,platform]of [['shop-one','wechat'],['shop-two','wechat'],['other-platform','douyin']])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,platform,aid,'','',now(),now());
  for(const cid of ['chat-one','chat-two']){
    db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'合成买家',null,'seat-presale','human',0,now());
    db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,'shop-one');
  }
  const members=new Set(['owner','support']),buyers=new Map([['chat-one',{account_id:'shop-one',open_id:'buyer-one'}],['chat-two',{account_id:'shop-one',open_id:'buyer-two'}]]);
  const state={
    afterSale:{after_sale_order_id:'40001',order_id:'10001',openid:'buyer-one',unionid:'PRIVATE_UNION_ID',type:'RETURN',status:'MERCHANT_WAIT_RECEIPT',reason:'10000021',reason_text:'质量问题',refund_info:{amount:5029},product_info:{product_id:'20001',sku_id:'30001',count:2},create_time:1800000000,update_time:1800000060,deadline:3600,
      details:{desc:'买家说明：收到后发现缝线异常',receive_product:true,tel_number:'PRIVATE_BUYER_PHONE',prove_imgs:['PRIVATE_BUYER_IMAGE_A','PRIVATE_BUYER_IMAGE_B','PRIVATE_BUYER_IMAGE_A'],media_id_list:['PRIVATE_BUYER_IMAGE_B'],video_url:'https://private.invalid/PRIVATE_UNVERIFIED_VIDEO?access_token=PRIVATE_TOKEN'},
      merchant_upload_info:{reject_reason:'商家核实说明',refund_certificates:['PRIVATE_MERCHANT_IMAGE','PRIVATE_MERCHANT_IMAGE']},return_info:{delivery_name:'合成快递',delivery_id:'SYNTHETIC',waybill_id:'RET12345678',address:'PRIVATE_RETURN_ADDRESS'}},
    order:{order_id:'10001',openid:'buyer-one',order_detail:{product_infos:[{product_id:'20001',sku_id:'30001',title:'合成宽松休闲裤',sku_attrs:[{attr_key:'颜色',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}],sku_cnt:2}]},delivery_info:{receiver_name:'PRIVATE_RECEIVER_NAME',address:'PRIVATE_RECEIVER_ADDRESS',phone:'PRIVATE_RECEIVER_PHONE'}},
    calls:[],evidence:[],onCall:null,onEvidence:null,
  };
  const owner={id:'owner',role:'owner'},support={id:'support',role:'support'},clock=()=>1800000120000;
  const service=createAftersaleDetails({db,clock,isMember:id=>members.has(id),getBuyer:cid=>buyers.get(cid),platformCall:async(account,path,payload)=>{
    state.calls.push({account,path,payload:copy(payload)});await state.onCall?.(path,payload);
    if(path==='aftersale/getaftersaleorder')return {after_sale_order:copy(state.afterSale)};
    if(path==='order/get')return {order:copy(state.order)};
    assert.fail('A read-only detail lookup must not call another platform operation: '+path);
  },listEvidence:async(cid,verified,actor)=>{
    assert.equal(cid,'chat-one');assert.equal(verified.aftersaleId,'40001');assert.equal(verified.orderId,'10001');assert.equal(verified.accountId,'shop-one');assert.equal(actor.id,'support');
    await state.onEvidence?.();return copy(state.evidence);
  }});
  const changes=()=>db.prepare('SELECT total_changes() AS n').get().n;
  return {db,members,buyers,state,service,owner,support,clock,changes,read:(input={aftersaleId:'40001'},actor=support,cid='chat-one')=>service.read(cid,input,actor)};
}

test('details map official read-only fields and counts without exposing contacts, identity, media IDs or guessed video URLs',async t=>{
  const f=fixture(t),before=f.changes();
  const value=await f.read({aftersaleId:'40001',orderId:'10001'});
  assert.equal(value.id,'40001');assert.equal(value.orderId,'10001');assert.equal(value.type,'RETURN');assert.equal(value.status,'MERCHANT_WAIT_RECEIPT');assert.equal(value.reason,'质量问题');assert.equal(value.buyerDescription,'买家说明：收到后发现缝线异常');assert.equal(value.amountCents,5029);assert.equal(value.count,2);
  assert.deepEqual(value.product,{title:'合成宽松休闲裤',productId:'20001',skuId:'30001',sku:'颜色：黑色；尺码：L'});
  assert.equal(value.times.createdAt,new Date(1800000000*1000).toISOString());assert.equal(value.times.updatedAt,new Date(1800000060*1000).toISOString());assert.equal(value.times.deadline,undefined);assert.equal(value.deadlineSeconds,3600);
  assert.deepEqual(value.returnLogistics,[{company:'合成快递',waybillId:'RET12345678'}]);assert.deepEqual(value.platformEvidence,{imageCount:2,merchantImageCount:1,previewAvailable:false});assert.equal(value.merchantReason,'商家核实说明');assert.equal(value.checkedAt,new Date(f.clock()).toISOString());assert.deepEqual(value.evidence,[]);assert.ok(Array.isArray(value.warnings));
  assert.equal(JSON.stringify(value).includes('PRIVATE_'),false);assert.equal(JSON.stringify(value).includes('access_token'),false);assert.equal(f.changes(),before);
  assert.deepEqual(f.state.calls,[{account:'shop-one',path:'aftersale/getaftersaleorder',payload:{after_sale_order_id:'40001'}},{account:'shop-one',path:'order/get',payload:{order_id:'10001'}}]);
});

test('the internal case validator confirms both platform documents and does not mutate or request media',async t=>{
  const f=fixture(t),before=f.changes(),value=await f.service.validateCase('chat-one',{aftersaleId:'40001',orderId:'10001'},f.owner);
  assert.deepEqual({accountId:value.accountId,openId:value.openId,orderId:value.orderId,aftersaleId:value.aftersaleId},{accountId:'shop-one',openId:'buyer-one',orderId:'10001',aftersaleId:'40001'});
  assert.equal(value.afterSale.after_sale_order_id,'40001');assert.equal(value.order.order_id,'10001');assert.equal(f.changes(),before);assert.equal(f.state.calls.length,2);
});

test('unknown optional fields do not become zero refunds, invented quantities, dates, logistics or videos',async t=>{
  const f=fixture(t);for(const key of ['refund_info','product_info','details','merchant_upload_info','return_info','create_time','update_time','deadline'])delete f.state.afterSale[key];delete f.state.order.order_detail;
  const value=await f.read();assert.equal(value.amountCents,null);assert.equal(value.count,null);assert.equal(value.deadlineSeconds,null);assert.equal(value.times.createdAt,null);assert.equal(value.times.updatedAt,null);assert.deepEqual(value.returnLogistics,[]);assert.deepEqual(value.platformEvidence,{imageCount:null,merchantImageCount:null,previewAvailable:false});assert.equal(value.evidence.length,0);
  assert.equal(JSON.stringify(value).includes('PRIVATE_'),false);assert.equal(value.times.deadline,undefined);
});

test('viewing details works in AI mode and returns only evidence attached to the verified case',async t=>{
  const f=fixture(t);f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat-one'").run();
  f.state.evidence=[{id:'local-proof-one',kind:'video',name:'合成拆包视频.mp4',bytes:1234,scope:'local-only'}];
  const before=f.changes(),value=await f.read();assert.deepEqual(value.evidence,f.state.evidence);assert.equal(f.changes(),before);
});

test('invalid input identifiers stop before any platform request',async t=>{
  const f=fixture(t);
  for(const aftersaleId of [undefined,'','40001?other=1','https://private.invalid/40001','-1','1.5','1e4','1'.repeat(33),Number.MAX_SAFE_INTEGER+1,{}])await assert.rejects(f.read({aftersaleId}));
  for(const orderId of ['','-1','https://private.invalid/10001',Number.MAX_SAFE_INTEGER+1])await assert.rejects(f.read({aftersaleId:'40001',orderId}));
  assert.equal(f.state.calls.length,0);
});

test('mismatching document IDs, buyer ownership, selected order and platform binding cannot expose a case',async t=>{
  for(const change of ['case-id','order-id','case-buyer','order-buyer','selected-order','foreign-conversation','other-platform','binding-mismatch']){
    const f=fixture(t);let input={aftersaleId:'40001'},cid='chat-one';
    if(change==='case-id')f.state.afterSale.after_sale_order_id='49999';
    if(change==='order-id')f.state.order.order_id='19999';
    if(change==='case-buyer')f.state.afterSale.openid='foreign-buyer';
    if(change==='order-buyer')f.state.order.openid='foreign-buyer';
    if(change==='selected-order')input.orderId='19999';
    if(change==='foreign-conversation')cid='chat-two';
    if(change==='other-platform')f.db.prepare("UPDATE channel_accounts SET platform='douyin' WHERE id='shop-one'").run();
    if(change==='binding-mismatch')f.db.prepare("UPDATE conversation_accounts SET account_id='shop-two' WHERE conversation_id='chat-one'").run();
    const before=f.changes();await assert.rejects(f.read(input,f.support,cid));assert.equal(f.changes(),before,change);assert.ok(f.state.calls.every(call=>['aftersale/getaftersaleorder','order/get'].includes(call.path)));
  }
});

test('inactive, removed and forged database actors are rejected before any platform request',async t=>{
  const f=fixture(t);
  await assert.rejects(f.read({aftersaleId:'40001'},{id:'missing',role:'owner'}));
  f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run();await assert.rejects(f.read({aftersaleId:'40001'},{id:'support',role:'owner'}));
  f.db.prepare("UPDATE access_users SET disabled=0 WHERE id='support'").run();f.members.delete('support');await assert.rejects(f.read());assert.equal(f.state.calls.length,0);
});

for(const mutation of ['disabled','membership','buyer','binding','platform'])for(const path of ['aftersale/getaftersaleorder','order/get'])test('detail lookup rechecks '+mutation+' after awaited '+path,async t=>{
  const f=fixture(t);f.state.onCall=async current=>{
    if(current!==path)return;
    if(mutation==='disabled')f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run();
    if(mutation==='membership')f.members.delete('support');
    if(mutation==='buyer')f.buyers.get('chat-one').open_id='foreign-buyer';
    if(mutation==='binding')f.db.prepare("UPDATE conversation_accounts SET account_id='shop-two' WHERE conversation_id='chat-one'").run();
    if(mutation==='platform')f.db.prepare("UPDATE channel_accounts SET platform='douyin' WHERE id='shop-one'").run();
  };
  await assert.rejects(f.read());assert.ok(f.state.calls.length<=2);
});

test('a changed actor or case during local evidence loading cannot return the assembled details',async t=>{
  for(const mutation of ['membership','buyer']){
    const f=fixture(t);f.state.evidence=[{id:'must-not-return',kind:'image'}];
    f.state.onEvidence=async()=>{if(mutation==='membership')f.members.delete('support');else f.buyers.get('chat-one').open_id='foreign-buyer';};
    await assert.rejects(f.read());
  }
});
