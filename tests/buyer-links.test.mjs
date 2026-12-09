import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {inspectBuyerLinks,matchVerifiedWechatProduct,rememberVerifiedWechatLink} from '../server/buyer-links.mjs';

const externalA='3844134842031800432',externalB='3844134842031800499';
const nativeA='10001797963132',nativeB='10001797963139';
const productLink=id=>'https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id='+id;
const stamp='2026-11-26T07:00:00.000Z';
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const product=(id,title,sku,externalId=null,status='active')=>db.prepare('INSERT INTO products(id,title,category,sku,status,created_at,updated_at,doudian_id) VALUES (?,?,?,?,?,?,?,?)').run(id,title,'外套',sku,status,stamp,stamp,externalId);
  product('p-a','49763 假两件棉服','49763',externalA);product('p-b','49889 连帽外套','49889',externalB);product('p-old','旧款外套','OLD',null,'archived');
  for(const [id,platform]of [['wx-a','wechat'],['wx-b','wechat'],['dy-a','douyin']])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,platform,id,'','',stamp,stamp);
  const catalog=(aid,pid,title,sku)=>db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?) ON CONFLICT(account_id,product_id) DO UPDATE SET title=excluded.title,sku=excluded.sku').run(aid,pid,title,sku,'',5,stamp);
  const inspect=(text,accountId='wx-a')=>inspectBuyerLinks({db,text,accountId});
  let sequence=0;
  function mapping({aid='wx-a',pid='p-a',native=nativeA,status='approved',knowledgeStatus='approved',route=null,actions}={}){
    const id='mapping-'+(++sequence),batch='batch-'+sequence,kid='knowledge-'+sequence;
    db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(kid,pid,'已核对卡片关联','实际商品的资料。','训练问答',knowledgeStatus,stamp,stamp);
    db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(kid,aid);
    db.prepare('INSERT INTO training_batches VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(batch,'fixture.json','wechat',aid,pid,batch,1,1,0,0,stamp);
    db.prepare('INSERT INTO training_samples VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,batch,aid,pid,'看看商品','商品资料','',status,route,id,kid,stamp,stamp);
    db.prepare('INSERT INTO training_sample_actions VALUES (?,?)').run(id,actions??JSON.stringify([{type:'product',id:native}]));
    return {id,kid};
  }
  return {db,product,catalog,inspect,mapping};
}

test('pasted long product URLs resolve local identities with exact string precision and no fetching',t=>{
  const f=fixture(t),link=productLink(externalA),result=f.inspect('看看这件：'+link+'，它的面料是什么？');
  assert.equal(result.hasLinks,true);assert.deepEqual(result.productMatch,{status:'matched',productId:'p-a',title:'49763 假两件棉服'});
  assert.equal(result.links[0].productId,externalA);assert.equal(typeof result.links[0].productId,'string');assert.equal(result.links[0].matchedProductId,'p-a');
  assert.equal(f.inspect(link+' '+link).links.length,1);
  assert.equal(f.inspect(productLink(externalB)).productMatch.productId,'p-b');
  assert.equal(f.inspect('你好，还在吗？').hasLinks,false);assert.equal(f.inspect('你好，还在吗？').productMatch,null);
});

test('unreadable, spoofed, credential-bearing and local URLs do not become product evidence',t=>{
  const f=fixture(t);
  const unsafe=[
    'https://haohuo.jinritemai.com.evil.example/ecommerce/trade/detail/index.html?id='+externalA,
    'https://user:secret@haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id='+externalA,
    'https://haohuo.jinritemai.com:444/ecommerce/trade/detail/index.html?id='+externalA,
    'http://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id='+externalA,
    'https://127.0.0.1/private?product_id='+externalA,'http://[::1]','https://localhost/private','https://[invalid]'
  ];
  for(const url of unsafe){const result=f.inspect(url);assert.equal(result.hasLinks,true,url);assert.equal(result.links.some(link=>link.status==='matched'),false,url);assert.equal(result.productMatch.status,'unreadable-link',url);assert.equal(JSON.stringify(result).includes('secret@'),false);}
});

test('additional unresolved links and conflicting explicit text stop inheriting any old product',t=>{
  const f=fixture(t);
  for(const text of [productLink(externalA)+' '+productLink(externalB),productLink(externalA)+' https://v.douyin.com/opaque/',productLink(externalA)+' https://example.com/article',productLink(externalA)+' 款号49889',productLink(externalA)+' 商品ID 123'])assert.equal(f.inspect(text).productMatch.status,'ambiguous',text);
  assert.equal(f.inspect(productLink(externalA)+' 款号49763').productMatch.productId,'p-a');
  assert.equal(f.inspect(productLink(externalA)+'&id='+externalB).productMatch.status,'unreadable-link');
});

test('opaque native links and pasted URLs from other channels remain unresolved rather than using query digits',t=>{
  const f=fixture(t);
  for(const link of ['https://store.weixin.qq.com/shop/a/opaque?id='+nativeA,'https://wxaurl.cn/opaque','https://v.douyin.com/opaque/','https://v.kuaishou.com/opaque','https://xhslink.com/opaque','https://b2b.baidu.com/land?id='+externalA]){
    const result=f.inspect(link);assert.equal(result.productMatch.status,'unreadable-link');assert.equal(result.links[0].status,'unresolved');assert.equal(result.links[0].productId,undefined);
  }
  const www=f.inspect('看看 WWW.XIAOHONGSHU.COM/goods/123');assert.equal(www.hasLinks,true);assert.equal(www.links[0].platform,'xiaohongshu');
});

test('verified WeChat cards use exact unique SKU or full title, preserving ambiguous identities',t=>{
  const f=fixture(t),match=options=>matchVerifiedWechatProduct(f.db,{accountId:'wx-a',nativeProductId:nativeA,...options});
  f.catalog('wx-a',nativeA,'官方商品标题','49763');assert.equal(match({}).productId,'p-a');
  f.catalog('wx-a',nativeA,'49889 连帽外套','');assert.equal(match({}).productId,'p-b');
  f.catalog('wx-a',nativeA,'49889 连帽外套 类似款','');assert.equal(match({}).status,'unmatched');
  f.product('p-duplicate','同款号另一商品','49763');f.catalog('wx-a',nativeA,'49763 假两件棉服','49763');assert.equal(match({}).status,'ambiguous');
  const card={type:'product',id:nativeA,accountId:'wx-a',title:'49889 连帽外套',sku:'49889'};assert.equal(match({verifiedCard:card}).productId,'p-b');
  assert.equal(match({verifiedCard:{...card,id:Number(nativeA)}}).status,'unmatched');
  assert.equal(match({verifiedCard:{...card,accountId:'wx-b'}}).status,'unmatched');
  assert.equal(match({verifiedCard:{...card,type:'order'}}).status,'unmatched');
});

test('approved native card training is shop-specific and takes priority, conflicts remain ambiguous',t=>{
  const f=fixture(t),match=aid=>matchVerifiedWechatProduct(f.db,{accountId:aid,nativeProductId:nativeA});
  f.catalog('wx-a',nativeA,'49889 连帽外套','49889');f.mapping();f.mapping({aid:'wx-b',pid:'p-b'});
  assert.equal(match('wx-a').productId,'p-a');assert.equal(match('wx-b').productId,'p-b');assert.equal(match('dy-a').status,'unmatched');assert.equal(match(null).status,'unmatched');
  f.mapping({pid:'p-b'});assert.equal(match('wx-a').status,'ambiguous');
  assert.equal(matchVerifiedWechatProduct(f.db,{accountId:'wx-a',nativeProductId:Number(nativeA)}).status,'unmatched');
});

test('draft, routed, archived, malformed or cross-scoped training cannot establish an identity',t=>{
  const f=fixture(t),match=()=>matchVerifiedWechatProduct(f.db,{accountId:'wx-a',nativeProductId:nativeA});
  f.mapping({status:'draft'});f.mapping({knowledgeStatus:'draft'});f.mapping({route:'handoff'});f.mapping({pid:'p-old'});f.mapping({actions:'not-json'});f.mapping({actions:'[1,"bad",null]'});
  const valid=f.mapping({knowledgeStatus:'approved'});f.db.prepare('UPDATE knowledge_accounts SET account_id=? WHERE knowledge_id=?').run('wx-b',valid.kid);
  assert.equal(match().status,'unmatched');
  const other=f.mapping();assert.equal(match().productId,'p-a');f.db.prepare("UPDATE knowledge SET status='archived' WHERE id=?").run(other.kid);assert.equal(match().status,'unmatched');
});

test('official opaque URL mappings are exact, hash-insensitive and isolated by merchant account',t=>{
  const f=fixture(t),url='https://store.weixin.qq.com/shop/a/opaque-token?scene=buyer';
  f.catalog('wx-a',nativeA,'棉服','49763');f.catalog('wx-b',nativeA,'外套','49889');
  assert.equal(rememberVerifiedWechatLink(f.db,{accountId:'wx-a',nativeProductId:nativeA,url}),true);
  assert.equal(f.inspect(url+'#detail').productMatch.productId,'p-a');assert.equal(f.inspect(url,'wx-b').productMatch.status,'unreadable-link');
  assert.equal(f.inspect(url+'&utm_source=other').productMatch.status,'unreadable-link');
  assert.equal(rememberVerifiedWechatLink(f.db,{accountId:'wx-b',nativeProductId:nativeA,url}),true);assert.equal(f.inspect(url,'wx-b').productMatch.productId,'p-b');
  f.catalog('wx-a',nativeB,'外套','49889');assert.equal(rememberVerifiedWechatLink(f.db,{accountId:'wx-a',nativeProductId:nativeB,url}),false);assert.equal(f.inspect(url).productMatch.productId,'p-a');
  f.db.prepare("UPDATE products SET status='archived' WHERE id='p-a'").run();assert.equal(f.inspect(url).productMatch.status,'unreadable-link');
});

test('arbitrary URLs, cross-channel accounts and uncached products cannot seed a verified URL mapping',t=>{
  const f=fixture(t),url='https://store.weixin.qq.com/shop/a/opaque';f.catalog('wx-a',nativeA,'棉服','49763');
  for(const changes of [{url:'https://evil.example/shop/a/opaque'},{url:'https://store.weixin.qq.com.evil.example/shop/a/opaque'},{url:'https://user:secret@store.weixin.qq.com/shop/a/opaque'},{url:'https://store.weixin.qq.com:444/shop/a/opaque'},{url:'http://store.weixin.qq.com/shop/a/opaque'},{accountId:'dy-a'},{accountId:'wx-b'},{nativeProductId:nativeB},{nativeProductId:Number(nativeA)}])assert.equal(rememberVerifiedWechatLink(f.db,{accountId:'wx-a',nativeProductId:nativeA,url,...changes}),false);
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='wechat_verified_product_links'").get(),undefined);
});

test('link analysis is bounded and signals omitted references instead of pretending coverage is complete',t=>{
  const f=fixture(t),many=Array.from({length:8},(_,i)=>'https://example.com/'+i).join(' '),result=f.inspect(many);
  assert.equal(result.links.length,5);assert.equal(result.truncated,true);assert.equal(result.productMatch.status,'ambiguous');
  const long=f.inspect('https://example.com/'+('a'.repeat(3000)));assert.equal(long.links[0].status,'unsupported');assert.ok(long.links[0].url.length<=MAX_URL_FOR_TEST);
});
const MAX_URL_FOR_TEST=2048;
