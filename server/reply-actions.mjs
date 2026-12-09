import { AppError } from './assistant.mjs';
import { nativeProductId } from './reply-format.mjs';
const fail=text=>{throw new AppError(text);};
export function validateReplyActions(db,actions,accountId,productId){
  if(!Array.isArray(actions)||actions.length>4)fail('每个示范最多4个回复动作。');
  if(actions.filter(a=>a?.type==='product').length>1||actions.filter(a=>a?.type==='quote').length>1)fail('每个示范只能配置一个商品卡片和一个引用动作。');
  const assetIds=actions.filter(a=>a?.type==='asset').map(a=>a.id);
  if(new Set(assetIds).size!==assetIds.length)fail('示范素材不能重复。');
  let bytes=0;
  return actions.map(action=>{
    if(!action||typeof action!=='object')fail('回复动作格式无效。');
    if(action.type==='asset'){
      const row=db.prepare('SELECT id,length(image) AS bytes FROM chat_images WHERE id=?').get(String(action.id||''));
      if(!row)fail('示范素材不存在，请重新选择或上传。');
      bytes+=row.bytes;if(bytes>50*1024*1024)fail('示范附件合计不能超过50MB。');
      return {type:'asset',id:row.id};
    }
    if(action.type==='product'){
      if(!accountId||!productId)fail('商品卡片示范必须指定店铺和适用商品。');
      const pid=nativeProductId(action.id);
      if(!db.prepare('SELECT 1 FROM wechat_products WHERE account_id=? AND product_id=? AND status=5').get(accountId,pid))fail('请先从该店铺商品列表选择并核验商品卡片。');
      return {type:'product',id:pid};
    }
    if(action.type==='quote')return {type:'quote'};
    if(action.type==='link'){
      let url;try{url=new URL(action.url);}catch{fail('请填写完整的网址。');}
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>2000)fail('链接仅支持不含账号密码的http/https网址。');
      return {type:'link',url:url.href};
    }
    fail('不支持的回复动作。');
  });
}
export function actionsForKnowledge(db,kid,accountId,productId){
  const row=db.prepare("SELECT s.*,a.actions FROM training_samples s JOIN training_sample_actions a ON a.sample_id=s.id WHERE s.knowledge_id=? AND s.status='approved' AND s.route IS NULL").get(kid);
  if(!row||(row.account_id&&row.account_id!==accountId)||(row.product_id&&row.product_id!==productId))return [];
  return validateReplyActions(db,JSON.parse(row.actions),accountId,productId);
}
