import {createHash} from 'node:crypto';
import {AppError} from '../assistant.mjs';
import {createKuaimaiInventoryClient} from './kuaimai-inventory-client.mjs';

const metaOf=value=>{try{return typeof value==='string'?JSON.parse(value):value;}catch{return null;}};
const safeError=()=>new AppError('快麦库存暂时无法核实，请检查员工授权和仓库权限后重新测试。',502);
const id=value=>typeof value==='string'&&/^[1-9]\d{0,31}$/.test(value);

export function createKuaimaiInventory({db,authorization,readProduct,fetchImpl=fetch,clock=()=>Date.now()}={}){
  db.exec(`CREATE TABLE IF NOT EXISTS kuaimai_inventory_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),account_id TEXT NOT NULL REFERENCES channel_accounts(id),company_id TEXT NOT NULL,warehouse_id TEXT NOT NULL,warehouse_name TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,last_success_at TEXT,last_error TEXT NOT NULL DEFAULT '');`);
  if(!db.prepare('PRAGMA table_info(kuaimai_inventory_binding)').all().some(column=>column.name==='generation'))db.exec('ALTER TABLE kuaimai_inventory_binding ADD COLUMN generation INTEGER NOT NULL DEFAULT 0');
  const client=createKuaimaiInventoryClient({fetchImpl,clock});
  let verifiedContext=null,verification=null,verifiedRead=null;
  const binding=()=>db.prepare('SELECT * FROM kuaimai_inventory_binding WHERE singleton=1').get();
  function publicBinding(row){return row?{id:row.warehouse_id,name:row.warehouse_name,companyId:row.company_id}:null;}
  const sameBinding=(a,b)=>!!a&&!!b&&a.enabled===1&&a.account_id===b.account_id&&a.company_id===b.company_id&&a.warehouse_id===b.warehouse_id&&a.generation===b.generation;
  function status(){const row=binding(),credential=authorization.credentials(),matches=!!row&&row.company_id===credential?.identity?.companyId;
    const fresh=verifiedRead&&sameBinding(row,verifiedRead.binding)&&verifiedRead.key===keyFor(credential)&&clock()-verifiedRead.at>=0&&clock()-verifiedRead.at<300000&&authorization.status().status==='identity-verified';
    return {configured:!!credential,enabled:!!row?.enabled&&matches,accountId:row?.account_id||'',warehouse:publicBinding(row),inventoryConnected:!!fresh&&!!row.last_success_at&&!row.last_error,lastSuccessAt:row?.last_success_at||null,error:row?.last_error||'',notesConnected:false};}
  const keyFor=value=>value?createHash('sha256').update(value.erpUrl+'\0'+value.accessToken+'\0'+value.identity.companyId+'\0'+value.identity.staffId).digest('hex'):null;
  async function context(){
    const before=authorization.credentials();if(!before)throw new AppError('请先验证并保存快麦员工授权。');
    const key=keyFor(before);
    if(verifiedContext?.key===key&&clock()-verifiedContext.at>=0&&clock()-verifiedContext.at<60000)return verifiedContext;
    if(verification)return verification;
    verification=(async()=>{
      await authorization.check();const credential=authorization.credentials();if(!credential||keyFor(credential)!==key)throw safeError();
      const warehouses=await client.readWarehouses({...credential,companyId:credential.identity.companyId});
      if(keyFor(authorization.credentials())!==key)throw safeError();
      verifiedContext={key,credential,warehouses,at:clock()};return verifiedContext;
    })().finally(()=>{verification=null;});return verification;
  }
  async function warehouses(){try{const ctx=await context();return {items:ctx.warehouses.filter(row=>String(row.companyId)===ctx.credential.identity.companyId&&row.status===1&&row.type===0),checkedAt:new Date(clock()).toISOString()};}catch(error){if(error instanceof AppError)throw error;throw safeError();}}
  function invalidate(resetEvidence=false){verifiedContext=null;verifiedRead=null;if(resetEvidence)db.prepare('UPDATE kuaimai_inventory_binding SET last_success_at=NULL,generation=generation+1 WHERE singleton=1').run();}
  async function configure(input){
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['accountId','warehouseId','enabled'].includes(k))||typeof input.enabled!=='boolean')throw new AppError('请选择客服店铺、仓库和启用状态。');
    if(!input.enabled){db.prepare('UPDATE kuaimai_inventory_binding SET enabled=0,generation=generation+1 WHERE singleton=1').run();invalidate();return status();}
    if(typeof input.accountId!=='string'||!id(input.warehouseId)||!db.prepare("SELECT id FROM channel_accounts WHERE id=? AND platform='wechat'").get(input.accountId))throw new AppError('请选择已登记的微信小店和有效仓库。');
    invalidate();let ctx;try{ctx=await context();}catch(error){if(error instanceof AppError)throw error;throw safeError();}
    const warehouse=ctx.warehouses.find(row=>row.id===input.warehouseId&&String(row.companyId)===ctx.credential.identity.companyId&&row.status===1&&row.type===0);
    if(!warehouse)throw new AppError('所选仓库不在此员工当前可用的本公司仓库范围内。',409);
    db.prepare(`INSERT INTO kuaimai_inventory_binding(singleton,account_id,company_id,warehouse_id,warehouse_name,enabled,last_success_at,last_error)VALUES(1,?,?,?,?,1,NULL,'') ON CONFLICT(singleton)DO UPDATE SET account_id=excluded.account_id,company_id=excluded.company_id,warehouse_id=excluded.warehouse_id,warehouse_name=excluded.warehouse_name,enabled=1,last_success_at=NULL,last_error='',generation=kuaimai_inventory_binding.generation+1`).run(input.accountId,ctx.credential.identity.companyId,warehouse.id,warehouse.name);
    return status();
  }
  async function prepare({accountId,officialProduct,officialProductEvidence=[],matchingSkuIds=null}={}){
    const selected=binding(),credential=authorization.credentials();
    if(!selected?.enabled||selected.account_id!==accountId)return {status:'not-configured'};
    const warehouse=publicBinding(selected),base={warehouse,companyId:selected.company_id,warehouseId:selected.warehouse_id,accountId,nativeProductId:officialProduct?.nativeProductId,complete:false,items:[]};
    const unavailable=reason=>({...base,status:reason,checkedAt:new Date(clock()).toISOString()});
    if(!credential||selected.company_id!==credential.identity.companyId)return unavailable('authorization-unavailable');
    if(officialProduct?.accountId!==accountId||officialProduct.status!==5)return unavailable('unmapped');
    const source=officialProductEvidence.map(metaOf).find(e=>e?.accountId===accountId&&e.nativeProductId===officialProduct.nativeProductId&&e.inventory?.skus?.length);
    if(!source)return unavailable('unmapped');
    const skus=source.inventory.skus.filter(sku=>!matchingSkuIds||matchingSkuIds.includes(sku.id));
    if(!skus.length||matchingSkuIds&&skus.length!==new Set(matchingSkuIds).size||skus.some(sku=>typeof sku.merchantCode!=='string'||!sku.merchantCode.trim()||/[,\x00-\x1f\x7f]/.test(sku.merchantCode))||new Set(skus.map(sku=>sku.merchantCode)).size!==skus.length)return unavailable('unmapped');
    try{
      const ctx=await context();
      if(ctx.credential.identity.companyId!==selected.company_id||!ctx.warehouses.some(row=>row.id===selected.warehouse_id&&String(row.companyId)===selected.company_id&&row.status===1&&row.type===0))return unavailable('warehouse-unavailable');
      const live=await client.readInventory({...ctx.credential,companyId:selected.company_id,warehouseId:selected.warehouse_id,merchantCodes:skus.map(sku=>sku.merchantCode)});
      if(!sameBinding(binding(),selected)||keyFor(authorization.credentials())!==ctx.key)return unavailable('configuration-changed');
      const items=live.items.map(item=>{const sku=skus.find(sku=>sku.merchantCode===item.merchantCode);return {...item,nativeSkuId:sku?.id,label:sku?.attrs?.map(a=>a.value).join('／')||item.merchantCode};});
      const complete=live.complete===true&&items.length===skus.length&&items.every(item=>item.nativeSkuId&&Number.isSafeInteger(item.availableStock));
      if(complete){db.prepare("UPDATE kuaimai_inventory_binding SET last_success_at=?,last_error='' WHERE singleton=1 AND generation=?").run(live.checkedAt,selected.generation);verifiedRead={key:ctx.key,binding:selected,at:clock()};}
      else{verifiedRead=null;db.prepare("UPDATE kuaimai_inventory_binding SET last_success_at=NULL,last_error=? WHERE singleton=1 AND generation=?").run('未取得完整且一一匹配的仓库库存，尚不能确认现货。',selected.generation);}
      return {...base,status:complete?'verified':'incomplete',checkedAt:live.checkedAt,complete,items,
        quantitySource:live.quantitySource||null,quantitySourcePaths:live.quantitySourcePaths||[]};
    }catch{if(!sameBinding(binding(),selected)||keyFor(authorization.credentials())!==keyFor(credential))return unavailable('configuration-changed');invalidate();db.prepare("UPDATE kuaimai_inventory_binding SET last_success_at=NULL,last_error=? WHERE singleton=1 AND generation=?").run('快麦库存暂未核实，不能依据线上可售数判断仓库有货。',selected.generation);return unavailable('unavailable');}
  }
  async function test(input){
    const row=binding();if(!row?.enabled||input?.accountId!==row.account_id||typeof input.nativeProductId!=='string'||!/^\d{1,32}$/.test(input.nativeProductId))throw new AppError('请先绑定店铺和仓库，再填写这家店的完整商品 ID。');
    // A bare five-digit merchant style is not an opaque WeChat product ID.
    // An exact ID already known in this shop remains valid and is reverified.
    if(/^\d{5}$/.test(input.nativeProductId)&&!db.prepare('SELECT 1 FROM wechat_products WHERE account_id=? AND product_id=?').get(input.accountId,input.nativeProductId))throw new AppError('这看起来是五位款号，请点击“按名称或款号选择商品”，选中本店商品后再查询库存。款号不能直接作为商品 ID。');
    let card;
    try{card=await readProduct(input.accountId,input.nativeProductId,{inventory:true});}
    catch(error){
      if([10020052,10020065].includes(Number(error?.wechatCode)))throw new AppError('未能将该商品核验为当前绑定店铺的商品，请点击“按名称或款号选择商品”重新选择后再查询。本次尚未查询仓库库存，不能据此判断有货或无货。',409);
      throw error;
    }
    return {mode:'kuaimai-inventory-test',...await prepare({accountId:input.accountId,officialProduct:card.officialProduct,officialProductEvidence:Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence]})};
  }
  return {status,warehouses,configure,prepare,test,invalidate};
}
