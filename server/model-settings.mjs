import {AppError} from './assistant.mjs';
import {getModel,modelProfile,effortsForModel,THINKING_BUDGETS,resolveModelRequest} from '../shared/model-catalog.mjs';
import {providerForModel} from '../shared/model-providers.mjs';

const boolean=value=>{if(typeof value!=='boolean')throw new AppError('开关参数必须是布尔值。');return value;};
export function updatedModelSettings(current,input){
  const s={...current,modelProfiles:{...current.modelProfiles,[current.model]:modelProfile(current)}};
  const model='model'in input?input.model:s.model;
  const explicit='provider'in input?input.provider:('model'in input?undefined:s.provider);
  const vendor=providerForModel(model,explicit),info=vendor&&getModel(model,vendor.id);
  if(!vendor||!info)throw new AppError('不支持的模型配置，或型号与服务商不一致。');
  const next=modelProfile(s,model);s.model=model;s.provider=vendor.id;Object.assign(s,next);
  if('enableThinking'in input)s.enableThinking=boolean(input.enableThinking);
  if('semanticFixedReplies'in input)s.semanticFixedReplies=boolean(input.semanticFixedReplies);
  if('thinkingBudget'in input){if(!THINKING_BUDGETS.includes(input.thinkingBudget))throw new AppError('请选择512、1024或2048的思考预算。');s.thinkingBudget=input.thinkingBudget;}
  if('reasoningEffort'in input){if(!effortsForModel(model,vendor.id).includes(input.reasoningEffort))throw new AppError('请选择该型号支持的思考力度。');s.reasoningEffort=input.reasoningEffort;}
  if(info.thinking==='required'&&!s.enableThinking)throw new AppError('这个型号只支持思考模式，不能关闭思考。');
  if(info.thinking==='none')s.enableThinking=false;
  s.modelProfiles[s.model]=modelProfile(s);
  try{resolveModelRequest(s);}catch{throw new AppError('不支持的模型配置。');}
  return s;
}
