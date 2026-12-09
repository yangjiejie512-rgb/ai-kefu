import test from 'node:test';
import assert from 'node:assert/strict';
import {splitWechatEmojis} from '../src/wechat-emojis.mjs';
import {chatTextParts} from '../src/chat-links.mjs';

const original=parts=>parts.map(part=>part.token||part.text).join('');
const displayed=parts=>parts.map(part=>part.text).join('');

test('a buyer facepalm shortcode renders as a labelled emoji without losing its source',()=>{
  assert.deepEqual(splitWechatEmojis('价格都不一样[Facepalm]'),[
    {text:'价格都不一样'},
    {text:'🤦',emoji:'🤦',label:'捂脸',token:'[Facepalm]'},
  ]);
  assert.deepEqual(splitWechatEmojis('[捂脸]'),[{text:'🤦',emoji:'🤦',label:'捂脸',token:'[捂脸]'}]);
});

test('common Chinese and English shortcodes can appear together with punctuation and line breaks',()=>{
  const source='您好[Smile]，[呲牙]\n[Chuckle][Lol][Sob][Doge][ThumbsUp][Shake][OK][Rose][Heart]';
  const parts=splitWechatEmojis(source);
  assert.equal(displayed(parts),'您好🙂，😁\n🤭😂😢🐶👍🤝👌🌹❤️');
  assert.equal(original(parts),source);
  assert.equal(displayed(splitWechatEmojis('[FACEPALM][grin][joy][Cry][Joyful]')),'🤦😁😂😭😄');
});

test('ordinary, unknown, nested and incomplete bracket text remains literal',()=>{
  for(const source of ['[商品] [订单号] [Tears] [__proto__]','[[Smile]]','[商品[Facepalm]]','[Smile','Facepalm]','[ Facepalm ]','[Face\npalm]']){
    assert.deepEqual(splitWechatEmojis(source),[{text:source}]);
  }
  const mixed='[[Smile]][未知]文字[Facepalm][商品[Rose]]';
  assert.equal(displayed(splitWechatEmojis(mixed)),'[[Smile]][未知]文字🤦[商品[Rose]]');
  assert.equal(original(splitWechatEmojis(mixed)),mixed);
});

test('markup-looking text and native Unicode emoji stay data, never HTML',()=>{
  const source='<img src=x onerror="alert(1)">🙂[Smile]<script>alert(1)</script>';
  const parts=splitWechatEmojis(source);
  assert.equal(parts[0].text,'<img src=x onerror="alert(1)">🙂');
  assert.equal(parts.at(-1).text,'<script>alert(1)</script>');
  assert.equal(original(parts),source);
  assert.deepEqual(splitWechatEmojis('😊🤦🏽‍♀️👍\n原文'),[{text:'😊🤦🏽‍♀️👍\n原文'}]);
});

test('empty and invalid inputs are safe, and oversized text is preserved intact',()=>{
  for(const value of ['',null,undefined,4,{},[]])assert.deepEqual(splitWechatEmojis(value),[]);
  const source='文'.repeat(6000)+'[Smile]';
  assert.deepEqual(splitWechatEmojis(source),[{text:source}]);
  const atLimit='文'.repeat(5993)+'[Smile]';
  assert.equal(atLimit.length,6000);assert.equal(splitWechatEmojis(atLimit).at(-1).emoji,'🙂');
});

test('chat link segmentation leaves URL bytes unchanged before plain-text emoji expansion',()=>{
  const source='您好[Facepalm] https://example.com/[Smile]/detail?q=[Heart]&v=1 发货[OK]';
  const parts=chatTextParts(source);
  const link=parts.find(part=>part.href);
  assert.equal(link.text,'https://example.com/[Smile]/detail?q=[Heart]&v=1');
  const result=parts.flatMap(part=>part.href?[part]:splitWechatEmojis(part.text));
  assert.equal(result.find(part=>part.href).text,link.text);
  assert.equal(displayed(result),'您好🤦 https://example.com/[Smile]/detail?q=[Heart]&v=1 发货👌');
});
