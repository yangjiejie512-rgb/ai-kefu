import test from 'node:test';
import assert from 'node:assert/strict';
import {sentRecommendationCards,selectedRecommendationCard} from '../shared/product-recommendation-context.mjs';
import {MAX_RECOMMENDATION_LIMIT} from '../shared/recommendation-limits.mjs';

const aid='multi-card-context-shop';
function delivered(count=MAX_RECOMMENDATION_LIMIT,extra={}){
  const cards=Array.from({length:count},(_,index)=>({id:String(10001+index),accountId:aid,title:'本店款式'+(index+1),status:5}));
  return {role:'assistant',body:'已核实的本店商品',meta:{mode:'stock-shopping',action:'answer',officialRecommendation:true,remote:true,delivery:'sent',sentAt:new Date().toISOString(),
    productCards:cards,stockRecommendation:{verified:true,items:cards.map(card=>({nativeProductId:card.id}))},...extra}};
}

test('four through eight fully delivered cards preserve every distinct ordered identity',()=>{
  for(let count=4;count<=8;count++){
    const message=delivered(count),cards=sentRecommendationCards(message,aid);assert.equal(cards.length,count);assert.deepEqual(cards.map(card=>card.id),message.meta.productCards.map(card=>card.id));
  }
});

test('Chinese and numeric ordinals from fourth through eighth select exactly that sent card',()=>{
  const message=delivered();
  for(const [index,chinese]of [[4,'四'],[5,'五'],[6,'六'],[7,'七'],[8,'八']])for(const question of ['第'+chinese+'款还有现货吗','第'+index+'件有5XL吗',index+'号发链接',chinese+'号这件']){
    assert.equal(selectedRecommendationCard(message,aid,question)?.id,String(10000+index),question);
  }
});

test('out-of-range or mixed ordinal references never silently choose another card',()=>{
  const message=delivered(4);
  for(const question of ['第五款','第8款','第十款','第18款','第0款','第一款和第四款','第一和第四款','第1款或者第4款','这款还有吗'])assert.equal(selectedRecommendationCard(message,aid,question),null,question);
  assert.equal(selectedRecommendationCard(delivered(1),aid,'第二款'),null);assert.equal(selectedRecommendationCard(delivered(1),aid,'这款')?.id,'10001');
});

test('queued, partially delivered, failed and unverified batches never establish followup context',()=>{
  for(const extra of [{delivery:'queued',deliveredParts:3},{delivery:'failed',deliveredParts:7},{delivery:'cancelled'},{remote:false},{officialRecommendation:false},{stockRecommendation:{verified:false,items:[]}},{sentAt:undefined},{sentAt:'invalid'},{handoffBlocking:true}]){
    const message=delivered(8,extra);assert.deepEqual(sentRecommendationCards(message,aid),[]);assert.equal(selectedRecommendationCard(message,aid,'第八款'),null);
  }
});

test('foreign, duplicate, off-sale, oversized and inconsistent multi-card metadata is rejected as a whole',()=>{
  for(const mutate of [message=>{message.meta.productCards[7].accountId='other';},message=>{message.meta.productCards[7].id=message.meta.productCards[0].id;},message=>{message.meta.productCards[7].status=11;},message=>{message.meta.stockRecommendation.items.pop();},message=>{message.meta.stockRecommendation.items[7].nativeProductId='99999';}]){
    const message=delivered();mutate(message);assert.deepEqual(sentRecommendationCards(message,aid),[]);
  }
  assert.deepEqual(sentRecommendationCards(delivered(9),aid),[]);assert.deepEqual(sentRecommendationCards(delivered(),'other-shop'),[]);
});
