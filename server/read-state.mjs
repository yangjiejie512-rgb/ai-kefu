import {AppError} from './assistant.mjs';

const fail=(message,status=400)=>{const error=new AppError(message,status);if([401,403].includes(status)){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};

// A watermark belongs to the shop's conversation, so every staff member reads
// and changes the same state. Client timestamps and row numbers are never used.
export function createReadState({db,assertMember,clock=()=>Date.now()}={}){
  if(!db)throw new Error('Read state requires a database');
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_read_states(
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    buyer_rowid INTEGER NOT NULL DEFAULT 0 CHECK(buyer_rowid>=0),buyer_message_id TEXT,
    read_by TEXT,read_name TEXT,read_at TEXT,
    mark_kind TEXT NOT NULL DEFAULT 'read' CHECK(mark_kind IN ('read','unread')),
    marked_by TEXT,marked_name TEXT,marked_at TEXT,version INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS messages_conversation_role ON messages(conversation_id,role);`);
  const accessExists=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='access_users'").get();
  const hasOwner=()=>accessExists()&&!!db.prepare("SELECT 1 FROM access_users WHERE role='owner'").get();
  const state=cid=>db.prepare('SELECT * FROM conversation_read_states WHERE conversation_id=?').get(cid);
  const conversation=cid=>{
    if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');
    const row=db.prepare('SELECT id FROM conversations WHERE id=?').get(cid);
    if(!row)fail('会话不存在。',404);return row;
  };
  function member(cid,value){
    let by;
    if(value?.legacyLocal&&!hasOwner())by={id:null,display_name:'本机店主',legacyLocal:true};
    else{
      const row=accessExists()&&typeof value?.id==='string'?db.prepare('SELECT id,username,display_name,role,disabled FROM access_users WHERE id=?').get(value.id):null;
      if(!row||row.disabled||!['owner','support'].includes(row.role))fail('请先登录有效的客服账号。',401);
      by={...row,display_name:row.display_name||row.username};
    }
    if(assertMember){const accepted=assertMember(cid,value);if(accepted&&typeof accepted.then==='function')throw new Error('Read state assertMember must be synchronous');if(accepted===false)fail('该客服没有访问这段会话的权限。',403);}
    return by;
  }
  function get(cid){
    conversation(cid);const row=state(cid),watermark=row?.buyer_rowid||0;
    const count=db.prepare("SELECT count(*) AS n FROM messages WHERE conversation_id=? AND role='buyer' AND rowid>?").get(cid,watermark).n;
    return {unread_count:count,is_unread:count>0,last_read_message_id:row?.buyer_message_id||null,
      last_read_by:row?.read_by||null,last_read_name:row?.read_name||null,read_at:row?.read_at||null,last_read_at:row?.read_at||null,
      read_mark_kind:row?.mark_kind||null,read_marked_by:row?.marked_by||null,read_marked_name:row?.marked_name||null,
      read_marked_at:row?.marked_at||null,read_version:row?.version||0};
  }
  const decorate=rows=>rows.map(row=>({...row,...get(row.id)}));
  function transaction(fn){const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');try{const result=fn();if(own)db.exec('COMMIT');return result;}catch(error){if(own)db.exec('ROLLBACK');throw error;}}
  function mark(cid,value,input={}){
    conversation(cid);const by=member(cid,value);
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['messageId','unread'].includes(key)))fail('已读标记只接受买家消息编号和未读选项。');
    const {messageId,unread=false}=input;
    if(typeof messageId!=='string'||!messageId||messageId.length>100||typeof unread!=='boolean')fail('请选择当前会话中已显示的买家消息。');
    return transaction(()=>{
      const target=db.prepare("SELECT rowid AS message_rowid,id FROM messages WHERE id=? AND conversation_id=? AND role='buyer'").get(messageId,cid);
      if(!target)fail('买家消息不存在，或不属于当前会话。',404);
      const previous=state(cid),oldWatermark=previous?.buyer_rowid||0;
      let watermark=target.message_rowid,lastMessageId=target.id;
      if(unread){
        const preceding=db.prepare("SELECT rowid AS message_rowid,id FROM messages WHERE conversation_id=? AND role='buyer' AND rowid<? ORDER BY rowid DESC LIMIT 1").get(cid,target.message_rowid);
        watermark=Math.min(oldWatermark,preceding?.message_rowid||0);
        lastMessageId=watermark===oldWatermark?(previous?.buyer_message_id||null):(preceding?.id||null);
      }else if(watermark<=oldWatermark)return get(cid);
      const time=new Date(clock()).toISOString();
      db.prepare(`INSERT INTO conversation_read_states(conversation_id,buyer_rowid,buyer_message_id,read_by,read_name,read_at,mark_kind,marked_by,marked_name,marked_at,version)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET buyer_rowid=excluded.buyer_rowid,buyer_message_id=excluded.buyer_message_id,
        read_by=excluded.read_by,read_name=excluded.read_name,read_at=excluded.read_at,mark_kind=excluded.mark_kind,
        marked_by=excluded.marked_by,marked_name=excluded.marked_name,marked_at=excluded.marked_at,version=excluded.version`)
        .run(cid,watermark,lastMessageId,unread?(previous?.read_by||null):by.id,unread?(previous?.read_name||null):by.display_name,
          unread?(previous?.read_at||null):time,unread?'unread':'read',by.id,by.display_name,time,(previous?.version||0)+1);
      return get(cid);
    });
  }
  return {get,decorate,mark};
}
