import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transformWithOxc} from 'vite';
import {createApp} from '../server/app.mjs';
import {parseWeChatJson} from '../server/wechat/protocol.mjs';

// Load the production text renderer without mounting the unrelated media panels.
const stub=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
async function chatTextComponent(){
  const source=await readFile(new URL('../src/ChatMedia.jsx',import.meta.url),'utf8');
  let code=(await transformWithOxc(source,'ChatMedia.jsx',{jsx:{runtime:'classic'}})).code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
  const replacements={
    './BuyerMedia.jsx':stub('export function ZoomableImage(){return null;}'),
    './ProductDetails.jsx':stub('export default function ProductDetails(){return null;}'),
    './EmojiPalette.jsx':stub('export default function EmojiPalette(){return null;}'),
  };
  for(const specifier of new Set([...code.matchAll(/from\s*(['"])([^'"]+)\1/g)].map(match=>match[2]))){
    const url=replacements[specifier]||(specifier.startsWith('.')?new URL('../src/'+specifier,import.meta.url).href:import.meta.resolve(specifier));
    code=code.replaceAll(JSON.stringify(specifier),JSON.stringify(url)).replaceAll("'"+specifier+"'",JSON.stringify(url));
  }
  return (await import(stub(code))).ChatText;
}
const ChatText=await chatTextComponent();
const render=text=>renderToStaticMarkup(React.createElement(ChatText,{text}));

async function fixture(t){
  let secrets={};const external=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async input=>{external.push(new URL(input).pathname);assert.fail('Emoji display must not call an external service');},
  });
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const origin='http://127.0.0.1:'+app.server.address().port;
  const localReq={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({userId:'emoji_fixture_owner',password:'synthetic-emoji-fixture-password',setupToken:app.access.status(localReq).setupToken},{localTrusted:true});
  const request=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',Cookie:owner.cookie.split(';')[0]},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
    return{status:response.status,data:await response.json()};
  };
  const created=await request('/accounts','POST',{platform:'wechat',name:'合成表情显示隔离店'});assert.equal(created.status,201);
  const aid=created.data.id;assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  // Reception remains disabled: synthetic events can be stored and displayed,
  // but cannot trigger a model, buyer reply, warehouse query or financial action.
  const ingest=(body,msgId,extra={})=>{
    const event={ToUserName:'gh_synthetic_emoji_shop',FromUserName:'synthetic_emoji_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:msgId,msg_type:'text',text:{content:body},...extra};
    if(event.msg_type!=='text')delete event.text;
    const original=structuredClone(event),received=parseWeChatJson(JSON.stringify(event).replaceAll('/','\\/'));
    assert.deepEqual(received,original);app.wechat.ingest(aid,received);assert.deepEqual(received,original);
    return app.db.prepare("SELECT * FROM messages WHERE json_extract(meta,'$.wechatMsgId')=?").get(msgId);
  };
  return{...app,request,aid,external,ingest};
}

test('a raw WeChat text event survives storage and bootstrap unchanged, then renders legacy and bracket emojis',async t=>{
  const f=await fixture(t),raw='您好/::) [捂脸]\n[Smile]😊',row=f.ingest(raw,'synthetic-emoji-raw');
  assert.equal(row.body,raw);assert.equal(row.role,'buyer');
  assert.equal(JSON.parse(row.meta).msgType,'text');assert.equal(JSON.parse(row.meta).wechatMsgId,'synthetic-emoji-raw');
  f.ingest(raw,'synthetic-emoji-raw');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM messages').get().n,1,'repeated delivery must not duplicate the source message');
  const bootstrap=await f.request('/bootstrap');assert.equal(bootstrap.status,200);
  const fetched=bootstrap.data.messages.find(message=>message.id===row.id);
  assert.equal(fetched.body,raw);assert.equal(fetched.meta.msgType,'text');
  const html=render(fetched.body);
  assert.match(html,/data-wechat-emoji="\/::\)"/);assert.match(html,/aria-label="微笑"/);
  assert.match(html,/data-wechat-emoji="\[捂脸\]"/);assert.match(html,/aria-label="捂脸"/);
  assert.equal((html.match(/class="wechat-inline-emoji"/g)||[]).length,3);assert.ok(html.includes('😊'));
  assert.equal(f.db.prepare('SELECT body FROM messages WHERE id=?').get(row.id).body,raw,'rendering must never rewrite saved buyer text');
  assert.deepEqual(f.external,[]);assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_outbox').get().n,0);
});

test('historical text displays without migration while links, paths and unknown source tokens retain their bytes',async t=>{
  const f=await fixture(t),url='https://example.com/assets/[Smile]/::)/detail?q=/::D&literal=[Facepalm]&v=1';
  const raw='旧消息/::)\n'+url+'\nC:/tmp/::)/receipt [未知表情] /::unknown 1/2 🙂';
  const row=f.ingest('synthetic historical placeholder','synthetic-emoji-history');
  // Emulate an already saved pre-upgrade record, with no ingestion replay.
  f.db.prepare('UPDATE messages SET body=? WHERE id=?').run(raw,row.id);
  const bootstrap=await f.request('/bootstrap');assert.equal(bootstrap.status,200);
  const fetched=bootstrap.data.messages.find(message=>message.id===row.id);assert.equal(fetched.body,raw);
  const html=render(fetched.body);
  assert.equal((html.match(/class="wechat-inline-emoji"/g)||[]).length,1,'only the known standalone legacy token is a display emoji');
  const link=html.match(/<a\b[^>]*>(.*?)<\/a>/)?.[1];assert.equal(link?.replaceAll('&amp;','&'),url);
  for(const literal of ['C:/tmp/::)/receipt','[未知表情]','/::unknown','1/2','🙂'])assert.ok(html.includes(literal),literal);
  assert.equal(f.db.prepare('SELECT body FROM messages WHERE id=?').get(row.id).body,raw);assert.deepEqual(f.external,[]);
});

test('buyer HTML and URL-like input stays inert while an adjacent supported emoji is visible',()=>{
  const raw='<script>alert("synthetic")</script>/::) [not-an-emoji] javascript:alert(1)';
  const html=render(raw);
  assert.equal(html.includes('<script>'),false);assert.equal(html.includes('<a '),false);
  assert.ok(html.includes('&lt;script&gt;'));assert.ok(html.includes('[not-an-emoji]'));assert.ok(html.includes('javascript:alert(1)'));
  assert.match(html,/data-wechat-emoji="\/::\)"/);assert.match(html,/aria-label="微笑"/);assert.match(html,/<img\b/);
});

test('reference replies keep their own and quoted emoji source text while both render with accessible labels',async t=>{
  const f=await fixture(t),body="追问/::) /::< /::'(",quoted='您好[捂脸] /::)';
  const row=f.ingest(body,'synthetic-emoji-reference',{msg_type:'reference',reference:{content:body,ref_msg:{
    msg_id:'synthetic-emoji-quoted-id',content:quoted,from_name:'合成客服',msg_type:1,
  }}});
  assert.equal(row.body,body);const saved=JSON.parse(row.meta);
  assert.equal(saved.msgType,'reference');assert.equal(saved.reference.text,quoted);
  const bootstrap=await f.request('/bootstrap');assert.equal(bootstrap.status,200);
  const fetched=bootstrap.data.messages.find(message=>message.id===row.id);
  assert.equal(fetched.body,body);assert.equal(fetched.meta.reference.text,quoted);
  const replyHtml=render(fetched.body),quoteHtml=render(fetched.meta.reference.text);
  assert.equal((replyHtml.match(/class="wechat-inline-emoji"/g)||[]).length,3);
  for(const label of ['微笑','流泪','大哭'])assert.ok(replyHtml.includes('aria-label="'+label+'"'),label);
  assert.match(replyHtml,/data-wechat-emoji="\/::&lt;"/);assert.match(replyHtml,/data-wechat-emoji="\/::&#x27;\("/);
  assert.equal(replyHtml.includes('😢'),false);assert.equal(replyHtml.includes('😭'),false);
  assert.equal((quoteHtml.match(/class="wechat-inline-emoji"/g)||[]).length,2);
  assert.match(quoteHtml,/aria-label="捂脸"/);assert.match(quoteHtml,/aria-label="微笑"/);
  assert.equal(f.db.prepare('SELECT body FROM messages WHERE id=?').get(row.id).body,body);assert.deepEqual(f.external,[]);
});
