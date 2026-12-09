import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

// Exercise the actual authenticated intake, assignment, takeover and reply
// endpoints. No platform calls or production customer messages are involved.
test('HTTP reception states allow manual intake while away and block new replies while explicitly offline',async t=>{
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:()=>assert.fail('Reception tests must not call a platform')});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function call(path,method='GET',body,cookie){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const initial=await call('/access/status');
  const owner=await call('/access/setup','POST',{userId:'reception_owner',password:'synthetic-owner-password-2026',setupToken:initial.body.setupToken});assert.equal(owner.status,201);
  const staff=await call('/access/users','POST',{userId:'reception_staff',displayName:'Reception colleague',password:'synthetic-staff-password-2026'},owner.cookie);assert.equal(staff.status,201);
  const login=await call('/access/login','POST',{userId:'reception_staff',password:'synthetic-staff-password-2026'});assert.equal(login.status,200);
  const create=()=>call('/conversations','POST',{buyer:'Synthetic buyer',seatId:'seat-presale'},owner.cookie);
  const first=await create(),second=await create();assert.equal(first.status,201);assert.equal(second.status,201);
  const cid=first.body.id,next=second.body.id;

  const away=await call('/agents/presence','POST',{status:'away'},login.cookie);
  assert.equal(away.status,200);assert.equal(away.body.agent.status,'away');assert.equal(away.body.agent.online,true);assert.equal(away.body.agent.eligible,false);
  assert.equal(app.assignments.handoff(next).assigned_user_id,null);
  const manual=await call('/conversations/'+cid+'/assignment','POST',{action:'assign',userId:staff.body.id},owner.cookie);
  assert.equal(manual.status,200);assert.equal(manual.body.assigned_user_id,staff.body.id);
  assert.equal((await call('/conversations/'+cid+'/takeover','POST',{mode:'human'},login.cookie)).status,200);
  assert.equal((await call('/conversations/'+cid+'/messages','POST',{role:'human',body:'Accepted while away'},login.cookie)).status,200);

  const offline=await call('/agents/presence','POST',{status:'offline'},login.cookie);
  assert.equal(offline.status,200);assert.equal(offline.body.agent.online,false);assert.equal(offline.body.agent.eligible,false);
  assert.equal(app.assignments.get(cid).assigned_user_id,staff.body.id);
  const heartbeat=await call('/agents/presence','POST',{},login.cookie);
  assert.equal(heartbeat.body.agent.receptionStatus,'offline');assert.equal(heartbeat.body.agent.status,'offline');
  assert.equal((await call('/conversations/'+cid+'/messages','POST',{role:'human',body:'Must not be recorded'},login.cookie)).status,409);
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id=? AND role='human'").get(cid).n,1);
  assert.equal((await call('/conversations/'+next+'/assignment','POST',{action:'claim'},login.cookie)).status,409);
  assert.equal((await call('/conversations/'+next+'/takeover','POST',{mode:'human'},login.cookie)).status,409);
  assert.equal((await call('/conversations/'+next+'/assignment','POST',{action:'assign',userId:staff.body.id},owner.cookie)).status,409);
  const snapshot=await call('/bootstrap','GET',undefined,owner.cookie);
  assert.equal(snapshot.body.agents.find(a=>a.id===staff.body.id).status,'offline');

  const resumed=await call('/agents/presence','POST',{status:'online'},login.cookie);
  assert.equal(resumed.status,200);assert.equal(resumed.body.agent.eligible,true);
  assert.equal((await call('/conversations/'+cid+'/messages','POST',{role:'human',body:'Accepted after resume'},login.cookie)).status,200);
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id=? AND role='human'").get(cid).n,2);
  assert.equal((await call('/agents/presence','POST',{status:'invalid'},login.cookie)).status,400);
  assert.equal((await call('/agents/presence','POST',{status:'away'})).status,401);
});
