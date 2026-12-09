import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const defaultSettings = {
  model: 'qwen3.7-flash', shortReplies: true,voiceReplies:false, enableThinking: true, thinkingBudget: 1024, reasoningEffort: 'low', modelProfiles: {}, semanticFixedReplies: true,
  transferOnComplaint: true, transferOnMissing: true,
  storeName: '我的店铺', brandTone: '自然、耐心，先回答问题，避免过度使用“亲”。',
};

function migrateDoudianIds(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('products') WHERE name='doudian_id'").get()) {
      db.exec('ALTER TABLE products ADD COLUMN doudian_id TEXT');
      const identities = new Map();
      const rows = db.prepare("SELECT k.product_id,k.body FROM knowledge k JOIN products p ON p.id=k.product_id WHERE p.status='active' AND k.status!='archived' AND k.body LIKE '%商品ID：%'").all();
      for (const {product_id,body} of rows) {
        // Read identity metadata from the legacy 飞鸽 workbook import, even when its attributes are still drafts.
        if (!/^来源：商品知识_\d+\.xlsx \/ /m.test(body)) continue;
        const externalId = body.match(/^商品ID：([0-9]{16,20})\r?$/m)?.[1];
        if (!externalId) continue;
        if (!identities.has(product_id)) identities.set(product_id,new Set());
        identities.get(product_id).add(externalId);
      }
      const counts = new Map();
      for (const ids of identities.values()) {
        for (const externalId of ids) counts.set(externalId,(counts.get(externalId)??0)+1);
      }
      const update = db.prepare('UPDATE products SET doudian_id=? WHERE id=?');
      for (const [productId,ids] of identities) {
        const [externalId] = ids;
        if (ids.size===1 && counts.get(externalId)===1) update.run(externalId,productId);
      }
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS products_active_doudian_id ON products(doudian_id) WHERE status='active' AND doudian_id IS NOT NULL");
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openStore(file, seed = true) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT '女装', sku TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge (id TEXT PRIMARY KEY, product_id TEXT REFERENCES products(id), title TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_images (id TEXT PRIMARY KEY, knowledge_id TEXT NOT NULL REFERENCES knowledge(id), caption TEXT NOT NULL, image BLOB NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS seats (id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, buyer TEXT NOT NULL, product_id TEXT REFERENCES products(id), seat_id TEXT NOT NULL REFERENCES seats(id), mode TEXT NOT NULL DEFAULT 'ai', version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), role TEXT NOT NULL, body TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fixed_replies (id TEXT PRIMARY KEY, keywords TEXT NOT NULL, reply TEXT NOT NULL, match_mode TEXT NOT NULL DEFAULT 'exact', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fixed_replies_trash (id TEXT PRIMARY KEY, keywords TEXT NOT NULL, reply TEXT NOT NULL, match_mode TEXT NOT NULL, enabled INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS channel_accounts (id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL, external_id TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS knowledge_accounts (knowledge_id TEXT PRIMARY KEY REFERENCES knowledge(id), account_id TEXT NOT NULL REFERENCES channel_accounts(id));
    CREATE TABLE IF NOT EXISTS knowledge_platforms (knowledge_id TEXT PRIMARY KEY REFERENCES knowledge(id), platform_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS conversation_accounts (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id), account_id TEXT NOT NULL REFERENCES channel_accounts(id));
    CREATE TABLE IF NOT EXISTS training_batches (id TEXT PRIMARY KEY, filename TEXT NOT NULL, platform TEXT NOT NULL, account_id TEXT REFERENCES channel_accounts(id), product_id TEXT REFERENCES products(id), fingerprint TEXT NOT NULL UNIQUE, total INTEGER NOT NULL, imported INTEGER NOT NULL, duplicates INTEGER NOT NULL, rejected INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS training_samples (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES training_batches(id), account_id TEXT REFERENCES channel_accounts(id), product_id TEXT REFERENCES products(id), question TEXT NOT NULL, answer TEXT NOT NULL, context TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', route TEXT, fingerprint TEXT NOT NULL UNIQUE, knowledge_id TEXT REFERENCES knowledge(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS training_sample_actions(sample_id TEXT PRIMARY KEY REFERENCES training_samples(id) ON DELETE CASCADE,actions TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE IF NOT EXISTS wechat_products(account_id TEXT NOT NULL REFERENCES channel_accounts(id),product_id TEXT NOT NULL,title TEXT NOT NULL,sku TEXT NOT NULL DEFAULT '',thumb TEXT NOT NULL DEFAULT '',status INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(account_id,product_id));
  `);
  migrateDoudianIds(db);
  db.prepare('INSERT OR IGNORE INTO settings (id,value) VALUES (1,?)').run(JSON.stringify(defaultSettings));
  const seeded = db.prepare('SELECT COUNT(*) AS n FROM seats').get().n;
  if (!seeded) {
    db.prepare('INSERT INTO seats VALUES (?,?,?)').run('seat-presale', '售前 01', 1);
    db.prepare('INSERT INTO seats VALUES (?,?,?)').run('seat-aftersale', '售后 01', 0);
    if (seed) {
      const time = now();
      db.prepare('INSERT INTO products (id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run('sample-cardigan', '示例 · 云感针织开衫', '针织衫', 'DEMO-001', 'active', time, time);
      const insert = db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)');
      insert.run('sample-sizing','sample-cardigan','尺码与版型 · 待填写','请填写实测胸围、衣长、肩宽、袖长，以及测量方式。买家询问尺码时，需要结合身体尺寸和穿着偏好，不能保证一定合身。','尺码版型','draft',time,time);
      insert.run('sample-fabric','sample-cardigan','面料与洗护 · 待填写','请核实面料成分、厚薄、弹性、透不透、洗护标签等信息。未经确认，不承诺“纯棉”“不起球”或“绝不缩水”。','面料洗护','draft',time,time);
      insert.run('sample-shipping',null,'发货与退换 · 待填写','请填写店铺实际发货安排及当前适用的退换规则。发货时间和送达时间分别说明，优惠、运费和售后条件应有明确依据。','店铺政策','draft',time,time);
      db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('demo-conversation','模拟买家 · 小林','sample-cardigan','seat-presale','ai',0,time);
      db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id(),'demo-conversation','buyer','身高 165，平时穿 M，这件想穿宽松一点，选什么码？','{}',time);
    }
  }
  return db;
}

export function readSettings(db) { return { ...defaultSettings, ...JSON.parse(db.prepare('SELECT value FROM settings WHERE id=1').get().value) }; }
export function event(db, kind, detail) { db.prepare('INSERT INTO events VALUES (?,?,?,?)').run(id(),kind,detail,now()); }
export function snapshot(db) {
  return {
    products: db.prepare("SELECT * FROM products WHERE status!='archived' ORDER BY updated_at DESC").all(),
    knowledge: db.prepare("SELECT k.*,ka.account_id,kp.platform_id FROM knowledge k LEFT JOIN products p ON p.id=k.product_id LEFT JOIN knowledge_accounts ka ON ka.knowledge_id=k.id LEFT JOIN knowledge_platforms kp ON kp.knowledge_id=k.id WHERE k.status!='archived' AND (k.product_id IS NULL OR p.status='active') ORDER BY k.updated_at DESC").all(),
    knowledgeImages: db.prepare('SELECT id,knowledge_id,caption,created_at FROM knowledge_images ORDER BY rowid').all(),
    accounts: db.prepare('SELECT * FROM channel_accounts ORDER BY created_at').all(),
    trainingSummary: db.prepare("SELECT status,COUNT(*) AS count FROM training_samples GROUP BY status").all(),
    seats: db.prepare('SELECT * FROM seats').all().map(s=>({...s,enabled:!!s.enabled})),
    conversations: db.prepare('SELECT c.*,ca.account_id FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id ORDER BY c.created_at DESC').all(),
    messages: db.prepare('SELECT * FROM messages ORDER BY rowid').all().map(m=>({...m,meta:JSON.parse(m.meta)})),
    settings: readSettings(db),
    fixedReplies: db.prepare('SELECT * FROM fixed_replies ORDER BY rowid').all().map(r=>({id:r.id,keywords:JSON.parse(r.keywords),reply:r.reply,matchMode:r.match_mode,enabled:!!r.enabled,created_at:r.created_at,updated_at:r.updated_at})),
    deletedFixedReplies: db.prepare('SELECT * FROM fixed_replies_trash ORDER BY deleted_at DESC, rowid DESC').all().map(r=>({id:r.id,keywords:JSON.parse(r.keywords),reply:r.reply,matchMode:r.match_mode,deleted_at:r.deleted_at})),
    events: db.prepare('SELECT * FROM events ORDER BY rowid DESC LIMIT 30').all(),
  };
}
