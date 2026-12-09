import test from 'node:test';
import assert from 'node:assert/strict';
import {splitWechatEmojis} from '../src/wechat-emojis.mjs';
import {WECHAT_EMOJI_COMPATIBILITY} from '../src/wechat-emoji-data.mjs';

const display=text=>splitWechatEmojis(text).map(part=>part.text).join('');
const source=text=>splitWechatEmojis(text).map(part=>part.token||part.text).join('');

test('buyer legacy smile and case-sensitive grin/eye-roll codes become accessible display pieces',()=>{
  const raw='您好/::) /::D /::d [捂脸]';
  assert.equal(display(raw),'您好🙂 😁 🙄 🤦');
  assert.equal(source(raw),raw);
  const smile=splitWechatEmojis(raw).find(part=>part.token==='/::)');
  assert.deepEqual(smile,{text:'🙂',emoji:'🙂',label:'微笑',token:'/::)'});
  assert.equal(display('Hi/::) M/::) 好的/::)'),'Hi🙂 M🙂 好的🙂');
});

test('adjacent legacy and named codes render every emoji without consuming ordinary adjoining words',()=>{
  for(const [raw,expected] of [
    ['/::)/::)','🙂🙂'],['/:bye/:rose','👋🌹'],
    ['Hi/::D/:rose[捂脸]','Hi😁🌹🤦'],['谢谢[微笑]/::)/::<','谢谢🙂🙂😢'],
    ["/::'( /::<",'😭 😢'],['/::)收到','🙂收到'],
  ]){
    assert.equal(display(raw),expected,raw);assert.equal(source(raw),raw);
  }
});

test('classic protocol associations remain distinct and reversible for every adjacent pair',()=>{
  const rows=WECHAT_EMOJI_COMPATIBILITY.filter(row=>row[3]);
  assert.equal(rows.length,105);assert.equal(new Set(rows.map(row=>row[3])).size,105);
  for(const left of rows)for(const right of rows){
    const raw=left[3]+right[3],parts=splitWechatEmojis(raw);
    assert.deepEqual(parts.map(part=>part.token),[left[3],right[3]],raw);
    assert.equal(parts.map(part=>part.token||part.text).join(''),raw);
  }
});

test('unknown, nested, incomplete and code-like bracket text remains literal',()=>{
  for(const raw of ['[未知表情]','[Tears]','[[Smile]]','[x[微笑]y]','[未知/::)]','[未结束/::)',
    '/::unknown','/:roseUnknown','/:UNKNOWN','/:byebye','/::z']){
    assert.equal(display(raw),raw,raw);assert.equal(source(raw),raw);
  }
  assert.equal(display('[JOY][Cry][愛你][No]'),'😂😭🤟🙅');
});

test('pasted URLs and explicit paths keep their exact source bytes',()=>{
  for(const raw of [
    'https://example.test/[Smile]/::)/receipt?q=/:rose',
    'www.example.test/a/::D','ftp://example.test/::)',
    'C:/tmp/::)/receipt','C:\\tmp\\/::)\\receipt','\\\\server\\share\\/::)',
    '/tmp/::)/receipt','./tmp/::)','../tmp/[Smile]/::)','reports/archive/::)',
    '/::)/receipt','/:rose/receipt',
  ])assert.equal(display(raw),raw,raw);
});

test('inline and fenced code stay literal while the following chat emoji still renders',()=>{
  const tick=String.fromCharCode(96);
  for(const marker of [tick,tick.repeat(3),'~~~']){
    const raw=marker+' /::) [微笑] '+marker+' 收到/::)';
    assert.equal(display(raw),marker+' /::) [微笑] '+marker+' 收到🙂');
    assert.equal(source(raw),raw);
  }
  assert.equal(display(tick+'unclosed /::) [微笑]'),tick+'unclosed /::) [微笑]');
});

test('text resembling markup is never treated as a filesystem path around a real emoji',()=>{
  const raw='<script>alert(1)</script>/::)';
  assert.equal(display(raw),'<script>alert(1)</script>🙂');
  assert.equal(source(raw),raw);
});

test('maximum reception text stays bounded and long unexpected text is preserved intact',()=>{
  const atLimit='字'.repeat(5996)+'/::)';assert.equal(atLimit.length,6000);
  assert.equal(display(atLimit),'字'.repeat(5996)+'🙂');assert.equal(source(atLimit),atLimit);
  const tooLong=atLimit+'字';assert.deepEqual(splitWechatEmojis(tooLong),[{text:tooLong}]);
  for(const value of [null,undefined,42,{},''])assert.deepEqual(splitWechatEmojis(value),[]);
});
