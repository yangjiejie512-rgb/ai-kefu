import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const questions=['我想冬天买件外套，帮我推荐一下，我这边是东北，嘎嘎冷','有没有特别保暖的啊？？','有没有特别保暖的款啊',
  '我不想要这款，有没有其它的款推荐一下？','还有别的吗'];
const cold={season:'winter',warmth:'high',region:'东北',climate:'very-cold'};
const photo=id=>'https://mmecimage.cn/synthetic-cold-recommendation/'+id+'.jpg';
function product(id,style,{thin=false,titleOnly=false}={}){
  return {product_id:id,spu_code:style,title:style+' 冬季特别保暖外套',status:5,head_imgs:[photo(id)],
    attrs:titleOnly?[]:thin?[{attr_key:'适用季节',attr_value:'春秋'},{attr_key:'厚薄',attr_value:'薄款'},{attr_key:'面料',attr_value:'95%棉'}]
      :[{attr_key:'适用季节',attr_value:'冬季'},{attr_key:'厚薄',attr_value:'加厚'},{attr_key:'填充物',attr_value:'白鸭绒'},{attr_key:'含绒量',attr_value:'90%'},{attr_key:'充绒量',attr_value:'220g'}],
    desc_info:{desc:thin?'面料成分95%棉，春秋薄款。':titleOnly?'款式请看图片。':'冬季加厚款。填充物：白鸭绒。充绒量220g。',imgs:[]},
    size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},skus:[{sku_id:id+'1',status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]};
}
async function fixture(t){
  let secrets={},serial=0;const sent=[],reads=[],models=[];
  const values=[product('900001','02294',{thin:true}),product('900002','02294',{thin:true}),product('900003','02295',{titleOnly:true})];
  for(let index=0;index<5;index++)for(let alias=0;alias<2;alias++)values.push(product(String(901000+index*2+alias),'0339'+index));
  const products=new Map(values.map(value=>[value.product_id,value]));
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-cold-recommendation-model-key',wechatDebounceMs:1000000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-cold-recommendation-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[...products.keys()],next_key:'',total_num:products.size});
      if(path==='/channels/ec/product/get'){
        assert.equal(body.data_type,1);assert.ok(products.has(body.product_id));reads.push(body.product_id);return Response.json({errcode:0,product:structuredClone(products.get(body.product_id))});
      }
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-cold-out-'+sent.length});}
      if(url.hostname==='dashscope.aliyuncs.com'){
        const context=JSON.parse(body.messages[1].content);models.push(context);
        assert.equal(context.question,'这款保暖吗','A catalog recommendation must not become a paid explanation of the previous cotton garment');
        const source=context.knowledge.find(row=>row.source==='wechat-official-online-product')||context.knowledge[0];assert.ok(source);
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',
          reply:'这款详情标注冬季加厚和白鸭绒填充，体感还与温度和内搭有关。',sourceIds:[source.id],fixedReplyId:null,actionSourceId:null})}}]});
      }
      assert.fail('Unexpected synthetic cold-weather request '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;};
  const {id:aid}=await request('/accounts','POST',{name:'合成寒冷天气推荐店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticColdRecommendationSecret',relayUrl:'https://cold-callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});app.wechat.catalog.start(aid);await app.wechat.catalog.wait(aid);
  assert.equal(app.wechat.catalog.read(aid).sync.status,'complete');
  const otherAid=(await request('/accounts','POST',{name:'其他合成店铺',platform:'wechat'})).id;
  app.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(otherAid,'999999','冬季加厚保暖外套','FOREIGN',photo('999999'),5,now());
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=body=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_cold',FromUserName:'synthetic_cold_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',
    msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'synthetic-cold-in-'+(++serial),text:{content:body}});return cid();};
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const prepare=async(question=questions[0])=>{ingest(question);await app.wechat.generate(cid());return latest();};
  const generate=async(question=questions[0])=>{await prepare(question);await app.wechat.sync();return latest();};
  return {...app,aid,products,sent,reads,models,ingest,cid,latest,prepare,generate};
}
function assertColdReply(f,result){
  assert.equal(result.meta.mode,'product-recommendation',result.body);assert.equal(result.meta.action,'answer',result.body);assert.equal(result.meta.delivery,'sent');
  assert.equal(result.meta.officialRecommendation,true);assert.deepEqual(result.meta.recommendation.preferences,cold);assert.ok(result.meta.recommendation.warmthProof);
  const card=result.meta.productCard;assert.equal(card.accountId,f.aid);assert.ok(!['900001','900002','900003','999999'].includes(card.id));assert.ok(f.reads.includes(card.id));
  assert.ok(result.meta.sources.some(source=>source.sourcePaths.some(path=>path.startsWith('product.attrs')||path==='product.desc_info.desc')));
  assert.doesNotMatch(result.body,/95%棉|东北(?:肯定|一定|绝对).{0,8}够暖|零下\d+.{0,8}(?:保证|不怕)|已经买|您(?:之前|上次)买/);return card;
}

test('the exact five-turn buyer exchange keeps the cold-weather requirement and actually delivers different verified styles',async t=>{
  const f=await fixture(t),seen=new Set();
  for(const question of questions){
    const before=f.sent.length,reply=await f.generate(question),card=assertColdReply(f,reply),style=f.products.get(card.id).spu_code;
    assert.equal(seen.has(style),false,'A refinement, explicit rejection or another-style request must not reuse an earlier style through another listing');seen.add(style);
    const parts=f.sent.slice(before);assert.deepEqual(parts.map(part=>part.msg_type),['text','product_share']);assert.equal(parts[1].product_share.product_id,card.id);
  }
  assert.equal(seen.size,5);assert.equal(f.models.length,0);assert.equal(f.reads.includes('999999'),false);
});

test('this-item warmth stays on the sent product and does not send another recommendation or invent a buyer purchase',async t=>{
  const f=await fixture(t),first=await f.generate(),card=assertColdReply(f,first),before=f.sent.length;
  const result=await f.generate('这款保暖吗');assert.notEqual(result.meta.mode,'product-recommendation');assert.equal(result.meta.action,'answer');assert.match(result.body,/冬季|加厚|填充/);
  assert.ok(f.reads.filter(id=>id===card.id).length>=3);assert.equal(f.sent.slice(before).some(part=>part.msg_type==='product_share'),false);
  assert.doesNotMatch(result.body,/您(?:之前|上次)买|您已经买|已经收到|东北一定够暖/);
});

for(const change of ['thin-attributes','off-sale'])test('a '+change+' change before delivery cancels the stale cold-weather text and card before any send',async t=>{
  const f=await fixture(t),prepared=await f.prepare(),id=prepared.meta.productCard.id;assert.equal(f.sent.length,0);
  if(change==='off-sale')f.products.get(id).status=11;
  else {f.products.get(id).attrs=[{attr_key:'适用季节',attr_value:'春秋'},{attr_key:'厚薄',attr_value:'薄款'},{attr_key:'面料',attr_value:'95%棉'}];f.products.get(id).desc_info.desc='春秋薄款，面料95%棉。';}
  await f.wechat.sync();assert.equal(f.sent.length,0);assert.ok(['cancelled','failed'].includes(f.latest().meta.delivery));
});
