import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeAftersaleCases,mergeAftersaleRefresh,aftersaleProductKey,aftersaleItemDefaults,aftersaleCaseActions,aftersaleCaseDefaults,aftersaleCaseTypeLabel,aftersaleCaseStatusLabel,aftersaleCaseNextStep,aftersaleOptionState,aftersalePrepareReadiness} from '../src/aftersales-view.mjs';

test('fetched aftersale type, status and amount replace order-only case IDs',()=>{
  const order={id:'100',aftersales:[{id:'200'},{id:'201'}]},detailed={id:'200',orderId:'100',type:2,status:10,amountCents:1234};
  assert.deepEqual(mergeAftersaleCases(order,[detailed]),[detailed,{id:'201'}]);
  assert.deepEqual(order.aftersales,[{id:'200'},{id:'201'}]);
});
test('details from a different order do not leak into the selected order or an empty panel',()=>{
  const stale={id:'200',orderId:'100',type:2,status:10,amountCents:1234};
  assert.deepEqual(mergeAftersaleCases({id:'101',aftersales:[]},[stale]),[]);
  assert.deepEqual(mergeAftersaleCases(null,[stale]),[]);
  assert.deepEqual(mergeAftersaleCases({id:'101',aftersales:[{id:'200'}]},[stale]),[{id:'200'}]);
});
test('direct case lookup remains visible when the order summary omits that case',()=>{
  const detailed={id:'200',orderId:'100',status:20};
  assert.deepEqual(mergeAftersaleCases({id:'100',aftersales:[]},[detailed]),[detailed]);
});

test('background shared-plan polling retains fetched case details and does not show another order details',()=>{
  const details={id:'200',orderId:'100',type:'EXCHANGE',status:'MERCHANT_WAIT_RECEIPT',amountCents:0};
  const updated=mergeAftersaleRefresh({cases:[details],plans:[]},{cases:[],plans:[{id:'plan'}]});
  assert.deepEqual(updated.plans,[{id:'plan'}]);
  assert.deepEqual(mergeAftersaleCases({id:'100',aftersales:[{id:'200'}]},updated.cases),[details]);
  assert.deepEqual(mergeAftersaleCases({id:'101',aftersales:[]},updated.cases),[]);
});

const line=(extra={})=>({productId:'10001796554228',skuId:'9223372036854775807',title:'测试商品',count:2,availableCount:2,paidCents:10001,...extra});
const order=(products=[line()],extra={})=>({id:'3740446668582734337',paidCents:12000,products,...extra});

test('one verified order line fills its exact IDs, full remaining quantity and its own paid amount',()=>{
  const original=order(),snapshot=structuredClone(original),result=aftersaleItemDefaults(original);
  assert.deepEqual(result,{orderId:original.id,productId:'10001796554228',skuId:'9223372036854775807',count:'2',amount:'100.01',amountSource:'product-paid',amountHint:'已带入所选商品实付金额；最终可退额度由平台在提交前再次核验。',maxCount:2});
  assert.equal(result.amount==='120.00',false);assert.deepEqual(original,snapshot);
  assert.equal(aftersaleProductKey(original.products[0]),'10001796554228:9223372036854775807');
});

test('selecting among multiple products never replaces a line amount with the order total',()=>{
  const first=line(),second=line({productId:'20002',skuId:'30002',count:1,availableCount:1,paidCents:2999}),value=order([first,second],{paidCents:13000});
  assert.equal(aftersaleItemDefaults(value),null);
  assert.equal(aftersaleItemDefaults(value,aftersaleProductKey(first)).amount,'100.01');
  assert.equal(aftersaleItemDefaults(value,second).amount,'29.99');
  assert.equal(aftersaleItemDefaults(value,'30002'),null);
});

test('partially returned or partially selected lines do not prorate an amount',()=>{
  const value=order();
  const partial=aftersaleItemDefaults(value,value.products[0],{count:'1'});
  assert.equal(partial.count,'1');assert.equal(partial.amount,'');assert.equal(partial.amountSource,null);assert.match(partial.amountHint,/不按件数估算/);
  const remaining=order([line({availableCount:1})]);
  assert.equal(aftersaleItemDefaults(remaining).count,'1');assert.equal(aftersaleItemDefaults(remaining).amount,'');
});

test('unknown or invalid quantities and monetary facts cannot create fabricated defaults',()=>{
  for(const extra of [{availableCount:null},{availableCount:3},{count:null},{availableCount:1.5}]){
    const value=order([line(extra)]),result=aftersaleItemDefaults(value,value.products[0]);
    assert.equal(result.count,'',JSON.stringify(extra));assert.equal(result.amount,'');
  }
  for(const paidCents of [null,undefined,-1,0,100.5,Number.MAX_SAFE_INTEGER]){
    const value=order([line({paidCents})]);assert.equal(aftersaleItemDefaults(value).amount,'',String(paidCents));
  }
  assert.equal(aftersaleItemDefaults(order([line({paidCents:12001})])).amount,'');
  assert.equal(aftersaleItemDefaults(order([line()],{paidCents:null})).amount,'');
});

test('a sold-out aftersale quantity is not auto-selected while an eligible other line may be',()=>{
  const unavailable=line({availableCount:0}),eligible=line({productId:'20002',skuId:'30002',count:1,availableCount:1,paidCents:2999});
  assert.equal(aftersaleItemDefaults(order([unavailable])),null);
  const forced=aftersaleItemDefaults(order([unavailable]),unavailable);assert.equal(forced.maxCount,0);assert.equal(forced.count,'');assert.equal(forced.amount,'');
  assert.equal(aftersaleItemDefaults(order([unavailable,eligible])).productId,'20002');
});

test('exchange and difference drafts use one item but do not assume a refund amount',()=>{
  const value=order();
  for(const operation of ['request-exchange','refund-difference']){
    const result=aftersaleItemDefaults(value,'',{operation});assert.equal(result.count,'1');assert.equal(result.amount,'');assert.equal(result.amountSource,null);
    assert.equal(aftersaleItemDefaults(value,'',{operation,count:'2'}).count,'');
  }
  assert.equal(aftersaleItemDefaults(value,'',{operation:'accept-refund'}),null);
});

test('long and ambiguous order line IDs are never coerced or selected by a duplicate SKU alone',()=>{
  assert.equal(aftersaleProductKey(line({skuId:9223372036854775807})), '');
  assert.equal(aftersaleItemDefaults(order([])),null);
  const first=line(),second=line({productId:'20002',paidCents:500});
  assert.notEqual(aftersaleProductKey(first),aftersaleProductKey(second));
  assert.equal(aftersaleItemDefaults(order([first,second]),'9223372036854775807'),null);
  assert.equal(aftersaleItemDefaults(order([first,{...first}]),aftersaleProductKey(first)),null);
  assert.equal(aftersaleItemDefaults(order([first],{id:3740446668582734337}),first),null);
});

test('existing application actions mirror only supported backend type and status combinations',()=>{
  for(const [type,status,expected] of [
    ['REFUND','MERCHANT_PROCESSING',['accept-refund']],['RETURN','MERCHANT_PROCESSING',['accept-return']],['EXCHANGE','MERCHANT_PROCESSING',['accept-return']],
    ['RETURN','MERCHANT_WAIT_RECEIPT',['accept-refund']],['EXCHANGE','MERCHANT_WAIT_RECEIPT',['exchange-ship']],['REFUND','MERCHANT_WAIT_RECEIPT',[]],['UNKNOWN','MERCHANT_PROCESSING',[]],['RETURN',10,[]],['RETURN','UNKNOWN',[]],
  ])assert.deepEqual(aftersaleCaseActions({type,status}),expected,type+' / '+status);
});

test('existing cases retain their platform amount and reason instead of refilling line or order amounts',()=>{
  const value=order(),row={id:'9223372036854775807',orderId:value.id,type:'REFUND',status:'MERCHANT_PROCESSING',amountCents:1234,reason:'  不合适  '};
  const result=aftersaleCaseDefaults(value,row);
  assert.deepEqual(result,{orderId:value.id,aftersaleId:row.id,operation:'accept-refund',amount:'12.34',amountSource:'platform-aftersale',amountHint:'已读取平台售后申请金额，最终退款金额以平台复核为准。',reason:'不合适'});
  assert.equal(row.reason,'  不合适  ');
  assert.equal(aftersaleCaseDefaults(value,{...row,orderId:'other'}),null);
  assert.equal(aftersaleCaseDefaults(value,{id:row.id}),null);
  assert.equal(aftersaleCaseDefaults(value,{...row,id:9223372036854775807}),null);
});

test('case drafts do not invent money, editable identifiers or actionable statuses from incomplete data',()=>{
  const value=order(),row={id:'200',orderId:value.id,type:'REFUND',status:'UNKNOWN',amountCents:null};
  const unknown=aftersaleCaseDefaults(value,row);assert.equal(unknown.operation,'');assert.equal(unknown.amount,'');assert.equal(unknown.reason,'');assert.equal(unknown.productId,undefined);assert.equal(unknown.skuId,undefined);
  const inconsistent=aftersaleCaseDefaults(value,{...row,amountCents:12001});assert.equal(inconsistent.amount,'');assert.match(inconsistent.amountHint,/超过订单实付/);
  assert.equal(aftersaleCaseTypeLabel('REFUND'),'仅退款');assert.equal(aftersaleCaseTypeLabel(1),'待核实');
  assert.equal(aftersaleCaseTypeLabel('constructor'),'待核实');assert.equal(aftersaleCaseStatusLabel('toString'),'待核实');
  assert.equal(aftersaleCaseStatusLabel('MERCHANT_WAIT_RECEIPT'),'待商家确认收货');assert.equal(aftersaleCaseStatusLabel('UNRECOGNIZED'),'待核实');
});

test('all documented platform states have readable labels without expanding supported financial actions',()=>{
  const states=['USER_CANCELD','MERCHANT_PROCESSING','MERCHANT_REJECT_REFUND','MERCHANT_REJECT_RETURN','USER_WAIT_RETURN','RETURN_CLOSED','MERCHANT_WAIT_RECEIPT','MERCHANT_OVERDUE_REFUND','MERCHANT_REFUND_SUCCESS','MERCHANT_RETURN_SUCCESS','PLATFORM_REFUNDING','PLATFORM_REFUND_FAIL','USER_WAIT_CONFIRM','MERCHANT_REFUND_RETRY_FAIL','MERCHANT_FAIL','USER_WAIT_CONFIRM_UPDATE','USER_WAIT_HANDLE_MERCHANT_AFTER_SALE','WAIT_PACKAGE_INTERCEPT','MERCHANT_REJECT_EXCHANGE','MERCHANT_REJECT_RESHIP','USER_WAIT_RECEIPT','MERCHANT_EXCHANGE_SUCCESS','MERCHANT_WAIT_RESHIP','MERCHANT_RESHIP_OVERDUE','PLATFORM_PROCESSING','RESHIP_SUCCESS'];
  for(const status of states){
    assert.doesNotMatch(aftersaleCaseStatusLabel(status),/待核实/,status);
    assert.ok(aftersaleCaseNextStep({type:'RETURN',status}).length>8,status);
    if(!['MERCHANT_PROCESSING','MERCHANT_WAIT_RECEIPT'].includes(status))assert.deepEqual(aftersaleCaseActions({type:'RETURN',status}),[],status);
  }
  assert.equal(aftersaleCaseTypeLabel('RESHIP'),'补寄');
  assert.deepEqual(aftersaleCaseActions({type:'RESHIP',status:'MERCHANT_WAIT_RESHIP'}),[]);
});

test('approved return applications wait for buyer logistics and receipt verification instead of offering another approval or immediate refund',()=>{
  const row={type:'RETURN',status:'USER_WAIT_RETURN'};
  assert.equal(aftersaleCaseStatusLabel(row.status),'待买家寄回商品');
  assert.match(aftersaleCaseNextStep(row),/无需重复同意/);
  assert.match(aftersaleCaseNextStep(row),/等待买家寄回并填写退货单号/);
  assert.match(aftersaleCaseNextStep(row),/收到商品并核验后再确认退款/);
  assert.deepEqual(aftersaleCaseActions(row),[]);
  assert.match(aftersaleCaseNextStep({...row,type:'EXCHANGE'}),/换货退回阶段/);
  assert.doesNotMatch(aftersaleCaseNextStep({...row,type:'EXCHANGE'}),/退款/);
  assert.match(aftersaleCaseNextStep({...row,type:'UNKNOWN'}),/按售后类型处理/);
  assert.doesNotMatch(aftersaleCaseNextStep({...row,type:'UNKNOWN'}),/退款|换货/);
});

test('merchant review separates approving return from a direct refund and exchange dispatch',()=>{
  assert.match(aftersaleCaseNextStep({type:'RETURN',status:'MERCHANT_PROCESSING'}),/不会立即退款/);
  assert.match(aftersaleCaseNextStep({type:'REFUND',status:'MERCHANT_PROCESSING'}),/会直接退款/);
  assert.match(aftersaleCaseNextStep({type:'RETURN',status:'MERCHANT_WAIT_RECEIPT'}),/收到并核验退回商品后，再处理退款/);
  assert.match(aftersaleCaseNextStep({type:'EXCHANGE',status:'MERCHANT_WAIT_RECEIPT'}),/再登记换货发货信息/);
});

test('unknown platform states retain their code and remain non-actionable',()=>{
  for(const status of ['NEW_PLATFORM_STATE',8,'8','constructor','toString']){
    assert.equal(aftersaleCaseStatusLabel(status),'待核实');
    assert.ok(aftersaleCaseNextStep({type:'RETURN',status}).includes(String(status)));
    assert.match(aftersaleCaseNextStep({type:'RETURN',status}),/请刷新并在微信小店后台核实/);
    assert.deepEqual(aftersaleCaseActions({type:'RETURN',status}),[]);
  }
  assert.equal(aftersaleCaseStatusLabel(undefined),'待核实');
  assert.match(aftersaleCaseNextStep({type:'RETURN'}),/平台未返回售后状态/);
});

test('a waiting-return display does not weaken the refund amount guard for an existing application',()=>{
  const value=order([line({paidCents:22240})],{paidCents:22240});
  const row={id:'200',orderId:value.id,type:'RETURN',status:'USER_WAIT_RETURN',amountCents:24990,platformDiscountReturnAmount:2750};
  const result=aftersaleCaseDefaults(value,row);
  assert.equal(result.operation,'');assert.equal(result.amount,'');assert.equal(result.amountSource,null);
  assert.match(result.amountHint,/超过订单实付/);
  assert.match(aftersaleCaseNextStep(row),/收到商品并核验后/);
  assert.deepEqual(aftersaleCaseActions(row),[]);
});

test('return option states distinguish unread, loading, failed and a genuinely empty official list',()=>{
  const unread=aftersaleOptionState();assert.equal(unread.state,'unread');assert.equal(unread.canSelect,false);assert.match(unread.message,/尚未读取/);assert.doesNotMatch(unread.placeholder,/正在/);
  const loading=aftersaleOptionState({loading:true});assert.equal(loading.state,'loading');assert.match(loading.placeholder,/正在读取/);
  const failed=aftersaleOptionState({error:'合成接口读取失败'});assert.equal(failed.state,'failed');assert.equal(failed.canSelect,false);assert.match(failed.message,/合成接口读取失败/);assert.doesNotMatch(failed.placeholder,/正在/);
  const empty=aftersaleOptionState({checked:true,items:[]});assert.equal(empty.state,'empty');assert.equal(empty.hasSelection,false);assert.match(empty.message,/微信小店后台.*配置/);assert.doesNotMatch(empty.placeholder,/正在/);
});

test('only a current selected option is ready, and a reason error remains visible independently of usable addresses',()=>{
  const address=aftersaleOptionState({checked:true,items:[{id:'600'}],selectedId:'600'});
  assert.equal(address.canSelect,true);assert.equal(address.hasSelection,true);
  assert.equal(aftersaleOptionState({checked:true,items:[{id:'600'}],selectedId:'601'}).hasSelection,false);
  assert.equal(aftersaleOptionState({checked:false,items:[{id:'600'}],selectedId:'600'}).hasSelection,false);
  const reason=aftersaleOptionState({kind:'reason',checked:true,error:'微信未返回可核实的售后原因',items:[],selectedId:''});
  assert.equal(reason.state,'failed');assert.match(reason.message,/售后原因.*微信未返回/);assert.equal(address.hasSelection,true);
});

const readyReturn=overrides=>{
  const selectedProduct=line(),found=order([selectedProduct]);
  const form={...aftersaleItemDefaults(found),'operation':'request-return',addressId:'600',reasonCode:'700',reason:'已与买家核实的原因',description:''};
  return aftersalePrepareReadiness({form,manual:true,canPrepare:true,order:found,selectedProduct,addressState:aftersaleOptionState({checked:true,items:[{id:'600'}],selectedId:form.addressId}),reasonState:aftersaleOptionState({kind:'reason',checked:true,items:[{id:'700'}],selectedId:form.reasonCode}),...overrides});
};

test('the reported empty-address or failed-reason form cannot present an enabled preparation action',()=>{
  assert.equal(readyReturn().canSubmit,true);
  const emptyAddress=readyReturn({addressState:aftersaleOptionState({checked:true})});
  assert.equal(emptyAddress.canSubmit,false);assert.match(emptyAddress.reason,/退货收件地址.*微信小店后台/);
  const missingAddress=readyReturn({addressState:aftersaleOptionState({checked:true,items:[{id:'600'}]})});assert.equal(missingAddress.canSubmit,false);assert.match(missingAddress.reason,/请选择/);
  const failedReason=readyReturn({reasonState:aftersaleOptionState({kind:'reason',checked:true,error:'售后原因权限未核实'})});
  assert.equal(failedReason.canSubmit,false);assert.match(failedReason.reason,/售后原因权限未核实/);
  const emptyReason=readyReturn({reasonState:aftersaleOptionState({kind:'reason',checked:true})});assert.equal(emptyReason.canSubmit,false);assert.match(emptyReason.reason,/未返回可选的退货原因/);
});

test('readiness retains manual ownership, processing and required-order boundaries',()=>{
  for(const [input,pattern]of [[{manual:false},/人工接管/],[{canPrepare:false},/认领/],[{busy:true},/等待/],[{order:null},/订单/],[{selectedProduct:null},/商品/],[{descriptionLength:501},/500/]]){
    const result=readyReturn(input);assert.equal(result.canSubmit,false);assert.match(result.reason,pattern);
  }
});

test('missing draft identifiers, quantity, amount or reason do not become ready through optional notes',()=>{
  const selectedProduct=line(),found=order([selectedProduct]),defaults=aftersaleItemDefaults(found);
  const form={...defaults,operation:'request-return',addressId:'600',reasonCode:'700',reason:'已核实',description:'备注有油渍'};
  for(const [patch,pattern]of [[{orderId:'999'},/订单/],[{productId:''},/商品/],[{count:''},/数量/],[{amount:'0.00'},/金额/],[{reason:''},/原因/]]){
    const result=readyReturn({form:{...form,...patch}});assert.equal(result.canSubmit,false);assert.match(result.reason,pattern);
  }
});

test('existing application readiness follows its supported action without requiring irrelevant new-application reasons',()=>{
  const found=order(),form={orderId:found.id,aftersaleId:'200',operation:'accept-refund',amount:'10.00',reason:''};
  assert.equal(aftersalePrepareReadiness({form,manual:true,canPrepare:true,order:found,caseActions:['accept-refund']}).canSubmit,true);
  const invalid=aftersalePrepareReadiness({form,manual:true,canPrepare:true,order:found,caseActions:[]});assert.equal(invalid.canSubmit,false);assert.match(invalid.reason,/平台状态/);
});
