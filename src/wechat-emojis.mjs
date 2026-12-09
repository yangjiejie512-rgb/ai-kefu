// Keep compatibility metadata and exact source tokens. Chat rendering resolves
// these tokens to the locally bundled WeChat artwork, never to a similar face.
import {WECHAT_EMOJI_COMPATIBILITY}from'./wechat-emoji-data.mjs';
import {WECHAT_NATIVE_EMOJIS}from'./wechat-emoji-artwork.mjs';
const definitions=[
  ['捂脸','🤦',['Facepalm','捂脸']],
  ['微笑','🙂',['Smile','微笑']],
  ['呲牙','😁',['Grin','呲牙']],
  ['破涕为笑','😂',['Lol','Joy','破涕为笑']],
  ['偷笑','🤭',['Chuckle','偷笑']],
  ['愉快','😄',['Joyful','愉快']],
  ['大笑','😆',['Laugh','大笑']],
  ['流泪','😢',['Sob','流泪']],
  ['大哭','😭',['Cry','大哭']],
  ['旺柴','🐶',['Doge','旺柴']],
  ['强','👍',['ThumbsUp','强','点赞']],
  ['弱','👎',['ThumbsDown','弱']],
  ['握手','🤝',['Shake','握手']],
  ['OK','👌',['OK']],
  ['玫瑰','🌹',['Rose','玫瑰']],
  ['爱心','❤️',['Heart','爱心']],
  ['心碎','💔',['BrokenHeart','心碎']],
  ['鼓掌','👏',['Clap','鼓掌']],
  ['拥抱','🤗',['Hug','拥抱']],
  ['胜利','✌️',['Peace','胜利']],
  ['拳头','👊',['Fist','拳头']],
  ['发怒','😠',['Angry','发怒']],
  ['害羞','☺️',['Shy','害羞']],
  ['睡','😴',['Sleep','睡']],
  ['惊讶','😮',['Surprise','惊讶']],
  ['咖啡','☕',['Coffee','咖啡']],
  ['蛋糕','🎂',['Cake','蛋糕']],
  ['礼物','🎁',['Gift','礼物']],
  ['太阳','☀️',['Sun','太阳']],
  ['月亮','🌙',['Moon','月亮']],
  ['西瓜','🍉',['Watermelon','西瓜']],
  ['啤酒','🍺',['Beer','啤酒']],
];
const shortcuts=new Map();
for(const [label,emoji,aliases] of definitions)for(const alias of aliases)shortcuts.set(alias.toLowerCase(),{label,emoji});
const legacyShortcuts=new Map();
for(const [label,emoji,aliases,token] of WECHAT_EMOJI_COMPATIBILITY){
  // Existing shortcuts retain their established meanings, including Joy/Cry.
  for(const alias of aliases)if(!shortcuts.has(alias.toLowerCase()))shortcuts.set(alias.toLowerCase(),{label,emoji});
  if(token)legacyShortcuts.set(token,{label,emoji});
}
// Recognize the remaining documented native bracket spellings without changing
// existing callers' compatibility metadata or rewriting stored message text.
for(const item of WECHAT_NATIVE_EMOJIS){
  for(const alias of item.aliases)if(!shortcuts.has(alias.toLowerCase()))shortcuts.set(alias.toLowerCase(),{label:item.label,emoji:item.token});
  for(const token of item.legacyAliases||[])if(!legacyShortcuts.has(token))legacyShortcuts.set(token,{label:item.label,emoji:item.token});
}
const legacyTokens=[...legacyShortcuts.keys()].sort((left,right)=>right.length-left.length);

function protectedTextRanges(input){
  // ChatText already separates clickable links. Also protect URL and obvious
  // file/path text here so a standalone caller cannot alter a pasted address.
  // A single word followed by a shortcode (Hi/::), M/::)) is ordinary chat.
  const pattern=/(?<![\p{L}\d_.-])(?:(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>"'`]+|[a-z]:[\\/][^\s<>"'`]+|\\\\[^\s<>"'`]+|(?:\.{1,2}[\\/]|\/(?=[\p{L}\d_.-]))[^\s<>"'`]+|(?:[\p{L}\d_.-]+[\\/]){2,}[^\s<>"'`]+)/giu;
  return [...input.matchAll(pattern)].map(match=>[match.index,match.index+match[0].length]);
}

function codeEnd(input,start){
  const character=input[start];let width=1;
  while(input[start+width]===character)width++;
  const marker=character.repeat(width),end=input.indexOf(marker,start+width);
  return end<0?input.length:end+width;
}

/**
 * Split plain chat text into text and known emoji segments. Feed only non-link
 * text here. Unknown, nested and incomplete bracket expressions stay literal.
 * Classic /: protocol tokens are case-sensitive; bracket aliases are not.
 * Every emoji segment keeps its token so callers can retain the exact source.
 */
export function splitWechatEmojis(input){
  if(typeof input!=='string'||!input.length)return [];
  // The reception text limit is 6,000 characters. Preserve unexpectedly long
  // content intact while avoiding an unbounded shortcode parsing workload.
  if(input.length>6000)return [{text:input}];
  const parts=[],protectedRanges=protectedTextRanges(input);let from=0,rangeIndex=0;
  const appendEmoji=(start,end,value)=>{
    if(start>from)parts.push({text:input.slice(from,start)});
    parts.push({text:value.emoji,emoji:value.emoji,label:value.label,token:input.slice(start,end)});
    from=end;
  };
  for(let index=0;index<input.length;index++){
    while(protectedRanges[rangeIndex]?.[1]<=index)rangeIndex++;
    if(protectedRanges[rangeIndex]?.[0]<=index){index=protectedRanges[rangeIndex][1]-1;continue;}
    const character=input[index];
    if(character==='`'||(character==='~'&&input.startsWith('~~~',index))){index=codeEnd(input,index)-1;continue;}
    if(character==='['){
      let end=index+1,depth=1,nested=false;
      for(;end<input.length;end++){
        if(input[end]==='['){depth++;nested=true;}
        else if(input[end]===']'&&--depth===0)break;
      }
      if(end===input.length)break;
      const value=nested?null:shortcuts.get(input.slice(index+1,end).toLowerCase());
      if(value)appendEmoji(index,end+1,value);
      index=end;continue;
    }
    if(character==='/'&&input[index+1]===':'){
      const token=legacyTokens.find(candidate=>input.startsWith(candidate,index));
      if(!token)continue;
      const next=input[index+token.length];
      // Do not turn an unknown longer named code or a path component into a
      // known prefix. Chinese/English message text may still adjoin punctuation.
      const adjacentLegacy=next==='/'&&legacyTokens.some(candidate=>input.startsWith(candidate,index+token.length));
      if((next==='/'&&!adjacentLegacy)||next==='\\'||(/[a-z\d]$/i.test(token)&&next&&/[a-z\d_]/i.test(next)))continue;
      appendEmoji(index,index+token.length,legacyShortcuts.get(token));
      index+=token.length-1;
    }
  }
  if(from<input.length)parts.push({text:input.slice(from)});
  return parts;
}
