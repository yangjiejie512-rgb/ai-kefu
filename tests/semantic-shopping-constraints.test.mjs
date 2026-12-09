import test from 'node:test';
import assert from 'node:assert/strict';
import {semanticShoppingConstraints as check} from '../server/semantic-shopping-constraints.mjs';

const source=(attrs=[],description='',title='营销标题不作证据')=>({id:'official-current-product',title,attrs:attrs.map(([name,value],index)=>({name,value,sourcePath:'product.attrs['+index+']'})),description});
function passes(sources,preferences,options){const result=check(sources,preferences,options);assert.equal(result.reason,undefined,result.reason);assert.ok(result.facts.length>0);for(const fact of result.facts){assert.equal(fact.sourceId,'official-current-product');assert.ok(/^product\.(?:attrs|desc_info\.desc)/u.test(fact.path));}return result;}

test('summer and spring-autumn require explicit current seasonal evidence and ignore all marketing titles',()=>{
  passes([source([['适用季节','夏季']])],{season:'summer'});passes([source([['适用季节','春秋']])],{season:'spring-autumn'});
  assert.ok(check([source([['适用季节','冬季']],'','夏季清凉推荐')],{season:'summer'}).reason);assert.ok(check([source([],'','春秋通勤款')],{season:'spring-autumn'}).reason);
  assert.ok(check([source([],'这不是夏季适用款。')],{season:'summer'}).reason);passes([source([],'这款适合春秋季穿着。')],{season:'spring-autumn'});
});

test('casual/commute/sport/sweet/simple style conditions use official style attributes or explicit scoped descriptions',()=>{
  for(const [style,value]of [['casual','休闲风'],['commute','通勤风'],['sport','运动风'],['sweet','甜美风'],['simple','简约风']])passes([source([['风格',value]])],{style});
  assert.ok(check([source([['风格','通勤风']])],{style:'sport'}).reason);assert.ok(check([source([],'另一款是运动风，这款未标注风格。')],{style:'sport'}).reason);assert.ok(check([source([],'本款不是甜美风。')],{style:'sweet'}).reason);passes([source([],'本款采用简约风格设计。')],{style:'simple'});
  assert.ok(check([source([],'This transport style is shown for reference.')],{style:'sport'}).reason);
});

test('midi and non-skirt long/short labels are checked rather than inferring fit from numeric measurements',()=>{
  passes([source([['裙长','中长款']])],{length:'midi'},{key:'skirt-separate'});assert.ok(check([source([['裙长','短裙']])],{length:'midi'},{key:'skirt'}).reason);assert.ok(check([source([['衣长','90厘米']])],{length:'midi'},{key:'coat'}).reason);
  passes([source([['裤长','短裤']])],{length:'short'},{key:'pants'});assert.ok(check([source([['裤长','长裤']])],{length:'short'},{key:'pants'}).reason);assert.ok(check([source([],'','夏季短裤')],{length:'short'},{key:'pants'}).reason);
});

test('normal or no warmth cannot silently accept explicitly thick insulation and need concrete thickness facts',()=>{
  passes([source([['厚薄','常规']])],{warmth:'normal'});passes([source([['厚薄','轻薄款']])],{warmth:'none'});
  for(const warmth of ['normal','none'])assert.ok(check([source([['厚薄','加绒加厚']])],{warmth}).reason);
  assert.ok(check([source([['面料成分','100%棉']])],{warmth:'none'}).reason);assert.ok(check([source([],'本款不是轻薄款。')],{warmth:'none'}).reason);
  assert.ok(check([source([],'本款按常规发货时间安排。')],{warmth:'normal'}).reason);
});

test('hot/cold climate needs supported season and construction, never an inferred temperature guarantee',()=>{
  const hot=passes([source([['适用季节','夏季'],['厚薄','薄款']])],{climate:'hot'});assert.equal(hot.facts.length,2);passes([source([['适用季节','冬季'],['厚薄','加厚']])],{climate:'cold'});
  assert.ok(check([source([['适用季节','夏季']])],{climate:'hot'}).reason);assert.ok(check([source([['适用季节','冬季'],['厚薄','薄款']])],{climate:'cold'}).reason);
  assert.ok(check([source([],'This summer clothing is available.')],{climate:'hot'}).reason);
  assert.deepEqual(check([],{season:'winter',warmth:'high',region:'东北',climate:'very-cold'}),{facts:[]});assert.deepEqual(check([],{warmth:'high',climate:'cold'}),{facts:[]});
});

test('the combined semantic hot-weather sport shorts request rejects known winter thick long trousers instead of dropping conditions',()=>{
  const requested={season:'summer',climate:'hot',style:'sport',length:'short'};
  assert.ok(check([source([['适用季节','冬季'],['厚薄','加厚'],['裤长','长裤']],'','夏季运动短裤')],requested,{key:'pants'}).reason);
  passes([source([['适用季节','夏季'],['厚薄','薄款'],['风格','运动风'],['裤长','短裤']])],requested,{key:'pants'});
  assert.ok(check([source([['适用季节','夏季'],['厚薄','薄款'],['风格','运动风'],['裤长','长裤']])],requested,{key:'pants'}).reason);
});
