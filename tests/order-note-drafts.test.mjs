import test from 'node:test';
import assert from 'node:assert/strict';
import {appendInternalNoteToPlatformDraft,orderNoteCharacters} from '../shared/order-note-drafts.mjs';

test('appending preserves the complete platform text and keeps internal and platform drafts separate',()=>{
  const input={internalDraft:'买家要求周五发货\n同事请留意',platformText:'原来的微信备注',platformDraft:'原来的微信备注\n人工补充草稿'},snapshot=structuredClone(input);
  const result=appendInternalNoteToPlatformDraft(input);
  assert.equal(result.ok,true);assert.equal(result.changed,true);assert.equal(result.alreadyIncluded,false);assert.equal(result.issue,null);
  assert.equal(result.platformDraft,'原来的微信备注\n人工补充草稿\n买家要求周五发货\n同事请留意');assert.equal(result.internalDraft,input.internalDraft);assert.deepEqual(input,snapshot);
});

test('only an absent platform draft falls back to the snapshot, including an intentionally empty edit',()=>{
  assert.equal(appendInternalNoteToPlatformDraft({internalDraft:'新说明',platformText:'平台原文'}).platformDraft,'平台原文\n新说明');
  assert.equal(appendInternalNoteToPlatformDraft({internalDraft:'新说明',platformText:'平台原文',platformDraft:''}).platformDraft,'新说明');
  assert.equal(appendInternalNoteToPlatformDraft({internalDraft:'新说明',platformText:'平台原文',platformDraft:'人工重新写的草稿'}).platformDraft,'人工重新写的草稿\n新说明');
});

test('the same complete single or multiline explanation is not appended twice',()=>{
  for(const [platformDraft,internalDraft] of [['加急发货','加急发货'],['旧说明\n加急发货\n保留尾注','加急发货'],['旧说明\n周五发货\n同事核对\n尾注','周五发货\n同事核对'],['旧说明\r\n周五发货\r\n同事核对','周五发货\n同事核对'],['旧说明\n  周五发货  \n尾注',' 周五发货\n']]){
    const result=appendInternalNoteToPlatformDraft({internalDraft,platformDraft});assert.equal(result.ok,true);assert.equal(result.platformDraft,platformDraft);assert.equal(result.internalDraft,internalDraft);assert.equal(result.changed,false);assert.equal(result.alreadyIncluded,true);
  }
  const once=appendInternalNoteToPlatformDraft({internalDraft:'完整说明',platformDraft:'旧说明'}),twice=appendInternalNoteToPlatformDraft({internalDraft:'完整说明',platformDraft:once.platformDraft});assert.equal(twice.platformDraft,once.platformDraft);assert.equal(twice.alreadyIncluded,true);
});

test('substring overlap, negation, partial lines and punctuation never discard a new complete note',()=>{
  for(const [platformDraft,internalDraft] of [['请勿加急','加急'],['加急发货','加急'],['加急','加急发货'],['旧备注：加急','加急'],['前缀A\nB后缀','A\nB'],['加急；周五发货','周五发货'],['A\n\nB','A\nB'],['ＡＢＣ','ABC']]){
    const result=appendInternalNoteToPlatformDraft({internalDraft,platformDraft});assert.equal(result.ok,true);assert.equal(result.alreadyIncluded,false);assert.equal(result.platformDraft,platformDraft+'\n'+internalDraft);assert.equal(result.changed,true);
  }
});

test('raw whitespace, line endings, leading zeros and long order references are preserved',()=>{
  for(const [platformDraft,internalDraft,expected] of [[' 旧说明 \r\n','  新说明  ',' 旧说明 \r\n  新说明  '],['旧说明\n','新说明','旧说明\n新说明'],['旧说明\r','新说明','旧说明\r新说明'],['00012','订单3700000000000000001','00012\n订单3700000000000000001']]){
    const result=appendInternalNoteToPlatformDraft({internalDraft,platformDraft});assert.equal(result.platformDraft,expected);assert.equal(result.internalDraft,internalDraft);
  }
});

test('the 500 Unicode code-point boundary includes the separator and never splits emoji',()=>{
  const exact=appendInternalNoteToPlatformDraft({platformDraft:'😀'.repeat(498),internalDraft:'补'});assert.equal(exact.ok,true);assert.equal(exact.characters,500);assert.equal(orderNoteCharacters(exact.platformDraft),500);
  const empty=appendInternalNoteToPlatformDraft({platformDraft:'',internalDraft:'😀'.repeat(500)});assert.equal(empty.ok,true);assert.equal(empty.characters,500);assert.equal(empty.platformDraft.length,1000);
  assert.equal(orderNoteCharacters('e\u0301😀中'),4);
});

test('overflow reports the full attempted size while returning both original drafts without truncation',()=>{
  const platformDraft='😀'.repeat(499),internalDraft='补';
  const result=appendInternalNoteToPlatformDraft({platformDraft,internalDraft});assert.equal(result.ok,false);assert.equal(result.changed,false);assert.equal(result.platformDraft,platformDraft);assert.equal(result.internalDraft,internalDraft);assert.equal(result.characters,499);assert.equal(result.issue.code,'PLATFORM_NOTE_TOO_LONG');assert.equal(result.issue.characters,501);assert.equal(result.issue.limit,500);assert.match(result.issue.message,/501.*500/);
  const longInternal='完整内部说明'.repeat(200),tooLong=appendInternalNoteToPlatformDraft({platformDraft:'原文',internalDraft:longInternal});assert.equal(tooLong.ok,false);assert.equal(tooLong.internalDraft,longInternal);assert.equal(tooLong.platformDraft,'原文');
});

test('a legacy oversized platform draft cannot bypass the limit through duplicate detection',()=>{
  const platformDraft='说明\n'+'字'.repeat(500),result=appendInternalNoteToPlatformDraft({platformDraft,internalDraft:'说明'});assert.equal(result.ok,false);assert.equal(result.alreadyIncluded,true);assert.equal(result.platformDraft,platformDraft);assert.equal(result.issue.code,'PLATFORM_NOTE_TOO_LONG');
});

test('empty, invalid and malformed text produces a problem without changing either destination',()=>{
  for(const internalDraft of ['', ' \n\t ',null,12,{},'错误\u0000内容','孤立\ud800','孤立\udfff']){
    const result=appendInternalNoteToPlatformDraft({platformDraft:'原草稿',internalDraft});assert.equal(result.ok,false);assert.equal(result.platformDraft,'原草稿');assert.equal(result.internalDraft,internalDraft);assert.equal(result.changed,false);assert.ok(result.issue.message);
  }
  assert.equal(appendInternalNoteToPlatformDraft({internalDraft:'正常',platformDraft:123}).issue.code,'INVALID_NOTE_TEXT');
  assert.equal(appendInternalNoteToPlatformDraft({internalDraft:'正常',platformDraft:null,platformText:'不能悄悄替换的原文'}).issue.code,'INVALID_NOTE_TEXT');
});

test('a stricter limit is respected and invalid limits cannot raise the 500-code-point bound',()=>{
  const small=appendInternalNoteToPlatformDraft({platformDraft:'原文',internalDraft:'新说明',limit:5});assert.equal(small.ok,false);assert.equal(small.issue.characters,6);
  for(const limit of [0,-1,501,1000,1.5,'500',null,NaN,Infinity]){const result=appendInternalNoteToPlatformDraft({platformDraft:'原草稿',internalDraft:'新说明',limit});assert.equal(result.ok,false);assert.equal(result.issue.code,'INVALID_NOTE_LIMIT');assert.equal(result.platformDraft,'原草稿');}
});
