import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

async function fixture(t){
  let calls=0;
  const app=createApp({dbPath:':memory:',apiKey:'synthetic-model-key',fetchImpl:async()=>{calls++;return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'已整理为草案，请核对后确认启用。',proposals:[{type:'qa',title:'教过的收纳回答',question:'你建议怎么收纳？',answer:'平铺折叠保存在干燥处。'}]})}}]}));}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',data,cookie)=>{
    const res=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(data?{body:JSON.stringify(data)}:{})});
    return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
  };
  const initial=await request('/access/status');const owner=await request('/access/setup','POST',{username:'training_owner',password:'synthetic-training-owner-password',setupToken:initial.data.setupToken});assert.equal(owner.status,201);
  return {...app,request,owner,calls:()=>calls};
}

test('HTTP teaching drafts, review, runtime response, pause and export form a private owner workflow',async t=>{
  const f=await fixture(t),cookie=f.owner.cookie,initialMessageCount=f.db.prepare('SELECT count(*) n FROM messages').get().n;
  const boot=await f.request('/bootstrap','GET',null,cookie);assert.equal(boot.data.trainingCoachEnabled,true);
  const created=await f.request('/training/coach/sessions','POST',{title:'客服接待练习'},cookie);assert.equal(created.status,201);
  const route='/training/coach/sessions/'+created.data.session.id;
  const sent=await f.request(route+'/messages','POST',{content:'别人问你建议怎么收纳，就回答平铺折叠保存在干燥处。',requestId:'synthetic-idempotent-1'},cookie);
  assert.equal(sent.status,200);assert.equal(sent.data.rules[0].status,'draft');assert.equal(sent.data.messages.length,2);
  await f.request(route+'/messages','POST',{content:'别人问你建议怎么收纳，就回答平铺折叠保存在干燥处。',requestId:'synthetic-idempotent-1'},cookie);assert.equal(f.calls(),1);
  let experience=await f.request('/training/experience?format=json','GET',null,cookie);assert.equal(experience.status,200);assert.doesNotMatch(experience.data.content,/教过的收纳回答|synthetic-model-key|password_hash/);
  const rule=sent.data.rules[0],approved=await f.request('/training/coach/rules/'+rule.id,'PUT',{expectedVersion:rule.version,status:'approved'},cookie);assert.equal(approved.status,200);
  const response=await f.request('/preview','POST',{question:'你建议怎么收纳？'},cookie);assert.equal(response.status,200);assert.equal(response.data.mode,'training-qa');assert.equal(response.data.reply,'平铺折叠保存在干燥处。');assert.equal(f.calls(),1);
  assert.equal((await f.request('/knowledge/'+approved.data.knowledgeId,'DELETE',null,cookie)).status,409);
  experience=await f.request('/training/experience?format=markdown','GET',null,cookie);assert.equal(experience.status,200);assert.match(experience.data.content,/平铺折叠保存在干燥处/);assert.match(experience.data.filename,/\.md$/);
  const pause=await f.request('/training/coach/rules/'+rule.id,'PUT',{expectedVersion:approved.data.version,status:'paused'},cookie);assert.equal(pause.status,200);
  experience=await f.request('/training/experience?format=json','GET',null,cookie);assert.doesNotMatch(experience.data.content,/教过的收纳回答/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,initialMessageCount);
});

test('HTTP employees and unauthenticated callers cannot read teaching conversations or download experience',async t=>{
  const f=await fixture(t),created=await f.request('/access/users','POST',{username:'training_staff',displayName:'同事',password:'synthetic-training-staff-password'},f.owner.cookie);assert.equal(created.status,201);
  const login=await f.request('/access/login','POST',{username:'training_staff',password:'synthetic-training-staff-password'});assert.equal(login.status,200);
  for(const [path,method,data] of [['/training/coach/sessions','GET'],['/training/coach/rules','GET'],['/training/experience?format=json','GET'],['/training/coach/sessions','POST',{}]]){
    assert.equal((await f.request(path,method,data,login.cookie)).status,403);
    assert.equal((await f.request(path,method,data)).status,401);
  }
});
