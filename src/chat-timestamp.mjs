const UNKNOWN_TIME=Object.freeze({label:'时间待核实',dateTime:undefined});
const pad=value=>String(value).padStart(2,'0');
const offset=8*60*60*1000;

// Message records carry an ISO instant. Render the same UTC+8 date on every
// colleague's computer; an absent timezone or invalid date must not become now.
export function chatTimestamp(value){
  if(typeof value!=='string')return UNKNOWN_TIME;
  const text=value.trim(),parts=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/u.exec(text);
  if(!parts)return UNKNOWN_TIME;
  const [year,month,day,hour,minute,second]=parts.slice(1,7).map(Number);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if(year<1||month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59)return UNKNOWN_TIME;
  const instant=new Date(text);
  if(!Number.isFinite(instant.getTime()))return UNKNOWN_TIME;
  const local=new Date(instant.getTime()+offset);
  return {label:String(local.getUTCFullYear()).padStart(4,'0')+'/'+pad(local.getUTCMonth()+1)+'/'+pad(local.getUTCDate())+' '+pad(local.getUTCHours())+':'+pad(local.getUTCMinutes()),dateTime:instant.toISOString()};
}
