import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {openStore} from '../server/store.mjs';
import {createChatMediaStore} from '../server/chat-media.mjs';
import {createOfficialChartImages} from '../server/official-chart-images.mjs';

const stamp='2026-11-29T01:00:00.000Z',at=Date.parse(stamp),url='https://mmbiz.qpic.cn/test/chart/0';
const png=await sharp({create:{width:2,height:2,channels:3,background:'#fff'}}).png().toBuffer();
const online=(extra={})=>({id:'online',source:'wechat-official-online-product',accountId:'shop',nativeProductId:'100',status:5,dataType:1,fetchedAt:stamp,detailImages:[url],...extra});
const chart=(extra={})=>({id:'chart',source:'official-size-chart-image',accountId:'shop',nativeProductId:'100',status:5,dataType:1,fetchedAt:stamp,sizeChart:{available:true,imageUrls:[url]},...extra});
const answer=(extra={})=>({action:'answer',reply:'这款M码衣长60厘米。',sources:[chart()],...extra});
const response=(bytes=png,extra={})=>new Response(bytes,{headers:{'content-type':'image/png'},...extra});
function fixture(t,options={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop','wechat','测试店','','',stamp,stamp);
  db.exec('CREATE TABLE IF NOT EXISTS wechat_products(account_id TEXT,product_id TEXT,title TEXT,sku TEXT,thumb TEXT,status INTEGER,updated_at TEXT,PRIMARY KEY(account_id,product_id))');
  db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('shop','100','测试商品','','',5,stamp);
  const chatMedia=createChatMediaStore(db),requests=[],reads=[];let time=at;
  const service=createOfficialChartImages({db,chatMedia,clock:()=>time,fetchImpl:async(...args)=>{requests.push(args);return options.fetchImpl?options.fetchImpl(...args):response();},readProduct:async(aid,pid)=>{reads.push({aid,pid});return options.readProduct?options.readProduct(aid,pid):{accountId:aid,id:pid,status:5,officialProductEvidence:online()};}});
  const attach=(options={})=>service.attach({result:answer(),question:'衣长多少',accountId:'shop',evidence:[online(),chart()],...options});
  return {db,chatMedia,requests,reads,service,attach,setTime:value=>{time=value;}};
}

test('only one cited official chart is attached, cached, and kept outside knowledge approval',async t=>{
  const f=fixture(t),input=answer(),snapshot=structuredClone(input);
  const first=await f.attach({result:input}),second=await f.attach();
  assert.deepEqual(input,snapshot);assert.equal(first.reply,input.reply);assert.equal(first.images.length,1);assert.equal(first.images[0].mimeType,'image/png');assert.equal(first.images[0].kind,'image');
  assert.equal(first.images[0].id,second.images[0].id);assert.equal(f.requests.length,1);assert.equal(f.requests[0][0],url);assert.equal(f.requests[0][1].redirect,'error');assert.ok(f.requests[0][1].signal instanceof AbortSignal);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM official_chart_images').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM knowledge').get().n,0);
  const metadata=f.db.prepare('SELECT * FROM official_chart_images').get();assert.equal(metadata.account_id,'shop');assert.equal(metadata.native_product_id,'100');assert.equal(metadata.source_id,'chart');assert.equal(metadata.created_at,stamp);
  const duplicated=await f.attach({result:{...first,sources:[chart()]}});assert.equal(duplicated.images.length,1);
});

test('attachment requires a sizing question and an exact same-shop official chart citation',async t=>{
  const f=fixture(t);
  for(const options of [{question:'你好'},{question:'什么颜色'},{result:answer({action:'handoff'})},{result:answer({sources:[]})},{result:answer({sources:[{id:'chart'}]})},{result:answer({sources:[chart({id:'unknown'})]})},{result:answer({sources:[chart({accountId:'other'})]})},{result:answer({sources:[chart({nativeProductId:'200'})]})}]){
    const input=options.result||answer(),result=await f.attach({...options,result:input});assert.equal(result.reply,input.reply);assert.equal(result.action,input.action);assert.equal(result.images,undefined);
  }
  assert.equal(f.requests.length,0);
  const clarifying=await f.attach({result:answer({action:'clarify'})});assert.equal(clarifying.images.length,1);assert.equal(clarifying.action,'clarify');
});

test('stale, future, non-online, non-sale and cross-shop official facts cannot authorize an image',async t=>{
  const f=fixture(t);
  for(const extra of [{fetchedAt:new Date(at-300001).toISOString()},{fetchedAt:new Date(at+1).toISOString()},{fetchedAt:'invalid'},{source:'buyer-image'},{dataType:2},{status:0},{accountId:'other'},{nativeProductId:'200'}]){
    const result=await f.attach({evidence:[online(extra),chart()]});assert.equal(result.images,undefined);assert.equal(result.reply,answer().reply);assert.ok(result.imageUnavailable);
  }
  assert.equal(f.requests.length,0);
});

test('forged URLs and images absent from the authenticated detail gallery are not downloaded',async t=>{
  const f=fixture(t);
  for(const sourceUrl of ['https://mmbiz.qpic.cn/unrelated/0','http://mmbiz.qpic.cn/test/chart/0','https://mmbiz.qpic.cn.evil.test/x','https://127.0.0.1/x','https://user:secret@mmbiz.qpic.cn/x','https://mmbiz.qpic.cn:444/x','data:image/png;base64,AA==']){
    const value=chart({sizeChart:{available:true,imageUrls:[sourceUrl]}}),result=await f.attach({result:answer({sources:[value]}),evidence:[online(),value]});assert.equal(result.images,undefined,sourceUrl);assert.equal(result.reply,answer().reply);
  }
  const notClear=chart({sizeChart:{available:false,imageUrls:[url]}});assert.equal((await f.attach({evidence:[online(),notClear]})).images,undefined);
  assert.equal(f.requests.length,0);
});

test('an unknown or conflicting chart source never sends another products image',async t=>{
  const f=fixture(t),other=chart({id:'other-chart',nativeProductId:'200'});
  const result=await f.attach({result:answer({sources:[chart(),other]}),evidence:[online(),chart(),online({nativeProductId:'200'}),other]});assert.equal(result.images,undefined);assert.equal(f.requests.length,0);
  const mismatch=chart({accountId:'other'});assert.equal((await f.attach({evidence:[online(),mismatch]})).images,undefined);
  const galleryConflict=await f.attach({evidence:[online(),online({detailImages:[]}),chart()]});assert.equal(galleryConflict.images,undefined);
});

test('download failures, fake images, incorrect MIME and redirects keep the usable text answer',async t=>{
  const cases=[()=>{throw Error('offline');},()=>response('<html>fake</html>'),()=>response(Buffer.from('89504e470d0a1a0a'+'00'.repeat(20),'hex')),()=>new Response(png,{headers:{'content-type':'image/jpeg'}}),()=>new Response(png,{headers:{'content-type':'text/html'}}),()=>new Response(null,{status:302,headers:{location:'https://evil.test/image'}}),()=>response(png,{status:404})];
  for(const fetchImpl of cases){const f=fixture(t,{fetchImpl}),result=await f.attach();assert.equal(result.reply,answer().reply);assert.equal(result.action,'answer');assert.ok(result.imageUnavailable);assert.equal(result.images,undefined);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM official_chart_images').get().n,0);}
});

test('declared and streamed oversized images are rejected at the eight MiB boundary',async t=>{
  for(const fetchImpl of [()=>new Response(png,{headers:{'content-type':'image/png','content-length':String(8*1024*1024+1)}}),()=>new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(8*1024*1024));controller.enqueue(new Uint8Array(1));controller.close();}}),{headers:{'content-type':'image/png'}})]){
    const f=fixture(t,{fetchImpl}),result=await f.attach();assert.equal(result.images,undefined);assert.equal(result.reply,answer().reply);assert.ok(result.imageUnavailable);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chat_images').get().n,0);
  }
});

test('freshness is checked again after download and a full attachment budget preserves existing media',async t=>{
  let f;f=fixture(t,{fetchImpl:()=>{f.setTime(at+300001);return response();}});
  const result=await f.attach();assert.equal(result.images,undefined);assert.equal(result.reply,answer().reply);
  const other=fixture(t),images=Array.from({length:4},(_,i)=>({id:'existing-'+i})),full=await other.attach({result:answer({images})});assert.deepEqual(full.images,images);assert.equal(other.requests.length,0);
});

test('delivery refreshes a mapped product once per group and leaves ordinary assets unchanged',async t=>{
  const f=fixture(t),a=await f.attach(),otherChart=chart({id:'second-chart'}),b=await f.attach({result:answer({sources:[otherChart]}),evidence:[online(),otherChart]});
  const ordinary=f.chatMedia.saveBytes({name:'普通图片',kind:'image'},png);
  assert.equal(await f.service.validateForDelivery([a.images[0].id,b.images[0].id,ordinary.id],'shop'),true);assert.deepEqual(f.reads,[{aid:'shop',pid:'100'}]);
  assert.equal(await f.service.validateForDelivery([ordinary.id,'unknown-normal-asset'],'other'),true);assert.equal(f.service.canDeliverImage(ordinary.id,'other'),true);assert.equal(f.reads.length,1);
  assert.equal(await f.service.validateForDelivery([a.images[0].id],'other'),false);assert.equal(f.reads.length,1);assert.equal(f.service.canDeliverImage(a.images[0].id,'other'),false);
});

test('removed, changed, cross-shop or stale live product galleries block official image delivery',async t=>{
  const base={accountId:'shop',id:'100',status:5,officialProductEvidence:online()};
  for(const product of [{...base,status:0},{...base,id:'200'},{...base,accountId:'other'},{...base,officialProductEvidence:online({detailImages:[]})},{...base,officialProductEvidence:online({accountId:'other'})},{...base,officialProductEvidence:online({fetchedAt:new Date(at-300001).toISOString()})},{...base,isCurrent:()=>false},null]){
    const f=fixture(t,{readProduct:()=>product}),attached=await f.attach();assert.equal(await f.service.validateForDelivery([attached.images[0].id],'shop'),false);
  }
  const f=fixture(t,{readProduct:()=>{throw Error('offline');}}),attached=await f.attach();assert.equal(await f.service.validateForDelivery([attached.images[0].id],'shop'),false);
});

test('synchronous delivery checks observe immediate unlisting and deleted product rows',async t=>{
  const f=fixture(t),result=await f.attach(),id=result.images[0].id;assert.equal(f.service.canDeliverImage(id,'shop'),true);
  f.db.prepare('UPDATE wechat_products SET status=0').run();assert.equal(f.service.canDeliverImage(id,'shop'),false);assert.equal(await f.service.validateForDelivery([id],'shop'),false);
  f.db.prepare('DELETE FROM wechat_products').run();assert.equal(f.service.canDeliverImage(id,'shop'),false);
});

test('a clearly identified chart may come from authenticated main or SKU image candidates',async t=>{
  const mainUrl='https://mmbiz.qpic.cn/test/main-chart/0',official=online({detailImages:[],chartImageCandidates:[mainUrl]}),identified=chart({sizeChart:{available:true,imageUrls:[mainUrl]}});
  const f=fixture(t,{readProduct:()=>({id:'100',accountId:'shop',status:5,officialProductEvidence:official})});
  const result=await f.attach({result:answer({sources:[identified]}),evidence:[official,identified]});assert.equal(result.images.length,1);assert.equal(f.requests[0][0],mainUrl);assert.equal(await f.service.validateForDelivery([result.images[0].id],'shop'),true);
  const g=fixture(t);assert.equal((await g.attach({evidence:[official,chart()]})).images,undefined);assert.equal(g.requests.length,0);
});
