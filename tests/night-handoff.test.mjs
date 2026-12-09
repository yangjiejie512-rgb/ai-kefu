import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {localizedWait} from '../shared/reply-language.mjs';
import {openStore,id,now} from '../server/store.mjs';
import {createWeChatConnector} from '../server/wechat/connector.mjs';

const night=(day='明天')=>`这个问题需要人工客服进一步核实和处理，目前人工客服已经下班，需要等${day}早上8点才会回答。`;
const daytime='请您稍等，您的售后问题需要人工客服进一步核实和处理。';
const at=value=>Date.parse(value);
const cases=[
  ['2026-11-26T22:59:59.999+08:00',daytime],
  ['2026-11-26T23:00:00.000+08:00',night()],
  ['2026-11-27T00:00:00.000+08:00',night('今天')],
  ['2026-11-27T07:59:59.999+08:00',night('今天')],
  ['2026-11-27T08:00:00.000+08:00',daytime],
];

test('after-sales night notices use Beijing time at 23:00, midnight and 08:00 boundaries',()=>{
  for(const [time,expected] of cases){
    assert.equal(localizedWait('after-sales','zh',at(time)),expected,time);
    assert.equal(localizedWait('after-sales','zh',new Date(time)),expected,time);
  }
  assert.equal(localizedWait('after-sales','zh',at('2026-11-26T16:00:00Z')),night('今天'));
  assert.equal(localizedWait('after-sales','zh',at('2026-11-27T00:00:00Z')),daytime);
});

test('the default clock follows the night rule while other handoffs retain their wording',t=>{
  t.mock.method(Date,'now',()=>at('2026-11-26T23:00:00+08:00'));
  assert.equal(localizedWait('after-sales'),night());
  assert.equal(localizedWait('invoice','zh'),'请您稍等，您的发票问题需要人工客服进一步核实和处理。');
  assert.equal(localizedWait('manual','zh'),'请您稍等，这个问题需要人工客服进一步核实和处理。');
  assert.match(localizedWait('manual','en'),/^Please wait a moment/);
  assert.match(localizedWait('after-sales','en',at('2026-11-27T08:00:00+08:00')),/your after-sales request/);
});

test('night routing is independent of the host timezone and UTC date boundaries',()=>{
  const script=`import {localizedWait} from './shared/reply-language.mjs';console.log(JSON.stringify(${JSON.stringify(cases.map(([time])=>time))}.map(time=>localizedWait('after-sales','zh',Date.parse(time)))));`;
  for(const zone of ['UTC','America/Los_Angeles','Asia/Tokyo']){
    const result=execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:{TZ:zone},encoding:'utf8'});
    assert.deepEqual(JSON.parse(result),cases.map(([,reply])=>reply),zone);
  }
});

function fixture(t,{preview,onToken=()=>{},onSend}={}){
  const db=openStore(':memory:');
  const sent=[];let previews=0;
  const aid='night-shop';
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat','测试店铺','','',now(),now());
  const message=(cid,role,body,meta={})=>{
    const mid=id();db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(mid,cid,role,body,JSON.stringify(meta),now());return mid;
  };
  const wechat=createWeChatConnector({
    db,secretStore:{available:true,load:()=>({[aid]:{appSecret:'test-only',relayToken:'test-only'}})},
    fetchImpl:async(url,init)=>{
      const path=new URL(url).pathname;
      if(path==='/relay/pull')return Response.json({items:[]});
      if(path==='/cgi-bin/stable_token'){await onToken();return Response.json({access_token:'test-only',expires_in:7200});}
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(JSON.parse(init.body));return onSend?await onSend(sent.at(-1),sent.length):Response.json({errcode:0,msg_id:String(sent.length)});}
      assert.fail('Unexpected mocked request '+path);
    },
    preview:async options=>{
      previews++;
      return preview?preview(options):{mode:'rule',action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,reply:'stale preview'};
    },
    conversation:cid=>({...db.prepare('SELECT * FROM conversations WHERE id=?').get(cid),enabled:true}),
    message,touch:cid=>db.prepare('UPDATE conversations SET version=version+1 WHERE id=?').run(cid),
    pendingRequiredCategory:()=>null,getEpoch:()=>0,debounceMs:100000,
  });
  db.prepare('INSERT INTO wechat_connections(account_id,app_id,relay_url,enabled) VALUES (?,?,?,1)').run(aid,'wx0123456789abcdef','https://test.invalid');
  t.after(async()=>{await wechat.close();db.close();});
  const incoming=(text,msgId='question')=>({ToUserName:'gh_test',FromUserName:'night-buyer',CreateTime:Math.floor(Date.now()/1000),Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:msgId,text:{content:text}});
  return {db,wechat,sent,previews:()=>previews,ingest:(text,msgId)=>wechat.ingest(aid,incoming(text,msgId)),cid:()=>db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id};
}

test('WeChat ordinary after-sales questions reach preview even when no fixed replies exist',async t=>{
  t.mock.method(Date,'now',()=>at('2026-11-26T23:00:00+08:00'));
  const reply='已审核退货说明：在订单售后页面提交申请。';
  const f=fixture(t,{preview:()=>({mode:'ai',action:'answer',answerScope:'knowledge',reply,sources:[{id:'approved-policy'}]})});
  f.ingest('退货怎么申请？');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_outbox').get().n,0);
  await f.wechat.generate(f.cid());await f.wechat.sync();
  assert.equal(f.previews(),1);assert.equal(f.sent[0].text.content,reply);
});

test('WeChat queued waits refresh their stored and delivered text across night boundaries',async t=>{
  for(const [queued,sending,expected] of [
    ['2026-11-26T22:59:59+08:00','2026-11-26T23:00:00+08:00',night()],
    ['2026-11-26T23:59:59+08:00','2026-11-27T00:00:00+08:00',night('今天')],
    ['2026-11-27T07:59:59+08:00','2026-11-27T08:00:00+08:00',daytime],
  ]){
    await t.test(queued,async t=>{
      let epoch=at(queued);t.mock.method(Date,'now',()=>epoch);
      const f=fixture(t);f.ingest('我要退货');await f.wechat.generate(f.cid());
      const queuedMessage=f.db.prepare("SELECT id,body FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid());
      assert.equal(queuedMessage.body,localizedWait('after-sales','zh',epoch));
      epoch=at(sending);await f.wechat.sync();
      assert.equal(f.sent[0].text.content,expected);
      const stored=f.db.prepare('SELECT body,meta FROM messages WHERE id=?').get(queuedMessage.id);
      assert.equal(stored.body,expected);assert.equal(JSON.parse(stored.meta).reply,expected);
      const outbox=f.db.prepare('SELECT payload,status FROM wechat_outbox WHERE message_id=?').get(queuedMessage.id);
      assert.equal(JSON.parse(outbox.payload).content,expected);assert.equal(outbox.status,'sent');
    });
  }
});

test('WeChat refreshes a waiting notice after a token request crosses 08:00',async t=>{
  let epoch=at('2026-11-27T07:59:59+08:00');t.mock.method(Date,'now',()=>epoch);
  const f=fixture(t,{onToken:()=>{epoch=at('2026-11-27T08:00:00+08:00');}});
  f.ingest('我要退货');await f.wechat.generate(f.cid());await f.wechat.sync();
  assert.equal(f.sent[0].text.content,daytime);
});

test('WeChat preview failures and review results retain the after-sales night handoff',async t=>{
  for(const outcome of ['failure','review']){
    await t.test(outcome,async t=>{
      t.mock.method(Date,'now',()=>at('2026-11-26T23:00:00+08:00'));
      const f=fixture(t,{preview:()=>{if(outcome==='failure')throw new Error('mock timeout');return {action:'review'};}});
      f.ingest('退货怎么申请？');await f.wechat.generate(f.cid());await f.wechat.sync();
      assert.equal(f.previews(),1);assert.equal(f.sent[0].text.content,night());
      const stored=f.db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid());
      assert.equal(JSON.parse(stored.meta).handoffCategory,'after-sales');
    });
  }
});

test('night delivery preserves the original fixed and AI-selected fixed answers',async t=>{
  for(const mode of ['fixed','fixed-ai']){
    await t.test(mode,async t=>{
      t.mock.method(Date,'now',()=>at('2026-11-26T23:00:00+08:00'));
      const reply='退货步骤：请先在订单页面提交售后申请。';
      const f=fixture(t,{preview:()=>({mode,action:'answer',reply,fixedReplyId:'approved-fixed',sources:[]})});
      f.ingest('退货怎么申请？');await f.wechat.generate(f.cid());await f.wechat.sync();
      assert.equal(f.sent[0].text.content,reply);
      assert.equal(f.db.prepare("SELECT body FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid()).body,reply);
    });
  }
});

test('explicit human requests still bypass preview during the night',async t=>{
  t.mock.method(Date,'now',()=>at('2026-11-26T23:00:00+08:00'));
  const f=fixture(t,{preview:()=>assert.fail('explicit human requests must stay blocking')});
  f.ingest('找人工');await f.wechat.sync();
  assert.equal(f.previews(),0);assert.equal(f.sent[0].text.content,'请您稍等，这个问题需要人工客服进一步核实和处理。');
});

test('an uncertain waiting request keeps identical content and request ID on a retry crossing 08:00',async t=>{
  let epoch=at('2026-11-27T07:59:59+08:00');t.mock.method(Date,'now',()=>epoch);
  const f=fixture(t,{onSend:(_payload,count)=>{if(count===1)throw new Error('synthetic timeout after request left');return Response.json({errcode:0,msg_id:'same-request-receipt'});}});
  f.ingest('我要退货');await f.wechat.generate(f.cid());await f.wechat.sync();assert.equal(f.sent.length,1);assert.equal(f.sent[0].text.content,night('今天'));
  epoch=at('2026-11-27T08:00:02+08:00');await f.wechat.sync();assert.equal(f.sent.length,2);assert.deepEqual(f.sent[1],f.sent[0]);
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox').get().status,'sent');
});
