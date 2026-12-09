import test from 'node:test';
import assert from 'node:assert/strict';
import {createAftersaleAddresses} from '../server/aftersales-addresses.mjs';
import {supportRouteAllowed} from '../server/access.mjs';

function fixture(overrides={}){
  let buyer={account_id:'shop',open_id:'buyer'};const calls=[];
  const platformCall=async(account,path,body)=>{
    assert.equal(account,'shop');calls.push({path,body});
    if(overrides.call)return overrides.call(path,body,()=>buyer=null);
    if(path==='merchant/address/list')return {address_id_list:['1','2','3']};
    if(path==='aftersale/reason/get')return {reason_list:[{reason:'10000014',reason_text:'双方协商一致退款'},{reason:'10001358',reason_text:'协商换货'}]};
    return {address_detail:{address_id:Number(body.address_id),name:'地址'+body.address_id,recv_addr:body.address_id==='3'?0:body.address_id==='1'?true:1,default_recv:body.address_id==='2'?1:false,address_info:{user_name:'退货收件人',province_name:'省',city_name:'市',detail_info:'店铺仓库',tel_number:'PRIVATE-PHONE'}}};
  };
  return {list:createAftersaleAddresses({platformCall,getBuyer:()=>buyer}),calls};
}
test('returns only own return addresses, supports official boolean/numeric shapes and avoids exposing phone numbers',async()=>{
  const f=fixture(),result=await f.list('chat');assert.deepEqual(result.addresses.map(row=>row.id),['2','1']);assert.equal(result.addresses[0].isDefault,true);assert.equal(result.addresses[0].address,'省 市 店铺仓库');assert.equal(JSON.stringify(result).includes('PRIVATE-PHONE'),false);assert.deepEqual(result.reasons,[{id:'10000014',label:'双方协商一致退款'}]);assert.equal(f.calls.every(row=>row.path!=='aftersale/acceptapply'&&row.path!=='aftersale/genaftersaleorder'),true);
});

test('the current shop default return address is selectable when its ordinary receive flag is zero or absent',async()=>{
  const details={
    '1':{recv_addr:0,default_recv:1},
    '2':{default_recv:true},
    '3':{recv_addr:true},
    '4':{recv_addr:0,default_recv:0,default_send:1},
    '5':{recv_addr:'true',default_recv:'1'}
  };
  const f=fixture({call:(path,body)=>{
    if(path==='merchant/address/list')return {address_id_list:['3','2','1','4','5']};
    if(path==='merchant/address/get')return {address_detail:{address_id:body.address_id,...details[body.address_id]}};
    assert.equal(path,'aftersale/reason/get');
    return {reason_list:[{reason:'10000014',reason_text:'双方协商一致退款'}]};
  }});
  const result=await f.list('chat');
  assert.deepEqual(result.addresses.map(({id,isDefault})=>({id,isDefault})),[
    {id:'2',isDefault:true},
    {id:'1',isDefault:true},
    {id:'3',isDefault:false}
  ]);
});

test('a default return flag on a different address ID never makes it selectable',async()=>{
  const f=fixture({call:(path,body)=>{
    if(path==='merchant/address/list')return {address_id_list:['1']};
    assert.equal(path,'merchant/address/get');
    assert.equal(body.address_id,'1');
    return {address_detail:{address_id:'2',recv_addr:0,default_recv:1}};
  }});
  await assert.rejects(f.list('chat'),/地址编号不一致/);
});

test('refuses unsafe numeric identifiers before querying address details',async()=>{
  const f=fixture({call:()=>({address_id_list:[Number.MAX_SAFE_INTEGER+1]})});await assert.rejects(f.list('chat'),/可核实/);assert.equal(f.calls.length,1);
});
test('a conversation/store change while reading prevents stale address data from being returned',async()=>{
  const f=fixture({call:(path,body,change)=>{change();return {address_id_list:['1']};}});await assert.rejects(f.list('chat'),/会话或店铺已变化/);
});
test('an unavailable reason list does not hide usable return addresses',async()=>{
  const f=fixture({call:path=>path==='merchant/address/list'?{address_id_list:['1']}:path==='merchant/address/get'?{address_detail:{address_id:'1',recv_addr:true}}:Promise.reject(Error('unavailable'))});const result=await f.list('chat');assert.equal(result.addresses.length,1);assert.deepEqual(result.reasons,[]);assert.match(result.reasonError,/读取失败/);
});
test('employee may read return options but still cannot call the final submission route',()=>{
  assert.equal(supportRouteAllowed('GET','/api/conversations/chat/aftersales/addresses'),true);assert.equal(supportRouteAllowed('POST','/api/conversations/chat/aftersales/execute'),false);
});

test('numeric platform reason IDs are projected as exact form strings without changing the read endpoint',async()=>{
  const f=fixture({call:(path,body)=>path==='merchant/address/list'?{address_id_list:[]}:path==='aftersale/reason/get'?{reason_list:[{reason:10000014,reason_text:'双方协商一致退款'},{reason:10001358,reason_text:'协商换货'}]}:assert.fail('No address details or alternate endpoint should be requested')});
  const result=await f.list('chat');assert.deepEqual(result.reasons,[{id:'10000014',label:'双方协商一致退款'}]);assert.equal(result.reasonError,'');assert.deepEqual(result.addresses,[]);
});

test('a current full platform reason list exceeding 500 entries stays selectable while no return address is fabricated',async()=>{
  const reasons=Array.from({length:1525},(_,index)=>({reason:String(20000000+index),reason_text:'合成平台售后原因'+index}));
  const f=fixture({call:(path,body)=>path==='merchant/address/list'?{address_id_list:['1']}:path==='merchant/address/get'?{address_detail:{address_id:'1',send_addr:true,recv_addr:false}}:path==='aftersale/reason/get'?{reason_list:reasons}:assert.fail('Read-only options must not request an unrelated endpoint')});
  const result=await f.list('chat');assert.equal(result.reasons.length,1525);assert.equal(result.reasonError,'');assert.deepEqual(result.addresses,[]);
  assert.deepEqual(result.reasons.at(-1),{id:reasons.at(-1).reason,label:reasons.at(-1).reason_text});
  assert.equal(f.calls.length,3);
});

test('oversized or malformed full reason lists remain blocked without losing verified return addresses',async()=>{
  const valid={reason:'20000001',reason_text:'合成售后原因'};
  for(const reason_list of [Array.from({length:5001},()=>valid),[...Array.from({length:1524},()=>valid),{reason:9007199254740992,reason_text:'不安全编号'}]]){
    const f=fixture({call:(path,body)=>path==='merchant/address/list'?{address_id_list:['1']}:path==='merchant/address/get'?{address_detail:{address_id:'1',recv_addr:true}}:{reason_list}});
    const result=await f.list('chat');assert.equal(result.addresses.length,1);assert.deepEqual(result.reasons,[]);assert.ok(result.reasonError);
  }
});
