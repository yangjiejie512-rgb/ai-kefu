import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createDuplicateContent,conflictingFixedReplyIds,normalizeDuplicateText} from '../server/duplicate-content.mjs';

function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const stamp=now();let time=Date.parse('2026-11-26T10:00:00Z');
  for(const [id,title]of[['product-a','衬衫A'],['product-b','外套B']])db.prepare('INSERT INTO products(id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id,title,'外套',id,'active',stamp,stamp);
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop-a','wechat','微信A店','','',stamp,stamp);
  const knowledge=(id,overrides={})=>{const value={productId:'product-a',title:'尺码说明',body:'M码胸围105，衣长80。',kind:'尺码版型',status:'approved',...overrides};db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id,value.productId,value.title,value.body,value.kind,value.status,stamp,stamp);return value;};
  const fixed=(id,overrides={})=>{const value={keywords:['你好'],reply:'您好，请问需要了解什么？',matchMode:'exact',enabled:true,...overrides};db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify(value.keywords),value.reply,value.matchMode,+value.enabled,stamp,stamp);return value;};
  const check=createDuplicateContent({db,clock:()=>time,secret:'synthetic-duplicate-confirmation-secret'});
  return {db,knowledge,fixed,check,advance:milliseconds=>{time+=milliseconds;}};
}
function warning(check,options){let failure;try{check.assert(options);}catch(error){failure=error;}assert.equal(failure?.code,'DUPLICATE_CONTENT');assert.equal(failure.status,409);assert.ok(failure.details.duplicateCount);assert.ok(failure.details.confirmationToken);return failure.details;}

test('knowledge duplicate warnings identify normalized titles/bodies across products and scopes without writing',t=>{
  const f=fixture(t);f.knowledge('first');f.knowledge('second',{productId:'product-b',title:'另一个标题'});f.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('second','shop-a');
  const input={productId:'product-a',title:' 尺 码　说明！ ',body:'M 码 胸围 105 衣长 80',kind:'尺码版型',status:'draft',scopeType:'global'};
  const result=warning(f.check,{kind:'knowledge',input});
  assert.equal(result.duplicateCount,2);assert.equal(result.duplicates[0].productTitle,'衬衫A');assert.equal(result.duplicates[1].productTitle,'外套B');assert.match(result.duplicates[1].scopeLabel,/微信A店/);assert.equal(result.duplicates[0].reasons.length,2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge').get().n,2);
  assert.equal(normalizeDuplicateText('ＡＢＣ　你好！'),'abc你好');
});

test('knowledge edits exclude self and archived or inactive-product records, while meaningful new content is not blocked',t=>{
  const f=fixture(t),input=f.knowledge('self');f.knowledge('archived',{status:'archived'});f.knowledge('inactive',{productId:'product-b'});f.db.prepare("UPDATE products SET status='archived' WHERE id='product-b'").run();
  assert.doesNotThrow(()=>f.check.assert({kind:'knowledge',existingId:'self',input}));
  assert.doesNotThrow(()=>f.check.assert({kind:'knowledge',input:{...input,title:'洗护说明',body:'冷水轻柔手洗，自然晾干。'}}));
});

test('fixed replies warn for shared aliases and duplicate answers, including paused rules but excluding deleted rules',t=>{
  const f=fixture(t);f.fixed('enabled');f.fixed('paused',{keywords:['售前问候'],enabled:false});f.fixed('deleted',{keywords:['已经删除'],reply:'只留在回收站'});
  f.db.prepare('INSERT INTO fixed_replies_trash SELECT *,? FROM fixed_replies WHERE id=?').run(now(),'deleted');f.db.prepare('DELETE FROM fixed_replies WHERE id=?').run('deleted');
  const details=warning(f.check,{kind:'fixed',input:{keywords:['你 好!'],reply:'您好请问需要了解什么',matchMode:'inquiry',enabled:true}});
  assert.equal(details.duplicateCount,2);assert.equal(details.duplicates.find(row=>row.id==='paused').status,'paused');assert.equal(details.duplicates.some(row=>row.id==='deleted'),false);
  assert.equal(details.activeKeywordConflict,true); // Changed punctuation is not proof of the same answer.
  assert.doesNotThrow(()=>f.check.assert({kind:'fixed',input:{keywords:['已经删除'],reply:'只留在回收站',matchMode:'exact',enabled:false}}));
});

test('repeated aliases within one input produce a review that can be explicitly confirmed',t=>{
  const f=fixture(t),input={keywords:['好的','好 的！'],reply:'好的。',matchMode:'exact',enabled:true};
  const details=warning(f.check,{kind:'fixed',input});assert.equal(details.duplicateCount,1);assert.equal(details.duplicates[0].id,'__input_keywords__');
  assert.doesNotThrow(()=>f.check.assert({kind:'fixed',input:{...input,duplicationConfirmation:details.confirmationToken}}));
});

test('a signed review accepts exactly the proposed content and excludes only its own confirmation field',t=>{
  const f=fixture(t),input=f.knowledge('existing');
  const details=warning(f.check,{kind:'knowledge',input});
  assert.doesNotThrow(()=>f.check.assert({kind:'knowledge',input:{...input,duplicationConfirmation:details.confirmationToken}}));
  for(const changed of [{title:input.title+'a'},{body:input.body+'请确认'},{status:'draft'},{scopeType:'account',accountId:'shop-a'},{productId:'product-b'}])warning(f.check,{kind:'knowledge',input:{...input,...changed,duplicationConfirmation:details.confirmationToken}});
  warning(f.check,{kind:'knowledge',input:{...input,duplicationConfirmation:details.confirmationToken+'x'}});
  const reset=createDuplicateContent({db:f.db,clock:()=>Date.parse('2026-11-26T10:00:00Z'),secret:'different-synthetic-confirmation-secret'});
  warning(reset,{kind:'knowledge',input:{...input,duplicationConfirmation:details.confirmationToken}});
});

test('new or changed duplicate rows invalidate a pending review; unrelated rows do not',t=>{
  const f=fixture(t),input=f.knowledge('first'),original=warning(f.check,{kind:'knowledge',input});
  f.knowledge('unrelated',{title:'面料',body:'面料为纯棉。'});
  assert.doesNotThrow(()=>f.check.assert({kind:'knowledge',input:{...input,duplicationConfirmation:original.confirmationToken}}));
  f.knowledge('second');const changed=warning(f.check,{kind:'knowledge',input:{...input,duplicationConfirmation:original.confirmationToken}});assert.equal(changed.duplicateCount,2);
  f.db.prepare('UPDATE knowledge SET body=? WHERE id=?').run('该条正文已经由另一管理员更改。','first');
  warning(f.check,{kind:'knowledge',input:{...input,duplicationConfirmation:changed.confirmationToken}});
});

test('an existing entry changed while editing or an expired token needs a fresh review',t=>{
  const f=fixture(t),input=f.knowledge('first');f.knowledge('editing');
  const details=warning(f.check,{kind:'knowledge',existingId:'editing',input});
  f.db.prepare('UPDATE knowledge SET body=? WHERE id=?').run('其他管理员编辑的正文','editing');
  warning(f.check,{kind:'knowledge',existingId:'editing',input:{...input,duplicationConfirmation:details.confirmationToken}});
  const renewed=warning(f.check,{kind:'knowledge',existingId:'editing',input});f.advance(10*60*1000+1);
  warning(f.check,{kind:'knowledge',existingId:'editing',input:{...input,duplicationConfirmation:renewed.confirmationToken}});
});

test('conflicting aliases are excluded as a connected group while matching text and paused alternatives remain safe',t=>{
  const f=fixture(t);f.fixed('a',{keywords:['你好','在吗'],reply:'您好，可以咨询商品。'});f.fixed('b',{keywords:['你 好！'],reply:'不，可以退。'});f.fixed('c',{keywords:['在吗'],reply:'您好，可以咨询商品。'});
  f.fixed('paused',{keywords:['你好'],reply:'另外一个回答',enabled:false});f.fixed('safe-one',{keywords:['好的'],reply:'收到。'});f.fixed('safe-two',{keywords:['好 的'],reply:'收到。'});
  assert.deepEqual([...conflictingFixedReplyIds(f.db)].sort(),['a','b','c']);
  f.db.prepare('UPDATE fixed_replies SET reply=? WHERE id=?').run('您好，可以咨询商品。','b');assert.equal(conflictingFixedReplyIds(f.db).size,0);
  f.db.prepare('UPDATE fixed_replies SET reply=? WHERE id=?').run('您好可以咨询商品','b');assert.deepEqual([...conflictingFixedReplyIds(f.db)].sort(),['a','b','c']);
});
