import assert from 'node:assert/strict';
import {once}from'node:events';
import {createApp}from'../../server/app.mjs';
import {now}from'../../server/store.mjs';

export function productFactItem(id,{title='合成当前商品',style='04391',attrs=[],description=''}={}){
  return {product_id:id,title,spu_code:style,status:5,head_imgs:[],attrs:attrs.map(([attr_key,attr_value])=>({attr_key,attr_value})),
    desc_info:{desc:description,imgs:[]},size_chart:{enable:false},skus:[{sku_id:id+'1',status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:'M'}]}]};
}

// Shared synthetic harness for native official-product facts. It registers no
// tests and accesses neither production credentials nor production data.
export async function productFactReception(t,items,{modelAnswer}={}){
  let secrets={},serial=0;const reads=[],sent=[],models=[],unexpected=[],products=new Map(items.map(item=>[item.product_id,structuredClone(item)]));
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-product-fact-key',wechatDebounceMs:1000000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,payload=typeof options.body==='string'?JSON.parse(options.body):null;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:payload.appid==='wx1234567890abcdef'?'synthetic-product-facts-other':'synthetic-product-facts-main',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      const shop=url.searchParams.get('access_token')==='synthetic-product-facts-other'?'other':'main';
      if(path==='/channels/ec/product/get'){
        assert.equal(payload.data_type,1);assert.ok(products.has(payload.product_id),'Only explicit synthetic native products may be read');reads.push({shop,id:payload.product_id,dataType:payload.data_type});
        return Response.json({errcode:0,product:structuredClone(products.get(payload.product_id))});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-product-fact'});
      if(path==='/channels/ec/commkf/sendmsg'){assert.equal(payload.msg_type,'text');sent.push({shop,...payload});return Response.json({errcode:0,msg_id:'synthetic-fact-receipt-'+sent.length});}
      if(url.hostname==='dashscope.aliyuncs.com'){
        const context=JSON.parse(payload.messages[1].content);models.push(context);
        const response=modelAnswer?.(context)||{action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',
          fixedReplyId:null,actionSourceId:null,sourceIds:[],reply:'目前还没有足够资料确认，您可以补充商品成分表，或说明想了解哪一部分。'};
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated product-fact request '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;}
  async function shop(name,appId){const aid=(await request('/accounts','POST',{platform:'wechat',name})).id;await request('/wechat/'+aid+'/setup','POST',{});
    await request('/wechat/'+aid+'/config','PUT',{appId,appSecret:'0123456789abcdef0123456789abcdef',relayUrl:'https://facts-callback.example.com'});await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});return aid;}
  const aid=await shop('合成已审核商品事实店','wx0123456789abcdef'),otherAid=await shop('合成其它商品事实店','wx1234567890abcdef');
  const cid=(accountId=aid)=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(accountId)?.conversation_id;
  function ingest(value,accountId=aid){app.wechat.ingest(accountId,{ToUserName:'gh_synthetic_product_facts',FromUserName:'synthetic_product_facts_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-facts-in-'+(++serial),
    ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid(accountId);}
  const card=(id,accountId=aid)=>ingest({msg_type:'product_share',product_share:{product_id:id}},accountId);
  const latest=(accountId=aid)=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid(accountId));return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(question,accountId=aid)=>{if(question!==undefined)ingest(question,accountId);await app.wechat.generate(cid(accountId));await app.wechat.sync();return latest(accountId);};
  const seedKnowledge=({id,title,body,kind,status='approved',accountId=aid})=>{const stamp=now();app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id,null,title,body,kind,status,stamp,stamp);app.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(id,accountId);};
  const assertSent=(result,before)=>{assert.equal(result.meta.delivery,'sent',JSON.stringify({reply:result.body,meta:result.meta}));assert.equal(app.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(result.id).status,'sent');assert.deepEqual(sent.slice(before).map(part=>part.msg_type),['text']);assert.equal(sent.at(-1).text.content,result.body);};
  return {...app,aid,otherAid,products,reads,sent,models,cid,card,ingest,latest,generate,request,seedKnowledge,assertSent};
}
