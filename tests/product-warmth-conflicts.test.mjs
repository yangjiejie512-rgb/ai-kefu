import test from'node:test';
import assert from'node:assert/strict';
import {needsHighWarmth,productWarmthEvidence}from'../server/product-warmth.mjs';
const preferences={season:'winter',warmth:'high',region:'东北',climate:'very-cold'};
const source=()=>({id:'official',attrs:[{name:'适用季节',value:'冬季',sourcePath:'product.attrs[0]'},{name:'厚薄',value:'加厚',sourcePath:'product.attrs[1]'},{name:'填充物',value:'白鸭绒',sourcePath:'product.attrs[2]'}],description:''});

test('explicit ordinary thickness cannot be overridden by thick winter marketing in description',()=>{
  const current=source();current.attrs[1].value='常规';current.description='冬季加厚款。填充物：白鸭绒。';
  const result=productWarmthEvidence([current],preferences);assert.equal(result.facts,undefined);assert.match(result.reason,/常规|严寒/);
});

test('an explicit severe-cold exclusion wins over otherwise complete winter/thickness/filling evidence',()=>{
  for(const update of [value=>value.attrs.push({name:'适用场景',value:'不适合东北严寒'}),value=>{value.description='本款无法抵御东北冬季严寒。';}]){
    const current=source();update(current);const result=productWarmthEvidence([current],preferences);assert.equal(result.facts,undefined);assert.match(result.reason,/严寒/);
  }
});

test('accepted warm construction evidence carries no claim of adequate temperature protection',()=>{
  const result=productWarmthEvidence([source()],preferences);assert.equal(result.warmthProof.verified,true);assert.equal(result.warmthProof.temperatureGuarantee,false);
  assert.equal(result.facts.length,3);assert.ok(result.facts.every(fact=>fact.path.startsWith('product.attrs[')));
});

test('a retained region does not force high warmth after summer selection or a cancelled warmth request',()=>{
  for(const preference of [{region:'东北'},{region:'东北',season:'summer'},{region:'东北',season:'summer',warmth:'low',climate:'warm'}]){
    assert.equal(needsHighWarmth(preference),false);assert.deepEqual(productWarmthEvidence([],preference),{facts:[],rankScore:0});
  }
});

test('explicit high warmth, very cold climate and northeast winter still require warmth proof',()=>{
  for(const preference of [preferences,{warmth:'high'},{climate:'very-cold'},{region:'东北',season:'winter'}]){
    assert.equal(needsHighWarmth(preference),true);assert.equal(productWarmthEvidence([],preference).facts,undefined);
  }
});
