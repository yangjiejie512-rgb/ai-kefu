import {extname,posix} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {AppError} from './assistant.mjs';

export const TRAINING_DOCUMENT_MAX_BYTES=20*1024*1024;
export const TRAINING_DOCUMENT_MAX_TEXT=24000;
const MAX_ZIP_ENTRY=20*1024*1024,MAX_ZIP_TOTAL=50*1024*1024,MAX_ZIP_ENTRIES=2000;
const MAX_SHEETS=10,MAX_ROWS=2000,MAX_COLUMNS=100,MAX_PAGES=50;
const extensions=new Set(['.txt','.md','.csv','.tsv','.json','.xlsx','.xls','.docx','.pdf']);
const fail=(message,status=422)=>{throw new AppError(message,status);};
const clean=value=>String(value??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu,'');
const xml=value=>value.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi,(_m,hex,dec,named)=>{
  if(named)return {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[named.toLowerCase()];
  const number=Number.parseInt(hex||dec,hex?16:10);return number>0&&number<=0x10ffff?String.fromCodePoint(number):'�';
});
const attributes=source=>Object.fromEntries([...source.matchAll(/([\w:.-]+)\s*=\s*(["'])([\s\S]*?)\2/gu)].map(match=>[match[1],xml(match[3])]));

function decoded(bytes){
  if(bytes[0]===0xff&&bytes[1]===0xfe)return new TextDecoder('utf-16le',{fatal:true}).decode(bytes.subarray(2));
  if(bytes[0]===0xfe&&bytes[1]===0xff)return new TextDecoder('utf-16be',{fatal:true}).decode(bytes.subarray(2));
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/u,'');}
  catch{try{return new TextDecoder('gb18030',{fatal:true}).decode(bytes);}catch{fail('文件文字编码无法读取，请另存为UTF-8文本或CSV后重试。');}}
}

function zipEntries(bytes){
  if(bytes.subarray(0,8).toString('hex')==='d0cf11e0a1b11ae1')fail('这个Office文件可能设有密码或并非标准文档，请去除密码并另存为XLSX或DOCX后上传。');
  let end=-1;
  for(let offset=bytes.length-22;offset>=Math.max(0,bytes.length-65557);offset--)if(bytes.readUInt32LE(offset)===0x06054b50&&offset+22+bytes.readUInt16LE(offset+20)===bytes.length){end=offset;break;}
  if(end<0)fail('Office文件不是完整的ZIP文档，请重新导出后上传。');
  const count=bytes.readUInt16LE(end+10),start=bytes.readUInt32LE(end+16),length=bytes.readUInt32LE(end+12);
  if(bytes.readUInt16LE(end+4)||bytes.readUInt16LE(end+6)||bytes.readUInt16LE(end+8)!==count||count===65535||start===0xffffffff||length===0xffffffff)fail('暂不读取分卷或ZIP64 Office文件，请拆分并另存后上传。');
  if(!count||count>MAX_ZIP_ENTRIES||start+length!==end)fail('Office文件结构或条目数量超出读取范围，请拆分后上传。');
  const result=new Map(),regions=[];let offset=start,total=0;
  for(let index=0;index<count;index++){
    if(offset+46>end||bytes.readUInt32LE(offset)!==0x02014b50)fail('Office文件目录损坏，请重新导出后上传。');
    const flags=bytes.readUInt16LE(offset+8),method=bytes.readUInt16LE(offset+10),compressed=bytes.readUInt32LE(offset+20),expanded=bytes.readUInt32LE(offset+24),nameLength=bytes.readUInt16LE(offset+28),extraLength=bytes.readUInt16LE(offset+30),commentLength=bytes.readUInt16LE(offset+32),local=bytes.readUInt32LE(offset+42);
    if(flags&1||flags&64)fail('加密或设有密码的Office文件暂不能读取，请去除密码后上传。');
    if(![0,8].includes(method)||compressed===0xffffffff||expanded===0xffffffff||local===0xffffffff)fail('Office文件压缩格式暂不支持，请另存为普通XLSX或DOCX文件。');
    if(offset+46+nameLength+extraLength+commentLength>end||local+30>start||bytes.readUInt32LE(local)!==0x04034b50)fail('Office文件条目损坏，请重新导出后上传。');
    const rawName=bytes.subarray(offset+46,offset+46+nameLength),name=rawName.toString('utf8');
    if(!name||name.includes('\0')||name.includes('\\')||name.startsWith('/')||name.split('/').includes('..')||result.has(name))fail('Office文件包含重复或异常的内部路径，请重新导出后上传。');
    const localNameLength=bytes.readUInt16LE(local+26),localExtraLength=bytes.readUInt16LE(local+28),dataStart=local+30+localNameLength+localExtraLength,dataEnd=dataStart+compressed;
    if(dataEnd>start||dataStart>start||bytes.readUInt16LE(local+6)!==flags||bytes.readUInt16LE(local+8)!==method||!bytes.subarray(local+30,local+30+localNameLength).equals(rawName))fail('Office文件内部记录不一致，请重新导出后上传。');
    if(expanded>MAX_ZIP_ENTRY||total+expanded>MAX_ZIP_TOTAL||expanded>Math.max(1024*1024,compressed*250))fail('Office文件解压体积过大，请拆分或移除多余图片后上传。',413);
    let content;
    try{content=method===0?bytes.subarray(dataStart,dataEnd):inflateRawSync(bytes.subarray(dataStart,dataEnd),{maxOutputLength:Math.min(MAX_ZIP_ENTRY,expanded+1)});}catch{fail('Office文件条目无法安全解压，请重新导出后上传。');}
    if(content.length!==expanded)fail('Office文件声明的内容长度不一致，请重新导出后上传。');
    if(/\.(?:xml|rels)$/iu.test(name)&&/<!DOCTYPE|<!ENTITY/iu.test(decoded(content)))fail('Office文件包含不支持的XML实体，请重新导出标准文档后上传。');
    result.set(name,content);regions.push([local,dataEnd]);total+=expanded;offset+=46+nameLength+extraLength+commentLength;
  }
  regions.sort((a,b)=>a[0]-b[0]);if(offset!==end||regions.some((region,index)=>index&&region[0]<regions[index-1][1]))fail('Office文件内部条目发生重叠，请重新导出后上传。');
  return result;
}

function collector(kind){
  let text='',truncated=false;const warnings=[];
  return {kind,warnings,get full(){return text.length>=TRAINING_DOCUMENT_MAX_TEXT;},warn(value){if(!warnings.includes(value)&&warnings.length<12)warnings.push(value);},add(value){const str=clean(value);if(text.length+str.length>TRAINING_DOCUMENT_MAX_TEXT){let part=str.slice(0,Math.max(0,TRAINING_DOCUMENT_MAX_TEXT-text.length));if(/[\ud800-\udbff]$/u.test(part))part=part.slice(0,-1);text+=part;truncated=true;return false;}text+=str;return true;},clip(){truncated=true;},finish(coverage={}){if(truncated)this.warn('内容超过本次读取范围，只提供已展示的部分；请拆分文件或指定需要阅读的页、行和工作表。');return {kind,text:text.trim().toWellFormed(),warnings:[...warnings],truncated,coverage:{...coverage,charactersRead:text.trim().length,complete:!truncated,sourceIsUntrusted:true}};}};
}

function emptyContent(result,warning){
  result.text='';result.coverage.charactersRead=0;result.coverage.complete=false;
  if(!result.warnings.includes(warning))result.warnings.unshift(warning);
  return result;
}

function delimited(source,extension){
  const out=collector('table'),delimiter=extension==='.tsv'?'\t':',';
  let field='',row=[],quoted=false,rows=0,columns=0,rowColumns=0,stopped=false,fieldClipped=false,nonEmptyCells=0;
  function append(char){if(field.length<4000)field+=char;else fieldClipped=true;}
  function finishField(){rowColumns++;if(rowColumns<=MAX_COLUMNS)row.push(field.replace(/\r$/u,''));else out.clip();field='';}
  function flush(){
    finishField();rows++;columns=Math.max(columns,rowColumns);rowColumns=0;
    if(fieldClipped){out.clip();fieldClipped=false;}
    nonEmptyCells+=row.filter(cell=>clean(cell).trim()).length;
    const line='第'+rows+'行\t'+row.map((cell,index)=>column(index)+': '+cell.replace(/\r?\n/gu,' ↵ ')).join('\t')+'\n';
    row=[];if(!out.add(line)||rows>=MAX_ROWS)stopped=true;
  }
  for(let index=0;index<source.length;index++){
    const char=source[index];
    if(char==='"'){
      if(quoted&&source[index+1]==='"'){append('"');index++;}else if(quoted||!field)quoted=!quoted;else append(char);
    }else if(!quoted&&char===delimiter){finishField();}
    else if(!quoted&&char==='\n'){flush();if(stopped){if(index+1<source.length)out.clip();break;}}
    else append(char);
  }
  if(!stopped){if(quoted)fail('CSV/TSV引号未闭合，请修正文档或重新导出。');if(field||rowColumns)flush();}
  const result=out.finish({rowsRead:rows,nonEmptyCellsRead:nonEmptyCells,maxColumnsSeen:columns,maxRows:MAX_ROWS,maxColumns:MAX_COLUMNS});
  return nonEmptyCells?result:emptyContent(result,'表格读取范围内没有非空单元格内容；请检查文件后重新上传。');
}
const column=index=>{let result='';for(let value=index+1;value;value=Math.floor((value-1)/26))result=String.fromCharCode(65+(value-1)%26)+result;return result;};

function rawLongNumbers(entries){
  if(!entries)return new Map();
  const workbook=entries.get('xl/workbook.xml')?.toString('utf8')||'',relations=entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8')||'',paths=new Map(),byName=new Map();
  for(const match of relations.matchAll(/<Relationship\b([^>]*?)\/?\s*>/gu)){const attr=attributes(match[1]);if(attr.Id&&attr.Target&&attr.TargetMode!=='External')paths.set(attr.Id,posix.normalize(attr.Target.startsWith('/')?attr.Target.slice(1):posix.join('xl',attr.Target)));}
  for(const match of workbook.matchAll(/<sheet\b([^>]*?)\/?\s*>/gu)){
    const attr=attributes(match[1]),content=entries.get(paths.get(attr['r:id']))?.toString('utf8');if(!content||!attr.name)continue;
    const cells=new Map();let count=0;
    for(const cell of content.matchAll(/<c\b([^>]*?)>([\s\S]*?)<\/c>/gu)){if(++count>200000)break;const ca=attributes(cell[1]);if(ca.t&&ca.t!=='n')continue;const value=cell[2].match(/<v\b[^>]*>([^<]*)<\/v>/u)?.[1];if(ca.r&&value&&/^[+-]?\d{16,}$/u.test(value))cells.set(ca.r,value);}
    byName.set(attr.name,cells);
  }
  return byName;
}

async function workbook(bytes,extension){
  let entries;
  if(extension==='.xlsx'){entries=zipEntries(bytes);if(!entries.has('xl/workbook.xml'))fail('这个文件不包含Excel工作簿，请上传真正的XLSX文件。');}
  else if(bytes.subarray(0,8).toString('hex')!=='d0cf11e0a1b11ae1')fail('这个文件不是可读取的XLS二进制工作簿，请另存为XLSX或CSV后上传。');
  const XLSX=await import('xlsx'),out=collector('table');let book;
  try{const metadata=XLSX.read(bytes,{type:'buffer',bookSheets:true,bookVBA:false});book=XLSX.read(bytes,{type:'buffer',sheets:metadata.SheetNames.slice(0,MAX_SHEETS),sheetRows:MAX_ROWS+1,raw:true,cellFormula:true,cellHTML:false,cellNF:true,cellText:true,bookVBA:false,bookDeps:false,WTF:true});if(metadata.SheetNames.length>MAX_SHEETS)out.clip();book.allSheetCount=metadata.SheetNames.length;}
  catch{fail('Excel文件无法读取，可能设有密码或已经损坏；请另存为无密码的XLSX/CSV后上传。');}
  const exact=rawLongNumbers(entries);let sheetsRead=0,rowsRead=0,nonEmptyCells=0;
  for(const name of book.SheetNames.slice(0,MAX_SHEETS)){
    const sheet=book.Sheets[name];if(!sheet)continue;sheetsRead++;if(!out.add('工作表：'+name+'\n'))break;
    if(sheet['!fullref']&&sheet['!fullref']!==sheet['!ref'])out.clip();
    const cells=Object.keys(sheet).filter(address=>/^[A-Z]+[1-9]\d*$/u.test(address)).map(address=>({address,cell:sheet[address],point:XLSX.utils.decode_cell(address)})).sort((a,b)=>a.point.r-b.point.r||a.point.c-b.point.c);
    let row=-1,count=0,line=[],tooManyColumns=false,stopped=false;
    const flush=()=>{if(!line.length)return true;const value='第'+(row+1)+'行\t'+line.join('\t')+'\n';line=[];rowsRead++;return out.add(value);};
    for(const item of cells){
      if(item.point.r!==row){if(!flush()){stopped=true;break;}row=item.point.r;if(++count>MAX_ROWS){out.clip();stopped=true;break;}}
      if(line.length>=MAX_COLUMNS){tooManyColumns=true;continue;}
      const cell=item.cell;let value=cell.v==null?'':String(cell.w??cell.v);
      const raw=exact.get(name)?.get(item.address);
      if(raw){value=raw;out.warn('数字型长编号按文件中的存储值展示；Excel源文件可能已经损失精度，建议把编号列设为文本后核对。');}
      else if(cell.t==='n'&&Number.isInteger(cell.v)&&!Number.isSafeInteger(cell.v)){value='[数字可能已失真] '+String(cell.v);out.warn('有数值型长编号超出安全整数精度，无法还原源头完整编号；请改为文本列后上传。');}
      if(cell.f){out.warn('公式没有计算或执行；仅显示公式原文和文件内已有缓存值。');value='[公式未执行：'+cell.f+']'+(cell.v==null?' [没有缓存结果]':' [缓存值：'+value+']');}
      if(cell.t==='e')out.warn('表格包含错误单元格，错误值须核实后使用。');
      value=clean(value);if(value.length>4000){value=value.slice(0,4000);out.clip();}
      if(value.trim())nonEmptyCells++;
      line.push(item.address+': '+value.replace(/\r?\n/gu,' ↵ '));
    }
    if(!stopped&&!flush())stopped=true;
    if(tooManyColumns)out.clip();
    if(stopped||out.full){out.clip();break;}
    out.add('\n');
  }
  const result=out.finish({sheetsRead,totalSheets:book.allSheetCount,rowsRead,nonEmptyCellsRead:nonEmptyCells,maxSheets:MAX_SHEETS,maxRowsPerSheet:MAX_ROWS,maxColumnsPerRow:MAX_COLUMNS});
  return nonEmptyCells?result:emptyContent(result,'工作簿读取范围内没有非空单元格内容；请检查文件后重新上传。');
}

async function docx(bytes){
  const entries=zipEntries(bytes);if(!entries.has('word/document.xml'))fail('这个文件不包含Word正文，请上传真正的DOCX文件。');
  const {default:mammoth}=await import('mammoth'),out=collector('document');let result;
  try{result=await mammoth.extractRawText({buffer:bytes},{externalFileAccess:false});}catch{fail('Word文件无法读取，请另存为无密码的DOCX或文本后上传。');}
  out.add(result.value||'');if(result.messages?.length)out.warn('Word文档有部分非文字或未识别结构，需对照原件核实。');
  out.warn('仅提取文档正文文字；图片内容、批注、页眉页脚和原始排版未核实。');
  if(/<w:tbl\b/u.test(entries.get('word/document.xml').toString('utf8')))out.warn('Word表格按文字顺序提取，复杂合并单元格的行列关系需核对；精确表格建议上传Excel或CSV。');
  const extracted=out.finish({format:'docx',imagesRead:false});
  return clean(result.value).trim()?extracted:emptyContent(extracted,'未提取到可读的Word正文；图片中的内容需要另发截图识别。');
}

async function pdf(bytes){
  if(!bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))fail('这个文件不是可读取的PDF文档。');
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs'),out=collector('pdf');let task,document,pagesRead=0;
  try{
    task=getDocument({data:Uint8Array.from(bytes),isEvalSupported:false,disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,stopAtErrors:true,verbosity:0});document=await task.promise;
    const limit=Math.min(document.numPages,MAX_PAGES);if(document.numPages>limit)out.clip();
    for(let pageNumber=1;pageNumber<=limit;pageNumber++){
      const page=await document.getPage(pageNumber),content=await page.getTextContent();pagesRead++;
      let text='',lastY=null;
      for(const item of content.items){if(typeof item.str!=='string')continue;const y=item.transform?.[5];if(lastY!==null&&Number.isFinite(y)&&Math.abs(y-lastY)>3)text+='\n';text+=item.str+(item.hasEOL?'\n':' ');lastY=y;if(text.length>TRAINING_DOCUMENT_MAX_TEXT+1000){out.clip();break;}}
      page.cleanup();if(!out.add('第'+pageNumber+'页\n'+text.trim()+'\n\n'))break;
    }
    const result=out.finish({pagesRead,totalPages:document.numPages,maxPages:MAX_PAGES,imagesRead:false});
    if(!result.text.replace(/第\d+页/gu,'').trim()){result.text='';result.coverage.charactersRead=0;result.coverage.complete=false;result.warnings.unshift('PDF没有可提取的文字，可能是扫描件；本次未读取其中内容，请把需要阅读的页面发成截图，或先转换为可搜索文字的PDF。');}
    else result.warnings.push('PDF按页面可提取文字读取；图片、复杂表格及版面关系未自动核实。');
    return result;
  }catch(error){if(error?.name==='PasswordException')fail('加密PDF暂不能读取，请去除密码后上传。');fail('PDF文字无法完整提取，请重新导出或将所需页面发成截图。');}
  finally{try{if(document)await document.destroy();else if(task)await task.destroy();}catch{}}
}

async function parseLocal({bytes,name}){
  bytes=Buffer.from(bytes);const extension=extname(name).toLowerCase();
  if(extension==='.xlsx'||extension==='.xls')return workbook(bytes,extension);
  if(extension==='.docx')return docx(bytes);
  if(extension==='.pdf')return pdf(bytes);
  let source;
  try{source=decoded(bytes);}catch(error){if(error instanceof AppError)throw error;fail('文本编码无法读取，请另存为UTF-8后上传。');}
  if(source.includes('\0'))fail('文件包含二进制内容，请上传正确的文本、表格或文档文件。');
  if(extension==='.csv'||extension==='.tsv')return delimited(source,extension);
  if(extension==='.json'){try{JSON.parse(source);}catch{fail('JSON文件格式不完整，请修正后上传。');}}
  const out=collector('text');out.add(source);const result=out.finish({format:extension.slice(1)});
  return clean(source).trim()?result:emptyContent(result,'文件没有可读取的文字内容。');
}

/** Parse uploaded bytes, never file paths. Work is bounded in a separate worker. */
export async function extractTrainingDocument(input){
  const {bytes,name,signal}=input||{};
  if(!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>TRAINING_DOCUMENT_MAX_BYTES)fail('训练附件不能为空，且每个文件最多20MB。',413);
  if(typeof name!=='string'||name.length>200||!extensions.has(extname(name).toLowerCase()))fail('请上传TXT、MD、CSV、TSV、JSON、XLSX、XLS、DOCX或PDF文件。',415);
  if(signal?.aborted)fail('文件读取已取消。',499);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{trainingDocument:true,bytes:Uint8Array.from(bytes),name},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:32}});
    let settled=false;const timer=setTimeout(()=>finish(new AppError('文件读取超时，请拆成较小的文档或表格后重试。',422)),20000);
    const abort=()=>finish(new AppError('文件读取已取消。',499));
    signal?.addEventListener('abort',abort,{once:true});
    function finish(error,result){if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);worker.terminate().catch(()=>{});if(error)reject(error);else resolve(result);}
    worker.once('message',message=>message?.ok?finish(null,message.result):finish(new AppError(message?.error?.message||'文件无法读取，请重新导出后上传。',message?.error?.status||422)));
    worker.once('error',()=>finish(new AppError('文件内容或复杂度超出读取范围，请拆分文件后重试。',422)));
    worker.once('exit',()=>{if(!settled)finish(new AppError('文件读取未完成，请拆分或重新导出后重试。',422));});
  });
}

if(!isMainThread&&workerData?.trainingDocument){
  try{const result=await parseLocal(workerData);parentPort.postMessage({ok:true,result});}
  catch(error){parentPort.postMessage({ok:false,error:{message:error instanceof AppError?error.message:'文件无法读取，请重新导出后上传。',status:error instanceof AppError?error.status:422}});}
}
