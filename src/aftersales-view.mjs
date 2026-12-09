// Keep the order's case IDs, but prefer details fetched for that same order.
// A previous order's details must never appear after the operator switches.
export function mergeAftersaleCases(order,details=[]){
  if(!order?.id)return [];
  const cases=new Map((Array.isArray(order.aftersales)?order.aftersales:[]).filter(row=>row?.id).map(row=>[String(row.id),{...row}]));
  for(const row of Array.isArray(details)?details:[]){
    if(!row?.id||String(row.orderId||'')!==String(order.id))continue;
    cases.set(String(row.id),{...cases.get(String(row.id)),...row});
  }
  return [...cases.values()];
}

// The lightweight shared-plan poll has no platform case details of its own.
export function mergeAftersaleRefresh(previous,result){
  return {...previous,...result,cases:Array.isArray(result?.cases)&&result.cases.length?result.cases:previous?.cases||[]};
}

const id=value=>{
  if(typeof value==='number'&&!Number.isSafeInteger(value))return '';
  if(typeof value!=='string'&&typeof value!=='number')return '';
  const text=String(value);return /^\d{1,32}$/.test(text)?text:'';
};
const quantity=value=>Number.isSafeInteger(value)&&value>=0&&value<=999_999_999?value:null;
const money=value=>Number.isSafeInteger(value)&&value>0&&value<=99_999_999_999?value:null;
const amountText=value=>Math.trunc(value/100)+'.'+String(value%100).padStart(2,'0');
const itemOperations=new Set(['request-return','request-refund','request-exchange','refund-difference']);
const amountOperations=new Set(['request-return','request-refund']);

// SKU IDs alone are not a unique order-line selector. Retain both exact IDs;
// converting a long platform ID through Number would irreversibly round it.
export function aftersaleProductKey(product){
  const productId=id(product?.productId),skuId=id(product?.skuId);
  return productId&&skuId?productId+':'+skuId:'';
}

// Defaults are a draft for the operator to review. The server reads the order
// again before preparing/submitting; paidCents is not a platform refund limit.
// We only prefill the line's own entire paid amount for an entire, untouched
// quantity. Never allocate a whole order total or prorate a discounted line.
export function aftersaleItemDefaults(order,keyOrRow='',{operation='request-return',count:requestedCount}={}){
  const orderId=id(order?.id);if(!orderId||!itemOperations.has(operation))return null;
  const products=(Array.isArray(order.products)?order.products:[]).filter(row=>aftersaleProductKey(row));
  const key=typeof keyOrRow==='string'?keyOrRow:aftersaleProductKey(keyOrRow);
  const candidates=key?products.filter(row=>aftersaleProductKey(row)===key):products.filter(row=>{
    const count=quantity(row.count),available=quantity(row.availableCount);
    return count!==null&&count>0&&available!==null&&available>0&&available<=count;
  });
  // Duplicate platform lines are ambiguous, even if their display labels match.
  if(candidates.length!==1)return null;
  const product=candidates[0],originalCount=quantity(product.count),available=quantity(product.availableCount);
  const maxCount=originalCount!==null&&available!==null&&available<=originalCount?available:null;
  const desired=requestedCount===undefined
    ?['request-exchange','refund-difference'].includes(operation)?1:maxCount
    :typeof requestedCount==='string'&&/^[1-9]\d{0,8}$/.test(requestedCount)?Number(requestedCount):requestedCount;
  const selectedCount=quantity(desired),validCount=maxCount!==null&&selectedCount!==null&&selectedCount>0&&selectedCount<=maxCount
    &&(!['request-exchange','refund-difference'].includes(operation)||selectedCount===1);
  let amount='',amountSource=null,amountHint='';
  if(operation==='refund-difference')amountHint='退差价金额需按本次与买家核实的差价填写。';
  else if(operation==='request-exchange')amountHint='换货申请不自动填写退款金额。';
  else if(amountOperations.has(operation)){
    const linePaid=money(product.paidCents),orderPaid=money(order.paidCents);
    if(!validCount)amountHint=maxCount===0?'该商品当前没有可申请售后的数量。':'平台未返回可核实的售后数量，请先重新查询订单。';
    else if(selectedCount!==originalCount||maxCount!==originalCount)amountHint='本次为部分数量或该商品已有售后，退款金额请核实后填写，不按件数估算。';
    else if(linePaid===null||orderPaid===null)amountHint='平台未返回可核实的商品或订单实付金额，请核实后填写。';
    else if(linePaid>orderPaid)amountHint='商品实付与整单实付不一致，请先在平台核实金额。';
    else {amount=amountText(linePaid);amountSource='product-paid';amountHint='已带入所选商品实付金额；最终可退额度由平台在提交前再次核验。';}
  }
  return {orderId,productId:id(product.productId),skuId:id(product.skuId),count:validCount?String(selectedCount):'',amount,amountSource,amountHint,maxCount};
}

// These are exactly the transitions supported by server/aftersales.mjs. An
// unknown/numeric status is not translated into an actionable platform state.
export function aftersaleCaseActions(row){
  if(row?.status==='MERCHANT_PROCESSING'){
    if(row.type==='REFUND')return ['accept-refund'];
    if(['RETURN','EXCHANGE'].includes(row.type))return ['accept-return'];
  }
  if(row?.status==='MERCHANT_WAIT_RECEIPT'){
    if(row.type==='RETURN')return ['accept-refund'];
    if(row.type==='EXCHANGE')return ['exchange-ship'];
  }
  return [];
}

export function aftersaleCaseTypeLabel(type){
  return type==='REFUND'?'仅退款':type==='RETURN'?'退货退款':type==='EXCHANGE'?'换货':type==='RESHIP'?'补寄':'待核实';
}
// Read-only labels follow the official getaftersaleorder status enum. A known
// display state is not permission to add an action in aftersaleCaseActions.
const caseStatusLabels=Object.freeze({
  USER_CANCELD:'买家已取消申请',
  MERCHANT_PROCESSING:'待商家处理',
  MERCHANT_REJECT_REFUND:'商家已拒绝退款',
  MERCHANT_REJECT_RETURN:'商家已拒绝退货退款',
  USER_WAIT_RETURN:'待买家寄回商品',
  RETURN_CLOSED:'退货退款已关闭',
  MERCHANT_WAIT_RECEIPT:'待商家确认收货',
  MERCHANT_OVERDUE_REFUND:'商家逾期未退款',
  MERCHANT_REFUND_SUCCESS:'退款完成',
  MERCHANT_RETURN_SUCCESS:'退货退款完成',
  PLATFORM_REFUNDING:'平台退款中',
  PLATFORM_REFUND_FAIL:'平台退款失败',
  USER_WAIT_CONFIRM:'待买家确认',
  MERCHANT_REFUND_RETRY_FAIL:'商家打款失败，售后已关闭',
  MERCHANT_FAIL:'售后已关闭',
  USER_WAIT_CONFIRM_UPDATE:'待买家处理商家协商',
  USER_WAIT_HANDLE_MERCHANT_AFTER_SALE:'待买家处理商家发起的售后申请',
  WAIT_PACKAGE_INTERCEPT:'物流线上拦截中',
  MERCHANT_REJECT_EXCHANGE:'商家已拒绝换货',
  MERCHANT_REJECT_RESHIP:'商家已拒绝发货',
  USER_WAIT_RECEIPT:'待买家收货',
  MERCHANT_EXCHANGE_SUCCESS:'换货完成',
  MERCHANT_WAIT_RESHIP:'补寄待商家发货',
  MERCHANT_RESHIP_OVERDUE:'补寄发货超时',
  PLATFORM_PROCESSING:'平台审核中',
  RESHIP_SUCCESS:'补寄完成',
});
const statusCode=status=>typeof status==='string'&&status.trim()?status.replace(/[\x00-\x1f\x7f]/g,'').slice(0,120):typeof status==='number'&&Number.isSafeInteger(status)?String(status):'';
export function aftersaleCaseStatusLabel(status){
  return typeof status==='string'&&Object.hasOwn(caseStatusLabels,status)?caseStatusLabels[status]:'待核实';
}

export function aftersaleCaseNextStep(row){
  const status=row?.status,type=row?.type;
  if(status==='MERCHANT_PROCESSING'){
    if(type==='REFUND')return '请核对买家申请及退款金额；同意仅退款会直接退款。';
    if(type==='RETURN')return '待商家审核退货退款申请；同意退货并提供地址后，等待买家寄回，不会立即退款。';
    if(type==='EXCHANGE')return '待商家审核换货申请；同意后提供退货地址并等待买家寄回。';
    return '请在微信小店后台核实售后类型与当前可执行的处理步骤。';
  }
  if(status==='USER_WAIT_RETURN')return type==='EXCHANGE'
    ?'已进入换货退回阶段，无需重复同意。等待买家寄回并填写退货单号；收到商品并核验后再安排换货发出。'
    :type==='RETURN'?'已进入退货阶段，无需重复同意。等待买家寄回并填写退货单号；收到商品并核验后再确认退款。'
      :'已进入寄回阶段，等待买家寄回并填写退货物流；商家实际收货核验后再按售后类型处理。';
  if(status==='MERCHANT_WAIT_RECEIPT'){
    if(type==='RETURN')return '等待商家确认收到退货；收到并核验退回商品后，再处理退款。';
    if(type==='EXCHANGE')return '等待商家收货；收到并核验退回商品后，再登记换货发货信息。';
    return '请在微信小店后台核实售后类型与收货状态，再决定后续处理。';
  }
  const nextSteps={
    USER_CANCELD:'买家已取消本次申请，可查看平台记录；当前无需同意退货或退款。',
    MERCHANT_REJECT_REFUND:'商家已拒绝本次退款申请，可查看平台协商与处理记录。',
    MERCHANT_REJECT_RETURN:'商家已拒绝本次退货退款申请，可查看平台协商与处理记录。',
    RETURN_CLOSED:'本次退货退款已关闭，可查看平台记录确认最终结果。',
    MERCHANT_OVERDUE_REFUND:'平台显示商家逾期未退款，请先到微信小店后台核实处理结果，避免重复退款。',
    MERCHANT_REFUND_SUCCESS:'本次退款已完成，请以平台退款记录为准，不要重复提交。',
    MERCHANT_RETURN_SUCCESS:'本次退货退款已完成，请以平台退款记录为准，不要重复提交。',
    PLATFORM_REFUNDING:'平台正在退款，请等待平台结果并刷新状态，不要重复提交退款。',
    PLATFORM_REFUND_FAIL:'平台退款失败，请到微信小店后台核实失败原因及后续处理要求。',
    USER_WAIT_CONFIRM:'等待买家确认，请关注微信小店的下一步提示。',
    MERCHANT_REFUND_RETRY_FAIL:'平台显示商家打款失败且售后已关闭，请到微信小店后台核对最终记录。',
    MERCHANT_FAIL:'本次售后已关闭，请到微信小店后台查看关闭原因和处理记录。',
    USER_WAIT_CONFIRM_UPDATE:'等待买家处理商家协商，请等待买家回应后刷新状态。',
    USER_WAIT_HANDLE_MERCHANT_AFTER_SALE:'等待买家处理商家代发起的售后申请，请关注买家回应及平台更新。',
    WAIT_PACKAGE_INTERCEPT:'物流线上拦截处理中，请等待拦截结果并关注平台更新。',
    MERCHANT_REJECT_EXCHANGE:'商家已拒绝本次换货申请，可查看平台协商与处理记录。',
    MERCHANT_REJECT_RESHIP:'商家已拒绝本次发货，可查看平台协商与处理记录。',
    USER_WAIT_RECEIPT:'等待买家收货，请关注平台更新。',
    MERCHANT_EXCHANGE_SUCCESS:'本次换货已完成，可查看平台物流与处理记录。',
    MERCHANT_WAIT_RESHIP:'补寄待商家发货，请在微信小店后台核对并处理补寄物流。',
    MERCHANT_RESHIP_OVERDUE:'补寄发货已超时，请到微信小店后台核实后续处理要求。',
    PLATFORM_PROCESSING:'平台正在审核本次售后，请等待平台处理结果并刷新状态。',
    RESHIP_SUCCESS:'本次补寄已完成，可查看平台物流与处理记录。',
  };
  if(typeof status==='string'&&Object.hasOwn(nextSteps,status))return nextSteps[status];
  return (statusCode(status)?'暂未识别平台售后状态“'+statusCode(status)+'”':'平台未返回售后状态')+'，请刷新并在微信小店后台核实后处理。';
}

// Existing applications carry their own platform amount/reason. Do not rebuild
// that amount from an order total, and never apply another order's case data.
export function aftersaleCaseDefaults(order,row){
  const orderId=id(order?.id),aftersaleId=id(row?.id);
  if(!orderId||!aftersaleId||id(row.orderId)!==orderId)return null;
  const operation=aftersaleCaseActions(row)[0]||'',requestedAmount=money(row.amountCents),orderPaid=money(order.paidCents);
  let amount='',amountSource=null,amountHint='';
  if(requestedAmount!==null&&orderPaid!==null&&requestedAmount<=orderPaid){
    amount=amountText(requestedAmount);amountSource='platform-aftersale';amountHint='已读取平台售后申请金额，最终退款金额以平台复核为准。';
  }else if(requestedAmount!==null&&orderPaid!==null&&requestedAmount>orderPaid)amountHint='平台申请金额超过订单实付，请先在微信小店后台核实。';
  else if(row.type!=='EXCHANGE')amountHint='平台未返回可核实的售后申请金额或订单实付，请先重新查询。';
  return {orderId,aftersaleId,operation,amount,amountSource,amountHint,reason:typeof row.reason==='string'?row.reason.trim().slice(0,300):''};
}

// An empty response, an unread list and a failed read are different states.
// Selecting an option is a draft; the server rechecks its current authority.
export function aftersaleOptionState({kind='address',loading=false,checked=false,error='',items=[],selectedId=''}={}){
  const address=kind==='address',name=address?'退货地址':'售后原因';
  const rows=(Array.isArray(items)?items:[]).filter(row=>id(row?.id));
  const state=loading?'loading':error?'failed':!checked?'unread':rows.length?'ready':'empty';
  const hasSelection=state==='ready'&&!!id(selectedId)&&rows.some(row=>id(row.id)===id(selectedId));
  const placeholder=state==='loading'?'正在读取'+name+'…':state==='failed'?name+'读取失败，请刷新':state==='unread'?'请先读取'+name:state==='empty'?'暂无可选'+name:'请选择本店'+name;
  const message=state==='loading'?'正在读取本店'+name+'，请稍候。':state==='failed'?name+'读取失败：'+String(error).trim().slice(0,500)+' 请点击下方刷新重试。':state==='unread'?'尚未读取'+name+'，请点击下方刷新。':state==='empty'?address?'微信未返回可用的退货收件地址，请先在微信小店后台核对退货地址配置，再刷新。':'微信未返回可选的退货原因，请刷新或在微信小店后台核对。':hasSelection?'已选择本店'+name+'，请核对。':'请选择本次使用的'+name+'。';
  return {state,canSelect:state==='ready',hasSelection,placeholder,message};
}

// Explain a blocked draft beside its button, rather than relying on an error
// above the scroll position or on disabled required inputs being validated.
export function aftersalePrepareReadiness({form={},manual=false,canPrepare=false,busy=false,order,selectedProduct,caseActions=[],addressState,reasonState,exchangeSkus=[],carriers=[],descriptionLength=0}={}){
  let reason='';const operation=form.operation;
  if(!manual)reason='请先人工接管当前会话，再准备售后处理。';
  else if(!canPrepare)reason='请先认领当前会话，或由店主改派后再处理。';
  else if(busy)reason='正在处理，请等待本次操作完成。';
  else if(!itemOperations.has(operation)&&!['accept-refund','accept-return','exchange-ship'].includes(operation))reason='请选择本次售后处理类型。';
  else if(!id(order?.id)||id(order.id)!==id(form.orderId))reason='请先查询并核对当前买家的订单。';
  else if(itemOperations.has(operation)&&(!aftersaleProductKey(selectedProduct)||aftersaleProductKey(selectedProduct)!==aftersaleProductKey(form)))reason='请选择本次处理的订单商品。';
  else if(['accept-refund','accept-return','exchange-ship'].includes(operation)&&(!id(form.aftersaleId)||!caseActions.includes(operation)))reason='当前售后申请尚未核实为可执行，请先刷新平台状态。';
  else if(['request-return','request-refund','request-exchange'].includes(operation)&&!(typeof form.count==='string'&&/^[1-9]\d{0,8}$/.test(form.count)))reason='请填写有效的处理数量。';
  else if(['request-return','request-refund','refund-difference'].includes(operation)&&!(typeof form.amount==='string'&&/^\d{1,9}(?:\.\d{1,2})?$/.test(form.amount)&&Number(form.amount)>0))reason='请填写大于0、最多两位小数的退款金额。';
  else if(['request-return','accept-return'].includes(operation)&&(!id(form.addressId)||!addressState?.hasSelection))reason=addressState?.message||'请先读取并选择本店退货地址。';
  else if(operation==='request-return'&&(!id(form.reasonCode)||!reasonState?.hasSelection||!form.reason?.trim()))reason=reasonState?.message||'请先读取并选择已与买家核实的售后原因。';
  else if(itemOperations.has(operation)&&operation!=='request-return'&&!form.reason?.trim())reason='请填写已与买家核实的售后原因。';
  else if(operation==='request-exchange'&&!exchangeSkus.some(row=>id(row.id)===id(form.newSkuId)&&id(row.id)))reason='请先读取并选择平台允许的换货规格。';
  else if(operation==='exchange-ship'&&(!carriers.some(row=>id(row.id)===id(form.deliveryId)&&id(row.id))||!form.waybillId?.trim()))reason='请选择快递公司并填写换货运单号。';
  else if(descriptionLength>500)reason='核实原因与处理说明合计请控制在500字以内。';
  return {canSubmit:!reason,reason};
}
