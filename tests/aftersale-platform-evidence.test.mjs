import test from 'node:test';
import assert from 'node:assert/strict';
import {projectAftersalePlatformEvidence} from '../server/wechat/aftersale-platform-evidence.mjs';

const picture=(url='https://media.invalid/synthetic-picture')=>({type:1,picture:{ticket_url:url}});
const video=(url='https://media.invalid/synthetic-video')=>({type:2,video:{ticket_url:url},video_play_length:15});

// Shape follows the SDK author's original response fixture, not real shop data:
// https://raw.githubusercontent.com/fudiwei/DotNetCore.SKIT.FlurlHttpClient.Wechat/main/src/SKIT.FlurlHttpClient.Wechat.Api/ModelsFixtures/Channels/ECAftersale/ChannelsECAftersaleGetAftersaleOrderResponse.json
test('projects verified SDK media_files image and video shapes as private case evidence',()=>{
  const result=projectAftersalePlatformEvidence({create_time:1800000000,details:{desc:'  买家举证说明  ',media_files:[picture(),video()]}});
  assert.equal(result.hasMediaFields,true);assert.deepEqual(result.warnings,[]);assert.deepEqual(result.records,[]);
  assert.deepEqual(result.items,[
    {locator:'buyer:0',kind:'image',source:'buyer',label:'买家图片凭证',ticketUrl:'https://media.invalid/synthetic-picture',createdAt:null,durationSeconds:null,description:'买家举证说明'},
    {locator:'buyer:1',kind:'video',source:'buyer',label:'买家视频凭证',ticketUrl:'https://media.invalid/synthetic-video',createdAt:null,durationSeconds:15,description:'买家举证说明'},
  ]);
});

test('reads the single merchant_update_detail object and retains a bounded merchant description',()=>{
  const result=projectAftersalePlatformEvidence({update_time:1800000060,merchant_update_detail:{merchant_update_desc:'  商家补充说明  ',media_files:[video()]}});
  assert.equal(result.items[0].locator,'merchant:0');assert.equal(result.items[0].label,'商家视频凭证');assert.equal(result.items[0].source,'merchant');assert.equal(result.items[0].createdAt,null);
  assert.deepEqual(result.records,[{id:'merchant-update',createdAt:null,content:'商家补充说明',source:'merchant',evidenceLocators:['merchant:0']}]);
  assert.equal(projectAftersalePlatformEvidence({merchant_update_detail:[{media_files:[video()]}]}).items.length,0);
});

test('projects complaint history media_list with original indices, operation dates and neutral provenance',()=>{
  const result=projectAftersalePlatformEvidence({}, {history:[{time:1800000000,item_type:3,content:'协商补充',operator_name:'不可伪造的人员姓名',media_list:[picture(),video()]},{time:1800000060,content:'另一条记录',media_list:[]}]});
  assert.equal(result.items[1].locator,'history:0:1');assert.equal(result.items[1].label,'微信协商视频');assert.equal(result.items[1].source,'platform');assert.equal(result.items[1].createdAt,new Date(1800000000*1000).toISOString());
  assert.deepEqual(result.records,[{id:'history:0',createdAt:new Date(1800000000*1000).toISOString(),content:'协商补充',source:'platform',evidenceLocators:['history:0:0','history:0:1']},{id:'history:1',createdAt:new Date(1800000060*1000).toISOString(),content:'另一条记录',source:'platform',evidenceLocators:[]}]);
  assert.equal(JSON.stringify(result).includes('不可伪造的人员姓名'),false);assert.equal(JSON.stringify(result).includes('拆包'),false);
});

test('does not treat the wrong complaint media_files property or guessed URL fields as evidence',()=>{
  const result=projectAftersalePlatformEvidence({details:{video_url:'https://ignored.invalid/video',media_list:[video()]}},{history:[{media_files:[video()],video_url:'https://ignored.invalid/history'}]});
  assert.equal(result.items.length,0);assert.equal(result.hasMediaFields,false);assert.equal(result.records[0].evidenceLocators.length,0);
});

test('distinguishes missing media fields from an explicitly empty returned list',()=>{
  assert.deepEqual(projectAftersalePlatformEvidence({}),{items:[],records:[],warnings:[],hasMediaFields:false});
  for(const [after,complaint]of [[{details:{media_files:[]}},null],[{merchant_update_detail:{media_files:[]}},null],[{},{history:[{media_list:[]}]}]]){
    const result=projectAftersalePlatformEvidence(after,complaint);assert.equal(result.hasMediaFields,true);assert.equal(result.items.length,0);assert.deepEqual(result.warnings,[]);
  }
});

test('legacy image IDs and refund certificates do not become guessed new videos or preview URLs',()=>{
  const result=projectAftersalePlatformEvidence({details:{prove_imgs:['OLD_ID'],media_id_list:['OLD_ID']},merchant_upload_info:{refund_certificates:['https://legacy.invalid/refund']},merchant_update_detail:{media_ids:['OLD_MERCHANT_ID']}},{history:[{media_id_list:['OLD_HISTORY_ID']}]});
  assert.equal(result.hasMediaFields,false);assert.equal(result.items.length,0);assert.equal(JSON.stringify(result).includes('OLD_'),false);assert.equal(JSON.stringify(result).includes('legacy.invalid'),false);
});

test('requires numeric type 1 or 2 and its corresponding picture/video subobject',()=>{
  const result=projectAftersalePlatformEvidence({details:{media_files:[{...video(),type:'2'},{...picture(),type:'1'},{type:3,video:{ticket_url:'https://media.invalid/x'}},{type:2,picture:{ticket_url:'https://media.invalid/wrong'}},{type:1,video:{ticket_url:'https://media.invalid/wrong'}},null,video()]}});
  assert.deepEqual(result.items.map(row=>row.locator),['buyer:6']);assert.ok(result.warnings.some(message=>message.includes('未知')));assert.ok(result.warnings.some(message=>message.includes('访问地址')));
});

test('rejects missing, nonstring, blank or excessive ticket URLs without copying values into warnings',()=>{
  const bad=[video(''),video('   '),video('x'.repeat(8193)),{type:2,video:{ticket_url:42}},{type:2,video:{}}];
  const result=projectAftersalePlatformEvidence({details:{media_files:[...bad,video('  https://media.invalid/kept  ')]}});
  assert.equal(result.items.length,1);assert.equal(result.items[0].locator,'buyer:5');assert.equal(result.items[0].ticketUrl,'https://media.invalid/kept');assert.equal(result.warnings.length,1);assert.equal(JSON.stringify(result.warnings).includes('xxxxx'),false);
});

test('the pure projection does not fetch, authorize hosts or expose unrelated raw platform fields',()=>{
  // Network validation is deliberately performed later by the case-bound server
  // downloader; accepting this private string must never trigger a request here.
  const result=projectAftersalePlatformEvidence({openid:'PRIVATE_OPENID',details:{tel_number:'PRIVATE_PHONE',media_files:[video('http://127.0.0.1/private-placeholder')]}},{phone_number:'PRIVATE_PHONE',history:[]});
  assert.equal(result.items[0].ticketUrl,'http://127.0.0.1/private-placeholder');assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
});

test('unknown and malformed dates and durations stay null rather than inferred from order time',()=>{
  const result=projectAftersalePlatformEvidence({create_time:1800000000,details:{media_files:[{...video('https://media.invalid/string-duration'),video_play_length:'15'},{...video('https://media.invalid/negative-duration'),video_play_length:-1},{...video('https://media.invalid/infinite-duration'),video_play_length:Infinity},{...picture(),video_play_length:15}]}},{history:[{time:'1800000000',media_list:[video()]},{time:1800000000000,media_list:[video()]},{time:0,media_list:[video()]},{time:253402300800,media_list:[video()]}]});
  assert.ok(result.items.every(row=>row.createdAt===null));assert.ok(result.items.slice(0,4).every(row=>row.durationSeconds===null));assert.ok(result.records.every(row=>row.createdAt===null));
  const valid=projectAftersalePlatformEvidence({details:{media_files:[{...video('https://media.invalid/zero-duration'),video_play_length:0},{...video('https://media.invalid/fraction-duration'),video_play_length:1.5}]}});assert.deepEqual(valid.items.map(row=>row.durationSeconds),[0,1.5]);
});

test('limits total media to 80 across sources with explicit truncation warnings and intact locators',()=>{
  const result=projectAftersalePlatformEvidence({details:{media_files:Array.from({length:79},(_,index)=>video('https://media.invalid/buyer-'+index))},merchant_update_detail:{merchant_update_desc:'商家说明',media_files:[video('https://media.invalid/merchant-0'),video('https://media.invalid/merchant-1')]}},{history:[{content:'平台说明',media_list:[video()]}]});
  assert.equal(result.items.length,80);assert.equal(result.items.at(-1).locator,'merchant:0');assert.ok(result.warnings.some(message=>message.includes('80份')));assert.deepEqual(result.records[0].evidenceLocators,['merchant:0']);assert.deepEqual(result.records[1].evidenceLocators,[]);
});

test('recognizes the native media_infos history shape with one video, two images and preserved record text',()=>{
  // A synthetic reproduction of the observed field names and types. It
  // contains no real order IDs, buyer text, signed tickets or private files.
  const complaint={history:[{item_type:8,time:1800000000,content:'合成协商记录',oper_type:1,media_id_list:['https://ignored.invalid/legacy'],media_infos:[
    {...video('https://open.weixin.qq.com/synthetic-video'),picture:{ticket_url:'https://open.weixin.qq.com/synthetic-cover'}},
    picture('https://open.weixin.qq.com/synthetic-photo-1'),picture('https://open.weixin.qq.com/synthetic-photo-2'),
  ]},...Array.from({length:7},()=>({media_infos:[]}))]};
  const result=projectAftersalePlatformEvidence({details:{media_files:[],media_infos:[]},merchant_upload_info:{reject_reason:'合成原因',refund_certificates:[]}},complaint);
  assert.equal(result.hasMediaFields,true);assert.deepEqual(result.warnings,[]);assert.equal(result.items.length,3);
  assert.deepEqual(result.items.map(row=>row.kind),['video','image','image']);assert.equal(result.items[0].ticketUrl,'https://open.weixin.qq.com/synthetic-video');
  assert.deepEqual(result.items.map(row=>row.locator),['history:0:0','history:0:1','history:0:2']);assert.equal(result.items.every(row=>row.source==='platform'),true);
  assert.equal(result.records.length,8);assert.equal(result.records[0].content,'合成协商记录');assert.deepEqual(result.records[0].evidenceLocators,['history:0:0','history:0:1','history:0:2']);
  assert.equal(JSON.stringify(result).includes('synthetic-cover'),false);assert.equal(JSON.stringify(result).includes('ignored.invalid'),false);assert.equal(JSON.stringify(result).includes('拆包'),false);
});

test('accepts explicit native aliases for buyer and merchant while preserving empty versus absent fields',()=>{
  const result=projectAftersalePlatformEvidence({details:{media_files:[],media_infos:[video()]},merchant_update_detail:{merchant_update_desc:'商家说明',media_infos:[picture()]}});
  assert.equal(result.hasMediaFields,true);assert.deepEqual(result.items.map(row=>row.locator),['buyer:0','merchant:0']);assert.deepEqual(result.items.map(row=>row.source),['buyer','merchant']);
  assert.deepEqual(result.records[0].evidenceLocators,['merchant:0']);
  for(const [after,complaint]of [[{details:{media_infos:[]}},null],[{merchant_update_detail:{media_infos:[]}},null],[{},{history:[{media_infos:[]}]}]])assert.equal(projectAftersalePlatformEvidence(after,complaint).hasMediaFields,true);
  assert.equal(projectAftersalePlatformEvidence({details:{unknown_media:[video()]}}).hasMediaFields,false);
});

test('combines typed native and SDK lists without duplicate exact media or colliding section locators',()=>{
  const result=projectAftersalePlatformEvidence({details:{media_files:[video(),video()],media_infos:[video(),picture()]}},{history:[{media_list:[picture()],media_infos:[picture(),video()]}]});
  assert.equal(result.items.length,4);assert.deepEqual(result.items.map(row=>row.locator),['buyer:0','buyer:media_infos:1','history:0:0','history:0:media_infos:1']);assert.deepEqual(result.warnings,[]);
  assert.deepEqual(result.records[0].evidenceLocators,['history:0:0','history:0:media_infos:1']);
  const sameUrl='https://media.invalid/shared';const typed=projectAftersalePlatformEvidence({details:{media_files:[video(sameUrl)],media_infos:[picture(sameUrl)]}});assert.deepEqual(typed.items.map(row=>row.kind),['video','image']);
});

test('malformed canonical lists cannot hide valid native evidence and native types remain strict',()=>{
  const result=projectAftersalePlatformEvidence({details:{media_files:null,media_infos:[{...video(),type:'2'},video()]}},{history:[{media_list:'BAD_LIST',media_infos:[picture()]}]});
  assert.equal(result.items.length,2);assert.deepEqual(result.items.map(row=>row.locator),['buyer:1','history:0:0']);assert.ok(result.warnings.some(message=>message.includes('格式异常')));assert.ok(result.warnings.some(message=>message.includes('未知')));
  assert.equal(projectAftersalePlatformEvidence({}, {history:[{media_infos:null}]}).hasMediaFields,true);
});

test('bounds huge malformed lists and limits complaint history without implying completeness',()=>{
  const malformed=projectAftersalePlatformEvidence({details:{media_files:Array.from({length:10000},()=>null)}});assert.equal(malformed.items.length,0);assert.equal(malformed.warnings.length,2);
  const result=projectAftersalePlatformEvidence({}, {history:Array.from({length:45},(_,index)=>({time:1800000000+index,content:'记录'+index,media_list:[video()]}))});
  assert.equal(result.records.length,40);assert.equal(result.items.length,40);assert.equal(result.items.at(-1).locator,'history:39:0');assert.ok(result.warnings.some(message=>message.includes('不代表完整历史')));
});

test('malformed media and history containers fail closed with non-sensitive warnings',()=>{
  const result=projectAftersalePlatformEvidence({details:{media_files:'PRIVATE_BAD_LIST'},merchant_update_detail:{media_files:null}},{history:'PRIVATE_BAD_HISTORY'});
  assert.equal(result.hasMediaFields,true);assert.equal(result.items.length,0);assert.equal(result.records.length,0);assert.equal(result.warnings.length,2);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
  const malformed=projectAftersalePlatformEvidence(null,{history:[null,42,[],{content:'保留记录',media_list:[]}]});assert.equal(malformed.records.length,1);assert.equal(malformed.records[0].id,'history:3');
});

test('clips descriptions and record content, preserves input and never invents authors or unpacking labels',()=>{
  const source={details:{desc:'  '+('字'.repeat(6000))+'  ',media_files:[video()]},merchant_update_detail:{merchant_update_desc:'  '+('商'.repeat(6000)),media_files:[video()]}};
  const complaint={history:[{content:'  '+('议'.repeat(6000)),media_list:[video()]}]},original=structuredClone({source,complaint});
  const result=projectAftersalePlatformEvidence(source,complaint);assert.ok(result.items.every(row=>row.description.length===5000));assert.ok(result.records.every(row=>row.content.length===5000));assert.deepEqual({source,complaint},original);
  for(const row of result.items){assert.equal('uploadedBy' in row,false);assert.equal(row.label.includes('拆包'),false);}
});
