const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?Date.parse(value):null;

// A platform receipt and a warehouse acknowledgement are separate facts.
// This helper only reports the merchant note read back from WeChat.
export function orderNoteSyncStatus({plan,platform}={}){
  if(!plan)return {verified:false,title:'尚未提交微信同步',message:'内部保存不会写入微信小店订单。'};
  const accepted=['submitted','saved','reconciled','unknown'].includes(plan.state);
  const readAt=platform?.available===true?time(platform.verifiedAt):null;
  const receiptAt=plan.result?.verification==='matched'?time(plan.result.verifiedAt):null;
  const hasText=typeof plan.text==='string'&&typeof platform?.text==='string';
  if(accepted&&readAt!==null&&hasText&&platform.text===plan.text)return {verified:true,title:'微信回查已核实',message:'当前微信订单商家备注与提交内容一致。仓库接收状态仍需在仓库端核对。',verifiedAt:platform.verifiedAt};
  if(accepted&&readAt!==null&&hasText&&platform.text!==plan.text&&(receiptAt===null||readAt>=receiptAt))return {verified:false,title:'微信当前备注尚未与提交内容一致',message:'请刷新核对；确认前不要重复提交，也不要据此判断仓库已收到。'};
  if(['saved','reconciled'].includes(plan.state)&&receiptAt!==null)return {verified:true,title:'微信回查已核实',message:'微信订单商家备注已回查一致；这不代表仓库已接收或已读。',verifiedAt:plan.result.verifiedAt};
  const titles={prepared:'待核对并确认同步',executing:'正在提交微信同步',submitted:'微信已受理，等待回查核实',saved:'微信已受理，等待回查核实',reconciled:'等待重新回查微信备注',unknown:'同步结果待核实',failed:'微信同步失败',expired:'同步预览已过期'};
  return {verified:false,title:titles[plan.state]||'微信同步待核实',message:plan.result?.message||'请重新查询微信订单核对结果。'};
}
