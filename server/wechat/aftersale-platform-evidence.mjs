const MAX_ITEMS=80;
const MAX_HISTORY=40;
const MAX_TEXT=5000;
const MAX_TICKET_URL=8192;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(value,key)=>object(value)&&Object.hasOwn(value,key);
const text=value=>typeof value==='string'?value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').trim().slice(0,MAX_TEXT):'';
const timestamp=value=>Number.isSafeInteger(value)&&value>0&&value<=253402300799?new Date(value*1000).toISOString():null;
const duration=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=Number.MAX_SAFE_INTEGER?value:null;

// PRIVATE projection: ticketUrl must stay on the server. The caller validates
// case ownership and the downloader independently checks every network target.
// Sources are the platform's evidence sections, not claims about who filmed a
// video, whether it shows unpacking, or the identity of a member of staff.
export function projectAftersalePlatformEvidence(afterSale,complaint=null){
  const items=[],records=[],warningSet=new Set();let hasMediaFields=false;
  const warn=message=>warningSet.add(message);
  const details=object(afterSale?.details)?afterSale.details:{};
  const merchant=object(afterSale?.merchant_update_detail)?afterSale.merchant_update_detail:{};

  function media(container,keys,{prefix,source,description='',createdAt=null}){
    const locators=[],seen=new Set(),available=[];
    // The SDK documents media_files/media_list. The authenticated native API
    // also returns media_infos with the same typed picture/video structure.
    // These are explicit aliases, never a recursive search for arbitrary URLs.
    for(const key of keys){
      if(!own(container,key))continue;
      hasMediaFields=true;
      const rows=container[key];
      if(!Array.isArray(rows)){warn('微信返回的媒体凭证列表格式异常，部分凭证暂不可预览。');continue;}
      available.push({key,rows});
    }
    const primary=available.find(value=>value.rows.length)||available[0];
    for(const {key,rows} of available){
      // Bound malformed lists too, so an oversized response cannot force an
      // unbounded scan while still yielding an apparently complete empty list.
      if(rows.length>MAX_ITEMS)warn('微信媒体凭证数量较多，本次最多展示80份，未展示的凭证请继续核对。');
      for(let index=0;index<Math.min(rows.length,MAX_ITEMS);index++){
        const row=rows[index];
        if(!object(row)||![1,2].includes(row.type)){warn('微信返回了未知的媒体凭证类型，未将其作为图片或视频预览。');continue;}
        const kind=row.type===1?'image':'video',part=kind==='image'?row.picture:row.video;
        if(!object(part)||typeof part.ticket_url!=='string'||!part.ticket_url.trim()||part.ticket_url.length>MAX_TICKET_URL){warn('部分微信凭证没有有效的临时访问地址，暂不可预览。');continue;}
        const ticketUrl=part.ticket_url.trim(),identity=kind+'\u0000'+ticketUrl;
        if(seen.has(identity))continue;
        seen.add(identity);
        if(items.length>=MAX_ITEMS){warn('微信媒体凭证数量较多，本次最多展示80份，未展示的凭证请继续核对。');break;}
        const locator=prefix+(key===primary.key?'':':'+key)+':'+index;
        const label=source==='buyer'?'买家'+(kind==='video'?'视频':'图片')+'凭证':source==='merchant'?'商家'+(kind==='video'?'视频':'图片')+'凭证':'微信协商'+(kind==='video'?'视频':'图片');
        items.push({locator,kind,source,label,ticketUrl,createdAt,durationSeconds:kind==='video'?duration(row.video_play_length):null,description});
        locators.push(locator);
      }
    }
    return locators;
  }

  media(details,['media_files','media_infos'],{prefix:'buyer',source:'buyer',description:text(details.desc)});
  const merchantDescription=text(merchant.merchant_update_desc);
  const merchantLocators=media(merchant,['media_files','media_infos'],{prefix:'merchant',source:'merchant',description:merchantDescription});
  if(merchantDescription)records.push({id:'merchant-update',createdAt:null,content:merchantDescription,source:'merchant',evidenceLocators:merchantLocators});

  if(own(complaint,'history')){
    if(!Array.isArray(complaint.history))warn('微信协商记录格式异常，本次未能完整展示。');
    else{
      if(complaint.history.length>MAX_HISTORY)warn('微信协商记录较多，本次仅展示前40条，不代表完整历史。');
      for(let index=0;index<Math.min(complaint.history.length,MAX_HISTORY);index++){
        const row=complaint.history[index];
        if(!object(row)){warn('部分微信协商记录格式异常，已跳过。');continue;}
        const createdAt=timestamp(row.time),content=text(row.content);
        const evidenceLocators=media(row,['media_list','media_infos'],{prefix:'history:'+index,source:'platform',description:content,createdAt});
        records.push({id:'history:'+index,createdAt,content,source:'platform',evidenceLocators});
      }
    }
  }
  return {items,records,warnings:[...warningSet],hasMediaFields};
}
