import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

test('history search is shared by active owner and support, rejects strangers and pending staff, and does not alter chats',async t=>{
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',fetchImpl:()=>assert.fail('History search must not call platform or model services')});
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base='http://127.0.0.1:'+app.server.address().port,password='search-http-fixture-2026';
  const req={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({username:'search_owner',displayName:'测试店主',password,setupToken:app.access.status(req).setupToken},{localTrusted:true});
  await app.access.createUser(owner.user,{username:'search_support',displayName:'测试客服',password});
  const support=await app.access.login({username:'search_support',password});
  const pending=await app.access.register({userId:'search_pending',displayName:'未邀请用户',password});
  const time='2026-11-25T03:00:00.000Z';
  for(const [aid,cid,order]of [['search-wx','search-buyer-a','3740647098887092224'],['search-dy','search-buyer-b','999999999999999999']]){
    app.db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,aid==='search-wx'?'wechat':'douyin','测试'+aid,'','',time,time);
    app.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'买家小王',null,'seat-presale','human',0,time);
    app.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,aid);
    app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('message-'+cid,cid,'buyer','查询尺码及领口',JSON.stringify({orderCard:{id:order}}),time);
  }
  const request=async(query,cookie,extra={})=>{const response=await fetch(base+'/api/conversations/search?'+new URLSearchParams(query),{headers:{'X-Local-Token':app.token,...(cookie?{Cookie:cookie.split(';')[0]}:{}),...extra}});return {status:response.status,data:await response.json()};};
  const before=app.db.prepare('SELECT id,mode,version FROM conversations ORDER BY id').all();
  for(const session of [owner,support]){
    const result=await request({q:'领口'},session.cookie);assert.equal(result.status,200);assert.equal(result.data.total,2);
    const scoped=await request({q:'领口',accountId:'search-wx',platform:'wechat'},session.cookie);assert.equal(scoped.status,200);assert.equal(scoped.data.total,1);assert.equal(scoped.data.items[0].conversationId,'search-buyer-a');
    const order=await request({q:'3740647098887092224',type:'order'},session.cookie);assert.equal(order.status,200);assert.equal(order.data.items[0].messageId,'message-search-buyer-a');
    const buyer=await request({q:'小王',type:'buyer'},session.cookie);assert.equal(buyer.status,200);assert.equal(buyer.data.total,2);
  }
  assert.equal((await request({q:'领口'})).status,401);
  const denied=await request({q:'领口'},pending.cookie);assert.equal(denied.status,403);assert.equal(denied.data.items,undefined);
  assert.equal((await request({q:'领口'},support.cookie,{'X-Local-Token':''})).status,403);
  assert.equal((await request({q:'领口',accountId:'search-wx',platform:'douyin'},support.cookie)).status,400);
  assert.equal((await request({q:''},support.cookie)).status,400);
  assert.deepEqual(app.db.prepare('SELECT id,mode,version FROM conversations ORDER BY id').all(),before);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM messages').get().n,2);
});
