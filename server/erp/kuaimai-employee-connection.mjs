import {AppError} from '../assistant.mjs';
import {createKuaimaiEmployeeClient,normalizeKuaimaiEmployeeIdentity,normalizeKuaimaiErpUrl} from './kuaimai-employee-client.mjs';

const vipErpUrl='https://viperp.superboss.cc/';
const failures={
  KUAIMAI_AUTH_EXPIRED:{status:422,state:'auth-expired',message:'快麦员工授权无效或已过期，请在快麦重新生成 Token。'},
  KUAIMAI_WRONG_ENVIRONMENT:{status:409,state:'wrong-environment',message:'快麦后台网址与此员工授权不匹配，请从已登录的快麦页面复制正确网址。'},
  KUAIMAI_IDENTITY_MISMATCH:{status:409,state:'wrong-environment',message:'新地址验证出的公司或员工与原授权不同，已保留原设置。请核对快麦后台的公司和员工身份。'},
  KUAIMAI_PERMISSION:{status:422,state:'unverified',message:'此员工授权没有身份查询权限，请仓库管理员核对权限。'},
  KUAIMAI_PROTOCOL:{status:502,state:'unverified',message:'快麦未返回完整、可验证的员工身份，本次未保存新授权。'},
  KUAIMAI_UNAVAILABLE:{status:503,state:'unverified',message:'暂时无法验证快麦授权，请稍后重试。'},
};
function safeFailure(error){
  const code=Object.hasOwn(failures,error?.code)?error.code:'KUAIMAI_UNAVAILABLE',item=failures[code];
  const result=new AppError(item.message,item.status);result.code=code;return {error:result,state:item.state};
}
const viewIdentity=value=>value?{companyId:value.companyId,companyName:value.companyName,staffId:value.staffId,name:value.name}:null;

// This connection verifies an employee identity only. It does not authorize
// inventory claims or ERP writes before concrete shop/warehouse APIs are bound.
export function createKuaimaiEmployeeConnection({secretStore,fetchImpl=fetch,clock=()=>Date.now()}={}){
  const client=createKuaimaiEmployeeClient({fetchImpl,clock});
  let record=null,busy=false,state='not-configured',warning='';
  try{record=secretStore?.load()||null;if(record)state='unverified';}
  catch{warning='无法解密已保存的快麦授权，请在本机重新验证并保存。';}
  function status(){return {configured:!!record,secretStorageAvailable:!!secretStore?.available,status:state,
    erpUrl:record?.erpUrl||'',identity:viewIdentity(record?.identity),verifiedAt:record?.verifiedAt||null,error:warning,
    inventoryConnected:false,notesConnected:false};}
  async function locked(operation){
    if(busy)throw new AppError('快麦授权正在验证，请等待本次结果。',409);
    busy=true;try{return await operation();}finally{busy=false;}
  }
  function inputRecord(input){
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['accessToken','erpUrl'].includes(key))||typeof input.accessToken!=='string'||typeof input.erpUrl!=='string')throw new AppError('请填写快麦员工 Token 和已登录的快麦后台网址。');
    const accessToken=input.accessToken.trim(),erpUrl=input.erpUrl.trim();
    if(!accessToken||accessToken.length>16384||/[\x00-\x20\x7f]/.test(accessToken)||!erpUrl||erpUrl.length>2000)throw new AppError('请复制完整的快麦员工 Token 和后台网址，不要包含空格或换行。');
    try{return {accessToken,erpUrl:normalizeKuaimaiErpUrl(erpUrl)};}
    catch{throw new AppError('请从已登录的快麦页面复制 HTTPS 后台网址，例如 https://viperp.superboss.cc/ 或 https://erpa.superboss.cc/。');}
  }
  async function verifyStored(current,repairEnvironment){
    try{return {erpUrl:current.erpUrl,identity:await client.readIdentity(current)};}
    catch(error){
      if(repairEnvironment!==true||error.code!=='KUAIMAI_WRONG_ENVIRONMENT'||error.suggestedErpUrl!==vipErpUrl||normalizeKuaimaiErpUrl(current.erpUrl)===vipErpUrl)throw error;
      let previous;
      try{previous=normalizeKuaimaiEmployeeIdentity(current.identity,current.accessToken);}
      catch{throw error;}
      const identity=await client.readIdentity({...current,erpUrl:vipErpUrl});
      if(identity.companyId!==previous.companyId||identity.staffId!==previous.staffId){
        throw Object.assign(new Error(),{code:'KUAIMAI_IDENTITY_MISMATCH'});
      }
      return {erpUrl:vipErpUrl,identity,environmentRepaired:true};
    }
  }
  return {status,credentials:()=>record?{...record,identity:viewIdentity(record.identity)}:null,
    async configure(input){
      const next=inputRecord(input);
      if(!secretStore?.available)throw new AppError('当前环境无法加密保存快麦授权，请在运行客服的电脑上配置。',503);
      return locked(async()=>{
        let identity;
        try{identity=await client.readIdentity(next);}catch(error){throw safeFailure(error).error;}
        // A failed attempt never replaces the previous authorized account.
        const saved={...next,erpUrl:normalizeKuaimaiErpUrl(next.erpUrl),identity,verifiedAt:new Date(clock()).toISOString()};
        try{secretStore.save(saved);}catch{throw new AppError('快麦身份已验证，但加密保存失败。原授权保持不变，请检查本机文件权限。',500);}
        record=saved;state='identity-verified';warning='';return status();
      });
    },
    async check({repairEnvironment=false}={}){
      if(!record)throw new AppError('请先填写快麦员工 Token 和后台网址并验证保存。');
      return locked(async()=>{
        let verified;
        try{verified=await verifyStored(record,repairEnvironment);}catch(error){const failure=safeFailure(error);state=failure.state;warning=failure.error.message;throw failure.error;}
        const saved={...record,erpUrl:verified.erpUrl,identity:verified.identity,verifiedAt:new Date(clock()).toISOString()};
        try{secretStore.save(saved);}catch{state='unverified';warning='快麦身份已验证，但未能保存此次验证记录。';throw new AppError(warning,500);}
        record=saved;state='identity-verified';warning='';
        return verified.environmentRepaired?{...status(),environmentRepaired:true}:status();
      });
    },
  };
}
