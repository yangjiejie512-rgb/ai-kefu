import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

const pid='10001797963132',picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
async function fixture(t){
  let secrets={};const state={products:0,images:0,onImage:async()=>{}};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
    const url=new URL(input);
    if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-binary-product-token',expires_in:7200});
    if(url.pathname==='/channels/ec/product/get'){
      assert.equal(JSON.parse(options.body).product_id,pid);state.products++;
      return Response.json({errcode:0,product:{product_id:pid,title:'合成商品图片传输核验',status:5,head_imgs:['https://mmecimage.qpic.cn/binary-test.png']}});
    }
    if(url.href==='https://mmecimage.qpic.cn/binary-test.png'){state.images++;await state.onImage();return new Response(picture);}
    assert.fail('Unexpected external operation in the isolated binary-image fixture');
  }});
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const origin='http://127.0.0.1:'+app.server.address().port,localReq={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({userId:'binary_owner',password:'synthetic-binary-owner-password',setupToken:app.access.status(localReq).setupToken},{localTrusted:true});
  const ownerCookie=owner.cookie.split(';')[0];
  const request=(path,{method='GET',body,cookie=ownerCookie}={})=>fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const post=async(path,body)=>{const response=await request(path,{method:'POST',body});assert.ok(response.ok);return response.json();};
  const account=await post('/accounts',{platform:'wechat',name:'合成商品二进制隔离店'}),aid=account.id;
  await post('/wechat/'+aid+'/setup',{});
  assert.ok((await request('/wechat/'+aid+'/config',{method:'PUT',body:{appId:'wx0123456789abcdef',appSecret:'syntheticbinarysecret2026',relayUrl:'https://callback.example.com'}})).ok);
  const image='/wechat/'+aid+'/product-image/'+pid+'/main/0';
  async function staff(){
    const user=await post('/access/users',{userId:'binary_staff',displayName:'图片测试客服',password:'synthetic-binary-staff-password'});
    const login=await request('/access/login',{method:'POST',body:{userId:'binary_staff',password:'synthetic-binary-staff-password'}});assert.ok(login.ok);
    return {id:user.id,cookie:login.headers.get('set-cookie').split(';')[0]};
  }
  return {...app,state,request,image,staff,ownerActor:owner.user};
}

test('authenticated gallery images use smaller binary bodies while legacy JSON clients keep working',async t=>{
  const f=await fixture(t),binary=await f.request(f.image+'?format=blob');assert.equal(binary.status,200);
  assert.equal(binary.headers.get('content-type'),'image/png');assert.equal(binary.headers.get('content-length'),String(picture.length));
  assert.match(binary.headers.get('cache-control'),/private.*no-store/);assert.equal(binary.headers.get('x-content-type-options'),'nosniff');
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()),picture);
  const json=await f.request(f.image),raw=await json.text(),legacy=JSON.parse(raw);assert.equal(json.status,200);
  assert.equal(legacy.mimeType,'image/png');assert.equal(legacy.data,picture.toString('base64'));
  assert.ok(Buffer.byteLength(raw)>picture.length);assert.equal(f.state.images,1,'both output formats share a verified-source raw image cache');
  assert.equal(f.state.products,1);assert.equal(f.db.prepare('SELECT count(*) AS n FROM messages').get().n,0);
});

test('binary media still requires current membership both before and after a slow image download',async t=>{
  const f=await fixture(t);assert.equal((await f.request(f.image+'?format=blob',{cookie:''})).status,401);assert.equal(f.state.images,0);
  const staff=await f.staff(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.state.onImage=()=>{entered.resolve();return release.promise;};
  const request=f.request(f.image+'?format=blob',{cookie:staff.cookie});await entered.promise;
  f.access.revokeInvitation(f.ownerActor,staff.id);release.resolve();const denied=await request;
  assert.ok([401,403].includes(denied.status));assert.notEqual(denied.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await denied.arrayBuffer()).equals(picture),false);
  assert.ok([401,403].includes((await f.request(f.image+'?format=blob',{cookie:staff.cookie})).status));
  assert.equal(f.state.images,1,'a warm image cache cannot bypass a revoked member check');
});
