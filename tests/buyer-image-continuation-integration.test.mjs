import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {BUYER_VISION_MODEL} from '../server/buyer-vision.mjs';

// Source-bound recognition is pre-cached to isolate the app's continuation
// routing. The separate buyer-understanding integration tests exercise actual
// image bytes, recognition and the remote outbox with intercepted services.
async function fixture(t){
  const contexts=[],calls=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-image-continuation-key',fetchImpl:async(url,init={})=>{
    calls.push(String(url));
    assert.equal(url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions','only the intercepted answer model may be called');
    const input=JSON.parse(init.body);
    assert.notEqual(input.model,BUYER_VISION_MODEL,'cached images must not incur another recognition call');
    const context=JSON.parse(input.messages[1].content);contexts.push(context);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'clarify',answerScope:'knowledge',knowledgeCoverage:'needs-buyer-info',fixedReplyId:null,actionSourceId:null,reply:'您想确认的是哪个洗标符号？',sourceIds:context.knowledge.map(source=>source.id)})}}]});
  }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const stamp=now();
  for(const aid of ['image-shop','other-shop'])app.db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',stamp,stamp);
  app.db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run('image-product','洗标测试商品','IMG-001',stamp,stamp);
  app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('image-knowledge','image-product','当前店铺洗护说明','这款洗护信息：按洗标轻柔手洗，具体洗标符号可由买家指出后核对。','面料洗护','approved',stamp,stamp);
  app.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('image-knowledge','image-shop');
  app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('foreign-knowledge','image-product','其他店铺的洗护说明','其他店铺私有说明，不得引用。','面料洗护','approved',stamp,stamp);
  app.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('foreign-knowledge','other-shop');
  let serial=0;
  const add=(cid,role,body,meta={})=>{
    const id='synthetic-continuation-'+(++serial);
    app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,JSON.stringify(meta),now());return id;
  };
  const conversation=(cid='image-conversation',aid='image-shop')=>{
    app.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'合成图片买家','image-product','seat-presale','ai',0,now());
    app.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,aid);return cid;
  };
  const prime=(cid,aid='image-shop')=>{
    add(cid,'buyer','洗标截图里的内容没看懂。');
    const url='https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic-'+cid;
    const mid=add(cid,'buyer','[买家发送了图片]',{remote:true,msgType:'image',mediaUrl:url});
    const hash=createHash('sha256').update(JSON.stringify([cid,mid,aid,url])).digest('hex');
    app.db.prepare('INSERT INTO buyer_image_descriptions VALUES (?,?,?,?,?,?,?)').run(mid,cid,aid,hash,BUYER_VISION_MODEL,JSON.stringify({summary:'买家提供的洗标截图。',text:'款号：IMG-001\n洗标：轻柔手洗',buyerRequest:'',productRefs:['款号：IMG-001'],warnings:['只将清晰可见文字作为买家提供的内容。']}),now());
    add(cid,'assistant','我看到洗标截图了，您希望确认哪一点？',{action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info'});return mid;
  };
  const origin='http://127.0.0.1:'+app.server.address().port;
  const preview=async cid=>{
    const response=await fetch(origin+'/api/conversations/'+cid+'/preview',{method:'POST',headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},body:'{}'});
    const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;
  };
  return {...app,contexts,calls,add,conversation,prime,preview};
}

for(const question of ['怎么办','怎么处理','还是不行','看看','帮我看看'])test('app preview combines cached buyer screenshot and plain continuation: '+question,async t=>{
  const f=await fixture(t),cid=f.conversation(),imageId=f.prime(cid);
  f.add(cid,'buyer',question);const result=await f.preview(cid);
  assert.equal(f.contexts.length,1);
  const context=f.contexts[0];assert.equal(context.question,question);
  assert.equal(context.buyerMediaEvidence.length,1);
  assert.equal(context.buyerMediaEvidence[0].messageId,imageId);
  assert.match(context.buyerMediaEvidence[0].text,/IMG-001/);
  assert.match(context.buyerMediaEvidence[0].summary,/洗标截图/);
  assert.equal(context.buyerMediaEvidence[0].cached,true);
  assert.ok(context.knowledge.some(source=>source.id==='image-knowledge'));
  assert.equal(context.knowledge.some(source=>source.id==='foreign-knowledge'),false);
  assert.equal(result.action,'clarify');assert.equal(result.buyerUnderstanding.images[0].messageId,imageId);
  assert.equal(f.calls.length,1);assert.doesNotMatch(JSON.stringify(context),/encrypted_param|data:image/);
});

for(const [label,boundary] of [
  ['a human reception boundary',{role:'human',body:'已接待说明。',meta:{}}],
  ['a system reception boundary',{role:'system',body:'已交回 AI。',meta:{}}],
  ['a different intervening question',{role:'buyer',body:'你们几点营业？',meta:{}}],
])test('app preview does not attach an older screenshot after '+label,async t=>{
  const f=await fixture(t),cid=f.conversation();f.prime(cid);
  f.add(cid,boundary.role,boundary.body,boundary.meta);
  if(boundary.role==='buyer')f.add(cid,'assistant','您想确认具体哪一天呢？',{action:'clarify'});
  f.add(cid,'buyer','怎么办');await f.preview(cid);
  assert.equal(f.contexts.length,1);assert.deepEqual(f.contexts[0].buyerMediaEvidence,[]);
});

test('app preview cannot borrow another conversation or store screenshot for a plain follow-up',async t=>{
  const f=await fixture(t),own=f.conversation('own-conversation'),sameShop=f.conversation('another-buyer'),otherShop=f.conversation('foreign-conversation','other-shop');
  f.prime(sameShop);f.prime(otherShop,'other-shop');
  f.add(own,'buyer','怎么办');await f.preview(own);
  assert.equal(f.contexts.length,1);assert.deepEqual(f.contexts[0].buyerMediaEvidence,[]);
  assert.equal(f.contexts[0].knowledge.some(source=>source.id==='foreign-knowledge'),false);
});

test('a required invoice handoff remains blocking when the buyer follows a screenshot with 怎么办',async t=>{
  const f=await fixture(t),cid=f.conversation();f.prime(cid);
  const trigger=f.add(cid,'buyer','我要开发票');
  f.add(cid,'assistant','请您稍等，开票需要人工核实。',{action:'handoff',handoffCategory:'invoice',handoffBlocking:true,replyTo:trigger});
  f.add(cid,'buyer','怎么办');const result=await f.preview(cid);
  assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,'invoice');
  assert.equal(f.contexts.length,0);assert.equal(f.calls.length,0);
});
