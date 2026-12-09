import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {AppError} from '../server/assistant.mjs';
import {createProductCatalog} from '../server/wechat/catalog.mjs';

const card=id=>({id:String(id),title:'商品'+id,sku:'TEST'+id,status:5,thumb:''});
function fixture(t,options={}){
  const db=openStore(':memory:',false);
  for(const aid of ['shop-a','shop-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  const defaults={db,fetchPage:async()=>({product_ids:['1'],total_num:1,next_key:''}),fetchProduct:async(aid,pid)=>card(pid)};
  const catalog=createProductCatalog({...defaults,...options}),others=[];
  t.after(async()=>{await Promise.all([catalog.close(),...others.map(other=>other.close())]);db.close();});
  return {db,catalog,other(extra={}){const result=createProductCatalog({...defaults,...extra});others.push(result);return result;}};
}
const cache=(db,aid='shop-a',pid='1',title='缓存商品')=>db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(aid,pid,title,'','',5,now());

test('completed snapshots expire and retain unverified cached rows until new listings are read',async t=>{
  let clock=1_800_000_000_000,second=false,pages=0;
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {catalog}=fixture(t,{clock:()=>clock,cacheTtlMs:60000,fetchPage:async()=>{pages++;if(second){entered.resolve();await release.promise;}return {product_ids:second?['1','2']:['1'],total_num:second?2:1,next_key:''};}});
  catalog.start('shop-a');await catalog.wait('shop-a');const completed=catalog.read('shop-a');
  assert.equal(completed.sync.complete,true);assert.equal(completed.items[0].verified,true);
  catalog.start('shop-a');await catalog.wait('shop-a');assert.equal(pages,1);
  clock+=60001;second=true;
  const expired=catalog.read('shop-a');assert.equal(expired.sync.complete,false);assert.equal(expired.sync.stale,true);assert.equal(expired.sync.needsRefresh,true);assert.equal(expired.items[0].verified,false);
  catalog.start('shop-a');await entered.promise;
  try{const loading=catalog.read('shop-a');assert.equal(loading.sync.running,true);assert.equal(loading.items.length,1);assert.equal(loading.items[0].stale,true);assert.equal(loading.sync.completedAt,completed.sync.completedAt);}finally{release.resolve();}
  await catalog.wait('shop-a');const result=catalog.read('shop-a');assert.deepEqual(result.items.map(item=>item.id),['1','2']);assert.equal(result.sync.complete,true);assert.ok(result.items.every(item=>item.verified));
});

test('active leases deduplicate automatic scans and replaced page success or failure cannot corrupt a newer snapshot',async t=>{
  for(const fail of [false,true])await t.test(fail?'old failure':'old success',async st=>{
    const entered=Promise.withResolvers(),release=Promise.withResolvers();let newPages=0;
    const f=fixture(st,{fetchPage:async()=>{entered.resolve();await release.promise;if(fail)throw Error('private old failure');return {product_ids:['1'],total_num:1,next_key:''};}});
    const next=f.other({fetchPage:async()=>{newPages++;return {product_ids:['2'],total_num:1,next_key:''};}});
    f.catalog.start('shop-a');await entered.promise;
    try{assert.equal(next.start('shop-a').sync.running,true);assert.equal(newPages,0);next.start('shop-a',{refresh:true});await next.wait('shop-a');}finally{release.resolve();}
    await f.catalog.wait('shop-a');const result=next.read('shop-a');assert.deepEqual(result.items.map(item=>item.id),['2']);assert.equal(result.sync.complete,true);assert.equal(result.sync.pages,1);assert.equal(result.sync.error,'');
  });
});

test('an unavailable result from an older detail read cannot delist the replacement snapshot',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const f=fixture(t,{fetchProduct:async()=>{entered.resolve();await release.promise;const error=new AppError('旧请求不在售。');error.wechatCode=10020065;throw error;}});
  const next=f.other({fetchProduct:async(aid,pid)=>({...card(pid),title:'新鲜商品'})});
  f.catalog.start('shop-a');await entered.promise;
  try{next.start('shop-a',{refresh:true});await next.wait('shop-a');}finally{release.resolve();}
  await f.catalog.wait('shop-a');const result=next.read('shop-a');assert.equal(result.sync.complete,true);assert.equal(result.items[0].title,'新鲜商品');assert.equal(result.items[0].status,5);assert.equal(result.sync.unavailable,0);
});

test('details invalidated by a native read revision stay retryable without overwriting newer facts',async t=>{
  let valid=false;
  const {db,catalog}=fixture(t,{fetchProduct:async(aid,pid)=>Object.defineProperty({...card(pid),title:valid?'重新核验商品':'过时详情'},'isCurrent',{value:()=>valid})});
  cache(db,'shop-a','1','更新的现有信息');catalog.start('shop-a');await catalog.wait('shop-a');
  let result=catalog.read('shop-a');assert.equal(result.items[0].title,'更新的现有信息');assert.equal(result.items[0].verified,false);assert.equal(result.sync.failed,1);
  valid=true;catalog.start('shop-a');await catalog.wait('shop-a');result=catalog.read('shop-a');assert.equal(result.sync.complete,true);assert.equal(result.items[0].title,'重新核验商品');
});

test('native unavailable errors preserve real status or use unknown-unavailable rather than inventing self-delisting',async t=>{
  for(const status of [0,13])await t.test(String(status),async st=>{
    const {db,catalog}=fixture(st,{fetchProduct:async()=>{const error=new AppError('本店商品不在售。');error.wechatCode=10020065;if(status)error.productStatus=status;throw error;}});
    cache(db);catalog.start('shop-a');await catalog.wait('shop-a');assert.equal(catalog.read('shop-a').items.length,0);assert.equal(db.prepare('SELECT status FROM wechat_products WHERE account_id=? AND product_id=?').get('shop-a','1').status,status);
  });
});

test('listing events are ordered and account scoped, while unknown metadata only requests a refresh',async t=>{
  const f=fixture(t),ts=1_800_000_000;f.catalog.start('shop-a');await f.catalog.wait('shop-a');cache(f.db,'shop-b');
  let result=f.catalog.invalidate('shop-a',{productId:'1',status:11,eventTime:ts});assert.equal(result.accepted,true);assert.equal(result.items.length,0);assert.equal(result.sync.status,'idle');assert.equal(f.catalog.read('shop-b').items.length,1);
  result=f.catalog.invalidate('shop-a',{productId:'1',status:11,eventTime:ts});assert.equal(result.accepted,false);
  result=f.catalog.invalidate('shop-a',{productId:'1',status:5,eventTime:ts-1});assert.equal(result.accepted,false);assert.equal(result.items.length,0);
  result=f.catalog.invalidate('shop-a',{productId:'1',status:5,eventTime:ts+1});assert.equal(result.accepted,true);assert.equal(result.items[0].verified,false);
  const events=f.db.prepare('SELECT * FROM wechat_catalog_events').all();
  for(const input of [{productId:'1',status:99,eventTime:ts+2},{productId:'1',status:11,eventTime:0},{productId:'1',status:11},{}]){result=f.catalog.invalidate('shop-a',input);assert.equal(result.accepted,true);assert.equal(result.items[0].status,5);assert.equal(result.sync.stale,true);}
  assert.deepEqual(f.db.prepare('SELECT * FROM wechat_catalog_events').all(),events);
  result=f.catalog.invalidate('shop-a',{productId:'2',status:5,eventTime:ts+3});assert.equal(result.items.some(item=>item.id==='2'),false);
});

test('events cancel in-flight detail writes and the next scan begins at the first list page',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();let old=true,pages=0;
  const f=fixture(t,{fetchPage:async()=>{pages++;return {product_ids:old?['1']:['2'],total_num:1,next_key:''};},fetchProduct:async(aid,pid)=>{if(old){entered.resolve();await release.promise;}return card(pid);}});
  f.catalog.start('shop-a');const oldJob=f.catalog.wait('shop-a');await entered.promise;
  try{assert.equal(f.catalog.invalidate('shop-a',{productId:'1',status:11,eventTime:1_800_000_000}).accepted,true);old=false;f.catalog.start('shop-a');await f.catalog.wait('shop-a');}finally{release.resolve();}
  await oldJob;const result=f.catalog.read('shop-a');assert.equal(result.sync.complete,true);assert.deepEqual(result.items.map(item=>item.id),['2']);assert.equal(pages,2);
});

test('TTL expiry does not discard a failed scan cursor or already loaded details',async t=>{
  let clock=1_800_000_000_000,fail=true;const pages=[],details=[];
  const {catalog}=fixture(t,{clock:()=>clock,cacheTtlMs:60000,fetchPage:async(aid,next)=>{pages.push(next);if(next&&fail)throw Error('temporary failure');return {product_ids:next?['2']:['1'],total_num:2,next_key:next?'':'next'};},fetchProduct:async(aid,pid)=>{details.push(pid);return card(pid);}});
  catalog.start('shop-a');await catalog.wait('shop-a');assert.equal(catalog.read('shop-a').sync.status,'error');clock+=180000;fail=false;
  catalog.start('shop-a');await catalog.wait('shop-a');assert.equal(catalog.read('shop-a').sync.complete,true);assert.deepEqual(pages,['','next','next']);assert.deepEqual(details,['1','2']);
});
