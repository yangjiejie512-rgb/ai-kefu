import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { fixedReply, fixedCandidates } from '../server/fixed-replies.mjs';

async function serve(options={}){
  const app=createApp({dbPath:':memory:',apiKey:'',...options});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const request=async(path,method='GET',body,token=app.token)=>{
    const r=await fetch(base+path,{method,headers:{'X-Local-Token':token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,data:await r.json()};
  };
  let closed=false;
  return {...app,request,close:async()=>{if(!closed){closed=true;await app.close();}}};
}
const rule={keywords:['测试运费险'],reply:'测试原文，不用于店铺接待。',matchMode:'inquiry',enabled:true};
async function create(app,value=rule){const r=await app.request('/api/fixed-replies','POST',value);assert.equal(r.status,201);return r.data.id;}

test('deletion removes direct and semantic matches, frees keywords, and restores exact text paused',async t=>{
  const app=await serve();t.after(()=>app.close());
  const rid=await create(app),path='/api/fixed-replies/'+rid;
  assert.equal(fixedReply(app.db,'测试运费险').reply,rule.reply);
  assert.equal((await app.request(path,'DELETE')).status,200);
  assert.equal(fixedReply(app.db,'测试运费险'),null);assert.deepEqual(fixedCandidates(app.db,'测试运费险'),[]);
  let s=(await app.request('/api/bootstrap')).data;
  assert.equal(s.fixedReplies.length,0);assert.equal(s.deletedFixedReplies[0].reply,rule.reply);
  const replacement=await create(app,{...rule,reply:'新话术'});
  assert.equal((await app.request(path+'/restore','POST',{})).status,200);
  s=(await app.request('/api/bootstrap')).data;
  const restored=s.fixedReplies.find(r=>r.id===rid);
  assert.equal(restored.reply,rule.reply);assert.deepEqual(restored.keywords,rule.keywords);assert.equal(restored.matchMode,rule.matchMode);assert.equal(restored.enabled,false);
  assert.equal(s.deletedFixedReplies.length,0);assert.equal(fixedReply(app.db,'测试运费险').fixedReplyId,replacement);
  assert.equal((await app.request(path,'PUT',rule)).status,409);
  await app.request('/api/fixed-replies/'+replacement,'DELETE');
  assert.equal((await app.request(path,'PUT',rule)).status,200);assert.equal(fixedReply(app.db,'测试运费险').reply,rule.reply);
});

test('deleted replies survive restart, are recoverable, and repeated operations do not duplicate them',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'zhiyu-fixed-trash-')),apps=[];
  t.after(async()=>{for(const app of apps)await app.close();rmSync(directory,{recursive:true,force:true});});
  const dbPath=join(directory,'store.sqlite');const first=await serve({dbPath});apps.push(first);
  const rid=await create(first,{...rule,enabled:false}),path='/api/fixed-replies/'+rid;
  await first.request(path,'DELETE');assert.equal((await first.request(path,'DELETE')).status,404);
  assert.equal((await first.request(path,'PUT',rule)).status,404);await first.close();
  const second=await serve({dbPath});apps.push(second);
  let s=(await second.request('/api/bootstrap')).data;assert.equal(s.fixedReplies.length,0);assert.equal(s.deletedFixedReplies.length,1);
  assert.equal((await second.request(path+'/restore','POST',{})).status,200);
  assert.equal((await second.request(path+'/restore','POST',{})).status,404);
  s=(await second.request('/api/bootstrap')).data;assert.equal(s.fixedReplies.length,1);assert.equal(s.fixedReplies[0].enabled,false);assert.equal(s.fixedReplies[0].reply,rule.reply);
  assert.equal(s.deletedFixedReplies.length,0);
});

test('delete and restore require the authenticated local page',async t=>{
  const app=await serve();t.after(()=>app.close());const rid=await create(app),path='/api/fixed-replies/'+rid;
  assert.equal((await app.request(path,'DELETE',null,'')).status,403);assert.ok(fixedReply(app.db,'测试运费险'));
  await app.request(path,'DELETE');assert.equal((await app.request(path+'/restore','POST',{},'')).status,403);
  assert.equal((await app.request('/api/bootstrap')).data.deletedFixedReplies.length,1);
});

test('deleting a rule invalidates an in-flight semantic reply',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();let rid;
  const app=await serve({apiKey:'fake',fetchImpl:async()=>{
    entered.resolve();await release.promise;
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',fixedReplyId:rid,reply:'',sourceIds:[]})},finish_reason:'stop'}]}));
  }});t.after(()=>app.close());rid=await create(app);
  const pending=app.request('/api/preview','POST',{question:'测试运费保险送不送'});await entered.promise;
  try{assert.equal((await app.request('/api/fixed-replies/'+rid,'DELETE')).status,200);}finally{release.resolve();}
  assert.equal((await pending).status,409);assert.equal(fixedReply(app.db,'测试运费险'),null);
});
