// Compatibility names: Tencent Web WeChat QQFaceMap, discovered from wx.qq.com.
// https://res.wx.qq.com/t/wx_fed/webwx/res/static/js/index_70e6309.js
// Legacy protocol-code associations: wechat-emoji-parser (MIT), configuration only.
// https://github.com/mingtianyihou33/wechat-emoji-parser/blob/master/src/config/emoji.json
// Unicode substitutes are our own approximations; no WeChat artwork is included.
/*
MIT License
Copyright (c) 2024 mingtianyihou

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

// [Chinese label, Unicode substitute, documented bracket aliases, legacy token]
export const WECHAT_EMOJI_COMPATIBILITY=[
  ["微笑","🙂",["微笑","Smile"],"/::)"],
  ["撇嘴","😕",["撇嘴","Grimace"],"/::~"],
  ["色","😍",["色","Drool","Love"],"/::B"],
  ["发呆","😶",["发呆","Scowl","發呆"],"/::|"],
  ["得意","😎",["得意","Chill","CoolGuy"],"/:8-)"],
  ["流泪","😢",["流泪","Sob","流淚"],"/::<"],
  ["害羞","☺️",["害羞","Shy"],"/::$"],
  ["闭嘴","🤐",["闭嘴","Shutup","Silent","閉嘴"],"/::X"],
  ["睡","😴",["睡","Sleep"],"/::Z"],
  ["大哭","😭",["大哭","Cry"],"/::'("],
  ["尴尬","😅",["尴尬","Awkward","尷尬"],"/::-|"],
  ["发怒","😠",["发怒","Pout","Angry","發怒"],"/::@"],
  ["调皮","😜",["调皮","Wink","Tongue","調皮"],"/::P"],
  ["呲牙","😁",["呲牙","Grin"],"/::D"],
  ["惊讶","😮",["惊讶","Surprised","Surprise","驚訝"],"/::O"],
  ["难过","🙁",["难过","Frown","難過"],"/::("],
  ["酷","😎",["酷","Cool","Ruthless"],"/::+"],
  ["冷汗","😓",["冷汗","Tension","Blush"],"/:--b"],
  ["抓狂","😫",["抓狂","Scream","Crazy"],"/::Q"],
  ["吐","🤮",["吐","Puke"],"/::T"],
  ["偷笑","🤭",["偷笑","Chuckle"],"/:,@P"],
  ["可爱","😄",["可爱","愉快","Joyful"],"/:,@-D"],
  ["白眼","🙄",["白眼","Slight"],"/::d"],
  ["傲慢","😏",["傲慢","Smug"],"/:,@o"],
  ["饥饿","😋",["饥饿","Hungry","饑餓"],"/::g"],
  ["困","🥱",["困","Drowsy","累"],"/:|-)"],
  ["惊恐","😨",["惊恐","Panic","驚恐"],"/::!"],
  ["流汗","😰",["流汗","Sweat"],"/::L"],
  ["憨笑","😆",["憨笑","Laugh"],"/::>"],
  ["悠闲","😌",["悠闲","大兵","Loafer","Commando","悠閑"],"/::,@"],
  ["奋斗","💪",["奋斗","Strive","Determined","奮鬥"],"/:,@f"],
  ["咒骂","🤬",["咒骂","Scold","咒罵"],"/::-S"],
  ["疑问","❓",["疑问","Doubt","Shocked","疑問"],"/:?"],
  ["嘘","🤫",["嘘","Shhh","噓"],"/:,@x"],
  ["晕","😵",["晕","Dizzy","暈"],"/:,@@"],
  ["疯了","😣",["疯了","折磨","Tormented","瘋了"],"/::8"],
  ["衰","😞",["衰","BadLuck","Toasted"],"/:,@!"],
  ["骷髅","💀",["骷髅","Skull","骷髏頭"],"/:!!!"],
  ["敲打","🔨",["敲打","Hammer"],"/:xx"],
  ["再见","👋",["再见","Wave","再見"],"/:bye"],
  ["擦汗","😓",["擦汗","Relief","Speechless"],"/:wipe"],
  ["抠鼻","👃",["抠鼻","DigNose","NosePick","摳鼻"],"/:dig"],
  ["鼓掌","👏",["鼓掌","Clap"],"/:handclap"],
  ["糗大了","😳",["糗大了","Shame","羞辱"],"/:&-("],
  ["坏笑","😏",["坏笑","Trick","壞笑"],"/:B-)"],
  ["左哼哼","😤",["左哼哼","Bah！L"],"/:<@"],
  ["右哼哼","😤",["右哼哼","Bah！R"],"/:@>"],
  ["哈欠","🥱",["哈欠","Yawn"],"/::-O"],
  ["鄙视","👎",["鄙视","Lookdown","Pooh-pooh","鄙視"],"/:>-|"],
  ["委屈","🥺",["委屈","Wronged","Shrunken"],"/:P-("],
  ["快哭了","😥",["快哭了","Puling","TearingUp"],"/::'|"],
  ["阴险","😏",["阴险","Sly","陰險"],"/:X-)"],
  ["亲亲","😘",["亲亲","Kiss","親親"],"/::*"],
  ["吓","😱",["吓","Uh-oh","Wrath","嚇"],"/:@x"],
  ["可怜","🥺",["可怜","Whimper","可憐"],"/:8*"],
  ["菜刀","🔪",["菜刀","Cleaver"],"/:pd"],
  ["西瓜","🍉",["西瓜","Melon","Watermelon"],"/:<W>"],
  ["啤酒","🍺",["啤酒","Beer"],"/:beer"],
  ["篮球","🏀",["篮球","Basketball","籃球"],"/:basketb"],
  ["乒乓","🏓",["乒乓","PingPong"],"/:oo"],
  ["咖啡","☕",["咖啡","Coffee"],"/:coffee"],
  ["饭","🍚",["饭","Rice","飯"],"/:eat"],
  ["猪头","🐷",["猪头","Pig","豬頭"],"/:pig"],
  ["玫瑰","🌹",["玫瑰","Rose"],"/:rose"],
  ["凋谢","🥀",["凋谢","Wilt","枯萎"],"/:fade"],
  ["嘴唇","💋",["嘴唇","示爱","Lip","Lips"],"/:showlove"],
  ["爱心","❤️",["爱心","Heart","愛心"],"/:heart"],
  ["心碎","💔",["心碎","BrokenHeart"],"/:break"],
  ["蛋糕","🎂",["蛋糕","Cake"],"/:cake"],
  ["闪电","⚡",["闪电","Lightning","閃電"],"/:li"],
  ["炸弹","💣",["炸弹","Bomb","炸彈"],"/:bome"],
  ["刀","🗡️",["刀","Dagger"],"/:kn"],
  ["足球","⚽",["足球","Soccer"],"/:footb"],
  ["瓢虫","🐞",["瓢虫","Ladybug","甲蟲"],"/:ladybug"],
  ["便便","💩",["便便","Poop"],"/:shit"],
  ["月亮","🌙",["月亮","Moon"],"/:moon"],
  ["太阳","☀️",["太阳","Sun","太陽"],"/:sun"],
  ["礼物","🎁",["礼物","Gift","禮物"],"/:gift"],
  ["拥抱","🤗",["拥抱","Hug","擁抱"],"/:hug"],
  ["强","👍",["强","Strong","ThumbsUp","強"],"/:strong"],
  ["弱","👎",["弱","Weak","ThumbsDown"],"/:weak"],
  ["握手","🤝",["握手","Shake"],"/:share"],
  ["胜利","✌️",["胜利","Victory","Peace","勝利"],"/:v"],
  ["抱拳","🙏",["抱拳","Admire","Fight"],"/:@)"],
  ["勾引","🫴",["勾引","Beckon"],"/:jj"],
  ["拳头","👊",["拳头","Fist","拳頭"],"/:@@"],
  ["差劲","🤙",["差劲","Pinky","差勁"],"/:bad"],
  ["爱你","🤟",["爱你","RockOn","愛你"],"/:lvu"],
  ["No","🙅",["No","Nuh-uh"],"/:no"],
  ["OK","👌",["OK"],"/:ok"],
  ["爱情","💑",["爱情","InLove","愛情"],"/:love"],
  ["飞吻","😘",["飞吻","Blowkiss","飛吻"],"/:<L>"],
  ["跳跳","🕺",["跳跳","Waddle"],"/:jump"],
  ["发抖","🥶",["发抖","Tremble","發抖"],"/:shake"],
  ["怄火","😡",["怄火","Aaagh!","噴火"],"/:<O>"],
  ["转圈","💃",["转圈","Twirl","轉圈"],"/:circle"],
  ["磕头","🙇",["磕头","Kotow","磕頭"],"/:kotow"],
  ["回头","↩️",["回头","Lookback","Dramatic","回頭"],"/:turn"],
  ["跳绳","🏃",["跳绳","Jump","JumpRope","跳繩"],"/:skip"],
  ["投降","🙌",["投降","Give-in","Surrender"],"/:oY"],
  ["激动","🤩",["激动","Hooray","激動"],"/:#-0"],
  ["乱舞","🕺",["乱舞","HeyHey","Meditate","亂舞"],"/:hiphot"],
  ["献吻","😘",["献吻","Smooch","獻吻"],"/:kiss"],
  ["左太极","☯️",["左太极","TaiJi L","TaiChi L","左太極"],"/:<&"],
  ["右太极","☯️",["右太极","TaiJi R","TaiChi R","右太極"],"/:&\""],
  ["嘿哈","💪",["嘿哈","Hey","吼嘿"],""],
  ["捂脸","🤦",["捂脸","Facepalm","掩面"],""],
  ["奸笑","😏",["奸笑","Smirk"],""],
  ["机智","🤓",["机智","Smart","機智"],""],
  ["皱眉","😟",["皱眉","Concerned","皺眉"],""],
  ["耶","✌️",["耶","Yeah!","歐耶"],""],
  ["鸡","🐔",["鸡","Chicken","雞"],""],
  ["红包","🧧",["红包","Packet","紅包"],""],
];
