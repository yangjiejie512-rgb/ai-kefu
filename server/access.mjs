import { randomBytes, randomUUID, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const hashToken = token => createHash('sha256').update(token).digest('hex');
const fail = (message, status = 400,code=null) => { const error = new Error(message); error.status = status; error.isAccessError = true; error.code=code||(status===401?'AUTH_REQUIRED':status===403?'ACCESS_FORBIDDEN':status===429?'ACCESS_RATE_LIMIT':'ACCESS_INVALID'); throw error; };
const publicUser = row => row ? { id: row.id, userId: row.username, username: row.username, displayName: row.display_name, nickname: row.display_name, role: row.role, disabled: !!row.disabled, createdAt: row.created_at } : null;
const secureEqual = (a, b) => { const aa = Buffer.from(String(a || '')), bb = Buffer.from(String(b || '')); return aa.length === bb.length && timingSafeEqual(aa, bb); };
const roleRequired = (user, role = null) => { if (!user || user.disabled) fail('请先登录客服后台。', 401); if (role && user.role !== role) fail('此操作仅限店主账号。', 403); };

function username(value) {
  if (typeof value !== 'string') fail('请填写登录账号。');
  const result = value.normalize('NFKC').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(result)) fail('账号使用3至40位英文字母、数字、点、下划线或短横线。');
  return result;
}
function inputUsername(input){
  const result=username(input?.userId??input?.username);
  if(input?.userId!==undefined&&input?.username!==undefined&&username(input.username)!==result)fail('用户ID与登录账号不一致。');
  return result;
}
function password(value) {
  if (typeof value !== 'string' || [...value].length < 12 || value.length > 256 || Buffer.byteLength(value) > 512) fail('密码请使用12至128个字符。');
  if ([...value].length > 128) fail('密码请使用12至128个字符。');
  return value;
}
function displayName(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string' || !value.trim() || value.length > 80 || /[\x00-\x1f]/.test(value)) fail('显示名称请填写1至80字。');
  return value.trim();
}
export async function hashPassword(value) {
  password(value);
  const salt = randomBytes(16), bytes = await scrypt(value, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', '32768', '8', '1', salt.toString('base64url'), Buffer.from(bytes).toString('base64url')].join('$');
}
export async function verifyPassword(value, encoded) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 512 || typeof encoded !== 'string') return false;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts.slice(0, 4).join('$') !== 'scrypt$32768$8$1' || !/^[A-Za-z0-9_-]{22}$/.test(parts[4]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[5])) return false;
  const expected = Buffer.from(parts[5], 'base64url');
  const actual = Buffer.from(await scrypt(value, Buffer.from(parts[4], 'base64url'), expected.length, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export function isTrustedLocalRequest(req) {
  const address = req.socket?.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return false;
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL('http://' + req.headers.host).hostname); } catch { return false; }
}
export function supportRouteAllowed(method, path) {
  if(method==='GET'&&path==='/api/system/storage-health')return true;
  if(method==='GET'&&path==='/api/tray-workspace-wake')return true;
  if(method==='GET'&&/^\/api\/conversations\/[^/]+\/aftersales\/platform-media\/[^/]+$/.test(path))return true;
  if(method==='GET'&&/^\/api\/conversations\/[^/]+\/aftersales\/evidence\/[^/]+$/.test(path))return true;
  if(method==='POST'&&/^\/api\/conversations\/[^/]+\/aftersales\/(?:details|evidence|return-logistics)$/.test(path))return true;
  if(method==='GET'&&/^\/api\/wechat\/[^/]+\/(?:product-details\/[^/]+|product-stock-status\/[^/]+|product-image\/[^/]+\/(?:main|detail)\/\d+)$/.test(path))return true;
  if (method === 'GET') return /^\/api\/(?:bootstrap|workspace-status|health|agents(?:\/[^/]+\/avatar)?|conversations\/search|conversations\/[^/]+\/(?:avatar|activity|aftersales(?:\/addresses)?|order-notes|logistics|messages\/[^/]+\/(?:media|card))|chat-(?:assets|images)(?:\/[^/]+)?|chat-assets\/[^/]+\/content|knowledge-images\/[^/]+|speech\/(?:config|voices)|wechat\/[^/]+\/(?:config|products|catalog|catalog-status|product-thumb)(?:\/[^/]+)?)$/.test(path);
  if (method === 'PUT') return /^\/api\/(?:conversations\/[^/]+\/(?:buyer|avatar|order-notes)|agents\/[^/]+\/avatar)$/.test(path);
  if (method !== 'POST') return false;
  return /^\/api\/(?:agents\/presence|chat-(?:assets|images)|chat-assets\/upload|speech\/(?:transcribe|synthesize)|conversations\/[^/]+\/(?:messages|takeover|recall|read|assignment|buyer-orders|logistics\/lookup|shipping-address|order-notes\/(?:lookup|prepare|execute)|aftersales\/(?:lookup|prepare|options))|conversations\/[^/]+\/messages\/[^/]+\/(?:recall|retry|cancel-send)|wechat\/[^/]+\/(?:product-check|catalog-sync))$/.test(path);
}
function manifestFiles(input = []) {
  if (!Array.isArray(input) || input.length > 10000) fail('发布清单格式不正确。');
  const seen = new Set();
  return input.map(row => {
    if (!row || typeof row.path !== 'string' || row.path.length > 300 || !row.path || row.path.startsWith('/') || row.path.includes('\\') || row.path.split('/').some(part => !part || part === '.' || part === '..') || /^[a-z]:/i.test(row.path) || /(^|\/)(?:\.env(?:\.|$)|.*\.dpapi\.json$|cookies$|cpolar\.ya?ml$|store\.sqlite(?:-wal|-shm)?$)/i.test(row.path)) fail('发布清单只能包含应用文件，不能包含密钥、登录态或客户数据库。');
    if (seen.has(row.path)) fail('发布清单存在重复文件。'); seen.add(row.path);
    if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/i.test(row.sha256 || '')) fail('发布文件大小或SHA256无效。');
    return { path: row.path, bytes: row.bytes, sha256: row.sha256.toLowerCase() };
  });
}

export function createAccessControl(db, { clock = () => Date.now(), sessionTtlMs = 12 * 3600000, secureCookies = false, allowLegacyLocalSessions=false, currentVersion = '0.1.0', setupToken = randomBytes(32).toString('base64url'), allowRemoteSetup=false, onUserDeleted = () => {} } = {}) {
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs < 60000 || sessionTtlMs > 7 * 86400000) throw new Error('Invalid session lifetime');
  db.exec(`CREATE TABLE IF NOT EXISTS access_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('owner','support')),password_hash TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,password_updated_at TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS access_one_owner ON access_users(role) WHERE role='owner';
    CREATE TABLE IF NOT EXISTS access_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES access_users(id),created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS access_releases(id TEXT PRIMARY KEY,version TEXT NOT NULL UNIQUE,notes TEXT NOT NULL,artifact_sha256 TEXT NOT NULL,manifest TEXT NOT NULL,manifest_sha256 TEXT NOT NULL,published_by TEXT NOT NULL REFERENCES access_users(id),created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS access_audit(id TEXT PRIMARY KEY,actor_id TEXT,action TEXT NOT NULL,target_id TEXT,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS access_user_deletions(user_id TEXT PRIMARY KEY REFERENCES access_users(id),deleted_by TEXT NOT NULL REFERENCES access_users(id),deleted_at TEXT NOT NULL,previous_disabled INTEGER NOT NULL);`);
  // Only creation of the membership table migrates pre-existing accounts. A
  // restart must never turn a new pending/revoked registration into a member.
  db.exec('BEGIN IMMEDIATE');
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='access_memberships'").get()){
      db.exec(`CREATE TABLE access_memberships(user_id TEXT PRIMARY KEY REFERENCES access_users(id),
        status TEXT NOT NULL CHECK(status IN ('pending','invited','active','revoked')),
        invited_by TEXT REFERENCES access_users(id),invited_at TEXT,joined_at TEXT);
        CREATE INDEX access_membership_status ON access_memberships(status);`);
      db.prepare("INSERT INTO access_memberships(user_id,status,joined_at) SELECT id,'active',? FROM access_users").run(new Date(clock()).toISOString());
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  const cookieName = secureCookies ? '__Host-zhiyu_session' : 'zhiyu_session';
  const attempts = new Map();
  const registrations = new Map();
  const setupAttempts=new Map();
  if(allowRemoteSetup&&(!secureCookies||!/^[-_A-Za-z0-9]{43}$/.test(setupToken)))throw new Error('远程初始化需要HTTPS和服务器生成的256位初始化口令。');
  let claimInProgress = false;
  let activeHashes=0;
  async function passwordWork(operation){if(activeHashes>=4)fail('当前登录请求较多，请稍后再试。',429);activeHashes++;try{return await operation();}finally{activeHashes--;}}
  const configured = () => !!db.prepare("SELECT 1 FROM access_users WHERE role='owner'").get();
  const audit = (actor, action, target = null) => db.prepare('INSERT INTO access_audit VALUES (?,?,?,?,?)').run(randomUUID(), actor?.id || null, action, target, new Date(clock()).toISOString());
  const userById = id => db.prepare('SELECT * FROM access_users WHERE id=?').get(id);
  const deletion=id=>db.prepare('SELECT deleted_at AS deletedAt FROM access_user_deletions WHERE user_id=?').get(id);
  const membership=id=>{if(typeof id!=='string')return null;const row=db.prepare('SELECT status,invited_by,invited_at,joined_at FROM access_memberships WHERE user_id=?').get(id);return row?{status:row.status,invitedBy:row.invited_by,invitedAt:row.invited_at,joinedAt:row.joined_at}:null;};
  const isMember=id=>typeof id==='string'&&!!db.prepare("SELECT 1 FROM access_users u JOIN access_memberships m ON m.user_id=u.id WHERE u.id=? AND u.disabled=0 AND u.role IN ('owner','support') AND m.status='active'").get(id);
  const hasSessions=id=>typeof id==='string'&&!!db.prepare('SELECT 1 FROM access_sessions s JOIN access_users u ON u.id=s.user_id WHERE s.user_id=? AND s.expires_at>? AND u.disabled=0 LIMIT 1').get(id,clock());
  function activeActor(value){const row=typeof value?.id==='string'?userById(value.id):null;if(!row||row.disabled||!['owner','support'].includes(row.role))fail('请先登录客服后台。',401);return row;}
  function memberActor(value,role=null){const row=activeActor(value);if(!isMember(row.id))fail('此账号尚未获准加入店铺，请先接受超级管理员邀请。',403,'STORE_ACCESS_REQUIRED');if(role&&row.role!==role)fail('此操作仅限店主账号。',403);return row;}
  const userView=row=>({...publicUser(row),membership:membership(row.id),storeAccess:isMember(row.id)});
  function transaction(operation){const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');try{const result=operation();if(own)db.exec('COMMIT');return result;}catch(error){if(own)db.exec('ROLLBACK');throw error;}}
  function writeMembership(uid,status,{by=null,invitedAt=null,joinedAt=null}={}){db.prepare('INSERT INTO access_memberships(user_id,status,invited_by,invited_at,joined_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET status=excluded.status,invited_by=excluded.invited_by,invited_at=excluded.invited_at,joined_at=excluded.joined_at').run(uid,status,by,invitedAt,joinedAt);}
  function registerAttempt(peer){const key=hashToken(String(peer).slice(0,160)),prior=registrations.get(key);if(prior&&prior.until>clock()&&prior.count>=10)fail('注册尝试过多，请15分钟后再试。',429);if(!prior||prior.until<=clock()){if(registrations.size>=2048)registrations.delete(registrations.keys().next().value);registrations.set(key,{count:0,until:clock()+15*60000});}registrations.get(key).count++;}
  const cookie = value => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? Math.floor(sessionTtlMs / 1000) : 0}${secureCookies ? '; Secure' : ''}`;
  function rawSession(req) {
    const parts=String(req?.headers?.cookie||'').split(';').map(part=>part.trim());
    const candidates=parts.filter(part=>part.startsWith(cookieName+'='));
    if(candidates.length)return candidates.length===1?candidates[0].slice(cookieName.length+1):'';
    // Preserve existing loopback-only sessions during an explicit LAN HTTPS
    // upgrade. The proxy uses the LAN Host, so it cannot use this old cookie.
    if(secureCookies&&allowLegacyLocalSessions&&isTrustedLocalRequest(req)){
      const legacy=parts.filter(part=>part.startsWith('zhiyu_session='));
      return legacy.length===1?legacy[0].slice('zhiyu_session='.length):'';
    }
    return '';
  }
  function session(req) {
    const raw = rawSession(req); if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    const row = db.prepare('SELECT u.*,s.expires_at FROM access_sessions s JOIN access_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.disabled=0').get(hashToken(raw), clock());
    return publicUser(row);
  }
  function issue(row) {
    const raw = randomBytes(32).toString('base64url'), time = clock();
    db.prepare('DELETE FROM access_sessions WHERE expires_at<=?').run(time);
    db.prepare('INSERT INTO access_sessions VALUES (?,?,?,?)').run(hashToken(raw), row.id, time, time + sessionTtlMs);
    return { user: publicUser(row), membership:membership(row.id),storeAccess:isMember(row.id),cookie: cookie(raw), expiresAt: new Date(time + sessionTtlMs).toISOString() };
  }
  function status(req, { localTrusted = isTrustedLocalRequest(req) } = {}) {
    const ready = configured(), user = session(req);
    const storeAccess=!!user&&isMember(user.id);
    return { configured: ready, localOnly: !secureCookies, setupAllowed: !ready && (localTrusted||allowRemoteSetup),setupMode:!ready&&allowRemoteSetup?'protected-remote':'local',registerAllowed:ready,user,membership:user?membership(user.id):null,storeAccess,currentVersion,latestRelease:ready&&storeAccess?releaseList(user)[0]||null:null,...(!ready&&localTrusted&&!allowRemoteSetup?{setupToken}:{}) };
  }
  function authorize(req, path, { localTrusted = isTrustedLocalRequest(req) } = {}) {
    if (!configured()) { if (localTrusted&&!allowRemoteSetup) return { id: 'local', displayName: '本机店主', role: 'owner', legacyLocal: true }; fail(allowRemoteSetup?'请先凭服务器初始化口令建立超级管理员。':'请先由店主在本机建立管理员账号。', 401); }
    const user = session(req); roleRequired(user);memberActor(user);
    if (user.role !== 'owner' && !supportRouteAllowed(req.method, path)) fail('此操作仅限店主账号。', 403);
    return user;
  }
  async function setup(input, { localTrusted = false,peer='unknown' } = {}) {
    const validCode=secureEqual(input?.setupToken,setupToken);
    // A trusted proxy shares one upstream peer for many visitors. Invalid
    // guesses must not prevent the holder of the actual bootstrap code from
    // completing initialization.
    if(allowRemoteSetup&&!validCode){
      const key=hashToken(String(peer).slice(0,160)),time=clock(),prior=setupAttempts.get(key);
      if(prior&&prior.until>time&&prior.count>=10)fail('初始化尝试过多，请15分钟后再试。',429);
      if(!prior||prior.until<=time){if(setupAttempts.size>=2048)setupAttempts.delete(setupAttempts.keys().next().value);setupAttempts.set(key,{count:0,until:time+15*60000});}
      setupAttempts.get(key).count++;
    }
    if (!(localTrusted||allowRemoteSetup) || !validCode) fail(allowRemoteSetup?'初始化口令无效，请由服务器管理员核对。':'只能由当前电脑的店主完成首次设置。', 403);
    if (configured() || claimInProgress) fail('店主账号已经建立，请登录。', 409);
    claimInProgress = true;
    try {
      const name = inputUsername(input), label = displayName(input.displayName, name), encoded = await passwordWork(()=>hashPassword(input.password)), time = new Date(clock()).toISOString();
      const row = { id: randomUUID(), username: name, display_name: label, role: 'owner', password_hash: encoded, disabled: 0, created_at: time };
      db.exec('BEGIN IMMEDIATE');
      try {
        if (configured()) fail('店主账号已经建立，请登录。', 409);
        db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(row.id, name, label, 'owner', encoded, 0, time, time);
        writeMembership(row.id,'active',{joinedAt:time});
        audit(row, 'owner-created', row.id); db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      setupToken = ''; return issue(row);
    } finally { claimInProgress = false; }
  }
  async function register(input,{peer='unknown'}={}){
    if(!configured())fail('请先由超级管理员完成店铺账号设置。',409);
    registerAttempt(peer);const name=inputUsername(input),label=displayName(input.displayName,name);
    if(db.prepare('SELECT 1 FROM access_users WHERE username=?').get(name))fail('此用户ID已经注册，请直接登录或使用其他ID。',409);
    const encoded=await passwordWork(()=>hashPassword(input.password)),time=new Date(clock()).toISOString(),uid=randomUUID();
    transaction(()=>{
      if(!configured())fail('店铺尚未完成账号设置。',409);
      try{db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(uid,name,label,'support',encoded,0,time,time);}
      catch(error){if(String(error.message).includes('UNIQUE'))fail('此用户ID已经注册，请直接登录或使用其他ID。',409);throw error;}
      writeMembership(uid,'pending');audit({id:uid},'support-registered',uid);
    });
    return issue(userById(uid));
  }
  async function login(input, { peer = 'unknown' } = {}) {
    if (!configured()) fail('请先由店主完成账号设置。', 409);
    const suppliedName=input?.userId??input?.username;
    const name = typeof suppliedName === 'string' ? suppliedName.normalize('NFKC').trim().toLowerCase().slice(0, 100) : '';
    const key = hashToken(String(peer).slice(0, 160) + ':' + name), prior = attempts.get(key);
    if (prior && prior.until > clock() && prior.count >= 5) fail('登录尝试过多，请15分钟后再试。', 429);
    if (!prior || prior.until <= clock()) { if (attempts.size >= 2048) attempts.delete(attempts.keys().next().value); attempts.set(key, { count: 0, until: clock() + 15 * 60000 }); }
    const row = db.prepare('SELECT * FROM access_users WHERE username=?').get(name);
    // A dummy scrypt hides whether a login name exists.
    const dummy = 'scrypt$32768$8$1$' + Buffer.alloc(16).toString('base64url') + '$' + Buffer.alloc(32).toString('base64url');
    const valid = await passwordWork(()=>verifyPassword(input?.password, row?.password_hash || dummy));
    const current=row?userById(row.id):null;
    if (!valid || !current || current.disabled||current.password_hash!==row.password_hash) { const attempt=attempts.get(key);if(attempt)attempt.count++;fail('账号或密码不正确。', 401); }
    attempts.delete(key); audit(current, 'login'); return issue(current);
  }
  function logout(req) {
    const raw = rawSession(req); if (raw) db.prepare('DELETE FROM access_sessions WHERE token_hash=?').run(hashToken(raw));
    return { cookie: cookie('') };
  }
  async function changePassword(user, input) {
    const row=activeActor(user);
    if (!row || row.disabled || !await passwordWork(()=>verifyPassword(input?.currentPassword, row.password_hash))) fail('当前密码不正确。', 401);
    const encoded = await passwordWork(()=>hashPassword(input.newPassword));
    db.exec('BEGIN IMMEDIATE');
    try { const current=activeActor(user);if(current.password_hash!==row.password_hash)fail('账号密码已变化，请重新登录。',401);db.prepare('UPDATE access_users SET password_hash=?,password_updated_at=? WHERE id=?').run(encoded, new Date(clock()).toISOString(), row.id); db.prepare('DELETE FROM access_sessions WHERE user_id=?').run(row.id); audit(current, 'password-changed', row.id); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    return issue(userById(row.id));
  }
  async function createUser(user, input) {
    memberActor(user,'owner');
    if (input.role && input.role !== 'support') fail('只能创建客服账号，店主发布权限不能转交。');
    const name = inputUsername(input), label = displayName(input.displayName, name);
    if (db.prepare('SELECT 1 FROM access_users WHERE username=?').get(name)) fail('此登录账号已经存在。', 409);
    const encoded = await passwordWork(()=>hashPassword(input.password)), time = new Date(clock()).toISOString(), uid = randomUUID();
    return transaction(()=>{const by=memberActor(user,'owner');try{db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(uid,name,label,'support',encoded,0,time,time);}catch(error){if(String(error.message).includes('UNIQUE'))fail('此登录账号已经存在。',409);throw error;}writeMembership(uid,'active',{by:by.id,invitedAt:time,joinedAt:time});audit(by,'support-created',uid);return userView(userById(uid));});
  }
  function users(user,{includeDeleted=false}={}) { memberActor(user,'owner');return db.prepare('SELECT * FROM access_users ORDER BY created_at,id').all().filter(row=>includeDeleted||!deletion(row.id)).map(row=>({...userView(row),deleted:!!deletion(row.id),deletedAt:deletion(row.id)?.deletedAt||null})); }
  function updateProfile(user,input,uid=user?.id){
    return transaction(()=>{
      const by=memberActor(user);
      if(uid!==by.id&&by.role!=='owner')fail('只能修改自己的昵称。',403);
      const target=typeof uid==='string'?userById(uid):null;
      if(!target||deletion(uid))fail('账号不存在或已删除。',404);
      if(typeof input?.displayName!=='string'||!input.displayName.trim())fail('昵称请填写1至80字。');
      const label=displayName(input?.displayName);
      if(!label)fail('昵称请填写1至80字。');
      db.prepare('UPDATE access_users SET display_name=? WHERE id=?').run(label,uid);
      audit(by,'nickname-updated',uid);return userView(userById(uid));
    });
  }
  function deleteUser(user,uid){
    return transaction(()=>{
      const by=memberActor(user,'owner'),target=typeof uid==='string'?userById(uid):null;
      if(!target)fail('账号不存在。',404);
      if(target.role==='owner'||target.id===by.id)fail('不能删除唯一超级管理员或自己的账号。',409);
      const previous=deletion(uid);if(previous)return {id:uid,deleted:true,...previous};
      const time=new Date(clock()).toISOString(),state=membership(uid);
      // Preserve the identity row and user ID for historical replies, avatars
      // and audit records. Deleted users can only return through owner restore.
      db.prepare('INSERT INTO access_user_deletions VALUES (?,?,?,?)').run(uid,by.id,time,target.disabled);
      db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(uid);
      db.prepare('DELETE FROM access_sessions WHERE user_id=?').run(uid);
      writeMembership(uid,'revoked',{by:state?.invitedBy||null,invitedAt:state?.invitedAt||null,joinedAt:state?.joinedAt||null});
      onUserDeleted({user:publicUser(target),actor:publicUser(by)});
      audit(by,'support-deleted',uid);return {id:uid,deleted:true,deletedAt:time};
    });
  }
  function restoreUser(user,uid){
    return transaction(()=>{
      const by=memberActor(user,'owner'),target=typeof uid==='string'?userById(uid):null;
      if(!target||target.role!=='support')fail('子账号不存在。',404);
      const previous=db.prepare('SELECT * FROM access_user_deletions WHERE user_id=?').get(uid);
      if(!previous)fail('这个账号没有被删除。',409);
      db.prepare('DELETE FROM access_user_deletions WHERE user_id=?').run(uid);
      db.prepare('UPDATE access_users SET disabled=? WHERE id=?').run(previous.previous_disabled,uid);
      // A restore never revives sessions, shop membership or old assignments.
      audit(by,'support-restored',uid);return userView(userById(uid));
    });
  }
  function invite(user,input){
    memberActor(user,'owner');const name=username(input?.userId??input?.username);
    return transaction(()=>{const by=memberActor(user,'owner'),target=db.prepare('SELECT * FROM access_users WHERE username=?').get(name);if(!target)fail('此用户ID尚未注册，请先让同事自行注册。',404);if(target.disabled)fail('该账号已停用，请先核实账号状态。',409);if(target.role!=='support')fail('超级管理员账号无需邀请。',409);const state=membership(target.id);if(['active','invited'].includes(state?.status))return userView(target);writeMembership(target.id,'invited',{by:by.id,invitedAt:new Date(clock()).toISOString()});audit(by,'member-invited',target.id);return userView(target);});
  }
  function acceptInvitation(user){
    return transaction(()=>{const by=activeActor(user),state=membership(by.id);if(state?.status==='active')return userView(by);if(state?.status!=='invited')fail('没有可接受的店铺邀请，请联系超级管理员。',409);const inviter=userById(state.invitedBy);if(!inviter||inviter.role!=='owner'||!isMember(inviter.id))fail('邀请状态已变化，请联系超级管理员重新确认。',409);writeMembership(by.id,'active',{by:state.invitedBy,invitedAt:state.invitedAt,joinedAt:new Date(clock()).toISOString()});audit(by,'member-joined',by.id);return userView(by);});
  }
  function revokeInvitation(user,uid){
    return transaction(()=>{const by=memberActor(user,'owner'),target=typeof uid==='string'?userById(uid):null;if(!target)fail('账号不存在。',404);if(target.role==='owner')fail('不能撤销唯一超级管理员的店铺权限。',409);const state=membership(uid);if(state?.status!=='revoked'){writeMembership(uid,'revoked',{by:state?.invitedBy||null,invitedAt:state?.invitedAt||null,joinedAt:state?.joinedAt||null});audit(by,'member-revoked',uid);}return userView(target);});
  }
  function revokeUser(user, uid, { disabled = true } = {}) {
    const by=memberActor(user,'owner'); const row = userById(uid);
    if (!row||deletion(uid)) fail('账号不存在或已删除，请先恢复子账号。', 404);
    if (row.role === 'owner' && disabled) fail('不能停用唯一店主账号。', 409);
    if (typeof disabled !== 'boolean') fail('账号状态无效。');
    db.prepare('UPDATE access_users SET disabled=? WHERE id=?').run(+disabled, uid);
    db.prepare('DELETE FROM access_sessions WHERE user_id=?').run(uid); audit(by, disabled ? 'support-disabled' : 'sessions-revoked', uid);
    return userView(userById(uid));
  }
  function releaseList(user) {
    memberActor(user);
    return db.prepare('SELECT id,version,notes,artifact_sha256 AS artifactSha256,manifest_sha256 AS manifestSha256,published_by AS publishedBy,created_at AS createdAt FROM access_releases ORDER BY rowid DESC LIMIT 50').all();
  }
  function publishRelease(user, input) {
    const by=memberActor(user,'owner');
    if (typeof input.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z0-9][a-z0-9.-]{0,39})?$/i.test(input.version)) fail('版本号请使用例如1.0.0或1.0.0-beta.1的格式。');
    if (typeof input.notes !== 'string' || !input.notes.trim() || input.notes.length > 4000) fail('请填写不超过4000字的更新说明。');
    if (!/^[a-f0-9]{64}$/i.test(input.artifactSha256 || '')) fail('请填写发布包的SHA256校验值。');
    const manifest = JSON.stringify(manifestFiles(input.files)), mid = randomUUID();
    try { db.prepare('INSERT INTO access_releases VALUES (?,?,?,?,?,?,?,?)').run(mid, input.version, input.notes.trim(), input.artifactSha256.toLowerCase(), manifest, hashToken(manifest), by.id, new Date(clock()).toISOString()); }
    catch (error) { if (String(error.message).includes('UNIQUE')) fail('这个版本已登记，历史发布记录不能覆盖。', 409); throw error; }
    audit(by, 'release-registered', mid); return releaseList(by).find(row => row.id === mid);
  }
  async function handle(req, res, { path, readBody, localTrusted = isTrustedLocalRequest(req), csrfValidated = false } = {}) {
    if (!path?.startsWith('/api/access/')) return false;
    const send = (data, code = 200, setCookie) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(setCookie ? { 'Set-Cookie': setCookie } : {}) }); res.end(JSON.stringify(data)); return true; };
    try {
      if (!csrfValidated) fail('页面会话无效，请刷新页面。', 403);
      if (path === '/api/access/status' && req.method === 'GET') return send(status(req, { localTrusted }));
      if (path === '/api/access/setup' && req.method === 'POST') { const result = await setup(await readBody(req), { localTrusted,peer:req.socket?.remoteAddress||'unknown' }); return send({ user: result.user,membership:result.membership,storeAccess:result.storeAccess,expiresAt: result.expiresAt }, 201, result.cookie); }
      if (path === '/api/access/register' && req.method === 'POST') { const result = await register(await readBody(req),{peer:req.socket?.remoteAddress||'unknown'});return send({user:result.user,membership:result.membership,storeAccess:result.storeAccess,expiresAt:result.expiresAt},201,result.cookie); }
      if (path === '/api/access/login' && req.method === 'POST') { const result = await login(await readBody(req), { peer: req.socket?.remoteAddress || 'unknown' }); return send({ user: result.user,membership:result.membership,storeAccess:result.storeAccess,expiresAt: result.expiresAt }, 200, result.cookie); }
      if (path === '/api/access/logout' && req.method === 'POST') return send({ ok: true }, 200, logout(req).cookie);
      const user = session(req); roleRequired(user);
      if(path==='/api/access/profile'&&req.method==='PUT')return send(updateProfile(user,await readBody(req)));
      if (path === '/api/access/password' && req.method === 'POST') { const result = await changePassword(user, await readBody(req)); return send({ user: result.user,membership:result.membership,storeAccess:result.storeAccess,expiresAt: result.expiresAt }, 200, result.cookie); }
      if (path === '/api/access/invitations/accept' && req.method === 'POST') return send(acceptInvitation(user));
      if (path === '/api/access/invitations' && req.method === 'GET') return send(users(user));
      if (path === '/api/access/invitations' && req.method === 'POST') return send(invite(user,await readBody(req)));
      const revokeInvitationMatch=path.match(/^\/api\/access\/invitations\/([^/]+)\/revoke$/);
      if(revokeInvitationMatch&&req.method==='POST')return send(revokeInvitation(user,revokeInvitationMatch[1]));
      if (path === '/api/access/users' && req.method === 'GET') return send(users(user,{includeDeleted:new URL(req.url||path,'http://localhost').searchParams.get('includeDeleted')==='1'}));
      if (path === '/api/access/users' && req.method === 'POST') return send(await createUser(user, await readBody(req)), 201);
      const profile=path.match(/^\/api\/access\/users\/([^/]+)\/profile$/);
      if(profile&&req.method==='PUT')return send(updateProfile(user,await readBody(req),profile[1]));
      const deleteMatch=path.match(/^\/api\/access\/users\/([^/]+)$/);
      if(deleteMatch&&req.method==='DELETE')return send(deleteUser(user,deleteMatch[1]));
      const restoreMatch=path.match(/^\/api\/access\/users\/([^/]+)\/restore$/);
      if(restoreMatch&&req.method==='POST')return send(restoreUser(user,restoreMatch[1]));
      const revoke = path.match(/^\/api\/access\/users\/([^/]+)\/revoke$/);
      if (revoke && req.method === 'POST') return send(revokeUser(user, revoke[1], await readBody(req)));
      if (path === '/api/access/releases' && req.method === 'GET') return send(releaseList(user));
      if (path === '/api/access/releases' && req.method === 'POST') return send(publishRelease(user, await readBody(req)), 201);
      fail('不支持的账号操作。', 405);
    } catch (error) { if (error.isAccessError) return send({ error: error.message,code:error.code }, error.status); throw error; }
  }
  return { configured, status, session, authorize, setup,register,login,logout,changePassword,createUser,users,updateProfile,deleteUser,restoreUser,invite,acceptInvitation,revokeInvitation,membership,isMember,hasSessions,revokeUser,releaseList,publishRelease,handle,cookieName };
}
