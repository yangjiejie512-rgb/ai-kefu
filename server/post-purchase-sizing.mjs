import {postPurchaseSizingQuestion} from '../shared/post-purchase-sizing.mjs';

export function postPurchaseSizingReply({question,history=[],language='zh'}={}){
  const inquiry=postPurchaseSizingQuestion(question,history);
  if(!inquiry||!['zh','en'].includes(language))return null;
  const size=inquiry.purchasedSize?language==='en'?` ${inquiry.purchasedSize}`:inquiry.purchasedSize:'';
  const fit=language==='en'?inquiry.direction==='large'?'too big':inquiry.direction==='small'?'too small':'not quite right':inquiry.direction==='large'?'偏大':inquiry.direction==='small'?'偏小':'不太合身';
  const detail=inquiry.bodyAreas.length
    ?language==='en'?'How much extra room or tightness do you notice there when you try it on?':inquiry.direction==='large'?'试穿时这个位置大约多出多少空间，会影响活动或容易滑落吗？':inquiry.direction==='small'?'试穿时这个位置是轻微贴身，还是活动时明显紧绷呢？':'试穿时这个位置具体松了多少或紧到什么程度呢？'
    :language==='en'?'Which part feels that way, or is it the overall fit?':inquiry.direction==='large'?'具体是哪个位置偏大，还是整体都偏松呢？':inquiry.direction==='small'?'具体是哪个位置偏小，还是整体都偏紧呢？':'具体是哪个位置不太合身呢？';
  return {mode:'rule',action:'clarify',answerScope:'general',conversationIntent:'shopping',knowledgeCoverage:'needs-buyer-info',
    reply:language==='en'?`I understand the${size} item you received feels ${fit}. ${detail}`:`您收到的这件${size}穿着${fit}，我理解。${detail}`,
    clarification:inquiry,language,reason:'买家描述到货后的尺码体验，先确认具体不合身的位置和程度，不据此承诺换码、退款或推荐另一尺码。',sources:[],usage:null,model:null};
}
