import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import {createHash} from 'node:crypto';
import {createApp} from '../server/app.mjs';
import {MAX_CHAT_ASSET_BYTES,MAX_CHAT_IMAGE_BYTES} from '../shared/media-limits.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
  const app=createApp({dbPath:':memory:',fetchImpl:()=>{throw Error('No external calls allowed');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const local={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({username:'media_owner',password:'media-test-password-2026',setupToken:app.access.status(local).setupToken},{localTrusted:true});
  await app.access.createUser(owner.user,{username:'media_staff',password:'media-test-password-2026'});
  const staff=await app.access.login({username:'media_staff',password:'media-test-password-2026'});
  const headers={'X-Local-Token':app.token,Cookie:staff.cookie.split(';')[0]};
  const upload=async(kind,name,bytes,extra={})=>{
    const response=await fetch(base+'/api/chat-assets/upload?'+new URLSearchParams({kind,name}),{method:'POST',headers:{...headers,'Content-Type':'application/octet-stream',...extra},body:bytes});
    return {status:response.status,value:await response.json()};
  };
  return {...app,base,headers,upload};
}

test('staff upload and read an original image larger than the former 5MB cap',async t=>{
  const f=await fixture(t),image=Buffer.alloc(6*1024*1024);
  Buffer.from('89504e470d0a1a0a','hex').copy(image);
  const result=await f.upload('image','大图.png',image);
  assert.equal(result.status,201);assert.equal(result.value.bytes,image.length);assert.equal(result.value.mimeType,'image/png');
  const response=await fetch(f.base+'/api/chat-assets/'+result.value.id+'/content',{headers:f.headers});
  assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');
  assert.equal(hash(Buffer.from(await response.arrayBuffer())),hash(image));
  const denied=await fetch(f.base+'/api/chat-assets/'+result.value.id+'/content',{headers:{'X-Local-Token':f.token}});
  assert.equal(denied.status,401);
  assert.equal((await f.upload('file','denied.txt',Buffer.from('private'),{Cookie:''})).status,401);
});

test('local files exceed 30MB while WeChat rejects above its platform cap before queuing',async t=>{
  const f=await fixture(t),bytes=Buffer.alloc(31*1024*1024,7);
  const result=await f.upload('file','大文件.bin',bytes);
  assert.equal(result.status,201);assert.equal(result.value.bytes,bytes.length);
  const aid='large-wechat-store',cid='large-wechat-buyer';
  f.db.prepare('INSERT INTO channel_accounts(id,platform,name,created_at,updated_at) VALUES (?,?,?,?,?)').run(aid,'wechat','附件测试店',new Date().toISOString(),new Date().toISOString());
  f.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'附件测试买家',null,'seat-presale','human',0,new Date().toISOString());
  f.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,aid);
  f.db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?,?,?)').run(aid,'only-fixture-buyer',cid,Math.floor(Date.now()/1000),0);
  const response=await fetch(f.base+'/api/conversations/'+cid+'/messages',{method:'POST',headers:{...f.headers,'Content-Type':'application/json'},body:JSON.stringify({role:'human',body:'',assetIds:[result.value.id]})});
  assert.equal(response.status,413);assert.match((await response.json()).error,/微信.*30MB/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM wechat_outbox').get().n,0);
  assert.equal(f.db.prepare('SELECT length(image) n FROM chat_images WHERE id=?').get(result.value.id).n,bytes.length);
});

test('raw upload bounds validate before reading an oversized declared body',async t=>{
  const f=await fixture(t);
  const status=await new Promise((resolve,reject)=>{
    const req=httpRequest(f.base+'/api/chat-assets/upload?kind=file&name=too-large.bin',{method:'POST',headers:{...f.headers,'Content-Type':'application/octet-stream','Content-Length':MAX_CHAT_ASSET_BYTES+1}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
    req.on('error',reject);req.end();
  });
  assert.equal(status,413);assert.equal(MAX_CHAT_IMAGE_BYTES,30*1024*1024);
  assert.equal((await f.upload('executable','bad.bin',Buffer.from('bad'))).status,400);
  assert.equal(f.db.prepare('SELECT count(*) n FROM chat_images').get().n,0);
});
