import test from'node:test';
import assert from'node:assert/strict';
import {createOfficialAccessoryScan}from'../server/official-accessory-scan.mjs';

const at='2026-11-30T07:45:00.000Z',approvedAt='2026-11-30T07:30:00.000Z';
const policy=()=>({version:1,enabled:true,approvedBy:'owner',approvedAt,accountIds:['shop-a'],attachedIncluded:true,separateIncluded:false,excludedItems:['项链']});
const request=()=>({question:'这款随货包含围巾吗',accountId:'shop-a',officialProduct:{accountId:'shop-a',nativeProductId:'10001',status:5,title:'合成外套'},
  evidence:[{id:'official',source:'wechat-official-online-product',accountId:'shop-a',nativeProductId:'10001',status:5,dataType:1,fetchedAt:at,attrs:[],description:'',
    detailImages:Array.from({length:11},(_,i)=>`https://mmecimage.cn/detail-${i+1}.png`),chartImageCandidates:Array.from({length:6},(_,i)=>`https://mmecimage.cn/head-${i+1}.png`)}]});
const attached=(extra={})=>({item:'围巾',relation:'attached-to-garment',confidence:'high',imageIndex:1,description:'围巾通过纽扣固定在外套衣领上。',...extra});
function fixture(value={claims:[],warnings:[],observations:[attached()]}){
  const calls=[];
  const service=createOfficialAccessoryScan({clock:()=>Date.parse(at),getKey:()=> 'synthetic-key',fetchImpl:async(url,options)=>{
    calls.push(JSON.parse(options.body));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:50}});
  }});return {...service,calls};
}

test('approved same-shop policy enables physical observations without increasing eight-image budget or leaking raw warnings',async()=>{
  const f=fixture({claims:[],warnings:['模特只是风格展示，围巾不送'],observations:[attached()]}),result=await f.enrich({...request(),accessoryPolicy:policy()}),source=result.at(-1);
  assert.deepEqual(source.observations,[attached()]);assert.deepEqual(source.observationPolicy,{version:1,accountId:'shop-a',approvedBy:'owner',approvedAt});
  assert.equal(source.claims.length,0);assert.equal(f.calls.length,1);assert.equal(f.calls[0].messages[1].content.filter(x=>x.type==='image_url').length,8);
  assert.equal(source.scan.scannedCount,8);assert.equal(source.scan.total,17);assert.equal(source.scan.truncated,true);
  assert.equal(JSON.stringify(source).includes('模特只是风格展示，围巾不送'),false);assert.match(f.calls[0].messages[0].content,/attached-to-garment/);await f.close();
});

test('missing or invalid policies discard unsolicited observations and do not request visual relationship inference',async()=>{
  const f=fixture();
  for(const accessoryPolicy of [undefined,{...policy(),enabled:false},{...policy(),version:2},{...policy(),accountIds:['other-shop']},{...policy(),approvedBy:'model'},{...policy(),approvedAt:'2026-11-30T07:46:00Z'},{...policy(),attachedIncluded:false}]){
    const result=await f.enrich({...request(),accessoryPolicy}),source=result.at(-1);
    assert.equal(Object.hasOwn(source,'observations'),false);assert.equal(Object.hasOwn(source,'observationPolicy'),false);
  }
  assert.equal(f.calls.length,1);assert.doesNotMatch(f.calls[0].messages[0].content,/attached-to-garment/);await f.close();
});

test('policy identity and approval version isolate cached observations from ordinary OCR requests',async()=>{
  const f=fixture(),first=await f.enrich({...request(),accessoryPolicy:policy()});assert.equal(first.at(-1).cached,false);
  const plain=await f.enrich(request());assert.equal(Object.hasOwn(plain.at(-1),'observations'),false);assert.equal(f.calls.length,2);
  const cached=await f.enrich({...request(),accessoryPolicy:policy()});assert.equal(cached.at(-1).cached,true);assert.equal(cached.at(-1).observations.length,1);assert.equal(f.calls.length,2);
  const next={...policy(),approvedAt:'2026-11-30T07:31:00Z'},changed=await f.enrich({...request(),accessoryPolicy:next});
  assert.equal(changed.at(-1).cached,false);assert.equal(changed.at(-1).observationPolicy.approvedAt,next.approvedAt);assert.equal(f.calls.length,3);await f.close();
});

test('uncertainty, body-wearing, unseen attachment and inferred shipment claims never become visual observations',async()=>{
  const invalid=[attached({confidence:'low'}),attached({relation:'uncertain'}),attached({imageIndex:9}),attached({item:'腰带'}),attached({item:'米色围巾'}),
    attached({description:'围巾戴在模特脖子上。'}),attached({description:'围巾搭在衣服肩部。'}),attached({description:'围巾可能通过纽扣连接在衣服上。'}),
    attached({description:'围巾看起来通过纽扣连接在衣服上。'}),attached({description:'围巾并非连接在衣领上。'}),attached({description:'The scarf may be tied to the collar.'}),
    attached({description:'未看到围巾与衣领的连接位置。'}),attached({description:'围巾扣在衣服领口上，所以会随货赠送。'}),
    attached({relation:'separate-from-garment',description:'没有看到围巾连接在衣服上。'}),attached({relation:'separate-from-garment',description:'围巾没有单独摆放，而是扣在外套衣领上。'})];
  for(const observation of invalid){const f=fixture({claims:[],warnings:[],observations:[observation]}),result=await f.enrich({...request(),accessoryPolicy:policy()});assert.deepEqual(result.at(-1).observations,[],JSON.stringify(observation));await f.close();}
});

test('clear separate placement is an observation without an inferred non-gift claim',async()=>{
  const observation=attached({relation:'separate-from-garment',description:'围巾单独平铺在外套旁边的桌面上。'}),f=fixture({claims:[],warnings:[],observations:[observation]}),result=await f.enrich({...request(),accessoryPolicy:policy()}),source=result.at(-1);
  assert.deepEqual(source.observations,[observation]);assert.equal(source.claims.length,0);assert.doesNotMatch(source.body,/不送围巾|不附送围巾|明确不含围巾/);await f.close();
});

test('visual observation support preserves explicit OCR-claim validation',async()=>{
  const f=fixture({claims:[{item:'围巾',included:true,quote:'发货清单：包含围巾',imageIndex:1},{item:'围巾',included:false,quote:'模特戴着围巾',imageIndex:2}],warnings:[],observations:[attached()]});
  const result=await f.enrich({...request(),accessoryPolicy:policy()});assert.equal(result.at(-1).claims.length,1);assert.equal(result.at(-1).claims[0].included,true);assert.equal(result.at(-1).observations.length,1);await f.close();
});
