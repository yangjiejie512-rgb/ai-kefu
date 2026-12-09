import {AppError} from './assistant.mjs';

const capabilities=Object.freeze({automaticCodeRepair:false,automaticRuleApproval:false,transientTrainingRetry:true});
const knownProviders=new Set(['qwen','kimi','doubao']);
const modelName=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)&&!/^sk-|^ak-/i.test(value)?value:'未识别';
const label=value=>{
  const text=typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,'').slice(0,80):'';
  return !text||/\b(?:sk|ak)-[A-Za-z0-9_-]{16,}|api.?key|appsecret|password|access.?token|密钥|密码|密碼|密鑰/i.test(text)?'已登记店铺':text;
};
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;

/** Local, read-only evidence. No fetches, key reads, queue retries or repairs. */
export function createTrainingDiagnostics({db,isMember=()=>true,getModelStatus=()=>({}),version='',clock=()=>Date.now()}={}){
  if(!db||typeof isMember!=='function'||typeof getModelStatus!=='function'||typeof clock!=='function')throw Error('Invalid training diagnostics configuration');
  const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const requireOwner=value=>{
    const row=typeof value?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;
    if(!row||row.disabled)throw new AppError('请先登录超级管理员账号。',401);
    if(row.role!=='owner'||!isMember(row.id))throw new AppError('只有已加入店铺的超级管理员可以查看系统自检。',403);
  };
  function read(actor){
    requireOwner(actor);
    const at=clock(),checkedAt=new Date(at).toISOString(),since=new Date(at-86400000).toISOString();
    const checks=[];
    const add=(id,title,status,summary,details=[],action)=>checks.push({id,title,status,summary,...(details.length?{details}:{}),...(action?{action}:{})});
    try{
      const rows=db.prepare('PRAGMA quick_check').all();
      const healthy=rows.length===1&&Object.values(rows[0])[0]==='ok';
      add('database','本地数据完整性',healthy?'ok':'error',healthy?'本地数据库快速检查通过。':'本地数据检查未通过，需要先备份并由维护人员核实。');
      if(!healthy)return {checkedAt,version,overall:'error',checks,capabilities:{...capabilities}};
    }catch{
      add('database','本地数据完整性','error','暂时无法完成本地数据检查，请保存现有资料并联系维护人员核实。');
      return {checkedAt,version,overall:'error',checks,capabilities:{...capabilities}};
    }

    let model={};
    try{const status=getModelStatus();if(status&&typeof status==='object'&&!Array.isArray(status))model=status;}
    catch{add('model-settings','模型设置','warning','当前模型设置暂时无法读取，请在模型设置中核对。',[],'model');}
    const configured=model.configured===true,provider=knownProviders.has(model.provider)?model.provider:'未识别';
    add('model','AI模型配置',configured?'info':'warning',configured?'模型已配置；本次只读自检未验证余额、调用权限或实时连通性。':'尚未配置当前模型的连接密钥。',[`当前模型：${modelName(model.model)}`,`服务商：${provider}`],'model');
    if(table('messages')){
      // A later successful model response supersedes earlier failures. Never
      // return provider bodies, buyer context, or arbitrary stored error text.
      const rows=db.prepare("SELECT json_extract(meta,'$.usage.input') AS input,json_extract(meta,'$.reason') AS reason,created_at FROM messages WHERE role='assistant' AND json_valid(meta) AND created_at>=? ORDER BY rowid DESC LIMIT 100").all(since);
      for(const row of rows){
        if(Number.isFinite(row.input))break;
        const reason=typeof row.reason==='string'?row.reason:'';
        let summary;
        if(/模型服务因账户余额或计费状态受限/.test(reason))summary='最近一次模型错误记录提示账户余额或计费状态受限，需要到模型服务商官网处理。';
        else if(/模型密钥无效|当前账号没有调用权限/.test(reason))summary='最近一次模型错误记录提示密钥或调用权限异常，需要核对模型配置及服务商权限。';
        else if(/模型调用额度或频率受到限制/.test(reason))summary='最近一次模型错误记录提示调用额度或频率受限，需要核对服务商额度。';
        else if(/模型暂时无法连接或请求超时|模型服务返回异常|模型返回不完整|模型没有正常完成/.test(reason))summary='最近一次模型调用记录未正常完成，可核对模型设置和网络后重新测试。';
        if(summary){add('model-recent-error','最近模型调用记录','warning',summary,time(row.created_at)?[`记录时间：${time(row.created_at)}`]:[],'model');break;}
      }
    }

    const accounts=table('channel_accounts')?db.prepare('SELECT id,platform,name FROM channel_accounts ORDER BY created_at,id').all():[];
    const connections=table('wechat_connections')?db.prepare('SELECT account_id,enabled,credential_ok,relay_ok,last_error FROM wechat_connections').all():[];
    const active=new Set(connections.filter(row=>row.enabled===1).map(row=>row.account_id));
    for(const account of accounts){
      const config=connections.find(row=>row.account_id===account.id),title=label(account.name);
      if(account.platform!=='wechat'){
        add('channel:'+account.id,title+' · 渠道接入','info','此渠道尚未接通真实消息；登记店铺不代表平台授权或接口已可用。',[],'channels');continue;
      }
      if(!config?.enabled){add('channel:'+account.id,title+' · 微信小店','info','这家店铺当前未启用本系统接待，不计为正在接待的连接故障。',[],'channels');continue;}
      const issues=[];
      if(config.credential_ok!==1)issues.push('店铺凭据尚未验证通过。');
      if(config.relay_ok!==1)issues.push('消息回调通道尚未验证通过。');
      if(config.last_error)issues.push('连接存在错误记录，请到渠道设置核对平台状态和接待方式。');
      add('channel:'+account.id,title+' · 微信小店',issues.length?'warning':'ok',issues.length?'当前接待连接有待核对的项目。':'当前已保存的凭据与回调检查状态正常。',issues,'channels');
    }
    if(!accounts.length)add('channels','店铺渠道','info','尚未登记店铺；可先在渠道入口添加店铺并完成官方授权。',[],'channels');

    if(table('wechat_outbox')){
      const queued=db.prepare("SELECT account_id,COUNT(*) AS count,MIN(created_at) AS oldest FROM wechat_outbox WHERE status='queued' GROUP BY account_id").all();
      const failures=db.prepare("SELECT account_id,COUNT(*) AS count FROM wechat_outbox WHERE status='failed' AND created_at>=? GROUP BY account_id").all(since);
      const activeQueued=queued.filter(row=>active.has(row.account_id)),pending=activeQueued.reduce((sum,row)=>sum+row.count,0);
      const failed=failures.filter(row=>active.has(row.account_id)).reduce((sum,row)=>sum+row.count,0);
      const delayed=activeQueued.some(row=>Number.isFinite(Date.parse(row.oldest))&&Date.parse(row.oldest)<=at-120000);
      add('outbox','消息发送队列',failed||delayed?'warning':pending?'info':'ok',failed||delayed?'发送队列存在失败或等待较久的记录，请核对平台回执。':pending?'有消息正在排队，暂未发现超过两分钟的积压。':'启用店铺当前没有待发送消息或最近24小时的失败记录。',[
        `启用店铺待发送：${pending}条`,
        `启用店铺最近24小时失败：${failed}条`,
        '自检不会重发消息；不确定是否送达时，应先核实平台回执。',
      ],failed||delayed?'channels':undefined);
      const pausedQueued=queued.filter(row=>!active.has(row.account_id)).reduce((sum,row)=>sum+row.count,0);
      if(pausedQueued)add('paused-outbox','停用店铺的保留队列','info',`停用店铺保留${pausedQueued}条待发送记录；本次自检不会启用店铺或发送这些消息。`,[],'channels');
    }

    const approved=table('knowledge')?db.prepare("SELECT COUNT(*) AS count FROM knowledge k LEFT JOIN products p ON p.id=k.product_id WHERE k.status='approved' AND (k.product_id IS NULL OR p.status='active')").get().count:0;
    add('knowledge','已审核商品知识',approved?'ok':'warning',approved?`当前有${approved}条适用的已审核知识记录；仍需核对具体店铺和商品的资料是否完整。`:'当前没有可用的已审核商品知识，具体商品问题可能无法得到有依据的回答。',[],'knowledge');

    if(table('training_coach_messages')){
      const pending=db.prepare("SELECT COUNT(*) AS count,MIN(created_at) AS oldest FROM training_coach_messages WHERE role='user' AND state='pending'").get();
      const longPending=pending.count>0&&Number.isFinite(Date.parse(pending.oldest))&&Date.parse(pending.oldest)<=at-300000;
      const failed=db.prepare("SELECT COUNT(*) AS count FROM training_coach_messages m WHERE role='user' AND state='failed' AND created_at>=? AND NOT EXISTS(SELECT 1 FROM training_coach_messages newer WHERE newer.session_id=m.session_id AND newer.role='user' AND newer.rowid>m.rowid)").get(since).count;
      add('training-tasks','训练对话任务',longPending||failed?'warning':pending.count?'info':'ok',longPending?'有训练整理超过五分钟仍未结束，请回到原训练对话核对。':failed?'有训练对话尚未完成，原消息已保留，可回到对话重新发送。':pending.count?'训练整理正在进行，请等待当前任务结束。':'当前没有未完成的训练整理记录。',[
        `正在整理：${pending.count}次`,
        `最近24小时仍未恢复的训练失败：${failed}段对话`,
        '重新整理仅生成待确认草案，不会自动启用规则。',
      ],'coach');
    }
    if(table('training_coach_rules')){
      const drafts=db.prepare("SELECT COUNT(*) AS count FROM training_coach_rules WHERE status='draft'").get().count;
      add('training-drafts','训练草案审核',drafts?'info':'ok',drafts?`有${drafts}条训练草案等待确认；尚未参与真实接待。`:'当前没有待确认的训练草案。',[],'coach');
    }
    add('repair-boundary','优化与恢复范围','info','训练可以整理表达和标准问答草案。代码故障、账号计费、平台权限及回调地址问题，需要按对应提示处理；系统不会自行改程序或批准退款。');
    return {checkedAt,version,overall:checks.some(check=>check.status==='error')?'error':checks.some(check=>check.status==='warning')?'warning':'ok',checks,capabilities:{...capabilities}};
  }
  return {read};
}
