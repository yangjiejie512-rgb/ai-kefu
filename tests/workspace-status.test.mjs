import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

async function fixture(t){
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:async()=>{throw Error('No external calls');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  async function read(path,cookie='',token=app.token){
    const response=await fetch(base+'/api/'+path,{headers:{'X-Local-Token':token,...(cookie?{Cookie:cookie}:{})}});
    return {status:response.status,data:await response.json()};
  }
  return {...app,read};
}
test('status is compact, protected and agrees with a stable snapshot while detecting message edits',async t=>{
  const app=await fixture(t);
  for(let n=0;n<50;n++)app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('history-'+n,'demo-conversation','buyer','历史内容'.repeat(300),'{}',new Date().toISOString());
  const first=await app.read('bootstrap'),status=await app.read('workspace-status');
  assert.equal(status.status,200);assert.equal(status.data.workspaceRevision,first.data.workspaceRevision);
  assert.deepEqual(Object.keys(status.data).sort(),['appRelease','workspaceRevision']);
  assert.ok(JSON.stringify(status.data).length<500);assert.ok(JSON.stringify(first.data).length>50000);
  app.db.prepare("UPDATE messages SET body='修改过的历史消息' WHERE id='history-0'").run();
  assert.notEqual((await app.read('workspace-status')).data.workspaceRevision,status.data.workspaceRevision);
  assert.equal((await app.read('workspace-status','','wrong')).status,403);
});
test('employee status access requires active invitation and revocation takes effect on the next poll',async t=>{
  const app=await fixture(t),localReq={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({setupToken:app.access.status(localReq).setupToken,username:'owner_status',displayName:'管理员',password:'owner-password-status'},{localTrusted:true});
  assert.equal((await app.read('workspace-status')).status,401);
  const staff=await app.access.register({username:'staff_status',displayName:'客服',password:'staff-password-status'});
  const cookie=staff.cookie.split(';')[0];
  assert.equal((await app.read('workspace-status',cookie)).status,403);
  app.access.invite(owner.user,{userId:'staff_status'});app.access.acceptInvitation(staff.user);
  const snapshot=await app.read('bootstrap',cookie),status=await app.read('workspace-status',cookie);
  assert.equal(status.status,200);assert.equal(status.data.workspaceRevision,snapshot.data.workspaceRevision);
  app.access.revokeInvitation(owner.user,staff.user.id);
  assert.equal((await app.read('workspace-status',cookie)).status,403);
});
