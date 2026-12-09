import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

const productId='10001797963132';
const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const sampleProduct=()=>({product_id:productId,title:'49301 合成商品详情长裙',spu_code:'DETAIL-TEST',status:5,
  head_imgs:['https://mmecimage.qpic.cn/detail-test/main.png'],
  desc_info:{desc:'详情文字：手工测量可能有误差。',imgs:['https://mmecimage.qpic.cn/detail-test/detail.png']},
  attrs:[{attr_key:'面料',attr_value:'聚酯纤维'}],
  size_chart:{enable:true,specification_list:[{name:'裙长',unit:'cm',is_range:false,value_list:[{key:'M',value:'88'}]}]},
  skus:[{sku_id:'30001',status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'M'}]}]});

// Isolated HTTP application. Every outbound URL is intercepted. This fixture
// cannot reach a real shop, model, warehouse, financial or messaging endpoint.
async function fixture(t){
  let secrets={};const calls=[],state={product:sampleProduct(),onProduct:null,imageResponse:null};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-detail-token',expires_in:7200});
      if(path==='/channels/ec/product/get'){
        const body=JSON.parse(options.body);calls.push({kind:'product',body});
        assert.equal(body.product_id,productId);assert.equal(body.data_type,1);
        await state.onProduct?.();return Response.json({errcode:0,product:structuredClone(state.product)});
      }
      if(url.hostname==='mmecimage.qpic.cn'){
        assert.equal(options.redirect,'error');calls.push({kind:'image',url:url.href});
        return state.imageResponse?.()||new Response(picture,{headers:{'content-type':'image/png'}});
      }
      assert.fail('Unexpected external operation in product details HTTP fixture: '+url.hostname+path);
    }});
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const origin='http://127.0.0.1:'+app.server.address().port;
  const localReq={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const setup=await app.access.setup({userId:'details_owner',password:'synthetic-details-password',setupToken:app.access.status(localReq).setupToken},{localTrusted:true});
  const ownerCookie=setup.cookie.split(';')[0];
  const request=async(path,method='GET',body,cookie=ownerCookie)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const account=await request('/accounts','POST',{platform:'wechat',name:'商品详情隔离店'});assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticdetailssecret2026',relayUrl:'https://callback.example.com'})).status,200);
  const details='/wechat/'+aid+'/product-details/'+productId;
  const image=(kind,index)=>'/wechat/'+aid+'/product-image/'+productId+'/'+kind+'/'+index;
  async function staff(){
    const user=await request('/access/users','POST',{userId:'details_staff',displayName:'详情客服',password:'synthetic-details-staff-password'});assert.equal(user.status,201);
    const login=await request('/access/login','POST',{userId:'details_staff',password:'synthetic-details-staff-password'});assert.equal(login.status,200);
    return {id:user.data.id,cookie:login.cookie};
  }
  return {...app,aid,state,calls,request,details,image,staff,ownerActor:setup.user,ownerCookie};
}

test('internal product details return fresh official text, attributes, chart and gallery counts without exposing image URLs',async t=>{
  const f=await fixture(t),result=await f.request(f.details+'?accountId=forged-shop&productId=99999');
  assert.equal(result.status,200);const card=result.data;
  assert.equal(card.id,productId);assert.equal(card.accountId,f.aid);assert.equal(card.status,5);
  assert.equal(card.title,f.state.product.title);assert.equal(card.sku,'DETAIL-TEST');assert.ok(Number.isFinite(Date.parse(card.checkedAt)));
  assert.equal(card.mainImageCount,1);assert.equal(card.detailImageCount,1);assert.match(card.description,/手工测量/);
  assert.ok(card.attrs.some(row=>row.name==='面料'&&row.value==='聚酯纤维'));
  assert.equal(card.sizeChart.available,true);assert.ok(card.sizeChart.rows.some(row=>row.size==='M'));
  assert.ok(card.skuAttributes.some(row=>row.value==='绿色'));
  assert.equal('mainImages' in card,false);assert.equal('detailImages' in card,false);
  for(const secret of ['qpic.cn','synthetic-detail-token','syntheticdetailssecret'])assert.equal(JSON.stringify(card).includes(secret),false);
  assert.deepEqual(f.calls,[{kind:'product',body:{product_id:productId,data_type:1}}]);
  f.state.product.title='已更新的真实商品标题';
  const fresh=await f.request(f.details);assert.equal(fresh.data.title,f.state.product.title);
  assert.equal(f.calls.filter(call=>call.kind==='product').length,2,'opening details must recheck current official information');
});

test('anonymous and uninvited users cannot read internal details or gallery images, while active shop staff can',async t=>{
  const f=await fixture(t);
  for(const path of [f.details,f.image('main',0)])assert.equal((await f.request(path,'GET',undefined,'')).status,401);
  const pending=await f.request('/access/register','POST',{userId:'details_pending',displayName:'待邀请客服',password:'synthetic-details-pending-password'});assert.equal(pending.status,201);
  for(const path of [f.details,f.image('main',0)])assert.equal((await f.request(path,'GET',undefined,pending.cookie)).status,403);
  assert.deepEqual(f.calls,[]);
  const staff=await f.staff();
  assert.equal((await f.request(f.details,'GET',undefined,staff.cookie)).status,200);
  assert.equal((await f.request(f.image('detail',0),'GET',undefined,staff.cookie)).status,200);
  f.access.revokeInvitation(f.ownerActor,staff.id);
  for(const path of [f.details,f.image('main',0)])assert.ok([401,403].includes((await f.request(path,'GET',undefined,staff.cookie)).status));
});

test('unknown shops and wrong returned native products do not expose another product or fetch its images',async t=>{
  const f=await fixture(t);
  const unknown=await f.request('/wechat/unknown-account/product-details/'+productId);assert.ok(unknown.status>=400&&unknown.status<500);assert.deepEqual(f.calls,[]);
  f.state.product.product_id='99999';
  const mismatch=await f.request(f.details);assert.ok(mismatch.status>=400&&mismatch.status<500);
  assert.equal(f.calls.some(call=>call.kind==='image'),false);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_products').get().n,0);
});

test('off-sale products remain readable with their actual status and original content without permitting buyer sends',async t=>{
  const f=await fixture(t);f.state.product.status=11;
  const result=await f.request(f.details);assert.equal(result.status,200);assert.equal(result.data.status,11);assert.match(result.data.statusText,/非在售|下架/);
  assert.match(result.data.description,/详情文字/);assert.ok(result.data.attrs.some(row=>row.name==='面料'));
  assert.equal(result.data.sizeChart.available,true);assert.equal(result.data.detailImageCount,1);
  assert.equal((await f.request(f.image('detail',0))).status,200);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM messages').get().n,0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_outbox').get().n,0);
});

test('gallery requests use an official verified image index and cannot fetch a browser-supplied URL',async t=>{
  const f=await fixture(t);
  const main=await f.request(f.image('main',0)+'?url=http://127.0.0.1/private&productId=99999');
  assert.equal(main.status,200);assert.equal(main.data.mimeType,'image/png');assert.equal(main.data.data,picture.toString('base64'));
  const detail=await f.request(f.image('detail',0));assert.equal(detail.status,200);
  assert.deepEqual(f.calls.filter(call=>call.kind==='image').map(call=>call.url),['https://mmecimage.qpic.cn/detail-test/main.png','https://mmecimage.qpic.cn/detail-test/detail.png']);
  for(const path of [f.image('main',99),f.image('detail',99),f.image('main',-1),f.image('other',0)]){
    const invalid=await f.request(path);assert.ok(invalid.status>=400&&invalid.status<500);
  }
  assert.equal(f.calls.filter(call=>call.kind==='image').length,2);
});

test('missing and unsafe detail images are disclosed and never fetched as arbitrary resources',async t=>{
  const f=await fixture(t);f.state.product={product_id:productId,title:'无详情商品',status:5,
    head_imgs:['http://127.0.0.1/private.png'],desc_info:{imgs:['https://example.com/untrusted.png']}};
  const result=await f.request(f.details);assert.equal(result.status,200);
  assert.equal(result.data.mainImageCount,0);assert.equal(result.data.detailImageCount,0);assert.equal(result.data.description,'');
  assert.deepEqual(result.data.attrs,[]);assert.equal(result.data.sizeChart.available,false);
  for(const kind of ['main','detail'])assert.equal((await f.request(f.image(kind,0))).status,404);
  assert.equal(f.calls.some(call=>call.kind==='image'),false);
});

test('a trusted image host returning non-image bytes cannot become an internal gallery image',async t=>{
  const f=await fixture(t);f.state.imageResponse=()=>new Response('<html>not an image</html>',{headers:{'Content-Type':'image/png'}});
  const response=await f.request(f.image('detail',0));assert.equal(response.status,502);assert.equal(response.data.data,undefined);
});

test('revoking staff membership while details are being read prevents the in-flight response',async t=>{
  const f=await fixture(t),staff=await f.staff();
  f.state.onProduct=()=>f.access.revokeInvitation(f.ownerActor,staff.id);
  const response=await f.request(f.details,'GET',undefined,staff.cookie);assert.ok([401,403].includes(response.status));
  assert.equal(JSON.stringify(response.data).includes('合成商品'),false);
});
