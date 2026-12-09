import test from 'node:test';
import assert from 'node:assert/strict';
import {createSizeChartExtractor} from '../server/size-chart-extraction.mjs';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC1sAAAAASUVORK5CYII=';
const image={data:png,mimeType:'image/png',name:'尺码表.png'};
const response=(content,finish='stop')=>Response.json({choices:[{message:{content:JSON.stringify(content)},finish_reason:finish}]});
test('size chart extraction uses only the Qwen image endpoint and returns an unreviewed transcription',async()=>{
  let request;const extract=createSizeChartExtractor({getKey:()=> 'synthetic-vision-key',fetchImpl:async(url,options)=>{request={url,options,body:JSON.parse(options.body)};return response({text:'尺码 | 胸围(cm) | 建议体重(斤)\nM | 105 | 90-110',warnings:['请核对测量单位']});}});
  const result=await extract({image});assert.equal(request.url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');assert.equal(request.body.model,'qwen3-vl-plus');assert.equal(request.body.messages[1].content[0].image_url.url,'data:image/png;base64,'+png);assert.equal(request.body.enable_thinking,false);assert.equal(result.reviewRequired,true);assert.match(result.text,/105/);assert.ok(!JSON.stringify(result).includes('synthetic-vision-key'));
});
test('missing credentials and invalid images never make an outgoing request',async()=>{
  const extract=createSizeChartExtractor({getKey:()=>'',fetchImpl:()=>assert.fail('must not call')});await assert.rejects(extract({image}),error=>error.status===409);await assert.rejects(extract({image:{data:Buffer.from('not image').toString('base64'),mimeType:'image/png'}}));
  await assert.rejects(extract({image:{url:'https://private.example/secret'}}));
});
test('provider failures, truncation and invalid OCR output cannot become approved knowledge or leak provider details',async()=>{
  for(const fetchImpl of [async()=>new Response('private-key-or-provider-detail',{status:403}),async()=>response({text:'M 105',warnings:[]},'length'),async()=>response({text:123,warnings:[]}),async()=>{throw Error('private-secret');}]){
    const extract=createSizeChartExtractor({getKey:()=> 'synthetic-vision-key',fetchImpl});await assert.rejects(extract({image}),error=>error.status===502&&!/private|synthetic/.test(error.message));
  }
  const empty=createSizeChartExtractor({getKey:()=> 'synthetic',fetchImpl:async()=>response({text:'',warnings:['图片中没有可读尺码表']})});assert.equal((await empty({image})).text,'');
});
