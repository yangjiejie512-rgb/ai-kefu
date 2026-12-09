import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {openStore,now} from '../server/store.mjs';
import {AppError} from '../server/assistant.mjs';
import {createProductCatalog,safeProductThumb} from '../server/wechat/catalog.mjs';

const card=id=>({id:String(id),title:'本店商品'+id,sku:'SKU'+id,status:5,thumb:'https://mmecimage.qpic.cn/test/'+id+'.png'});
function fixture(t,options={}){
  const db=openStore(':memory:');
  for(const aid of ['shop-a','shop-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  const catalog=createProductCatalog({db,fetchPage:async()=>({product_ids:[],total_num:0,next_key:''}),fetchProduct:async(aid,id)=>card(id),...options});
  t.after(async()=>{await catalog.close();db.close();});return {db,catalog};
}

test('all 599 products are synchronized across every page with at most three native reads at once',async t=>{
  let active=0,maximum=0,pages=0,details=0;
  const tracked=async fn=>{active++;maximum=Math.max(maximum,active);await Promise.resolve();try{return await fn();}finally{active--;}};
  const {catalog}=fixture(t,{
    fetchPage:(aid,next)=>tracked(()=>{assert.equal(aid,'shop-a');pages++;const offset=Number(next||0);return {product_ids:Array.from({length:Math.min(30,599-offset)},(_,i)=>String(offset+i+1)),total_num:599,next_key:offset+30<599?String(offset+30):''};}),
    fetchProduct:(aid,id)=>tracked(()=>{assert.equal(aid,'shop-a');details++;return card(id);}),
  });
  assert.equal(catalog.start('shop-a').sync.running,true);await catalog.wait('shop-a');
  const result=catalog.read('shop-a');assert.equal(result.items.length,599);assert.equal(result.sync.total,599);assert.equal(result.sync.complete,true);assert.equal(result.sync.verified,599);assert.equal(result.sync.failed,0);assert.equal(pages,20);assert.equal(details,599);assert.equal(maximum<=3,true);assert.equal(result.items.every(row=>row.hasThumbnail),true);
  assert.equal(catalog.read('shop-b').items.length,0);
  catalog.start('shop-a');await catalog.wait('shop-a');assert.equal(details,599);
});

test('a page failure preserves already cached products and continues from its persisted cursor',async t=>{
  let fail=true;const pages=[],details=[];
  const {catalog}=fixture(t,{
    fetchPage:async(aid,next)=>{pages.push(next);if(next==='second'&&fail)throw Error('private network diagnostics');return next?{product_ids:['3'],total_num:3,next_key:''}:{product_ids:['1','2'],total_num:3,next_key:'second'};},
    fetchProduct:async(aid,id)=>{details.push(id);return card(id);},
  });
  catalog.start('shop-a');await catalog.wait('shop-a');let result=catalog.read('shop-a');assert.equal(result.items.length,2);assert.equal(result.sync.status,'error');assert.doesNotMatch(result.sync.error,/private/);
  fail=false;catalog.start('shop-a');await catalog.wait('shop-a');result=catalog.read('shop-a');assert.equal(result.sync.complete,true);assert.equal(result.items.length,3);assert.deepEqual(pages,['','second','second']);assert.deepEqual(details,['1','2','3']);
});

test('failed details are explicit and resumable while off-sale and removed products leave the finished catalog',async t=>{
  let fail=true;
  const {db,catalog}=fixture(t,{
    fetchPage:async()=>({product_ids:['1','2'],total_num:2,next_key:''}),
    fetchProduct:async(aid,id)=>{if(id==='2'&&fail)throw new AppError('读取权限暂不可用。');return card(id);},
  });
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('shop-a','3','旧商品','','',5,now());
  catalog.start('shop-a');await catalog.wait('shop-a');let result=catalog.read('shop-a');assert.equal(result.sync.status,'error');assert.equal(result.sync.failed,1);assert.equal(result.items.some(row=>row.id==='3'),true);
  fail=false;catalog.start('shop-a');await catalog.wait('shop-a');result=catalog.read('shop-a');assert.equal(result.sync.complete,true);assert.equal(result.items.some(row=>row.id==='3'),false);assert.equal(result.items.length,2);
});

test('interrupted scans resume after service restart without losing loaded detail or advancing an unfinished page',async t=>{
  let release,entered;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);const seen=[];
  const {db,catalog}=fixture(t,{
    fetchPage:async()=>({product_ids:['1','2'],total_num:2,next_key:''}),
    fetchProduct:async(aid,id)=>{seen.push(id);entered();await gate;return card(id);},
  });
  catalog.start('shop-a');await started;const closing=catalog.close();release();await closing;
  const restarted=createProductCatalog({db,fetchPage:()=>assert.fail('finished page must not be requested again'),fetchProduct:async(aid,id)=>card(id)});t.after(()=>restarted.close());
  assert.equal(restarted.read('shop-a').sync.status,'running');restarted.start('shop-a');await restarted.wait('shop-a');assert.equal(restarted.read('shop-a').items.length,2);assert.equal(restarted.read('shop-a').sync.complete,true);
});

test('repeating page cursors fail clearly rather than looping or reporting a partial catalog as complete',async t=>{
  const {catalog}=fixture(t,{fetchPage:async(aid,next)=>({product_ids:[next?'2':'1'],total_num:100,next_key:'repeat'})});
  catalog.start('shop-a');await catalog.wait('shop-a');const result=catalog.read('shop-a');assert.equal(result.sync.status,'error');assert.equal(result.sync.complete,false);assert.match(result.sync.error,/分页游标重复/);assert.equal(result.items.length,1);
});

test('terminal empty pages may retain a cursor but incomplete counts cannot be reported as complete',async t=>{
  const {catalog}=fixture(t,{fetchPage:async(aid,next)=>({product_ids:next?[]:['1'],total_num:aid==='shop-a'?1:2,next_key:next||'terminal'})});
  catalog.start('shop-a');await catalog.wait('shop-a');assert.equal(catalog.read('shop-a').sync.complete,true);assert.equal(catalog.read('shop-a').items.length,1);
  catalog.start('shop-b');await catalog.wait('shop-b');assert.equal(catalog.read('shop-b').sync.complete,false);assert.match(catalog.read('shop-b').sync.error,/尚未读齐/);
});

test('an early final cursor cannot label a partial list as all products',async t=>{
  const {catalog}=fixture(t,{fetchPage:async()=>({product_ids:['1'],total_num:599,next_key:''})});catalog.start('shop-a');await catalog.wait('shop-a');const result=catalog.read('shop-a');assert.equal(result.items.length,1);assert.equal(result.sync.complete,false);assert.match(result.sync.error,/尚未读齐/);
});

test('thumbnail URLs only permit known WeChat image CDNs over HTTPS',()=>{
  assert.equal(safeProductThumb('http://mmecimage.cn/public/product.jpg'),'https://mmecimage.cn/public/product.jpg');
  assert.equal(safeProductThumb('https://mmecimage.cn.attacker.example/a.jpg'),'');
  assert.equal(safeProductThumb('http://mmecimage.qpic.cn/a.jpg#fragment'),'https://mmecimage.qpic.cn/a.jpg');
  assert.equal(safeProductThumb('https://thirdwx.qlogo.cn/a'),'https://thirdwx.qlogo.cn/a');
  for(const url of ['https://qpic.cn.evil.example/a','https://127.0.0.1/a','http://localhost/a','https://mmecimage.qpic.cn:8443/a','https://user:secret@mmecimage.qpic.cn/a','file:///etc/passwd','javascript:alert(1)','https://api.weixin.qq.com/a'])assert.equal(safeProductThumb(url),'');
});

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=','base64');
test('protected thumbnail fetches are account scoped, bounded, non-redirecting and cached without exposing original URLs',async t=>{
  let calls=0;
  const {db,catalog}=fixture(t,{fetchImpl:async(url,init)=>{calls++;assert.equal(url,'https://mmecimage.qpic.cn/image.png');assert.equal(init.redirect,'error');return new Response(png,{headers:{'Content-Type':'image/png'}});}});
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('shop-a','1','商品','','https://mmecimage.qpic.cn/image.png',5,now());
  const [a,b]=await Promise.all([catalog.thumbnail('shop-a','1'),catalog.thumbnail('shop-a','1')]);assert.equal(a.data,png.toString('base64'));assert.equal(b.mimeType,'image/png');assert.equal(calls,1);
  assert.equal(JSON.stringify(catalog.read('shop-a')).includes('qpic.cn'),false);
  await catalog.thumbnail('shop-a','1');assert.equal(calls,1);
  await assert.rejects(catalog.thumbnail('shop-b','1'),e=>e.status===404);assert.equal(calls,1);
  assert.throws(()=>catalog.read('missing'),/微信小店/);
});

test('picker thumbnails reuse the legacy source download and disk cache, serving a smaller binary image',async t=>{
  const original=await sharp({create:{width:800,height:600,channels:3,background:'#58416e'}})
    .png({compressionLevel:0}).toBuffer();
  assert.ok(original.length<2*1024*1024);
  let downloads=0;
  const {db,catalog}=fixture(t,{fetchImpl:async(url,init)=>{
    downloads++;
    assert.equal(url,'https://mmecimage.qpic.cn/image.png');
    assert.equal(init.redirect,'error');
    return new Response(original);
  }});
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)')
    .run('shop-a','1','商品','','https://mmecimage.qpic.cn/image.png',5,now());
  const [first,duplicate,legacy]=await Promise.all([
    catalog.pickerThumbnail('shop-a','1'),catalog.pickerThumbnail('shop-a','1'),catalog.thumbnail('shop-a','1'),
  ]);
  assert.equal(downloads,1);
  assert.equal(duplicate,first);
  assert.equal(await catalog.pickerThumbnail('shop-a','1'),first);
  assert.equal(legacy.mimeType,'image/png');
  assert.deepEqual(Buffer.from(legacy.data,'base64'),original);
  assert.equal(first.mimeType,'image/webp');
  assert.ok(first.bytes.length<original.length/10);
  const metadata=await sharp(first.bytes).metadata();
  assert.equal(metadata.width,256);
  assert.equal(metadata.height,192);
  await assert.rejects(catalog.pickerThumbnail('shop-b','1'),error=>error.status===404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM wechat_product_thumbs').get().n,1);

  const reopened=createProductCatalog({db,fetchImpl:()=>assert.fail('must reuse the existing disk cache')});
  try{assert.deepEqual(await reopened.pickerThumbnail('shop-a','1'),first);}
  finally{await reopened.close();}
});

test('picker thumbnail revisions change with the safe source, independently of catalog timestamps',async t=>{
  const image=await sharp({create:{width:40,height:30,channels:3,background:'#58416e'}}).png().toBuffer();
  const downloaded=[];
  const {db,catalog}=fixture(t,{fetchImpl:async url=>{downloaded.push(url);return new Response(image);}});
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)')
    .run('shop-a','1','商品','','https://mmecimage.qpic.cn/a.png?signature=private-test',5,'2026-01-01T00:00:00.000Z');
  const before=catalog.read('shop-a').items[0];
  assert.match(before.thumbnailRevision,/^[A-Za-z0-9_-]{43}$/);
  assert.doesNotMatch(JSON.stringify(before),/qpic\.cn|private-test/);
  await catalog.pickerThumbnail('shop-a','1');

  db.prepare('UPDATE wechat_products SET updated_at=?,title=? WHERE account_id=? AND product_id=?')
    .run('2026-02-01T00:00:00.000Z','新名称','shop-a','1');
  const refreshed=catalog.read('shop-a').items[0];
  assert.equal(refreshed.thumbnailRevision,before.thumbnailRevision);
  assert.notEqual(refreshed.updatedAt,before.updatedAt);
  await catalog.pickerThumbnail('shop-a','1');
  assert.equal(downloaded.length,1);

  db.prepare('UPDATE wechat_products SET thumb=? WHERE account_id=? AND product_id=?')
    .run('https://mmecimage.qpic.cn/b.png','shop-a','1');
  assert.notEqual(catalog.read('shop-a').items[0].thumbnailRevision,before.thumbnailRevision);
  await catalog.pickerThumbnail('shop-a','1');
  assert.equal(downloaded.at(-1),'https://mmecimage.qpic.cn/b.png');
  assert.equal(downloaded.length,2);
});

test('an official cover larger than 2 MB is reduced to a cached preview for the correct shop',async t=>{
  const original=await sharp({create:{width:1200,height:900,channels:3,background:'#58416e'}})
    .png({compressionLevel:0}).toBuffer();
  assert.ok(original.length>2*1024*1024&&original.length<8*1024*1024);

  let downloads=0;
  const {db,catalog}=fixture(t,{fetchImpl:async(url,options)=>{
    assert.equal(url,'https://mmecimage.qpic.cn/image.png');
    assert.equal(options.redirect,'error');
    downloads++;
    return new Response(original,{headers:{'Content-Length':String(original.length)}});
  }});
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('shop-a','1','商品','','https://mmecimage.qpic.cn/image.png',5,now());
  const cover=await catalog.thumbnail('shop-a','1');
  const preview=Buffer.from(cover.data,'base64');
  const metadata=await sharp(preview).metadata();
  assert.equal(cover.mimeType,'image/webp');
  assert.equal(metadata.format,'webp');
  assert.equal(metadata.width,1024);
  assert.equal(metadata.height,768);
  assert.ok(preview.length<=2*1024*1024);
  assert.deepEqual(await catalog.thumbnail('shop-a','1'),cover);
  await assert.rejects(catalog.thumbnail('shop-b','1'),error=>error.status===404);
  assert.equal(downloads,1);
});

test('thumbnail proxy rejects oversized sources or executable content before it reaches the chat page',async t=>{
  const cases=[
    [()=>new Response(png,{headers:{'Content-Length':'9999999'}}),/大小限制/],
    [()=>new Response('<svg onload="alert(1)"/>',{headers:{'Content-Type':'image/png'}}),/格式无效/],
    [()=>new Response(Buffer.alloc(101)),/大小限制/],
    [()=>{throw Error('redirect blocked');},/暂时无法加载/],
  ];
  for(const [fetchImpl,expected] of cases){
    const db=openStore(':memory:');db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop-a','wechat','shop-a','','',now(),now());
    const catalog=createProductCatalog({db,fetchPage:async()=>({product_ids:[]}),fetchProduct:async()=>{},fetchImpl,maxImageSourceBytes:100});
    db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('shop-a','1','商品','','https://mmecimage.qpic.cn/image.png',5,now());
    try{await assert.rejects(catalog.thumbnail('shop-a','1'),expected);assert.equal(db.prepare('SELECT count(*) n FROM wechat_product_thumbs').get().n,0);}finally{await catalog.close();db.close();}
  }
});

test('an interrupted thumbnail response returns a clean error and retries without storing a partial image',async t=>{
  let downloads=0;
  const {db,catalog}=fixture(t,{fetchImpl:async()=>{
    if (++downloads===1) return new Response(new ReadableStream({pull(controller){
      controller.error(new Error('synthetic socket failure'));
    }}));
    return new Response(png);
  }});
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('shop-a','1','商品','','https://mmecimage.qpic.cn/image.png',5,now());
  await assert.rejects(catalog.thumbnail('shop-a','1'),error=>error.status===502&&error.message==='商品图片暂时无法加载。');
  assert.equal(db.prepare('SELECT count(*) n FROM wechat_product_thumbs').get().n,0);
  assert.equal((await catalog.thumbnail('shop-a','1')).data,png.toString('base64'));
  assert.equal(downloads,2);
});
