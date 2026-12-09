import test from 'node:test';import assert from 'node:assert/strict';
import {guardOfficialSizeReference as guard} from '../server/size-reference-guard.mjs';
const sources=[{id:'official',source:'wechat-official-online-product',skuAttributes:[{name:'尺码',value:'M(90-110斤)'},{name:'尺码',value:'L(110-130斤)'},{name:'尺码',value:'XL(130-150斤)'},{name:'尺码',value:'2XL(150-170斤)'}]}];
test('the screenshot response cannot add 2XL solely because the buyer has a belly',()=>{
 const result=guard({question:'请问有肚子的中年妇女，高170重136穿多大？',reply:'建议XL，若有肚子也可考虑2XL。',sources});
 assert.equal(result.action,'clarify');assert.match(result.reply,/136.*XL（130–150斤）/);assert.match(result.reply,/腰围/);assert.doesNotMatch(result.reply,/2XL/);assert.match(result.reply,/136是斤对吗/);
});
test('confirmed buyer weight and corrections use their own units and latest supplied value',()=>{
 const result=guard({question:'穿什么码？',history:[{role:'buyer',body:'我130斤'},{role:'buyer',body:'说错了，是136斤，有肚子'}],reply:'给您推荐2XL',sources});
 assert.match(result.reply,/136斤可先参考XL/);assert.doesNotMatch(result.reply,/是斤对吗|2XL/);
 assert.match(guard({question:'体重68公斤穿多大？',reply:'考虑2XL',sources}).reply,/68公斤可先参考XL/);
});
test('proper single references, overlap, unknown weight and other intents remain model decisions',()=>{
 assert.equal(guard({question:'136斤穿多大？',reply:'按标注可以参考XL。',sources}),null);
 assert.equal(guard({question:'130斤穿多大？',reply:'L和XL在边界，您喜欢哪种松紧？',sources}),null);
 assert.equal(guard({question:'穿多大？',reply:'考虑2XL',sources}),null);
 assert.equal(guard({question:'对比一下各码区别',reply:'XL和2XL',sources}),null);
 assert.equal(guard({question:'136斤穿多大？',reply:'考虑2XL',sources:[{...sources[0],source:'buyer-image'}]}),null);
});
