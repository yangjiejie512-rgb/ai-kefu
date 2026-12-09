import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateSync} from 'node:zlib';
import {openStore,now} from '../server/store.mjs';
import {createBuyerVision} from '../server/buyer-vision.mjs';

function chunk(type,data){const value=Buffer.alloc(data.length+12);value.writeUInt32BE(data.length);value.write(type,4);data.copy(value,8);value.writeUInt32BE(crc32(value.subarray(4,-4)),value.length-4);return value;}
const header=Buffer.alloc(13);header.writeUInt32BE(12);header.writeUInt32BE(12,4);header[8]=8;header[9]=2;
const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.alloc(12*(12*3+1)))),chunk('IEND',Buffer.alloc(0))]);
const result=()=>({summary:'买家商品截图，可见一条裤子。',text:'',buyerRequest:'这款是什么面料？',productTitle:'',productRefs:[]});
function fixture(t,payload){
  const db=openStore(':memory:',false),aid='warnings-test',cid='warnings-conversation',mid='warnings-image';
  db.prepare('INSERT INTO channel_accounts VALUES(?,?,?,?,?,?,?)').run(aid,'wechat','测试','','',now(),now());
  db.prepare('INSERT INTO conversations(id,buyer,seat_id,created_at) VALUES(?,?,?,?)').run(cid,'测试买家','seat-presale',now());
  db.prepare('INSERT INTO conversation_accounts VALUES(?,?)').run(cid,aid);
  db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(mid,cid,'buyer','图片',JSON.stringify({remote:true,msgType:'image',mediaUrl:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?synthetic=optional-warnings'}),now());
  let calls=0;
  const vision=createBuyerVision({db,buyerMedia:{read:async()=>({kind:'image',mimeType:'image/png',data:png.toString('base64')})},getKey:()=> 'synthetic-test-key',fetchImpl:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(payload)}}]});}});
  t.after(async()=>{await vision.close();db.close();});
  return {db,vision,describe:()=>vision.describe(cid,mid),get calls(){return calls;}};
}

test('a valid observer response with absent warnings normalizes an empty list and remains source-bound cached',async t=>{
  const f=fixture(t,result());
  const observed=await f.describe();
  assert.deepEqual(observed.warnings,[]);assert.equal(observed.productTitle,'');assert.deepEqual(observed.productRefs,[]);assert.equal(observed.cached,false);
  assert.equal((await f.describe()).cached,true);assert.equal(f.calls,1);
  assert.deepEqual(JSON.parse(f.db.prepare('SELECT result FROM buyer_image_descriptions').get().result).warnings,[]);
});

for(const warnings of [null,'',{},false,1,[null],[1],[{}],Array(11).fill(''),['长'.repeat(301)]]){
  test('explicit invalid warnings remain rejected: '+JSON.stringify(warnings).slice(0,45),async t=>{
    const f=fixture(t,{...result(),warnings});
    await assert.rejects(f.describe(),error=>error.status===502);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM buyer_image_descriptions').get().n,0);
  });
}

test('missing warnings does not relax required observation fields or make null productTitle valid',async t=>{
  for(const patch of [{summary:null},{text:null},{buyerRequest:null},{productRefs:null},{productTitle:null}]){
    const f=fixture(t,{...result(),...patch});await assert.rejects(f.describe(),error=>error.status===502);
  }
});
