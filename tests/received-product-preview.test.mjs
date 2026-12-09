import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const productId='10001797963132';
const incoming=(msgId='product-message')=>({ToUserName:'gh_preview_shop',FromUserName:'buyer-preview',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:msgId,msg_type:'product_share',product_share:{product_id:productId}});
async function fixture(t,{product,link,onProduct}={}){
  let secrets={};const reads=[];
  const fetchImpl=async(input,init={})=>{
    const url=new URL(input),path=url.pathname;
    if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-preview-token',expires_in:7200});
    if(path==='/channels/ec/product/get'){
      const body=JSON.parse(init.body);reads.push({kind:'product',body});
      if(onProduct)return onProduct(body);
      return Response.json({errcode:0,product:product||{product_id:body.product_id,title:'已核实的聊天商品',spu_code:'SKU-49889',status:5,head_imgs:['https://mmecimage.qpic.cn/preview/product.png']}});
    }
    if(path==='/channels/ec/product/h5url/get'){reads.push({kind:'link',body:JSON.parse(init.body)});return Response.json(link||{errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/product?id='+productId});}
    if(url.hostname==='mmecimage.qpic.cn'){assert.equal(init.redirect,'error');reads.push({kind:'image'});return new Response(picture,{headers:{'content-type':'image/png'}});}
    assert.fail('Preview tests forbid other external requests, including financial actions: '+path);
  };
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl,channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},wechatDebounceMs:100000});
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base='http://127.0.0.1:'+app.server.address().port;
  const localReq={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const setup=await app.access.setup({username:'preview_owner',password:'preview-test-password-2026',setupToken:app.access.status(localReq).setupToken},{localTrusted:true});
  const ownerCookie=setup.cookie.split(';')[0];
  const request=async(path,method='GET',data,cookie=ownerCookie)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
    const image=response.ok&&response.headers.get('content-type')?.startsWith('image/');
    return {status:response.status,data:image?Buffer.from(await response.arrayBuffer()):await response.json(),headers:response.headers};
  };
  const aid=(await request('/accounts','POST',{platform:'wechat',name:'聊天预览测试店'})).data.id;
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticpreviewsecret2026',relayUrl:'https://preview.example.com'});
  app.wechat.ingest(aid,incoming());
  const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  const mid=app.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND json_extract(meta,'$.wechatMsgId')=?").get(cid,'product-message').id;
  return {...app,request,aid,cid,mid,reads,path:'/conversations/'+cid+'/messages/'+mid+'/card'};
}

test('received product cards expose verified inline details and scoped authenticated thumbnail metadata',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request(f.path,'GET',undefined,'')).status,401);
  const card=await f.request(f.path+'?accountId=other-shop&productId=99999');
  assert.equal(card.status,200);const {officialProduct,officialProductEvidence,checkedAt,...cardFields}=card.data;assert.deepEqual(cardFields,{type:'product',id:productId,title:'已核实的聊天商品',sku:'SKU-49889',status:5,statusText:'在售',accountId:f.aid,hasThumbnail:true,url:'https://store.weixin.qq.com/shop/a/product?id='+productId,linkUnavailable:false});
  assert.ok(Number.isFinite(Date.parse(checkedAt)));
  assert.equal(officialProduct.accountId,f.aid);assert.equal(officialProduct.nativeProductId,productId);assert.equal(officialProduct.dataType,1);
  assert.equal(officialProductEvidence.accountId,f.aid);assert.equal(officialProductEvidence.nativeProductId,productId);assert.ok(officialProductEvidence.missingFields.includes('product.size_chart'));
  assert.deepEqual(f.reads.find(row=>row.kind==='product').body,{product_id:productId,data_type:1});
  assert.equal('thumb' in card.data,false);assert.equal(JSON.stringify(card.data).includes('qpic.cn'),false);
  assert.equal((await f.request('/wechat/'+f.aid+'/product-thumb/'+productId,'GET',undefined,'')).status,401);
  const image=await f.request('/wechat/'+f.aid+'/product-thumb/'+productId);assert.equal(image.status,200);assert.equal(image.data.mimeType,'image/png');assert.equal(image.data.data,picture.toString('base64'));
});

test('the picker serves protected compact image bytes while chat thumbnails keep the existing representation',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request(f.path)).status,200);
  const otherShop=(await f.request('/accounts','POST',{platform:'wechat',name:'其他测试店'})).data.id;
  const path='/wechat/'+f.aid+'/product-thumb/'+productId;
  assert.equal((await f.request(path+'?format=picker','GET',undefined,'')).status,401);
  assert.equal((await f.request('/wechat/'+otherShop+'/product-thumb/'+productId+'?format=picker')).status,404);
  assert.equal(f.reads.filter(row=>row.kind==='image').length,0);
  const preview=await f.request(path+'?format=picker');
  assert.equal(preview.status,200);
  assert.match(preview.headers.get('content-type'),/^image\/(?:png|jpeg|gif|webp)$/);
  assert.equal(preview.headers.get('cache-control'),'private, no-store');
  assert.equal(preview.headers.get('x-content-type-options'),'nosniff');
  assert.ok(preview.data.length>0);
  const original=await f.request(path);
  assert.equal(original.status,200);
  assert.equal(original.data.data,picture.toString('base64'));
  assert.equal(f.reads.filter(row=>row.kind==='image').length,1);
});

test('failed or unsafe purchase links do not block inline product information and its image',async t=>{
  for(const link of [{errcode:48001},{errcode:0},{errcode:0,product_h5url:'https://foreign.example.com/a'},{errcode:0,product_h5url:'https://user:secret@store.weixin.qq.com/a'},{errcode:0,product_h5url:'https://store.weixin.qq.com:444/a'}]){
    await t.test(JSON.stringify(link),async child=>{
      const f=await fixture(child,{link}),card=await f.request(f.path);
      assert.equal(card.status,200);assert.equal(card.data.title,'已核实的聊天商品');assert.equal(card.data.hasThumbnail,true);assert.equal(card.data.url,null);assert.equal(card.data.linkUnavailable,true);
      assert.equal((await f.request('/wechat/'+f.aid+'/product-thumb/'+productId)).status,200);
    });
  }
});

test('a historical off-sale card can be previewed while new outgoing cards remain prohibited',async t=>{
  const f=await fixture(t,{product:{product_id:productId,title:'已下架的历史商品',spu_code:'OLD-1',status:11,head_imgs:['https://mmecimage.qpic.cn/preview/old.png']}});
  const card=await f.request(f.path);assert.equal(card.status,200);assert.equal(card.data.status,11);assert.equal(card.data.statusText,'当前非在售');assert.equal(card.data.hasThumbnail,true);
  assert.equal(card.data.officialProduct,undefined);assert.equal(card.data.officialProductEvidence,undefined);
  assert.equal((await f.request('/wechat/'+f.aid+'/product-thumb/'+productId)).status,200);
  await assert.rejects(f.wechat.verifyProduct(f.aid,productId),error=>error.permanent&&/不能发送卡片/.test(error.message));
  assert.equal(f.wechat.catalog.read(f.aid).items.length,0);
});

test('unmatched product identity and unsafe image URLs never become card thumbnails',async t=>{
  await t.test('another returned product ID',async child=>{
    const f=await fixture(child,{product:{product_id:'99999',title:'其他商品',status:5,head_imgs:['https://mmecimage.qpic.cn/wrong.png']}}),result=await f.request(f.path);
    assert.equal(result.status,400);assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_products').get().n,0);assert.equal(f.reads.some(row=>row.kind==='link'),false);
  });
  await t.test('untrusted image host',async child=>{
    const f=await fixture(child,{product:{product_id:productId,title:'无可用图片商品',status:5,head_imgs:['https://127.0.0.1/private.png']}}),result=await f.request(f.path);
    assert.equal(result.status,200);assert.equal(result.data.hasThumbnail,false);assert.equal((await f.request('/wechat/'+f.aid+'/product-thumb/'+productId)).status,404);assert.equal(f.reads.some(row=>row.kind==='image'),false);
  });
});

test('only native product messages in the current buyer conversation may trigger product reads',async t=>{
  const f=await fixture(t),original=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(f.mid).meta);
  for(const changes of [{msgType:'text'},{remote:false}]){
    f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({...original,...changes}),f.mid);
    assert.equal((await f.request(f.path)).status,404);assert.equal(f.reads.length,0);
  }
  f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(original),f.mid);
  f.wechat.ingest(f.aid,{...incoming('other-buyer-message'),FromUserName:'other-buyer',msg_type:'text',text:{content:'你好'}});
  const other=f.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE open_id=?').get('other-buyer').conversation_id;
  assert.equal((await f.request('/conversations/'+other+'/messages/'+f.mid+'/card')).status,404);assert.equal(f.reads.length,0);
});

test('a changed buyer mapping or product message cannot inherit an in-flight preview',async t=>{
  for(const change of ['buyer','message'])await t.test(change,async child=>{
    let started,release;const ready=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
    const f=await fixture(child,{onProduct:async body=>{started();await gate;return Response.json({errcode:0,product:{product_id:body.product_id,title:'网络期间的商品',status:5}});}});
    const pending=f.request(f.path);await ready;
    if(change==='buyer')f.db.prepare('UPDATE wechat_buyers SET open_id=? WHERE conversation_id=?').run('changed-buyer',f.cid);
    else{const meta=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(f.mid).meta);meta.productCard.id='99999';f.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(meta),f.mid);}
    release();assert.equal((await pending).status,409);
  });
});
