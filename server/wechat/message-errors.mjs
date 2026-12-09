import {AppError} from '../assistant.mjs';

// Codes from the official commkf/sendmsg reference. Preserve the cause instead
// of reporting every platform rejection as a 48-hour/message-count problem.
export function wechatMessageError(value,{stage='send'}={}){
  const code=Number(value);
  const entries={
    10190003:['api-reception-mode','微信提示当前消息接待状态不支持API发送，消息未发送成功。请核对当前会话是否由自研客服(API)接待，以及平台是否支持这类消息，再由人工重试。'],
    10190008:['reply-quota','微信本轮最多5条回复的额度已用完，请等待买家再次发消息或在微信官方后台处理。'],
    10190009:['reply-window','微信会话已超过48小时回复窗口，请等待买家重新发消息后再回复。'],
    10190010:['platform-review','微信风控拦截了这条消息，消息未发送，请人工检查内容后再处理。'],
    10190013:['session-ended','买家已结束微信会话，当前不能继续发送；请等待买家重新发起咨询。'],
    10190002:['request-method','微信接口要求POST请求，请检查发送配置。'],
    10190006:['request-format','微信未能解析消息格式，请检查发送格式后再处理。'],
    10080000:['shop-closed','店铺处于注销公示期，当前微信消息接口不可用。'],
  };
  const [block,detail]=entries[code]||['platform-error',`微信${stage==='upload'?'媒体上传':'消息发送'}接口失败（${Number.isFinite(code)?code:'未知错误'}），请人工核对平台权限与接待状态。`];
  const error=new AppError(detail,502);
  error.code=Number.isFinite(code)?code:0;
  error.wechatCode=error.code;
  error.wechatStage=stage;
  error.deliveryBlock=block;
  error.permanent=![-1,10190001,40001,40014,42001].includes(code);
  return error;
}
