import test from 'node:test';
import assert from 'node:assert/strict';
import {createOfficialSizeChartScan} from '../server/official-size-chart-scan.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';

const image=index=>'https://mmbiz.qpic.cn/official-product/chart-'+index+'/0';
const source=(extra={})=>({source:'wechat-official-online-product',accountId:'shop',nativeProductId:'100',status:5,dataType:1,body:'本店线上商品资料',skuAttributes:[],sizeChart:{enabled:false,available:false,rows:[]},detailImages:[image(0)],...extra});
const table=(value='115')=>({imageIndex:1,clear:true,columns:[{name:'胸围',unit:'cm'}],rows:[{label:'XL',values:{胸围:value}}]});
const response=(content={tables:[table()],warnings:[]},finish='stop')=>Response.json({choices:[{message:{content:JSON.stringify(content)},finish_reason:finish}]});
const imagesOf=body=>body.messages.flatMap(message=>Array.isArray(message.content)?message.content:[]).filter(item=>item.type==='image_url').map(item=>item.image_url.url);
const scans=result=>result.filter(item=>item.source==='official-size-chart-image');
const enrich=(scan,evidence=[source()],question='这款XL胸围多少厘米？',accountId='shop')=>scan.enrich({question,accountId,evidence});

test('asking for the size chart still scans images when SKU labels only describe buyer weight',async()=>{
  let calls=0;
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>{calls++;return response();}});
  const evidence=[source({skuAttributes:[{name:'尺码',value:'M(90-110斤)'}]})];
  const result=await enrich(scan,evidence,'发尺码表');
  assert.equal(calls,1);assert.equal(scans(result)[0].sizeChart.available,true);assert.deepEqual(scans(result)[0].sizeChart.imageUrls,[image(0)]);
  scan.close();
});

test('clear official size images append scoped measurements without mutating source evidence',async()=>{
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic-scan-key',fetchImpl:async(url,options)=>{calls.push({url,options,body:JSON.parse(options.body)});return response();}});
  const original=[source()],snapshot=structuredClone(original),result=await enrich(scan,original),output=scans(result);
  assert.deepEqual(original,snapshot);assert.deepEqual(result.slice(0,original.length),original);assert.equal(output.length,1);
  assert.equal(output[0].accountId,'shop');assert.equal(output[0].nativeProductId,'100');assert.equal(output[0].productId,'100');assert.equal(output[0].status,5);assert.equal(output[0].dataType,1);
  assert.equal(output[0].sizeChart.available,true);assert.deepEqual(output[0].sizeChart.columns,[{name:'胸围',unit:'cm'}]);assert.equal(output[0].sizeChart.rows[0].values.胸围,'115');assert.match(output[0].body,/115/);
  assert.deepEqual(output[0].sizeChart.imageUrls,[image(0)]);assert.equal(output[0].sizeChart.tables[0].imageUrl,image(0));
  assert.deepEqual(output[0].scan,{scannedCount:1,total:1,truncated:false});assert.equal(calls[0].url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');assert.deepEqual(imagesOf(calls[0].body),[image(0)]);
  assert.equal(calls[0].body.model,'qwen3-vl-plus');assert.ok(calls[0].options.signal instanceof AbortSignal);assert.equal(JSON.stringify(result).includes('synthetic-scan-key'),false);
});

test('non-sizing messages and an already usable requested measurement do not scan',async()=>{
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:()=>assert.fail('no scan should be needed')});
  for(const question of ['你好','谢谢','你是谁','这个商品是什么颜色？']){const original=[source()];assert.deepEqual(await enrich(scan,original,question),original);}
  const structured=source({sizeChart:{enabled:true,available:true,columns:[{name:'胸围',unit:'cm'}],specifications:[{name:'胸围',unit:'cm',values:[{size:'XL',value:'115'}]}],rows:[{label:'XL',size:'XL',values:{胸围:'115'},measurements:[{name:'胸围',unit:'cm',value:'115'}]}]}});
  assert.deepEqual(await enrich(scan,[structured]),[structured]);
});

test('missing keys preserve evidence and expose a safe scan warning without outgoing requests',async()=>{
  const scan=createOfficialSizeChartScan({fetchImpl:()=>assert.fail('missing key must not call provider')}),original=[source()],result=await enrich(scan,original);
  assert.deepEqual(result[0],original[0]);assert.ok(scans(result).some(item=>item.warnings?.length));assert.equal(scans(result).some(item=>item.sizeChart?.available),false);
});

test('only authenticated current-shop official online evidence can provide images',async()=>{
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{calls.push(imagesOf(JSON.parse(options.body)));return response();}});
  const untrusted=[source({accountId:'other-shop',detailImages:[image('other-shop')]}),source({source:'official-product-card',detailImages:[image('untrusted')]}),source({dataType:2}),source({status:0})];
  const result=await enrich(scan,untrusted);assert.equal(calls.length,0);assert.equal(scans(result).some(item=>item.sizeChart?.available),false);
  await enrich(scan,[...untrusted,source({detailImages:[image('current')]})]);assert.deepEqual(calls,[[image('current')]]);
});

test('unsafe and arbitrary URLs are never supplied to the image model',async()=>{
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{calls.push(imagesOf(JSON.parse(options.body)));return response();}});
  const images=['http://127.0.0.1/private','http://192.168.2.199/private','https://mmbiz.qpic.cn.evil.test/chart','https://user:password@mmbiz.qpic.cn/chart','file:///C:/secret','data:image/png;base64,AA==','https://unknown.example/chart',image('safe')];
  const result=await enrich(scan,[source({detailImages:images})]);assert.deepEqual(calls,[[image('safe')]]);assert.ok(scans(result).length);
});

test('large galleries scan at most 40 images in four-image batches with at most two active requests',async()=>{
  const calls=[];let active=0,peak=0;
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{active++;peak=Math.max(peak,active);calls.push(imagesOf(JSON.parse(options.body)));await new Promise(resolve=>setTimeout(resolve,3));active--;return response({tables:[],warnings:[]});}});
  const original=[source({detailImages:Array.from({length:46},(_,index)=>image(index))})],result=await enrich(scan,original),output=scans(result).at(-1);
  assert.equal(calls.length,10);assert.equal(calls.flat().length,40);assert.equal(new Set(calls.flat()).size,40);assert.ok(calls.every(batch=>batch.length<=4));assert.ok(peak<=2);assert.ok(peak>=1);
  assert.equal(output.scan.scannedCount,40);assert.equal(output.scan.total,46);assert.equal(output.scan.truncated,true);assert.ok(output.warnings.length);assert.deepEqual(result[0],original[0]);
});

test('clear relevant tables can finish early while recording that the gallery was not fully scanned',async()=>{
  let calls=0;const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>{calls++;return response();}});
  const result=await enrich(scan,[source({detailImages:Array.from({length:20},(_,index)=>image(index))})]),output=scans(result).at(-1);
  assert.ok(output.sizeChart.available);assert.ok(calls<=2);assert.ok(output.scan.scannedCount<=8);assert.equal(output.scan.total,20);assert.equal(output.scan.truncated,true);assert.ok(output.warnings.length);
});

test('explicit SKU weight ranges avoid generic sizing scans but cannot answer garment measurements',async()=>{
  let calls=0;const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>{calls++;return response();}});
  const original=[source({skuAttributes:[{name:'尺码',value:'M(90-110斤)'}]})];
  assert.deepEqual(await enrich(scan,original,'我100斤穿什么码？'),original);assert.equal(calls,0);
  const result=await enrich(scan,original,'XL胸围多少厘米？');assert.equal(calls,1);assert.ok(scans(result).some(item=>item.sizeChart.available));
});

test('partial chest-table cache does not prevent a later waist question scanning its relevant table',async()=>{
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    const urls=imagesOf(JSON.parse(options.body));calls.push(urls);
    const waist={columns:[{name:'腰围',unit:'cm'}],rows:[{label:'XL',values:{腰围:'75'}}]};
    return response({tables:[urls.includes(image(2))?waist:table()],warnings:[]});
  }}),original=[source({detailImages:Array.from({length:20},(_,index)=>image(index))})];
  const chest=await enrich(scan,original,'XL胸围多少厘米？');assert.match(scans(chest)[0].body,/胸围/);const priorCalls=calls.length;
  const waist=await enrich(scan,original,'那腰围呢？'),output=scans(waist)[0];
  assert.ok(calls.length>priorCalls);assert.ok(calls.slice(priorCalls).flat().includes(image(2)));assert.match(output.body,/腰围/);assert.match(output.body,/75/);
  assert.ok(output.sizeChart.tables.some(value=>value.columns.some(column=>column.name==='腰围')));
});

test('same-scope concurrent requests share scans and cached tables while distinct scopes do not',async()=>{
  let calls=0;const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,3));return response();}}),original=[source()];
  const results=await Promise.all(Array.from({length:4},()=>enrich(scan,original)));assert.equal(calls,1);assert.ok(results.every(result=>scans(result).some(item=>item.sizeChart.available)));
  await enrich(scan,original);assert.equal(calls,1);
  await enrich(scan,[source({nativeProductId:'101'})]);assert.equal(calls,2);
  await enrich(scan,[source({accountId:'second-shop'})],'XL胸围多少？','second-shop');assert.equal(calls,3);
  await enrich(scan,[source({detailImages:[image('changed')]})]);assert.equal(calls,4);
});

test('successful cached extraction expires and bounded caches can evict old galleries',async()=>{
  let time=1_800_000_000_000,calls=0;
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',clock:()=>time,cacheTtlMs:1000,maxCacheEntries:1,fetchImpl:async()=>{calls++;return response({tables:[table(String(110+calls))],warnings:[]});}});
  const first=await enrich(scan);assert.equal(scans(first)[0].sizeChart.rows[0].values.胸围,'111');await enrich(scan);assert.equal(calls,1);
  time+=1001;const fresh=await enrich(scan);assert.equal(calls,2);assert.equal(scans(fresh)[0].sizeChart.rows[0].values.胸围,'112');
  await enrich(scan,[source({detailImages:[image('second-gallery')]})]);await enrich(scan);assert.equal(calls,4);
});

test('provider errors, malformed tables and truncated output retain source evidence with safe warnings',async()=>{
  for(const fetchImpl of [
    async()=>new Response('PRIVATE-PROVIDER-DETAIL',{status:403}),
    async()=>{throw new Error('PRIVATE-PROVIDER-DETAIL');},
    async()=>response({tables:[table()],warnings:[]},'length'),
    async()=>response({tables:'invalid',warnings:[]}),
    async()=>response({tables:[{columns:'invalid',rows:[]}],warnings:[]}),
  ]){
    const scan=createOfficialSizeChartScan({apiKey:'PRIVATE-SCAN-KEY',fetchImpl}),original=[source()],result=await enrich(scan,original);
    assert.deepEqual(result[0],original[0]);assert.ok(scans(result).some(item=>item.warnings?.length));assert.equal(scans(result).some(item=>item.sizeChart?.available),false);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
  }
});

test('timeout is bounded and returns warning evidence rather than rejecting the buyer preparation',async()=>{
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',timeoutMs:20,fetchImpl:async(_url,options)=>new Promise((resolve,reject)=>{
    const guard=setTimeout(()=>resolve(response()),500);options.signal.addEventListener('abort',()=>{clearTimeout(guard);reject(new Error('PRIVATE-TIMEOUT'));},{once:true});
  })});
  const result=await enrich(scan);assert.ok(scans(result).some(item=>item.warnings?.length));assert.equal(scans(result).some(item=>item.sizeChart?.available),false);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('no readable table or uncertain OCR never manufactures measurement values',async()=>{
  for(const content of [{tables:[],warnings:['图片没有可读尺码表']},{tables:[table('待核实')],warnings:['尺寸数字模糊，无法确认']}]){
    const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response(content)}),result=await enrich(scan),output=scans(result);
    assert.equal(output.some(item=>item.sizeChart?.available),false);assert.ok(output.some(item=>item.warnings?.length));assert.equal(output.some(item=>/115/.test(item.text||'')),false);
  }
});

test('each clear chart binds only to its numbered image in this batch and never a model-supplied URL',async()=>{
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);
    return response({tables:[{...table(),imageIndex:3,imageUrl:image('injected-other-product')},{...table(),imageIndex:1,columns:[{name:'腰围',unit:'cm'}],rows:[{label:'XL',values:{腰围:'75'}}]}],warnings:[]});
  }});
  const original=[source({detailImages:[image('model-a'),image('chest-chart'),image('model-b'),image('waist-chart')]})],result=await enrich(scan,original),output=scans(result)[0];
  assert.deepEqual(imagesOf(calls[0]),[image('waist-chart'),image('model-b'),image('chest-chart'),image('model-a')]);
  assert.deepEqual(output.sizeChart.imageUrls,[image('chest-chart'),image('waist-chart')]);
  assert.deepEqual(output.sizeChart.tables.map(value=>value.imageUrl),[image('chest-chart'),image('waist-chart')]);
  assert.equal(JSON.stringify(output).includes('injected-other-product'),false);assert.ok(calls[0].messages[0].content.includes('imageIndex'));
});

test('legacy text extraction and uncertain, invalid or absent image provenance never auto-attach an image',async()=>{
  for(const extra of [{imageIndex:undefined},{imageIndex:0},{imageIndex:2},{imageIndex:'1'},{imageIndex:1.5},{clear:undefined},{clear:'true'},{clear:false},{imageIndex:undefined,imageUrl:image('injected')}]){
    const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[{...table(),...extra}],warnings:[]})});
    const output=scans(await enrich(scan))[0];assert.deepEqual(output.sizeChart.imageUrls,[],JSON.stringify(extra));assert.ok(output.sizeChart.tables.every(value=>!('imageUrl' in value)));
    if(extra.clear!==false){assert.equal(output.sizeChart.available,true);assert.match(output.body,/115/);assert.ok(output.warnings.some(value=>/不自动发送图片/.test(value)));}
  }
});

test('same-source model images, unclear charts, unknown linkage and cross-product warnings cannot become sendable charts',async()=>{
  for(const warning of ['模特图没有尺码表','来源图片未知','表格属于其他商品','不同款式的表格','表格数值存在冲突','图片数字模糊']){
    for(const global of [true,false]){
      const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[{...table(),warnings:global?[]:[warning]}],warnings:global?[warning]:[]})});
      const output=scans(await enrich(scan))[0];assert.deepEqual(output.sizeChart.imageUrls,[],warning);assert.ok(output.sizeChart.tables.every(value=>!value.imageUrl));
    }
  }
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[],warnings:[]})});
  assert.deepEqual(scans(await enrich(scan,[source({detailImages:[image('model-photo')]})]))[0].sizeChart.imageUrls,[]);
});

test('contradictory tables suppress every affected image including another table on that same image',async()=>{
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[
    {...table('115'),imageIndex:1},
    {...table('116'),imageIndex:2},
    {...table(),imageIndex:1,columns:[{name:'腰围',unit:'cm'}],rows:[{label:'M',values:{腰围:'70'}}]},
    {...table(),imageIndex:3,columns:[{name:'裤长',unit:'cm'}],rows:[{label:'M',values:{裤长:'95'}}]},
  ],warnings:[]})});
  const output=scans(await enrich(scan,[source({detailImages:[image('unaffected'),image('conflict-b'),image('conflict-a')]})]))[0];
  assert.deepEqual(output.sizeChart.imageUrls,[image('unaffected')]);assert.ok(output.sizeChart.tables.slice(0,3).every(value=>!value.imageUrl));assert.ok(output.warnings.some(value=>/冲突/.test(value)));
});

test('verified image URLs remain isolated by product, account, gallery and cache without guessing another source',async()=>{
  let calls=0;const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>{calls++;return response();}});
  const first=scans(await enrich(scan,[source({detailImages:[image('first')]})]))[0];assert.deepEqual(first.sizeChart.imageUrls,[image('first')]);
  first.sizeChart.imageUrls.push(image('tampered'));first.sizeChart.tables[0].imageUrl=image('tampered');
  const cached=scans(await enrich(scan,[source({detailImages:[image('first')]})]))[0];assert.equal(cached.cached,true);assert.deepEqual(cached.sizeChart.imageUrls,[image('first')]);assert.equal(cached.sizeChart.tables[0].imageUrl,image('first'));assert.equal(calls,1);
  const changed=scans(await enrich(scan,[source({detailImages:[image('changed')]})]))[0];assert.deepEqual(changed.sizeChart.imageUrls,[image('changed')]);
  const otherProduct=scans(await enrich(scan,[source({nativeProductId:'101',detailImages:[image('second-product')]})]))[0];assert.deepEqual(otherProduct.sizeChart.imageUrls,[image('second-product')]);
  const otherAccount=scans(await enrich(scan,[source({accountId:'second-shop',detailImages:[image('second-shop')]})],'XL胸围多少？','second-shop'))[0];assert.deepEqual(otherAccount.sizeChart.imageUrls,[image('second-shop')]);assert.equal(calls,4);
  const ambiguous=[source({nativeProductId:'100'}),source({nativeProductId:'101'})];assert.deepEqual(await enrich(scan,ambiguous),ambiguous);assert.equal(calls,4);
});

test('identical duplicated tables preserve a verified image instead of losing it to legacy unlocated text',async()=>{
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[table(),{...table(),imageIndex:undefined}],warnings:[]})});
  const output=scans(await enrich(scan))[0];assert.equal(output.sizeChart.tables.length,1);assert.deepEqual(output.sizeChart.imageUrls,[image(0)]);
});

test('image indexes reset per provider batch rather than pointing into another gallery slice',async()=>{
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    const urls=imagesOf(JSON.parse(options.body));calls.push(urls);
    return response({tables:urls.includes(image(1))?[{...table(),imageIndex:3}]:[],warnings:[]});
  }});
  const output=scans(await enrich(scan,[source({detailImages:Array.from({length:12},(_,index)=>image(index))})]))[0];
  assert.deepEqual(calls,[[image(11),image(10),image(9),image(8)],[image(7),image(6),image(5),image(4)],[image(3),image(2),image(1),image(0)]]);
  assert.deepEqual(output.sizeChart.imageUrls,[image(1)]);assert.equal(output.sizeChart.tables[0].imageUrl,image(1));
});

test('a chart published only as an official main image can be read and attached while all other photos remain candidates',async()=>{
  const main=Array.from({length:5},(_,index)=>image('main-'+index)),detail=[image('detail-0'),image('detail-1')];
  const evidence=formatOfficialProductEvidence({accountId:'shop',verifiedAccountId:'shop',nativeProductId:'100',product:{product_id:'100',title:'测试外套',status:5,head_imgs:main,skus:[{status:5,thumb_img:main[0]}],desc_info:{imgs:detail},size_chart:{enable:false}}});
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    const urls=imagesOf(JSON.parse(options.body));calls.push(urls);
    return response({tables:urls.includes(main[4])?[{...table(),imageIndex:urls.indexOf(main[4])+1}]:[],warnings:[]});
  }});
  const output=scans(await enrich(scan,[evidence]))[0];
  assert.deepEqual(calls,[main.slice(0,4),[main[4],...detail]]);assert.deepEqual(output.sizeChart.imageUrls,[main[4]]);
  assert.deepEqual(output.scan,{scannedCount:7,total:7,truncated:false});assert.deepEqual(evidence.detailImages,detail);assert.equal(evidence.detailImageCount,2);
});

test('new candidate scans respect priority, forty-image runtime budget, complete counts and strict safe URLs',async()=>{
  const safe=Array.from({length:60},(_,index)=>image('candidate-'+index));
  const unsafe=['http://127.0.0.1/private','https://mmecimage.cn.evil.test/chart','https://random.example/chart','https://user:password@mmbiz.qpic.cn/chart'];
  const calls=[],scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async(_url,options)=>{calls.push(imagesOf(JSON.parse(options.body)));return response({tables:[],warnings:[]});}});
  const output=scans(await enrich(scan,[source({chartImageCandidates:[...unsafe,...safe,safe[0]],chartImageCandidateCount:110})]))[0];
  assert.deepEqual(calls.flat(),safe.slice(0,40));assert.equal(calls.length,10);assert.deepEqual(output.scan,{scannedCount:40,total:110,truncated:true});assert.deepEqual(output.sizeChart.imageUrls,[]);
});

test('a repeated visible SIZE heading with an identical row label does not discard real numeric measurements',async()=>{
  const measured={columns:[{name:'SIZE/尺码',unit:''},{name:'胸围',unit:'cm'},{name:'衣长',unit:'cm'},{name:'建议体重',unit:'斤'}],rows:[
    {label:'M',values:{'SIZE/尺码':'M',胸围:'105',衣长:'60',建议体重:'90-110'}},
    {label:'L',values:{'SIZE/尺码':'L',胸围:'110',衣长:'61',建议体重:'110-130'}},
    {label:'XL',values:{'SIZE/尺码':'XL',胸围:'115',衣长:'62',建议体重:'130-150'}},
    {label:'2XL',values:{'SIZE/尺码':'2XL',胸围:'120',衣长:'63',建议体重:'150-170'}},
  ],imageIndex:1,clear:true,warnings:[]};
  const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[measured],warnings:[]})});
  const output=scans(await enrich(scan,undefined,'衣长多少'))[0];
  assert.deepEqual(output.sizeChart.columns,measured.columns.slice(1));assert.deepEqual(output.sizeChart.rows.map(row=>[row.label,row.values.衣长]),[['M','60'],['L','61'],['XL','62'],['2XL','63']]);assert.deepEqual(output.sizeChart.imageUrls,[image(0)]);assert.doesNotMatch(output.body,/SIZE/);
});

test('row-label stripping cannot invent missing units, ignore mismatched row identifiers or silently lose rejected tables',async()=>{
  for(const malformed of [
    {columns:[{name:'衣长',unit:''}],rows:[{label:'M',values:{衣长:'60'}}]},
    {columns:[{name:'SIZE/尺码',unit:''},{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{'SIZE/尺码':'L',衣长:'60'}}]},
    {columns:[{name:'SIZE/尺码',unit:false},{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{'SIZE/尺码':'M',衣长:'60'}}]},
    {columns:[{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{衣长:'六十'}}]},
  ]){
    const scan=createOfficialSizeChartScan({apiKey:'synthetic',fetchImpl:async()=>response({tables:[{imageIndex:1,clear:true,...malformed}],warnings:[]})});
    const output=scans(await enrich(scan,undefined,'衣长多少'))[0];assert.equal(output.sizeChart.available,false);assert.deepEqual(output.sizeChart.imageUrls,[]);assert.ok(output.warnings.some(value=>/识别到表格/.test(value)));
  }
});
