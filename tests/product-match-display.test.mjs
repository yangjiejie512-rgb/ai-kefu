import test from 'node:test';
import assert from 'node:assert/strict';
import {messageProductMatch} from '../src/product-match-display.mjs';
const original={status:'unmatched'},buyer={id:'buyer-04325',role:'buyer',conversation_id:'shop-chat',meta:{productMatch:original}};
const verified={status:'unmatched',officialVerified:true,nativeProductId:'10001795346085',title:'04325 本店裤子'};
const answer={id:'answer',role:'assistant',conversation_id:'shop-chat',meta:{replyTo:buyer.id,delivery:'sent',productMatch:verified}};
test('a local-only unmatched badge uses the live shop proof for that exact buyer turn',()=>{
  assert.equal(messageProductMatch(buyer,[buyer,answer]),verified);
  assert.equal(messageProductMatch({...buyer,meta:JSON.stringify(buyer.meta)},[buyer,{...answer,meta:JSON.stringify(answer.meta)}]).officialVerified,true);
});
test('a different turn, conversation, cancelled draft or unverified match cannot rewrite the badge',()=>{
  for(const row of [{...answer,meta:{...answer.meta,replyTo:'another-buyer'}},{...answer,conversation_id:'another-chat'},
    {...answer,meta:{...answer.meta,delivery:'cancelled'}},{...answer,meta:{...answer.meta,productMatch:{...verified,officialVerified:false}}}]){
    assert.equal(messageProductMatch(buyer,[buyer,row]),original);
  }
});
