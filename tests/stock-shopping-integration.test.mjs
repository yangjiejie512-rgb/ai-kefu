import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const query='有什么发货快的冬季款吗';
const readyIds=['410001','410002','410003'];
const excluded={summer:'410004',presale:'410005',soldOut:'410006',unavailable:'410007',offSale:'410008',foreign:'990001'};
const photo=id=>'https://mmecimage.cn/stock-shopping-fixture/'+id+'.png';
const sku=(id,size='M',stockType=0)=>({sku_id:id,status:5,stock_num:99,
  sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码大小',attr_value:size}],sku_deliver_info:{stock_type:stockType}});
const product=(id,title,{size='M',season='冬季',stockType=0}={})=>({product_id:id,title,status:5,spu_code:'READY-'+id,
  head_imgs:[photo(id)],attrs:[{attr_key:'适用季节',attr_value:season}],desc_info:{desc:'款式及规格以商品页面为准。',imgs:[]},
  size_chart:{enable:false},deliver_method:0,spu_deliver_info:{is_spu_range:0},skus:[sku(id+'1',size,stockType)]});

// No real store, credential, model or buyer is used. Official API callbacks,
// fresh ordinary inventory reads, preflight and multipart sends are intercepted.
async function fixture(t,{extraReady=false,additionalReady=0}={}){
  let saved={},serial=0;const calls=[],sent=[],attempts=[],modelCalls=[],unexpected=[];
  const products=new Map([
    product(readyIds[0],'冬季加厚休闲外套甲',{size:'5XL'}),product(readyIds[1],'冬季加厚保暖外套乙'),
    product(readyIds[2],'冬季加厚宽松外套丙',{size:'5XL'}),product(excluded.summer,'夏季轻薄短袖上衣',{season:'夏季'}),
    product(excluded.presale,'冬季加厚预售外套',{stockType:1}),product(excluded.soldOut,'冬季加厚售罄外套'),
    product(excluded.unavailable,'冬季加厚缓存旧库存外套'),product(excluded.offSale,'冬季加厚已下架外套'),
  ].map(value=>[value.product_id,value]));
  if(extraReady)products.set('410009',product('410009','冬季加厚针织外套丁'));
  for(let index=0;index<additionalReady;index++){
    const id=String(410010+index);products.set(id,product(id,'冬季加厚休闲外套备选'+index));
  }
  const state={products,stock:new Map([...products.values()].map(value=>[value.product_id,new Map(value.skus.map(s=>[s.sku_id,8]))])),
    unavailable:new Set([excluded.unavailable]),failProductId:null,failedOnce:false};
  state.stock.get(excluded.soldOut).set(excluded.soldOut+'1',0);
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-stock-shopping-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path,body});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-stock-shopping-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[...products.keys()],next_key:'',total_num:products.size});
      if(path==='/channels/ec/product/get'){
        assert.equal(body.data_type,1);assert.ok(products.has(body.product_id),'A different shop product must never enter an own-shop read');
        return Response.json({errcode:0,product:structuredClone(products.get(body.product_id))});
      }
      if(path==='/channels/ec/product/stock/batchget'){
        assert.equal(body.stock_type,0);assert.equal(body.product_id.length,1);
        const id=body.product_id[0];assert.ok(products.has(id));
        if(state.unavailable.has(id))return Response.json({errcode:48001,errmsg:'synthetic inventory permission unavailable'});
        return Response.json({errcode:0,data:{spu_stock_list:[{product_id:id,sku_stock:products.get(id).skus.map(value=>({sku_id:value.sku_id,
          normal_stock_num:state.stock.get(id).get(value.sku_id),total_stock_num:9999}))}]}});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/ready-'+body.product_id});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/commkf/sendmsg'){
        attempts.push(body);assert.ok(['text','product_share'].includes(body.msg_type));
        if(body.msg_type==='product_share'&&body.product_share.product_id===state.failProductId&&!state.failedOnce){
          state.failedOnce=true;return Response.json({errcode:-1,errmsg:'synthetic temporary delivery failure'});
        }
        sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-stock-shopping-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        modelCalls.push(body);assert.fail('Stock discovery must use scoped official inventory, not a paid text or image model');
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated stock-shopping request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);assert.equal(modelCalls.length,0);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(value===undefined?{}:{body:JSON.stringify(value)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const {id:aid}=await request('/accounts','POST',{name:'合成现货多商品隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});
  await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticStockShoppingSecret2026',relayUrl:'https://callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  app.wechat.catalog.start(aid);await app.wechat.catalog.wait(aid);assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');
  // A cached on-sale row remains, but its current native status has changed.
  products.get(excluded.offSale).status=11;
  const {id:otherAid}=await request('/accounts','POST',{name:'另一隔离店',platform:'wechat'});
  app.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(otherAid,excluded.foreign,'冬季加厚其他店现货外套','FOREIGN',photo(excluded.foreign),5,now());
  app.db.prepare('UPDATE wechat_products SET updated_at=? WHERE account_id=? AND product_id=?').run('2020-01-01T00:00:00.000Z',aid,excluded.unavailable);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=text=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_stock_shopping',FromUserName:'synthetic_stock_shopping_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-stock-shopping-in-'+(++serial),msg_type:'text',text:{content:text}});return cid();
  };
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const prepare=async(text=query)=>{ingest(text);await app.wechat.generate(cid());return latest();};
  const generate=async(text=query)=>{await prepare(text);await app.wechat.sync();return latest();};
  const outbox=()=>app.db.prepare('SELECT * FROM wechat_outbox WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1').get(cid());
  const stockReads=()=>calls.filter(value=>value.path==='/channels/ec/product/stock/batchget');
  return {...app,aid,otherAid,state,calls,sent,attempts,modelCalls,request,cid,ingest,latest,prepare,generate,outbox,stockReads};
}

function assertReadyCards(f,reply,expected=readyIds){
  assert.equal(reply.meta.mode,'stock-shopping',reply.body);assert.equal(reply.meta.action,'answer',reply.body);assert.equal(reply.meta.delivery,'sent');
  assert.equal(reply.meta.productCard,undefined,'Multiple recommendations have no ambiguous primary-card alias');
  assert.equal(reply.meta.stockRecommendation.verified,true);assert.equal(reply.meta.productCards.length,expected.length);
  const ids=reply.meta.productCards.map(value=>value.id);assert.equal(new Set(ids).size,ids.length);assert.deepEqual([...ids].sort(),[...expected].sort());
  assert.ok(reply.meta.productCards.every(value=>value.accountId===f.aid&&value.status===5));
  assert.deepEqual(reply.meta.stockRecommendation.items.map(value=>value.nativeProductId),ids);
  const cards=f.sent.filter(value=>value.msg_type==='product_share');assert.deepEqual(cards.map(value=>value.product_share.product_id),ids);
  assert.equal(f.sent.filter(value=>value.msg_type==='text').length,1);
  assert.ok(expected.every(id=>f.stockReads().some(value=>value.body.product_id.includes(id))));
  assert.doesNotMatch(reply.body,/明天(?:一定|必定|肯定|保证)|保证明天|仓库(?:有货|现货|库存充足)|下单(?:马上|立即|就)发/);
}

test('the exact fast-dispatch winter discovery query verifies live ordinary stock and actually sends three different cards',async t=>{
  const f=await fixture(t);assertReadyCards(f,await f.generate());
  assert.ok(f.sent.every(value=>value.open_id==='synthetic_stock_shopping_buyer'));
});

test('a larger eligible catalog sends four matching cards with one explanation inside the WeChat five-message batch',async t=>{
  const f=await fixture(t,{extraReady:true}),reply=await f.generate(),ids=reply.meta.productCards.map(value=>value.id);
  assert.equal(ids.length,4);assert.ok(ids.every(id=>[...readyIds,'410009'].includes(id)));assertReadyCards(f,reply,ids);
  assert.equal(f.sent.length,5,'The batch has one explanation and four verified product cards');
});

test('repeating the same request rotates through other verified matches without repeating the delivered batch',async t=>{
  const f=await fixture(t,{extraReady:true,additionalReady:8}),first=await f.generate(),firstIds=first.meta.productCards.map(card=>card.id);
  assert.equal(firstIds.length,4);assertReadyCards(f,first,firstIds);
  const before=f.sent.length,second=await f.generate(query),secondIds=second.meta.productCards.map(card=>card.id);
  assert.equal(second.meta.delivery,'sent');assert.equal(secondIds.length,4);
  assert.ok(secondIds.every(id=>!firstIds.includes(id)),'Equivalent repeated requests should prefer unseen qualified products');
  assert.deepEqual(f.sent.slice(before).filter(part=>part.msg_type==='product_share').map(part=>part.product_share.product_id),secondIds);
  assert.equal(f.sent.slice(before).length,5);assert.ok(second.meta.stockRecommendation.items.every(item=>item.proof.accountId===f.aid));
});

test('a request for many cards sends only the single product whose current stock actually qualifies',async t=>{
  const f=await fixture(t,{extraReady:true});
  for(const [id,rows]of f.state.stock)if(id!==readyIds[0])for(const key of rows.keys())rows.set(key,0);
  const reply=await f.generate('推荐八款冬季现货');assertReadyCards(f,reply,[readyIds[0]]);
  assert.equal(f.sent.length,2,'One explanation plus one real match; there are no filler cards');
});

test('a clear 5XL requirement includes only winter items with positive ordinary ready stock for that exact size',async t=>{
  const f=await fixture(t),reply=await f.generate('有什么发货快的冬季款，5XL还有现货的');
  assertReadyCards(f,reply,[readyIds[0],readyIds[2]]);assert.equal(reply.meta.stockRecommendation.intent.size.value,'5XL');
  assert.ok(reply.meta.stockRecommendation.items.every(item=>item.matchingSkuIds.length===1));
});

test('the reported 5 degree temperature query recommends current winter stock instead of misreading it as a clothing size',async t=>{
  const f=await fixture(t),reply=await f.generate('有哪些是现货要5°穿的');assertReadyCards(f,reply);
  assert.equal(reply.meta.stockRecommendation.intent.temperatureC,5);
  assert.equal(reply.meta.stockRecommendation.intent.size,null,'Temperature does not create a buyer size requirement');
  assert.doesNotMatch(reply.body,/您要的\s*5XL|按\s*5XL\s*筛选|5码.{0,12}还是|是指.*尺码|哪种尺码/);
  assert.doesNotMatch(reply.body,/保证.{0,12}(?:5|五).{0,4}(?:度|℃)|(?:5|五).{0,4}(?:度|℃).{0,8}(?:一定|绝对|保证)/);
});

test('bare 5码 asks which size system the buyer means and sends no arbitrary size recommendation',async t=>{
  const f=await fixture(t),before=f.stockReads().length,reply=await f.generate('有哪些现货冬季款，要5码穿的');
  assert.equal(reply.meta.mode,'stock-shopping');assert.equal(reply.meta.action,'clarify');assert.equal(reply.meta.delivery,'sent');
  assert.match(reply.body,/5XL|5码/);assert.match(reply.body,/是指|哪种|确认|意思/);
  assert.equal(f.sent.some(value=>value.msg_type==='product_share'),false);assert.equal(f.stockReads().length,before);
});

test('sale status, summer season, pre-sale and stale positive product snapshots do not become ready-stock winter recommendations',async t=>{
  const f=await fixture(t),reply=await f.generate();assertReadyCards(f,reply);
  const references=JSON.stringify(reply.meta.stockRecommendation.items);
  for(const id of Object.values(excluded))assert.ok(!references.includes(id),'Excluded product '+id+' must not be recommended');
  assert.equal(f.calls.some(value=>value.path==='/channels/ec/product/get'&&value.body.product_id===excluded.foreign),false);
  assert.ok(f.state.products.get(excluded.unavailable).skus[0].stock_num>0,'Misleading cached product quantity remains positive');
});

test('a cached positive quantity with an unavailable live stock API is not used when no other product qualifies',async t=>{
  const f=await fixture(t);
  for(const [id,rows]of f.state.stock)if(id!==excluded.unavailable)for(const key of rows.keys())rows.set(key,0);
  const reply=await f.generate();assert.equal(reply.meta.action,'clarify');assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);
  assert.ok(f.stockReads().some(value=>value.body.product_id.includes(excluded.unavailable)));
});

test('inventory alone can support alternatives for tomorrow but never a guaranteed tomorrow dispatch promise',async t=>{
  const f=await fixture(t),reply=await f.generate('有哪些冬季款明天能发货');assertReadyCards(f,reply);
  assert.match(reply.body,/不能保证|无法保证|不代表|发货.*(?:订单|页面|时效)|实际.*(?:发货|出库)|明天.*(?:尚未确认|未确认|无法确认)/);
  assert.doesNotMatch(reply.body,/明天(?:可以|能(?!否)|会|必|一定|肯定).{0,12}发|保证.*明天.*发/);
});

test('unavailable current inventory for every candidate asks for preferences without sending cached stock cards',async t=>{
  const f=await fixture(t);for(const id of f.state.products.keys())f.state.unavailable.add(id);
  const reply=await f.generate();assert.equal(reply.meta.mode,'stock-shopping');assert.equal(reply.meta.action,'clarify');
  assert.equal(reply.meta.stockRecommendation.verified,false);assert.deepEqual(reply.meta.stockRecommendation.items,[]);
  assert.equal(f.sent.some(value=>value.msg_type==='product_share'),false);assert.match(reply.body,/没有核实|尚未核实|无法核实|暂时不能/);
});

for(const mutation of ['zero-stock','presale','off-sale'])test('a '+mutation+' change in the last selected item before delivery cancels every text and card part',async t=>{
  const f=await fixture(t,{extraReady:true}),prepared=await f.prepare();assert.equal(f.sent.length,0);assert.equal(prepared.meta.productCards.length,4);const id=prepared.meta.productCards.at(-1).id;
  if(mutation==='zero-stock')for(const key of f.state.stock.get(id).keys())f.state.stock.get(id).set(key,0);
  if(mutation==='presale')f.state.products.get(id).skus.forEach(value=>{value.sku_deliver_info.stock_type=1;});
  if(mutation==='off-sale')f.state.products.get(id).status=11;
  await f.wechat.sync();assert.equal(f.sent.length,0,'All selected items must pass before even the first prose part is sent');
  assert.ok(['cancelled','failed'].includes(f.latest().meta.delivery),JSON.stringify(f.latest().meta));
});

for(const attribute of ['color','size'])test('a changed SKU '+attribute+' with the same positive-stock ID cancels the stale specification text before any send',async t=>{
  const f=await fixture(t,{extraReady:true}),prepared=await f.prepare(),id=prepared.meta.productCards.at(-1).id;
  const value=f.state.products.get(id).skus[0],skuId=value.sku_id,quantity=f.state.stock.get(id).get(skuId);
  assert.ok(quantity>0);assert.equal(f.sent.length,0);
  if(attribute==='color')value.sku_attrs.find(attr=>attr.attr_key==='颜色分类').attr_value='白色';
  else value.sku_attrs.find(attr=>attr.attr_key==='尺码大小').attr_value='XS';
  assert.equal(value.sku_id,skuId);assert.equal(f.state.stock.get(id).get(skuId),quantity,'Only SKU labels changed; its ID and live quantity remain valid');
  await f.wechat.sync();assert.equal(f.sent.length,0,'Old color/size labels cannot be sent merely because the SKU ID still has stock');
  assert.ok(['cancelled','failed'].includes(f.latest().meta.delivery),JSON.stringify(f.latest().meta));
});

test('a foreign shop scope in one prepared card fails preflight before any prose or card is sent',async t=>{
  const f=await fixture(t,{extraReady:true});await f.prepare();const row=f.outbox(),payload=JSON.parse(row.payload);
  payload.productCards.at(-1).accountId=f.otherAid;
  f.db.prepare('UPDATE wechat_outbox SET payload=? WHERE id=?').run(JSON.stringify(payload),row.id);
  await f.wechat.sync();assert.equal(f.sent.length,0);assert.ok(['cancelled','failed'].includes(f.latest().meta.delivery));
});

test('a transient second-card failure retries only unsent cards and ignores later stock changes to the already delivered first card',async t=>{
  const f=await fixture(t,{extraReady:true}),prepared=await f.prepare(),ids=prepared.meta.productCards.map(value=>value.id);
  f.state.failProductId=ids[1];await f.wechat.sync();assert.equal(f.state.failedOnce,true);
  assert.deepEqual(f.sent.map(value=>value.msg_type==='product_share'?value.product_share.product_id:'text'),['text',ids[0]]);
  assert.equal(JSON.parse(f.outbox().payload).deliveredParts,2);
  f.state.products.get(ids[0]).status=11;for(const key of f.state.stock.get(ids[0]).keys())f.state.stock.get(ids[0]).set(key,0);
  const before=f.calls.length;f.db.prepare('UPDATE wechat_outbox SET retry_at=0 WHERE id=?').run(f.outbox().id);
  await f.wechat.sync();assert.equal(f.latest().meta.delivery,'sent');
  assert.deepEqual(f.sent.map(value=>value.msg_type==='product_share'?value.product_share.product_id:'text'),['text',...ids]);
  assert.equal(f.calls.slice(before).some(value=>value.path==='/channels/ec/product/get'&&value.body.product_id===ids[0]),false,
    'A successfully delivered card cannot block retries of remaining cards after it later sells out');
});

test('an ordinal follow-up identifies the first successfully sent item or asks for clarification without selecting another item',async t=>{
  const f=await fixture(t),first=await f.generate(),id=first.meta.productCards[0].id;
  const reply=await f.generate('第一款还有现货吗');
  assert.ok(['answer','clarify'].includes(reply.meta.action),reply.body);
  const official=(reply.meta.sources||[]).filter(value=>value.nativeProductId);
  assert.ok(official.every(value=>value.nativeProductId===id),'Ordinal reference cannot inherit another card from the batch');
  if(reply.meta.action==='answer')assert.ok(official.some(value=>value.nativeProductId===id));
});

test('an ambiguous this-item follow-up after three cards asks which one rather than choosing the last card',async t=>{
  const f=await fixture(t);await f.generate();const before=f.stockReads().length,reply=await f.generate('这款还有现货吗');
  assert.equal(reply.meta.action,'clarify',reply.body);assert.match(reply.body,/第几款|哪一款|哪款/);
  assert.ok(!(reply.meta.sources||[]).some(value=>value.nativeProductId));assert.equal(f.stockReads().length,before);
  assert.equal(reply.meta.productCard,undefined);
});
