// Device-rendered Unicode emoji for the reply composer. Selecting an entry
// inserts its Unicode text, never a guessed platform shortcode or image URL.
export const EMOJI_CATEGORIES=Object.freeze([
  {id:'all',label:'全部'},
  {id:'faces',label:'表情心情'},
  {id:'gestures',label:'手势人物'},
  {id:'love',label:'爱心祝福'},
  {id:'life',label:'生活物品'},
  {id:'nature',label:'动物自然'},
  {id:'food',label:'美食饮品'},
]);
const groups=[
  ['faces',[
    ['😊','微笑','smile happy'],['😄','开心','happy grin'],['😁','呲牙','grin'],['😀','笑脸','smile'],
    ['😃','大笑','laugh happy'],['😆','笑眯眼','laugh'],['😅','笑汗','sweat smile'],['😂','笑哭','lol joy'],
    ['🤣','笑翻','laugh lol'],['🙂','友好微笑','smile'],['🙃','倒脸','upside down'],['😉','眨眼','wink'],
    ['😍','喜欢','love heart eyes'],['🥰','喜爱','love hearts'],['😘','飞吻','kiss'],['😗','亲亲','kiss'],
    ['☺️','害羞','shy'],['😚','亲吻','kiss'],['😋','美味','yummy'],['😛','吐舌','tongue'],
    ['😜','调皮','playful wink'],['😝','鬼脸','tongue'],['🤭','偷笑','chuckle'],['🤗','拥抱','hug'],
    ['🤔','思考','think'],['🤫','嘘','shh quiet'],['🤐','闭嘴','zip quiet'],['😎','酷','cool'],
    ['🤓','眼镜','nerd'],['🧐','仔细看','look'],['😏','坏笑','smirk'],['😒','撇嘴','unamused'],
    ['🙄','白眼','roll eyes'],['😬','尴尬','awkward'],['😌','安心','relieved'],['😔','难过','sad'],
    ['😞','失落','sad'],['😟','担心','worried'],['😕','疑惑','confused'],['🙁','不开心','sad'],
    ['☹️','伤心','sad'],['😢','流泪','sob tear'],['😭','大哭','cry'],['🥺','可怜','pleading'],
    ['😤','气鼓鼓','angry'],['😠','发怒','angry'],['😡','生气','angry'],['🤯','震惊','shock'],
    ['😳','脸红','flushed'],['😨','害怕','fear'],['😰','冷汗','anxious sweat'],['😥','委屈','sad sweat'],
    ['😓','流汗','sweat'],['😩','疲惫','tired'],['😫','抓狂','tired'],['🥱','哈欠','yawn'],
    ['😴','睡觉','sleep'],['😪','困','sleepy'],['😮','惊讶','surprise'],['😯','惊呆','surprise'],
    ['😲','吃惊','astonished'],['😵','晕','dizzy'],['🤦','捂脸','facepalm'],['🤷','摊手','shrug'],
    ['😷','口罩','mask'],['🤒','发烧','ill'],['🤕','受伤','hurt'],['🤢','难受','nausea'],
    ['🤮','吐了','vomit'],['🤧','喷嚏','sneeze'],['😇','天使','angel'],['🤠','牛仔','cowboy'],
    ['🥳','庆祝','party'],['🤩','星星眼','star eyes'],['🤥','说谎','lie'],['🤨','挑眉','sceptical'],
    ['🤤','流口水','drool'],['😶','无语','silent'],['😑','面无表情','expressionless'],['😐','平静','neutral'],
  ]],
  ['gestures',[
    ['👍','点赞','thumbs up strong'],['👎','弱','thumbs down'],['👌','好的','ok'],['✌️','胜利','victory peace'],
    ['🤞','祝好运','good luck'],['🤟','爱你手势','love you'],['🤘','摇滚','rock'],['🤙','联系我','call'],
    ['👈','向左','left'],['👉','向右','right'],['👆','向上','up'],['👇','向下','down'],
    ['☝️','注意','point'],['✋','举手','hand'],['🤚','手背','raised hand'],['🖐️','张开手','hand'],
    ['👋','招手再见','wave bye'],['🤝','握手','shake handshake'],['👏','鼓掌','clap'],['🙌','欢呼','celebrate'],
    ['👐','张开双手','open hands'],['🤲','双手接住','hands'],['🙏','感谢拜托','thanks please pray'],['💪','加油','strong muscle'],
    ['👊','拳头','fist'],['✊','握拳','fist'],['🤛','左拳','fist'],['🤜','右拳','fist'],
    ['🙋','我来','raise hand'],['🙆','没问题','ok'],['🙅','不行','no'],['🙇','鞠躬','bow'],
    ['💁','请看','information'],['💃','跳舞','dance'],['🕺','舞蹈','dance'],['🚶','走路','walk'],
  ]],
  ['love',[
    ['❤️','爱心','heart love'],['🧡','橙心','orange heart'],['💛','黄心','yellow heart'],['💚','绿心','green heart'],
    ['💙','蓝心','blue heart'],['💜','紫心','purple heart'],['🖤','黑心','black heart'],['🤍','白心','white heart'],
    ['🤎','棕心','brown heart'],['💔','心碎','broken heart'],['💕','两颗心','love hearts'],['💞','心连心','hearts'],
    ['💓','心动','heartbeat'],['💗','爱意','heart'],['💖','闪亮爱心','sparkling heart'],['💘','丘比特','cupid'],
    ['💝','心意礼物','gift heart'],['💟','爱心装饰','heart'],['❣️','爱心感叹','heart'],['🌹','玫瑰','rose'],
    ['💐','花束','flowers'],['🌷','郁金香','tulip'],['🌸','樱花','blossom'],['🌻','向日葵','sunflower'],
    ['🎉','庆贺','party celebrate'],['🎊','彩纸','confetti'],['🎈','气球','balloon'],['🎁','礼物','gift'],
    ['🎀','蝴蝶结','ribbon'],['✨','闪亮','sparkle'],['🌟','闪耀星星','star'],['🎂','生日蛋糕','birthday cake'],
  ]],
  ['life',[
    ['✅','确认完成','check done'],['✔️','勾选','check'],['❌','取消错误','cross'],['❗','提醒','exclamation'],
    ['❓','问题','question'],['💬','消息','chat'],['💭','想法','thought'],['📣','通知','announcement'],
    ['🔔','提醒铃铛','bell'],['🔍','查找','search'],['💡','灵感','idea'],['📝','记录','note'],
    ['📌','标记','pin'],['📅','日期','calendar'],['⏰','闹钟','clock'],['⌛','等待','wait'],
    ['📦','包裹','package delivery'],['🚚','发货快递','delivery truck'],['🛍️','购物袋','shopping'],['🛒','购物车','cart'],
    ['👕','上衣','shirt'],['👖','裤子','pants jeans'],['👗','裙子','dress'],['🧥','外套','coat'],
    ['👟','鞋子','shoes'],['🧣','围巾','scarf'],['🧤','手套','gloves'],['🧦','袜子','socks'],
    ['☂️','雨伞','umbrella'],['📱','手机','phone'],['💻','电脑','computer'],['📷','拍照','camera'],
    ['🔑','钥匙','key'],['💯','满分','hundred'],['🏆','奖杯','trophy'],['🏅','奖牌','medal'],
  ]],
  ['nature',[
    ['🐶','小狗旺柴','dog doge'],['🐱','小猫','cat'],['🐰','兔子','rabbit'],['🐻','小熊','bear'],
    ['🐼','熊猫','panda'],['🐷','小猪','pig'],['🐵','猴子','monkey'],['🐯','老虎','tiger'],
    ['🐸','青蛙','frog'],['🐥','小鸡','chick'],['🐧','企鹅','penguin'],['🦋','蝴蝶','butterfly'],
    ['🐝','蜜蜂','bee'],['🐞','瓢虫','ladybug'],['🐢','乌龟','turtle'],['🐬','海豚','dolphin'],
    ['☀️','太阳','sun'],['🌙','月亮','moon'],['⭐','星星','star'],['🌈','彩虹','rainbow'],
    ['☁️','云朵','cloud'],['🌧️','下雨','rain'],['❄️','雪花','snow'],['⚡','闪电','lightning'],
    ['🔥','火焰','fire'],['💧','水滴','water'],['🌿','绿叶','leaf'],['🍀','幸运草','clover luck'],
  ]],
  ['food',[
    ['☕','咖啡','coffee'],['🍵','茶','tea'],['🥛','牛奶','milk'],['🍼','奶瓶','bottle'],
    ['🍺','啤酒','beer'],['🥂','干杯','cheers'],['🍷','红酒','wine'],['🥤','饮料','drink'],
    ['🍉','西瓜','watermelon'],['🍎','苹果','apple'],['🍊','橘子','orange'],['🍋','柠檬','lemon'],
    ['🍌','香蕉','banana'],['🍇','葡萄','grape'],['🍓','草莓','strawberry'],['🍒','樱桃','cherry'],
    ['🍑','桃子','peach'],['🍍','菠萝','pineapple'],['🍰','小蛋糕','cake'],['🍪','饼干','cookie'],
    ['🍫','巧克力','chocolate'],['🍬','糖果','candy'],['🍭','棒棒糖','lollipop'],['🍦','冰淇淋','ice cream'],
    ['🍚','米饭','rice'],['🍜','面条','noodles'],['🍕','披萨','pizza'],['🍔','汉堡','burger'],
  ]],
];
export const EMOJI_CATALOG=Object.freeze(groups.flatMap(([category,rows])=>rows.map(([emoji,label,aliases],index)=>Object.freeze({
  id:category+'-'+index,category,emoji,label,search:(label+' '+aliases).normalize('NFKC').toLowerCase(),
}))));

export function filterEmojiCatalog({category='all',query=''}={}){
  const needle=typeof query==='string'?query.trim().normalize('NFKC').toLowerCase().slice(0,100):'';
  const knownCategory=EMOJI_CATEGORIES.some(item=>item.id===category)?category:'all';
  // Search all names while typing, even if a category was previously chosen.
  return EMOJI_CATALOG.filter(item=>needle?(item.search.includes(needle)||item.emoji===needle):knownCategory==='all'||item.category===knownCategory);
}
