import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl,supportRouteAllowed} from '../server/access.mjs';
import {createChatMediaStore} from '../server/chat-media.mjs';
import {createAgentProfiles} from '../server/agent-profiles.mjs';
import {createApp} from '../server/app.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=','base64');
function fixture(t){
  const db=openStore(':memory:',false),access=createAccessControl(db),media=createChatMediaStore(db);
  t.after(()=>db.close());
  for(const [id,role]of [['owner','owner'],['agent-a','support'],['agent-b','support'],['pending','support']]){
    db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'synthetic-test-hash',0,now(),now());
    db.prepare('INSERT INTO access_memberships(user_id,status,joined_at) VALUES (?,?,?)').run(id,id==='pending'?'pending':'active',now());
  }
  const profiles=createAgentProfiles({db,isMember:access.isMember,chatMedia:media}),image=media.saveAsset({kind:'image',name:'客服头像.png',mimeType:'image/png',data:png.toString('base64')});
  return {db,access,media,profiles,image,owner:{id:'owner',role:'owner'},one:{id:'agent-a',role:'support'},two:{id:'agent-b',role:'support'}};
}

test('staff avatar metadata and private bytes are shared consistently without changing users or buyers',t=>{
  const f=fixture(t),first=f.profiles.save(f.one.id,f.image.id,f.one);
  assert.deepEqual(first.avatar,{source:'workspace',assetId:f.image.id,revision:'1'});
  assert.equal(first.id,f.one.id);
  const agents=f.profiles.decorateAgents([{id:f.one.id,displayName:'小林'},{id:f.two.id,displayName:'小陈'}]);
  assert.deepEqual(agents[0].avatar,first.avatar);assert.equal(agents[1].avatar,null);
  assert.equal(JSON.stringify(agents).includes(png.toString('base64')),false);
  const conversation={id:'chat',buyer:'买家原名',assigned_user_id:f.one.id,assigned_name:'小林'};
  const decorated=f.profiles.decorateConversations([conversation])[0];
  assert.deepEqual(decorated.assigned_avatar,first.avatar);assert.equal(decorated.buyer,'买家原名');assert.equal(decorated.assigned_name,'小林');
  const bytes=f.profiles.avatar(f.one.id,f.two);
  assert.equal(bytes.data,png.toString('base64'));assert.equal(bytes.mimeType,'image/png');assert.equal(bytes.bytes,png.length);assert.equal(bytes.source,'workspace');
  assert.equal(f.db.prepare('SELECT display_name FROM access_users WHERE id=?').get(f.one.id).display_name,'agent-a');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM access_audit').get().n,1);
});

test('owner can set active colleagues avatars, revisions survive reinitialization and removal is explicit',t=>{
  const f=fixture(t);f.profiles.save(f.one.id,f.image.id,f.owner);
  const again=createAgentProfiles({db:f.db,isMember:f.access.isMember,chatMedia:f.media});
  assert.equal(again.describe(f.one.id).revision,'1');assert.equal(again.avatar(f.one.id,f.owner).data,png.toString('base64'));
  assert.equal(again.save(f.one.id,f.image.id,f.one).avatar.revision,'2');
  assert.equal(again.save(f.one.id,null,f.one).avatar,null);assert.equal(again.describe(f.one.id),null);
  assert.throws(()=>again.avatar(f.one.id,f.owner),e=>e.status===404);
  assert.equal(f.db.prepare('SELECT revision FROM agent_profiles WHERE user_id=?').get(f.one.id).revision,3);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM chat_images').get().n,1);
});

test('avatar writers use stored role and current active membership rather than a caller supplied owner claim',t=>{
  const f=fixture(t);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,{...f.two,role:'owner'}),e=>e.status===403);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,{id:'missing',role:'owner'}),e=>e.status===401);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,{legacyLocal:true,id:'local',role:'owner'}),e=>e.status===401);
  for(const membership of ['pending','invited','revoked']){
    f.db.prepare('UPDATE access_memberships SET status=? WHERE user_id=?').run(membership,f.one.id);
    assert.throws(()=>f.profiles.save(f.one.id,f.image.id,f.one),e=>e.status===403);
    assert.throws(()=>f.profiles.save(f.one.id,f.image.id,f.owner),e=>e.status===404);
  }
  f.db.prepare("UPDATE access_memberships SET status='active' WHERE user_id=?").run(f.one.id);
  f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.one.id);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,f.one),e=>e.status===401);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,f.owner),e=>e.status===404);
  assert.equal(f.profiles.describe(f.one.id),null);
});

test('inactive members lose avatar bytes and assignment metadata immediately',t=>{
  const f=fixture(t);f.profiles.save(f.one.id,f.image.id,f.owner);f.profiles.save(f.two.id,f.image.id,f.owner);
  for(const membership of ['pending','invited','revoked']){
    f.db.prepare('UPDATE access_memberships SET status=? WHERE user_id=?').run(membership,f.one.id);
    assert.throws(()=>f.profiles.avatar(f.two.id,f.one),e=>e.status===403);
    assert.throws(()=>f.profiles.avatar(f.one.id,f.two),e=>e.status===404);
    assert.equal(f.profiles.decorateConversations([{assigned_user_id:f.one.id}])[0].assigned_avatar,null);
    assert.equal(f.profiles.describe(f.one.id),null);
  }
  assert.throws(()=>f.profiles.avatar(f.two.id,null),e=>e.status===401);
});

test('avatars reject missing ids, URLs, non-image assets, corrupt MIME and oversized data',t=>{
  const f=fixture(t),file=f.media.saveAsset({kind:'file',name:'并非图片.bin',data:png.toString('base64')});
  for(const value of [undefined,123,{},'',file.id,'missing','https://example.com/avatar.png','data:image/png;base64,abc'])assert.throws(()=>f.profiles.save(f.one.id,value,f.owner));
  f.db.prepare('UPDATE chat_images SET image=? WHERE id=?').run(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),f.image.id);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,f.owner),/内容与图片格式/);
  f.db.prepare('UPDATE chat_images SET image=? WHERE id=?').run(Buffer.alloc(5*1024*1024+1),f.image.id);
  assert.throws(()=>f.profiles.save(f.one.id,f.image.id,f.owner),/5MB/);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM agent_profiles').get().n,0);
});

test('staff route allowlist admits only avatar reads/writes and preserves owner-only account controls',()=>{
  assert.equal(supportRouteAllowed('GET','/api/agents/colleague/avatar'),true);
  assert.equal(supportRouteAllowed('PUT','/api/agents/myself/avatar'),true);
  for(const [method,path]of [['DELETE','/api/agents/me/avatar'],['POST','/api/agents/me/avatar'],['PUT','/api/agents/me/role'],['PUT','/api/access/users/me'],['PUT','/api/agents/me/avatar/extra']])assert.equal(supportRouteAllowed(method,path),false);
});

test('real HTTP endpoints protect staff avatars and bootstrap exposes the same assignee profile',async t=>{
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:async()=>{throw Error('No external requests in avatar test');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const call=async(path,method='GET',body,headers={})=>{
    const response=await fetch(origin+path,{method,headers:{'X-Local-Token':app.token,...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const initial=await call('/api/access/status');
  const owner=await call('/api/access/setup','POST',{userId:'avatar_owner',displayName:'头像测试店主',password:'avatar-owner-password-2026',setupToken:initial.body.setupToken});
  assert.equal(owner.status,201);const oh={Cookie:owner.cookie};
  const one=await call('/api/access/users','POST',{userId:'avatar_one',displayName:'小林',password:'avatar-support-password-2026'},oh);
  const two=await call('/api/access/users','POST',{userId:'avatar_two',displayName:'小陈',password:'avatar-support-password-2026'},oh);
  const login=await call('/api/access/login','POST',{userId:'avatar_one',password:'avatar-support-password-2026'}),sh={Cookie:login.cookie};
  const asset=await call('/api/chat-assets','POST',{kind:'image',name:'人员头像.png',mimeType:'image/png',data:png.toString('base64')},sh);assert.equal(asset.status,201);
  const ownPath='/api/agents/'+one.body.id+'/avatar',otherPath='/api/agents/'+two.body.id+'/avatar';
  assert.equal((await call(ownPath)).status,401);
  assert.equal((await call(ownPath,'PUT',{assetId:asset.body.id})).status,401);
  assert.equal((await call(ownPath,'PUT',{assetId:asset.body.id},{...sh,'X-Local-Token':''})).status,403);
  assert.equal((await call(ownPath,'PUT',{assetId:asset.body.id},{...sh,Origin:'https://attacker.example'})).status,403);
  assert.equal((await call(otherPath,'PUT',{assetId:asset.body.id},sh)).status,403);
  const saved=await call(ownPath,'PUT',{assetId:asset.body.id},sh);assert.equal(saved.status,200);
  assert.equal((await call(ownPath,'GET',undefined,oh)).body.data,png.toString('base64'));
  const agents=await call('/api/agents','GET',undefined,sh);assert.deepEqual(agents.body.find(x=>x.id===one.body.id).avatar,saved.body.avatar);
  app.assignments.assign('demo-conversation',{id:owner.body.user.id},{userId:one.body.id});
  const bootstrap=await call('/api/bootstrap','GET',undefined,sh);
  assert.equal(bootstrap.status,200);assert.deepEqual(bootstrap.body.conversations.find(x=>x.id==='demo-conversation').assigned_avatar,saved.body.avatar);
  assert.equal(JSON.stringify(bootstrap.body.agents).includes(png.toString('base64')),false);
  app.db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id=?").run(one.body.id);
  assert.equal((await call(otherPath,'GET',undefined,sh)).status,403);
  assert.equal((await call(ownPath,'GET',undefined,oh)).status,404);
});
