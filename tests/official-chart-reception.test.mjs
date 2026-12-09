import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import sharp from 'sharp';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const nativeId='10001796554391',chartUrl='https://mmbiz.qpic.cn/synthetic/04391/size-chart/0';
const uploadedUrl='https://channels.weixin.qq.com/shop/commkf/downloadmedia?fixture=official-04391';
const png=await sharp({create:{width:3,height:4,channels:3,background:'#a4c8a3'}}).png().toBuffer();
const product=()=>({product_id:nativeId,status:5,title:'04391针织外套',spu_code:'04391',head_imgs:[],attrs:[],skus:[],
  size_chart:{enable:false,specification_list:[]},desc_info:{desc:'本款的尺码表以详情图片标注为准。',imgs:[chartUrl]}});

// Each external API, image download and model response is isolated here. This
// exercises createApp's real intake/preview/media/outbox path in memory only.
async function fixture(t){
  let secrets={},sequence=0;
  const sent=[],uploads=[],reads=[],downloads=[],vision=[],textModels=[],events=[],unexpected=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-official-chart-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-chart-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/product/get'){
        const body=JSON.parse(options.body);reads.push(body);events.push('product-read');
        assert.equal(body.product_id,nativeId);assert.equal(body.data_type,1);
        return Response.json({errcode:0,product:product()});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-04391'});
      if(input===chartUrl){
        downloads.push(input);events.push('download');assert.equal(options.redirect,'error');
        return new Response(png,{headers:{'content-type':'image/png','content-length':String(png.length)}});
      }
      if(path==='/channels/ec/commkf/cosupload'){
        uploads.push(options.body);events.push('upload');
        return Response.json({errcode:0,cos_url:uploadedUrl});
      }
      if(path==='/channels/ec/commkf/sendmsg'){
        const body=JSON.parse(options.body);sent.push(body);events.push('send-'+body.msg_type);
        return Response.json({errcode:0,msg_id:'synthetic-chart-out-'+sent.length});
      }
      if(url.hostname==='dashscope.aliyuncs.com'){
        const body=JSON.parse(options.body);
        if(Array.isArray(body.messages[1].content)){
          const images=body.messages[1].content.filter(part=>part.type==='image_url').map(part=>part.image_url.url);
          vision.push(images);events.push('vision');assert.deepEqual(images,[chartUrl]);
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({tables:[{imageIndex:1,clear:true,columns:[{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{衣长:'60'}},{label:'L',values:{衣长:'61'}}],warnings:[]}],warnings:[]})}}]});
        }
        const context=JSON.parse(body.messages[1].content);textModels.push(context);
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'clarify',answerScope:'general',conversationIntent:'shopping',knowledgeCoverage:'needs-buyer-info',handoffCategory:null,fixedReplyId:null,actionSourceId:null,sourceIds:[],reply:'您好，想了解这款的哪个方面呢？'})}}]});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated chart reception request: '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  };
  const created=await request('/accounts','POST',{platform:'wechat',name:'官方尺码表隔离店'});assert.equal(created.status,201);const aid=created.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticChartSecret2026',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_chart_shop',FromUserName:'synthetic_chart_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-chart-in-'+(++sequence),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});
    return cid();
  };
  const card=()=>ingest({msg_type:'product_share',product_share:{product_id:nativeId}});
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async(sync=true)=>{await app.wechat.generate(cid());if(sync)await app.wechat.sync();return latest();};
  return {...app,aid,cid,request,ingest,card,latest,generate,sent,uploads,reads,downloads,vision,textModels,events};
}

test('known native card -> 衣长多少 -> exact lookup -> actual official PNG upload/send with a delivery-time product refresh',async t=>{
  const f=await fixture(t);f.card();await f.generate();
  const beforeSent=f.sent.length,beforeModel=f.textModels.length;
  f.ingest('衣长多少');const queued=await f.generate(false),readsBeforeSend=f.reads.length;
  assert.equal(queued.meta.mode,'official-product-measurement');assert.equal(queued.meta.action,'answer');assert.equal(queued.meta.delivery,'queued');
  assert.match(queued.body,/M码衣长60cm，L码衣长61cm/);assert.doesNotMatch(queued.body,/哪款|哪一款|链接|人工|保证/);
  assert.equal(f.textModels.length,beforeModel,'the deterministic measurement lookup must not ask the text model for another link');
  assert.deepEqual(f.vision,[[chartUrl]]);assert.deepEqual(f.downloads,[chartUrl]);
  const citation=queued.meta.sources.find(source=>source.source==='official-size-chart-image');
  assert.equal(citation.nativeProductId,nativeId);assert.equal(citation.accountId,f.aid);assert.equal('sizeChart' in citation,false,'public evidence is a projection; attach must use raw official evidence');
  assert.equal(queued.meta.images.length,1);
  const stored=f.db.prepare('SELECT o.*,i.image,i.mime_type,i.kind FROM official_chart_images o JOIN chat_images i ON i.id=o.asset_id').get();
  assert.equal(stored.source_url,chartUrl);assert.equal(stored.native_product_id,nativeId);assert.equal(stored.account_id,f.aid);assert.equal(stored.source_id,citation.id);
  assert.equal(stored.mime_type,'image/png');assert.equal(stored.kind,'image');assert.deepEqual(Buffer.from(stored.image),png);
  await f.wechat.sync();
  assert.ok(f.reads.length>readsBeforeSend,'official product/get must run again during delivery');
  assert.deepEqual(f.sent.slice(beforeSent).map(row=>row.msg_type),['text','image']);assert.equal(f.sent.at(-1).image.cos_url,uploadedUrl);
  assert.notEqual(f.sent.at(-1).request_id,f.sent.at(-2).request_id);
  assert.equal(f.uploads.length,1);assert.equal(f.uploads[0].get('msg_type'),'image');
  const file=f.uploads[0].get('file');assert.equal(file.type,'image/png');assert.deepEqual(Buffer.from(await file.arrayBuffer()),png);
  const uploadIndex=f.events.indexOf('upload');assert.ok(f.events.slice(f.events.indexOf('download')+1,uploadIndex).includes('product-read'));
  assert.equal(f.latest().meta.delivery,'sent');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,0,'official send-only assets do not create or approve knowledge');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM products').get().n,0,'fresh native identity does not require a synthetic local product');
  const beforeTableRequest=f.sent.length;
  f.ingest('给我看看尺码表');const tableReply=await f.generate();
  assert.equal(tableReply.meta.mode,'official-product-measurement');assert.equal(tableReply.meta.action,'answer');
  assert.match(tableReply.body,/M码衣长60cm，L码衣长61cm/);assert.deepEqual(f.sent.slice(beforeTableRequest).map(row=>row.msg_type),['text','image']);
  assert.equal(tableReply.meta.images[0].id,stored.asset_id,'same official chart may reuse the validated send-only asset');
  assert.deepEqual(f.downloads,[chartUrl]);assert.equal(f.textModels.length,beforeModel);
});

test('manual takeover cancels a prepared official chart reply before any upload or buyer send',async t=>{
  const f=await fixture(t);f.card();f.ingest('衣长多少');const queued=await f.generate(false);
  assert.equal(queued.meta.action,'answer');assert.equal(queued.meta.images.length,1);
  const before=f.sent.length;
  assert.equal((await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'human'})).status,200);
  await f.wechat.sync();
  assert.equal(f.sent.length,before);assert.equal(f.uploads.length,0);assert.equal(f.latest().meta.delivery,'cancelled');
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(queued.id).status,'cancelled');
});

test('explicit human handoff persists across later measurement questions and blocks scans and official images',async t=>{
  const f=await fixture(t);f.card();f.ingest('我要人工客服');const handoff=await f.generate();
  assert.equal(handoff.meta.action,'handoff');assert.equal(handoff.meta.handoffCategory,'manual');assert.equal(handoff.meta.handoffBlocking,true);assert.equal(handoff.meta.delivery,'sent');
  const before=f.sent.length,reads=f.reads.length;
  f.ingest('衣长多少');await f.generate();
  assert.equal(f.sent.length,before);assert.equal(f.reads.length,reads);assert.deepEqual(f.vision,[]);assert.deepEqual(f.downloads,[]);assert.deepEqual(f.uploads,[]);
  assert.equal(f.latest().meta.handoffBlocking,true);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM official_chart_images').get().n,0);
});
