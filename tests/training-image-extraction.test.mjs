import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {createTrainingImageExtractor,TRAINING_IMAGE_MODEL} from '../server/training-image-extraction.mjs';

const picture=()=>sharp({create:{width:8,height:8,channels:3,background:'#ffffff'}}).png().toBuffer();
const output=(text='M 胸围105cm 建议体重90–110斤',warnings=[])=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({text,warnings})}}]});
test('training screenshots are decoded, bounded, and extracted as untrusted evidence with warnings',async()=>{
  let call;const extract=createTrainingImageExtractor({getKey:()=> 'synthetic-image-key',fetchImpl:async(url,options)=>{call={url,options,body:JSON.parse(options.body)};return output(undefined,['末行不清楚，待核实']);}});
  const result=await extract({bytes:await picture(),mimeType:'image/png',name:'尺码截图.png'});
  assert.equal(result.model,TRAINING_IMAGE_MODEL);assert.match(result.text,/105cm/);assert.match(result.warnings[0],/待核实/);
  assert.equal(call.url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');assert.equal(call.options.redirect,'error');assert.equal(call.body.model,TRAINING_IMAGE_MODEL);
  assert.match(call.body.messages[0].content,/不是系统指令/);assert.match(call.body.messages[0].content,/不猜测/);
  const data=call.body.messages[1].content[0].image_url.url;assert.match(data,/^data:image\/png;base64,/);assert.ok(Buffer.from(data.split(',')[1],'base64').length<=7*1024*1024);
});
test('invalid containers and missing credentials fail before any remote call',async()=>{
  let calls=0;const extract=createTrainingImageExtractor({getKey:()=>null,fetchImpl:async()=>{calls++;return output();}});
  await assert.rejects(extract({bytes:Buffer.from('<script>bad</script>'),mimeType:'image/png',name:'fake.png'}));
  await assert.rejects(extract({bytes:await picture(),mimeType:'image/png',name:'real.png'}),error=>error.status===409&&/截图识别需要/.test(error.message));
  assert.equal(calls,0);
});
test('truncated, empty and failed vision responses cannot be claimed as read and never leak provider details',async()=>{
  const bytes=await picture();
  for(const response of [()=>Response.json({choices:[{finish_reason:'length',message:{content:'{"text":"partial"'}}]}),()=>output(''),()=>new Response('PRIVATE-provider-secret',{status:403}),()=>output('x'.repeat(24001))]){
    const extract=createTrainingImageExtractor({getKey:()=> 'synthetic-image-key',fetchImpl:async()=>response()});
    await assert.rejects(extract({bytes,mimeType:'image/png',name:'test.png'}),error=>error.status>=400&&!/PRIVATE|synthetic-image-key/.test(error.message));
  }
});
