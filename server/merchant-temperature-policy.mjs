import {requiredHandoffCategory} from '../shared/reception-policy.mjs';
import {applicableKnowledge} from './knowledge-scope.mjs';
import {officialProductWarmthReply,productWarmthQuestion} from './product-warmth.mjs';

export const MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE='店主确认：本店适穿温度参考';
export const MERCHANT_TEMPERATURE_KNOWLEDGE_BODY='店主确认的穿着温度参考：棉服通常可按5—10℃左右参考；羽绒服通常可按0℃左右参考；常规外套通常可按15℃左右参考。\n这些范围仅作穿着参考，不是抗寒下限、保暖效果或任何人在该温度下都足够暖的保证；实际体感还取决于内搭、风力、活动量及个人怕冷程度。\n具体商品须先用本店当前官方商品参数核实所属服装类别；不能仅凭商品标题把羽绒棉当羽绒服，不适用于裤子、裙子、被子或其他非对应服装。未核实品类时不得给该款套用温度，也不得据此推断厚度、成分、库存、发货或售后权益。';

const normalize=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
const categoryName=/^(?:品类|品類|商品品类|商品品類|商品类型|商品類型|服装品类|服裝品類|服装类型|服裝類型|产品类型|產品類型|类别|類別|类目|類目|款式|category|product type)$/iu;
const fillingName=/^(?:填充物(?:种类|種類|材质|材質|成分)?|填充(?:成分|材质|材質|材料)|充填物|filling|insulation)$/iu;
const thicknessName=/^(?:厚薄|厚度|薄厚|thickness)$/iu;
const nonCoat=/裤|褲|裙|被|枕|床|毯|抱枕|玩偶|睡袋|鞋|马甲|馬甲|背心|\b(?:pants|trousers|skirt|dress|duvet|quilt|bedding|pillow|vest)\b/iu;
const uncertain=/可能|也许|也許|或许|或許|不确定|不確定|未知|不详|不詳|待确认|待確認|待核实|待核實|如果|假如|对比|對比|相比|参考其他|\b(?:may|might|unknown|if|compared)\b/iu;
const negative=/^(?:不是|并非|並非|非|不含|没有|沒有|无|無|未)(?:采用|採用|使用|填充)?/u;
const down=/鸭绒|鴨絨|鹅绒|鵝絨|羽绒|羽絨|\b(?:(?:duck|goose)\s+)?down\b/iu;
const fakeDown=/羽绒棉|羽絨棉|仿(?:羽绒|羽絨|鸭绒|鴨絨|鹅绒|鵝絨)|\b(?:down[- ]?alternative|imitation down)\b/iu;
const padding=/聚酯|涤纶|滌綸|棉|纤维|纖維|\b(?:polyester|cotton|fiber|fibre)\b/iu;
const regular=/^(?:常规|常規|普通|适中|適中|标准|標準|中等|normal|regular|medium)(?:$|[（(])/iu;
const otherTask=/有货|有貨|现货|現貨|库存|庫存|断货|斷貨|补货|補貨|上架|下架|发货|發貨|发出|發出|物流|快递|快遞|预售|預售|多少钱|多少錢|价格|價格|优惠|優惠|便宜|最低|尺码|尺碼|码数|碼數|尺寸|穿多大|穿什么码|穿哪.{0,2}码|胸围|胸圍|腰围|腰圍|衣长|衣長|裤长|褲長|什么颜色|什麼顏色|哪些颜色|哪些顏色|什么色|什麼色|几种色|幾種色|围巾|圍巾|腰带|腰帶|赠送|贈送|附送|怎么洗|怎麼洗|如何洗|洗护|洗護|机洗|機洗|掉色|缩水|縮水|起球|防水|防风|防風|\b(?:stock|availability|shipping|delivery|price|size|measurements?|wash|waterproof|windproof)\b/iu;
const compositionQuestion=/(?:面料|材质|材質|成分|含量|纯棉|純棉|棉含量|是不是棉|是棉的吗|是棉的嗎|多少棉|(?:什么|什麼|哪种|哪種).{0,4}(?:棉|绒|絨|填充)|填充.{0,8}(?:什么|什麼|成分|材料|材质|材質)|\b(?:fabric|material|composition|cotton)\b)/iu;
const shopping=/推荐|推薦|(?:换|換|再选|再選|重新选|重新選).{0,6}(?:款|件|别的|別的|其他|其它)|(?:还有|還有|有没有|有沒有).{0,10}(?:别的|別的|其他|其它|更暖|更保暖|款)|帮.{0,5}(?:挑|选|找)|幫.{0,5}(?:挑|選|找)/u;
const currentReference=/(?:这|這|那|本|该|該)(?:一)?(?:款|件|条|條)|它|链接|鏈接|商品卡/u;
const warmthOrTemperature=/保暖|暖和|温度|溫度|多少度|几度|幾度|零下|多冷|\d+\s*(?:度|℃|°(?:C)?)|\b(?:warm|temperature|degrees)\b/iu;
const references=Object.freeze({
  'padded-jacket':{name:'棉服',min:5,max:10,label:'5—10℃左右'},
  'down-jacket':{name:'羽绒服',min:0,max:0,label:'0℃左右'},
  outerwear:{name:'常规外套',min:15,max:15,label:'15℃左右'},
});

function categoryOf(value){
  if(!value||uncertain.test(value)||negative.test(value)||nonCoat.test(value))return null;
  if(!fakeDown.test(value)&&/羽绒服|羽絨服|羽绒外套|羽絨外套|羽绒衣|羽絨衣|\bdown (?:jacket|coat)\b/iu.test(value))return 'down-jacket';
  if(/棉服|棉衣|棉袄|棉襖|夹棉|夾棉|绗棉|絎棉|棉派克|(?:羽绒棉|羽絨棉).{0,8}(?:外套|服|衣)|\b(?:padded|puffer) (?:jacket|coat)\b/iu.test(value))return 'padded-jacket';
  if(/外套|夹克|夾克|风衣|風衣|大衣|\b(?:coat|jacket|outerwear)\b/iu.test(value))return 'outerwear';
  return null;
}
function officialCategory(sources,officialProduct){
  const categories=[],fills=[],thickness=[],facts=[];
  const add=(dimension,name,value,path,sourceId)=>{const fact={dimension,text:name+'：'+value,path,sourceId};facts.push(fact);return fact;};
  for(const source of sources){
    for(const attr of Array.isArray(source.attrs)?source.attrs:[]){
      const name=normalize(attr?.name),value=normalize(attr?.value),path=attr?.sourcePath;
      if(!name||!value||value.length>200||!/^product\.attrs\[\d+\](?:\.(?:attr_value|value))?$/u.test(path||''))continue;
      if(categoryName.test(name))categories.push({value,category:categoryOf(value),fact:add('category',name,value,path,source.id)});
      if(fillingName.test(name))fills.push({value,fact:add('filling',name,value,path,source.id)});
      if(thicknessName.test(name))thickness.push({value,fact:add('thickness',name,value,path,source.id)});
    }
    if(!source.sourcePaths?.includes('product.desc_info.desc'))continue;
    for(const clause of normalize(source.description).split(/[。；;，,\n]+/u)){
      const match=/^(?:(?:本款|这款|该款)(?:的)?)?(品类|商品类型|类别|款式|填充物(?:种类|種類|材质|材質|成分)?|填充材质|填充成分|厚薄|厚度)\s*(?:[:：=]|为|是)\s*(.+)$/u.exec(clause.trim());
      if(!match||match[2].length>200)continue;
      const [,name,value]=match,path='product.desc_info.desc';
      if(categoryName.test(name))categories.push({value,category:categoryOf(value),fact:add('category',name,value,path,source.id)});
      if(fillingName.test(name))fills.push({value,fact:add('filling',name,value,path,source.id)});
      if(thicknessName.test(name))thickness.push({value,fact:add('thickness',name,value,path,source.id)});
    }
  }
  if(categories.some(row=>nonCoat.test(row.value)||uncertain.test(row.value)||negative.test(row.value)))return null;
  const declared=new Set(categories.map(row=>row.category).filter(Boolean));
  if(declared.size>1||fills.some(row=>uncertain.test(row.value)))return null;
  const safeFills=fills.filter(row=>!negative.test(row.value)),realDown=safeFills.some(row=>down.test(row.value)&&!fakeDown.test(row.value));
  const syntheticPadding=safeFills.some(row=>padding.test(row.value)&&!realDown);
  const title=normalize(officialProduct.title),titleCategory=categoryOf(title);
  let category=[...declared][0]||null,identityUsed=false;
  if(category==='outerwear'&&titleCategory==='padded-jacket'&&syntheticPadding){category='padded-jacket';identityUsed=true;}
  else if(category==='outerwear'&&titleCategory==='down-jacket'&&realDown){category='down-jacket';identityUsed=true;}
  if(!category){
    // A name can locate the garment type only when its construction is also
    // explicit in the current official parameters. Marketing alone is inert.
    if(titleCategory==='down-jacket'&&realDown)category='down-jacket';
    else if(titleCategory==='padded-jacket'&&syntheticPadding)category='padded-jacket';
    else if(titleCategory==='outerwear'&&thickness.length&&thickness.every(row=>regular.test(row.value)))category='outerwear';
    else return null;
    identityUsed=true;
  }
  if(identityUsed){const source=sources.find(row=>row.title?.startsWith(title))||sources[0];facts.push({dimension:'category-identity',text:'当前商品名称：'+title,path:'product.title',sourceId:source.id});}
  if(category==='down-jacket'&&(!realDown||fills.some(row=>negative.test(row.value)||fakeDown.test(row.value))))return null;
  if(category==='padded-jacket'&&(!syntheticPadding||realDown||fills.some(row=>negative.test(row.value))))return null;
  if(category==='outerwear'&&(realDown||syntheticPadding||!thickness.length||!thickness.every(row=>regular.test(row.value))))return null;
  return {category,facts:facts.filter(fact=>category!=='outerwear'?fact.dimension!=='thickness':true)};
}
function genericCategory(question){
  if(currentReference.test(question)||nonCoat.test(question)||fakeDown.test(question))return null;
  const category=categoryOf(question);
  if(category==='outerwear'&&!/常规|常規|普通|一般|通常|regular|ordinary/iu.test(question))return null;
  return category;
}
function withoutUnconfirmedTemperature(reply){
  return String(reply||'')
    .replace('具体适合多少度还不能确定，您那边大概多少度呢？','')
    .replace('这些信息不能保证具体低温下的保暖效果。','')
    .replace('I cannot confirm a suitable temperature range yet. What is the temperature where you are?','')
    .replace('These facts do not guarantee warmth at a particular low temperature.','').trim();
}

export function merchantTemperaturePolicyReply({db,question,history=[],accountId,officialProduct,officialProductEvidence=[],productMatch,clock=()=>Date.now(),language='zh'}={}){
  const value=normalize(question),at=clock(),fresh=stamp=>Number.isFinite(Date.parse(stamp))&&Math.abs(at-Date.parse(stamp))<=300000;
  if(!db||typeof accountId!=='string'||!accountId||!productWarmthQuestion(value)||!warmthOrTemperature.test(value)||shopping.test(value)||otherTask.test(value)||compositionQuestion.test(value)||requiredHandoffCategory(value,history))return null;
  const rows=db.prepare("SELECT k.id,k.title,k.body,k.updated_at FROM knowledge k JOIN knowledge_accounts a ON a.knowledge_id=k.id WHERE k.status='approved' AND k.product_id IS NULL AND a.account_id=? AND k.kind='店铺政策' AND k.title=? ORDER BY k.rowid").all(accountId,MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE);
  if(!rows.length||rows.some(row=>row.body.trim()!==MERCHANT_TEMPERATURE_KNOWLEDGE_BODY||!Number.isFinite(Date.parse(row.updated_at))||Date.parse(row.updated_at)>at))return null;
  const applicable=new Set(applicableKnowledge(db,{accountId,productId:null}).map(row=>row.id));
  if(rows.some(row=>!applicable.has(row.id)))return null;
  if(productMatch?.accountId&&productMatch.accountId!==accountId)return null;
  const noSpecificProduct=!officialProduct&&!productMatch?.nativeProductId&&!productMatch?.productId&&!productMatch?.product_id;
  const generic=noSpecificProduct?genericCategory(value):null;
  let verified=null,sources=[],base=null;
  if(!generic){
    if(officialProduct?.accountId!==accountId||officialProduct.status!==5||officialProduct.dataType!==1||!/^\d{1,32}$/u.test(officialProduct.nativeProductId||'')||!fresh(officialProduct.fetchedAt)
      ||productMatch&&['ambiguous','unreadable-link','unverified'].includes(productMatch.status)||productMatch?.accountId&&productMatch.accountId!==accountId||productMatch?.nativeProductId&&productMatch.nativeProductId!==officialProduct.nativeProductId)return null;
    sources=officialProductEvidence.filter(source=>source?.source==='wechat-official-online-product'&&source.accountId===accountId&&source.nativeProductId===officialProduct.nativeProductId&&source.status===5&&source.dataType===1&&typeof source.id==='string'&&fresh(source.fetchedAt));
    if(!sources.length||(verified=officialCategory(sources,officialProduct))===null)return null;
    base=officialProductWarmthReply({question:value,accountId,officialProduct,officialProductEvidence:sources,productMatch,clock,language});
  }
  const row=rows[0],category=generic||verified.category,reference=references[category],zh=String(language).toLowerCase().startsWith('zh');
  const prefix=generic?(zh?`咱家${reference.name}一般可以按${reference.label}参考。`:`Our ${category==='padded-jacket'?'padded jackets':category==='down-jacket'?'down jackets':'regular outerwear'} have a general wearing reference of ${reference.min===reference.max?reference.min:reference.min+'–'+reference.max}°C.`)
    :(zh?`这款按${reference.name}来参考，大约${reference.label}穿。`:`For this verified ${category==='padded-jacket'?'padded jacket':category==='down-jacket'?'down jacket':'regular outerwear'}, the wearing reference is around ${reference.min===reference.max?reference.min:reference.min+'–'+reference.max}°C.`);
  const asksConstruction=/厚|薄|加[绒絨]|里料|里衬|裏襯|内里|內裡|里面|裡面|里边|填充|\b(?:thick|thin|lining|filling)\b/iu.test(value);
  const notes=base&&asksConstruction?withoutUnconfirmedTemperature(base.reply):'';
  const reply=(notes?notes+'\n':'')+prefix+(zh?'这是穿着参考，具体还要看内搭和个人怕冷程度哦。':' This is guidance, not a warmth guarantee; layering and personal cold sensitivity matter.');
  const policySource={id:row.id,source:'merchant-approved-temperature-policy',accountId,product_id:null,title:row.title,body:row.body,approvedAt:row.updated_at};
  const merged=[...(base?.sources||[]),...sources,policySource],unique=[...new Map(merged.map(source=>[source.id,source])).values()];
  const nativeProductId=generic?null:officialProduct.nativeProductId;
  return {...(base||{}),mode:'product-warmth',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'product',reply,sources:unique,sourceIds:unique.map(source=>source.id),model:null,usage:null,
    reason:generic?'按当前店铺已审核的大类穿着参考回答，不声称已经核实某一具体款。':'先核实本店当前商品类别与填充等参数，再引用店主审核的穿着温度参考，不把参考当抗寒下限。',
    productWarmth:{...(base?.productWarmth||{accountId,nativeProductId,verified:false,facts:[],conflicts:[],checkedAt:new Date(at).toISOString()}),temperatureVerified:false,temperatureReferenceVerified:true,temperatureGuarantee:false},
    merchantTemperaturePolicy:{accountId,nativeProductId,knowledgeId:row.id,category,referenceC:{min:reference.min,max:reference.max},generic:!!generic,categoryVerified:!generic,categoryEvidence:verified?.facts||[],referenceOnly:true,temperatureGuarantee:false,approvedAt:row.updated_at,checkedAt:new Date(at).toISOString()}};
}
