import { AppError } from '../assistant.mjs';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';

const stamp=()=>new Date().toISOString();
const fail=message=>{throw new AppError(message);};
const publicError=error=>error instanceof AppError?error.message:'商品读取暂时失败，请继续加载或重新同步。';
const productId=value=>{
  if(typeof value==='number'&&!Number.isSafeInteger(value))fail('微信商品编号精度无效。');
  const id=String(value??'');if(!/^[0-9]{1,32}$/.test(id))fail('微信商品编号格式无效。');return id;
};
export function safeProductThumb(value){
  if(typeof value!=='string'||!value||value.length>4096)return '';
  let url;try{url=new URL(value);}catch{return '';}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port)return '';
  const host=url.hostname.toLowerCase();
  if(!['qpic.cn','qlogo.cn'].some(domain=>host===domain||host.endsWith('.'+domain))&&!['res.wx.qq.com','mmecimage.cn'].includes(host))return '';
  url.protocol='https:';url.hash='';return url.href;
}
function limiter(max){
  let active=0;const queue=[];
  const pump=()=>{while(active<max&&queue.length){const {task,resolve,reject}=queue.shift();active++;Promise.resolve().then(task).then(resolve,reject).finally(()=>{active--;pump();});}};
  return task=>new Promise((resolve,reject)=>{queue.push({task,resolve,reject});pump();});
}
const imageMime=bytes=>bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'image/png'
  :bytes.length>=4&&bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))?'image/jpeg'
  :bytes.length>=13&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString())?'image/gif'
  :bytes.length>=16&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'?'image/webp':null;

const MAX_THUMB_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const MAX_PICKER_THUMB_BYTES = 128 * 1024;
const MAX_PICKER_THUMB_ENTRIES = 64;
const IMAGE_PIXEL_LIMIT = 24_000_000;
const imageTooLarge = () => new AppError('商品图片超过大小限制。',413);
const imageUnavailable = () => new AppError('商品图片暂时无法加载。',502);

async function resizePreview(bytes, edge, quality, maxBytes) {
  let preview;
  try {
    preview = await sharp(bytes, {animated:false, limitInputPixels:IMAGE_PIXEL_LIMIT, failOn:'warning'})
      .rotate()
      .resize({width:edge, height:edge, fit:'inside', withoutEnlargement:true})
      .webp({quality})
      .timeout({seconds:10})
      .toBuffer();
  } catch {
    throw new AppError('商品原图无法生成缩略图，请在微信小店查看。',502);
  }
  if (preview.length > maxBytes) throw imageTooLarge();
  return {bytes:preview, mimeType:'image/webp'};
}

async function imagePreview(bytes, maxBytes) {
  const mimeType = imageMime(bytes);
  if (!mimeType) throw new AppError('商品图片格式无效。',502);
  if (bytes.length <= maxBytes) return {bytes, mimeType};
  return resizePreview(bytes,1024,82,maxBytes);
}

// Credentials stay in the connector: this module receives only scoped read functions.
export function createProductCatalog({db,fetchPage,fetchProduct,fetchImpl=fetch,maxImageBytes=MAX_THUMB_BYTES,maxImageSourceBytes=MAX_THUMB_SOURCE_BYTES,clock=()=>Date.now(),cacheTtlMs=60000,leaseMs=45000}){
  db.exec(`CREATE TABLE IF NOT EXISTS wechat_catalog_state(
    account_id TEXT PRIMARY KEY REFERENCES channel_accounts(id),status TEXT NOT NULL DEFAULT 'idle',scan_id INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,next_key TEXT NOT NULL DEFAULT '',pages INTEGER NOT NULL DEFAULT 0,list_done INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',started_at TEXT,updated_at TEXT,completed_at TEXT);
    CREATE TABLE IF NOT EXISTS wechat_catalog_members(
      account_id TEXT NOT NULL REFERENCES channel_accounts(id),product_id TEXT NOT NULL,scan_id INTEGER NOT NULL,load_status TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(account_id,product_id));
    CREATE TABLE IF NOT EXISTS wechat_catalog_pages(account_id TEXT NOT NULL,scan_id INTEGER NOT NULL,cursor TEXT NOT NULL,PRIMARY KEY(account_id,scan_id,cursor));
    CREATE TABLE IF NOT EXISTS wechat_catalog_events(account_id TEXT NOT NULL REFERENCES channel_accounts(id),product_id TEXT NOT NULL,event_time INTEGER NOT NULL,status INTEGER,PRIMARY KEY(account_id,product_id));
    CREATE TABLE IF NOT EXISTS wechat_product_thumbs(account_id TEXT NOT NULL,product_id TEXT NOT NULL,url TEXT NOT NULL,mime_type TEXT NOT NULL,image BLOB NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(account_id,product_id));`);
  for(const [name,type] of [['worker_id',"TEXT NOT NULL DEFAULT ''"],['lease_until','INTEGER NOT NULL DEFAULT 0']]){
    if(!db.prepare("SELECT 1 FROM pragma_table_info('wechat_catalog_state') WHERE name=?").get(name))db.exec(`ALTER TABLE wechat_catalog_state ADD COLUMN ${name} ${type}`);
  }
  const workers=new Map(),imageJobs=new Map(),readLimited=limiter(3),imageLimited=limiter(4);
  const pickerCache=new Map(),pickerJobs=new Map(),pickerLimited=limiter(4);
  const inflight=new Set(),ttl=Number.isFinite(cacheTtlMs)?Math.max(0,cacheTtlMs):60000,lease=Number.isFinite(leaseMs)?Math.max(1000,leaseMs):45000;
  const time=()=>new Date(clock()).toISOString();
  let closed=false;
  const account=aid=>{if(typeof aid!=='string'||!db.prepare("SELECT 1 FROM channel_accounts WHERE id=? AND platform='wechat'").get(aid))fail('请选择已登记的微信小店。');return aid;};
  const state=aid=>db.prepare('SELECT * FROM wechat_catalog_state WHERE account_id=?').get(aid);
  const age=value=>Number.isFinite(Date.parse(value))?Math.max(0,clock()-Date.parse(value)):Infinity;
  const fresh=current=>current?.status==='complete'&&age(current.completed_at)<ttl;
  const owns=(worker,current=state(worker.aid))=>!closed&&current?.status==='running'&&current.scan_id===worker.scan&&current.worker_id===worker.id;
  // Both the ownership check and its writes are protected by SQLite's lock.
  // A second process may replace this worker while an upstream read is pending.
  function mutate(worker,work){
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=state(worker.aid);
      if(!owns(worker,current)){db.exec('ROLLBACK');return false;}
      const value=work(current);
      db.exec('COMMIT');return value===undefined?true:value;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  const heartbeat=worker=>mutate(worker,()=>db.prepare('UPDATE wechat_catalog_state SET lease_until=?,updated_at=? WHERE account_id=?').run(clock()+lease,time(),worker.aid));
  const counts=(aid,scan)=>Object.fromEntries(db.prepare('SELECT load_status,count(*) AS n FROM wechat_catalog_members WHERE account_id=? AND scan_id=? GROUP BY load_status').all(aid,scan).map(row=>[row.load_status,row.n]));
  function read(aid){
    account(aid);const current=state(aid),progress=current?counts(aid,current.scan_id):{};
    const rows=db.prepare("SELECT p.*,m.load_status,m.scan_id AS member_scan FROM wechat_products p LEFT JOIN wechat_catalog_members m ON m.account_id=p.account_id AND m.product_id=p.product_id WHERE p.account_id=? AND p.status=5 ORDER BY p.title,p.product_id").all(aid);
    const stale=!fresh(current);
    const items=rows.map(row=>{
      const verified=!stale&&row.member_scan===current?.scan_id&&row.load_status==='loaded';
      const url=safeProductThumb(row.thumb);
      const thumbnailRevision=url?createHash('sha256').update(url).digest('base64url'):'';
      return {id:row.product_id,title:row.title,sku:row.sku,status:row.status,updatedAt:row.updated_at,hasThumbnail:!!url,thumbnailRevision,verified,stale:!verified};
    });
    return {items,sync:{status:current?.status||'idle',running:current?.status==='running'&&current.lease_until>clock(),complete:!stale,stale,needsRefresh:stale,cacheTtlMs:ttl,total:current?.total||0,loaded:items.length,verified:items.filter(item=>item.verified).length,scanned:progress.loaded||0,failed:progress.failed||0,unavailable:progress.unavailable||0,remaining:progress.pending||0,pages:current?.pages||0,error:current?.error||'',updatedAt:current?.updated_at||null,completedAt:current?.completed_at||null}};
  }
  const persistProduct=(aid,pid,value)=>{
    if(!value||productId(value.id)!==pid||(value.accountId&&value.accountId!==aid)||value.status!==5||typeof value.title!=='string')fail('本店商品详情格式无效。');
    const thumb=safeProductThumb(value.thumb);
    db.prepare('INSERT INTO wechat_products(account_id,product_id,title,sku,thumb,status,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(account_id,product_id) DO UPDATE SET title=excluded.title,sku=excluded.sku,thumb=excluded.thumb,status=excluded.status,updated_at=excluded.updated_at').run(aid,pid,value.title.slice(0,300),String(value.sku||'').slice(0,100),thumb,5,time());
  };
  async function detail(worker,pid){
    const {aid,scan}=worker;
    try{
      const value=await readLimited(()=>{
        if(!heartbeat(worker))return null;
        return fetchProduct(aid,pid,{isCurrent:()=>owns(worker)});
      });if(closed)return;
      mutate(worker,()=>{
        if(typeof value?.isCurrent==='function'&&!value.isCurrent())throw new AppError('商品状态已变化，请重新读取。',409);
        persistProduct(aid,pid,value);
        db.prepare("UPDATE wechat_catalog_members SET load_status='loaded',error='' WHERE account_id=? AND product_id=? AND scan_id=?").run(aid,pid,scan);
      });
    }catch(error){
      if(closed)return;
      const unavailable=[10020052,10020065].includes(Number(error?.wechatCode??error?.code))||/不是本店可售商品|已下架|不在售/.test(error?.message||'');
      mutate(worker,()=>{
        db.prepare('UPDATE wechat_catalog_members SET load_status=?,error=? WHERE account_id=? AND product_id=? AND scan_id=?').run(unavailable?'unavailable':'failed',publicError(error),aid,pid,scan);
        if(unavailable){const status=Number.isInteger(error?.productStatus)&&error.productStatus>=0&&error.productStatus<=100&&error.productStatus!==5?error.productStatus:0;db.prepare('UPDATE wechat_products SET status=?,updated_at=? WHERE account_id=? AND product_id=?').run(status,time(),aid,pid);}
      });
    }
  }
  async function run(worker){
    const {aid,scan}=worker;
    while(!closed){
      const current=state(aid);if(!owns(worker,current))return;
      const pending=db.prepare("SELECT product_id FROM wechat_catalog_members WHERE account_id=? AND scan_id=? AND load_status='pending' ORDER BY rowid LIMIT 3").all(aid,scan);
      if(pending.length){await Promise.all(pending.map(row=>detail(worker,row.product_id)));if(!closed)heartbeat(worker);continue;}
      if(current.list_done){
        mutate(worker,latest=>{
          const progress=counts(aid,scan),errors=progress.failed||0;
          if(Object.values(progress).reduce((sum,n)=>sum+n,0)<latest.total)fail('商品列表数量发生变化，尚未读齐，请重新同步全部商品。');
          if(!errors)db.prepare('UPDATE wechat_products SET status=CASE WHEN status=5 THEN 0 ELSE status END,updated_at=? WHERE account_id=? AND NOT EXISTS (SELECT 1 FROM wechat_catalog_members m WHERE m.account_id=wechat_products.account_id AND m.product_id=wechat_products.product_id AND m.scan_id=?)').run(time(),aid,scan);
          db.prepare('UPDATE wechat_catalog_state SET status=?,error=?,updated_at=?,completed_at=CASE WHEN ? THEN completed_at ELSE ? END,lease_until=0 WHERE account_id=?').run(errors?'error':'complete',errors?`${errors}件商品详情尚未读取成功，已加载的商品可继续查看。`:'',time(),+!!errors,time(),aid);
        });return;
      }
      const page=await readLimited(()=>heartbeat(worker)?fetchPage(aid,current.next_key,{isCurrent:()=>owns(worker)}):null);if(!owns(worker))return;
      if(!page||!Array.isArray(page.product_ids)||page.product_ids.length>30)fail('微信商品列表格式无效。');
      const ids=[...new Set(page.product_ids.map(productId))],next=page.next_key||'';
      if(typeof next!=='string'||next.length>3000)fail('微信商品分页参数无效。');
      const total=Number.isSafeInteger(page.total_num)&&page.total_num>=0?page.total_num:current.total;
      const seen=db.prepare('SELECT count(*) AS n FROM wechat_catalog_members WHERE account_id=? AND scan_id=?').get(aid,scan).n;
      if(!ids.length&&total>seen)fail('商品列表数量发生变化，尚未读齐，请重新同步全部商品。');
      const done=!next||!ids.length;
      if(!done&&(next===current.next_key||db.prepare('SELECT 1 FROM wechat_catalog_pages WHERE account_id=? AND scan_id=? AND cursor=?').get(aid,scan,next)))fail('商品分页游标重复，请重新同步全部商品。');
      mutate(worker,()=>{
        const save=db.prepare("INSERT INTO wechat_catalog_members(account_id,product_id,scan_id,load_status) VALUES (?,?,?,'pending') ON CONFLICT(account_id,product_id) DO UPDATE SET scan_id=excluded.scan_id,load_status=CASE WHEN wechat_catalog_members.scan_id=excluded.scan_id THEN wechat_catalog_members.load_status ELSE 'pending' END,error=CASE WHEN wechat_catalog_members.scan_id=excluded.scan_id THEN wechat_catalog_members.error ELSE '' END");
        for(const pid of ids)save.run(aid,pid,scan);
        db.prepare('INSERT INTO wechat_catalog_pages VALUES (?,?,?)').run(aid,scan,current.next_key);
        db.prepare('UPDATE wechat_catalog_state SET next_key=?,pages=pages+1,list_done=?,total=?,updated_at=?,lease_until=? WHERE account_id=?').run(done?'':next,+done,total,time(),clock()+lease,aid);
      });
    }
  }
  function start(aid,{refresh=false}={}){
    account(aid);if(closed)fail('商品同步服务已停止。');if(typeof refresh!=='boolean')fail('商品同步参数无效。');
    const worker={aid,id:randomUUID(),scan:null,promise:null};let acquired=false;
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=state(aid);
      if(!refresh&&(fresh(current)||current?.status==='running'&&current.lease_until>clock())){db.exec('COMMIT');return read(aid);}
      // TTL expires completed snapshots; interrupted scans retain their cursor
      // and loaded details even when gathering a large catalog takes longer.
      const reset=!current||refresh||['complete','idle'].includes(current.status);
      if(reset){
        db.prepare("INSERT INTO wechat_catalog_state(account_id,status,scan_id,started_at,updated_at,worker_id,lease_until) VALUES (?,'running',1,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET status='running',scan_id=wechat_catalog_state.scan_id+1,total=0,next_key='',pages=0,list_done=0,error='',started_at=excluded.started_at,updated_at=excluded.updated_at,worker_id=excluded.worker_id,lease_until=excluded.lease_until").run(aid,time(),time(),worker.id,clock()+lease);
      }else{
        db.prepare("UPDATE wechat_catalog_state SET status='running',error='',updated_at=?,worker_id=?,lease_until=? WHERE account_id=?").run(time(),worker.id,clock()+lease,aid);
        db.prepare("UPDATE wechat_catalog_members SET load_status='pending',error='' WHERE account_id=? AND scan_id=? AND load_status='failed'").run(aid,current.scan_id);
      }
      worker.scan=state(aid).scan_id;acquired=true;db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    if(acquired){
      worker.promise=Promise.resolve().then(()=>run(worker)).catch(error=>{if(!closed)mutate(worker,()=>db.prepare("UPDATE wechat_catalog_state SET status='error',error=?,updated_at=?,lease_until=0 WHERE account_id=?").run(publicError(error),time(),aid));}).finally(()=>{inflight.delete(worker.promise);if(workers.get(aid)===worker)workers.delete(aid);});
      workers.set(aid,worker);inflight.add(worker.promise);
    }
    return read(aid);
  }
  function invalidate(aid,{productId:input,status,eventTime}={}){
    account(aid);if(closed)fail('商品同步服务已停止。');
    let pid=null;try{pid=productId(input);}catch{}
    const nativeStatus=[5,11,13,14,15,20].includes(status)?status:null;
    const numericTime=typeof eventTime==='number'&&Number.isFinite(eventTime)&&eventTime>0?Math.trunc(eventTime<1e12?eventTime*1000:eventTime):null;
    const eventMs=Number.isSafeInteger(numericTime)?numericTime:null;
    db.exec('BEGIN IMMEDIATE');
    try{
      const ordered=pid&&eventMs!==null&&nativeStatus!==null;
      const previous=ordered?db.prepare('SELECT event_time,status FROM wechat_catalog_events WHERE account_id=? AND product_id=?').get(aid,pid):null;
      // Creation times are seconds on the native callback. Two conflicting
      // same-second statuses cannot establish an order: invalidate the view,
      // but let an authenticated fresh read settle that product's status.
      if(previous&&(eventMs<previous.event_time||eventMs===previous.event_time&&(previous.status===nativeStatus||previous.status===null||nativeStatus===null))){db.exec('COMMIT');return {...read(aid),accepted:false};}
      const conflict=previous&&eventMs===previous.event_time&&previous.status!==nativeStatus;
      if(ordered)db.prepare('INSERT INTO wechat_catalog_events VALUES (?,?,?,?) ON CONFLICT(account_id,product_id) DO UPDATE SET event_time=excluded.event_time,status=excluded.status').run(aid,pid,eventMs,conflict?null:nativeStatus);
      // Missing/unknown event fields only request an authenticated refresh;
      // they never invent an on-sale/off-sale status or a creation timestamp.
      if(ordered&&!conflict)db.prepare('UPDATE wechat_products SET status=?,updated_at=? WHERE account_id=? AND product_id=?').run(nativeStatus,time(),aid,pid);
      db.prepare("INSERT INTO wechat_catalog_state(account_id,status,scan_id,updated_at) VALUES (?,'idle',1,?) ON CONFLICT(account_id) DO UPDATE SET status='idle',scan_id=wechat_catalog_state.scan_id+1,worker_id='',lease_until=0,error='',updated_at=excluded.updated_at").run(aid,time());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    workers.delete(aid);
    return {...read(aid),accepted:true};
  }
  function thumbnailSource(aid,input){
    account(aid);const pid=productId(input),row=db.prepare('SELECT thumb FROM wechat_products WHERE account_id=? AND product_id=?').get(aid,pid);
    const url=safeProductThumb(row?.thumb);if(!url)throw new AppError('这个商品暂时没有可用的图片。',404);
    return {aid,pid,url,key:JSON.stringify([aid,pid,url])};
  }
  async function thumbnailContent({aid,pid,url,key}){
    const cached=db.prepare('SELECT mime_type,image FROM wechat_product_thumbs WHERE account_id=? AND product_id=? AND url=?').get(aid,pid,url);
    if(cached&&cached.image.length<=maxImageBytes)return {mimeType:cached.mime_type,bytes:Buffer.from(cached.image)};
    if(imageJobs.has(key))return imageJobs.get(key);
    const job=imageLimited(async()=>{
      if(closed)fail('商品图片服务已停止。');
      let response;
      try { response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(10000)}); }
      catch { throw imageUnavailable(); }
      if (!response.ok || response.redirected) {
        await response.body?.cancel().catch(()=>{});
        throw imageUnavailable();
      }
      if (!response.body) throw new AppError('商品图片内容为空。',502);
      if (Number(response.headers.get('content-length')) > maxImageSourceBytes) {
        await response.body.cancel().catch(()=>{});
        throw imageTooLarge();
      }
      const chunks=[];
      let size=0;
      try {
        for await (const chunk of response.body) {
          size+=chunk.length;
          if (size>maxImageSourceBytes) throw imageTooLarge();
          chunks.push(Buffer.from(chunk));
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw imageUnavailable();
      }
      const {bytes,mimeType}=await imagePreview(Buffer.concat(chunks,size),maxImageBytes);
      if (!closed) db.prepare('INSERT INTO wechat_product_thumbs VALUES (?,?,?,?,?,?) ON CONFLICT(account_id,product_id) DO UPDATE SET url=excluded.url,mime_type=excluded.mime_type,image=excluded.image,updated_at=excluded.updated_at').run(aid,pid,url,mimeType,bytes,stamp());
      return {mimeType,bytes};
    }).finally(()=>imageJobs.delete(key));imageJobs.set(key,job);return job;
  }
  async function thumbnail(aid,input){
    const {bytes,mimeType}=await thumbnailContent(thumbnailSource(aid,input));
    return {mimeType,data:bytes.toString('base64')};
  }
  async function pickerThumbnail(aid,input){
    const source=thumbnailSource(aid,input),{key}=source;
    const cached=pickerCache.get(key);
    if(cached){
      pickerCache.delete(key);
      pickerCache.set(key,cached);
      return cached;
    }
    if(pickerJobs.has(key))return pickerJobs.get(key);
    const job=pickerLimited(async()=>{
      if(closed)fail('商品图片服务已停止。');
      const {bytes}=await thumbnailContent(source);
      if(!imageMime(bytes))throw new AppError('商品图片格式无效。',502);
      const preview=await resizePreview(bytes,256,74,MAX_PICKER_THUMB_BYTES);
      if(!closed){
        if(pickerCache.size>=MAX_PICKER_THUMB_ENTRIES)pickerCache.delete(pickerCache.keys().next().value);
        pickerCache.set(key,preview);
      }
      return preview;
    }).finally(()=>pickerJobs.delete(key));
    pickerJobs.set(key,job);
    return job;
  }
  return {read,start,invalidate,thumbnail,pickerThumbnail,wait:aid=>workers.get(aid)?.promise||Promise.resolve(),async close(){
    closed=true;
    for(const worker of workers.values())db.prepare("UPDATE wechat_catalog_state SET worker_id='',lease_until=0 WHERE account_id=? AND scan_id=? AND worker_id=? AND status='running'").run(worker.aid,worker.scan,worker.id);
    await Promise.allSettled([...inflight,...imageJobs.values(),...pickerJobs.values()]);
    pickerCache.clear();
  }};
}
