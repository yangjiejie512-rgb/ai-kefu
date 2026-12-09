const text=(value,max=4000)=>typeof value==='string'?value.slice(0,max):'';
const orderId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?String(value):'';
const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
const empty=scope=>({scope,status:'hidden',result:null,error:''});

export function shippingAddressScope({conversation,actor,orderId:order,checkedAt}={}){
  return JSON.stringify([conversation?.id,conversation?.account_id,actor?.id,actor?.role,actor?.disabled,orderId(order),checkedAt]);
}

export function shippingAddressError(error){
  if(error?.code==='SHIPPING_ADDRESS_LIMIT'||error?.status===429)return '平台收货信息查询额度暂不可用，请稍后再试。';
  if(error?.code==='SHIPPING_ADDRESS_PERMISSION'||[401,403].includes(error?.status))return '当前账号暂不能查看这笔订单的收货信息，请联系店主核对权限。';
  if(error?.status===409)return '订单或查看权限发生变化，请刷新订单后重新查询收货信息。';
  return '暂时无法读取收货信息，请稍后重试，或到微信小店后台查看。';
}

function address(value){
  if(!record(value))throw new Error('INVALID_SHIPPING_ADDRESS_RESULT');
  const virtual=value.virtualPhone;
  return {recipientName:text(value.recipientName,200),province:text(value.province,100),city:text(value.city,100),district:text(value.district,100),detail:text(value.detail),houseNumber:text(value.houseNumber,200),phone:text(value.phone,100),phoneType:value.phoneType==='masked'?'masked':'platform-returned',masked:value.masked===true,
    virtualPhone:record(virtual)&&text(virtual.number,100)?{number:text(virtual.number,100),extension:text(virtual.extension,100),expiresAt:text(virtual.expiresAt,100),expired:virtual.expired===true}:null};
}

export function shippingAddressResult(value,context){
  if(!record(value)||value.accountId!==context.conversation?.account_id||value.orderId!==orderId(context.orderId)||value.source!=='wechat-sensitiveinfo-decode'||value.writeEnabled!==false)throw new Error('INVALID_SHIPPING_ADDRESS_RESULT');
  let pending=null;
  if(value.pending!=null){
    if(!record(value.pending)||value.pending.status!=='pending-review'||value.pending.effective!==false)throw new Error('INVALID_PENDING_ADDRESS_RESULT');
    pending={status:'pending-review',effective:false,appliedAt:text(value.pending.appliedAt,100),address:address(value.pending.address)};
  }
  return {accountId:value.accountId,orderId:value.orderId,checkedAt:text(value.checkedAt,100),current:address(value.current),pending};
}

// This reader holds the result only in memory. Nothing here writes messages,
// model input, browser storage, clipboard data, or customer order changes.
export function createOrderShippingAddressReader({api,onChange=()=>{}}){
  let scope='',serial=0,state=empty(scope);
  const publish=next=>{state=next;onChange(state);};
  const current=(stamp,key)=>serial===stamp&&scope===key;
  function setScope(next){if(next!==scope){serial++;scope=next;publish(empty(scope));}}
  function clear({notify=true}={}){serial++;state=empty(scope);if(notify)onChange(state);}
  async function read(context){
    const key=shippingAddressScope(context);setScope(key);
    if(state.status==='loading')return;
    const cid=context.conversation?.id,oid=orderId(context.orderId);
    if(!cid||!context.conversation?.account_id||!context.actor?.id||!oid){publish({...empty(scope),status:'error',error:'请先选择并核实当前买家的订单。'});return;}
    const stamp=++serial;
    const expected={conversation:{account_id:context.conversation.account_id},orderId:oid};
    publish({...empty(scope),status:'loading'});
    try{
      const response=await api('/conversations/'+encodeURIComponent(cid)+'/shipping-address','POST',{orderId:oid},{timeoutMs:30000});
      if(!current(stamp,key))return;
      const result=shippingAddressResult(response,expected);
      publish({scope,status:'visible',result,error:''});
    }catch(error){if(current(stamp,key))publish({...empty(scope),status:'error',error:shippingAddressError(error)});}
  }
  return {read,setScope,clear,snapshot:key=>key===scope?state:empty(key)};
}
