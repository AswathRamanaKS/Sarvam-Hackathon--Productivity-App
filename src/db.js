import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const DEFAULTS = { capacity_min: 120, tracking: false, drift_minutes: 5, focus_id: null, learning: true, about: '' };

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('task','idea')),
      title TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      quote TEXT NOT NULL DEFAULT '',
      effort_min INTEGER NOT NULL DEFAULT 30,
      stated_due TEXT,
      due TEXT,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('proposed','open','done','dropped','idea')),
      postponed INTEGER NOT NULL DEFAULT 0,
      step_status TEXT NOT NULL DEFAULT 'none'
        CHECK (step_status IN ('none','working','ready','approved','rejected','failed')),
      step TEXT,
      step_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      done_at TEXT
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS verdicts (title TEXT NOT NULL, task TEXT NOT NULL, useful INTEGER NOT NULL, PRIMARY KEY (title, task));
    CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, service TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY (day, service));
    -- What the person did, for learning their habits. See habits.js.
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER,
      type TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // Older databases: the model's first effort guess, kept so corrections are measured against it.
  if (!db.prepare('PRAGMA table_info(items)').all().some((c) => c.name === 'est_min')) db.exec('ALTER TABLE items ADD COLUMN est_min INTEGER');
  // A step that was running when the app closed will never finish.
  db.exec(`UPDATE items SET step_status='failed', step_error='The app closed while this was being prepared.' WHERE step_status='working'`);

  const hydrate = (r) => r && { ...r, step: r.step ? JSON.parse(r.step) : null };
  const COLS = ['kind', 'title', 'details', 'quote', 'effort_min', 'est_min', 'stated_due', 'due', 'reason', 'status', 'postponed', 'step_status', 'step', 'step_error', 'done_at'];

  return {
    add(item) {
      const keys = COLS.filter((k) => item[k] !== undefined);
      const r = db.prepare(`INSERT INTO items (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
        .run(...keys.map((k) => (k === 'step' && item[k] ? JSON.stringify(item[k]) : item[k])));
      return this.get(Number(r.lastInsertRowid));
    },
    get: (id) => hydrate(db.prepare('SELECT * FROM items WHERE id = ?').get(id)),
    update(id, patch) {
      const keys = COLS.filter((k) => patch[k] !== undefined);
      if (keys.length) {
        db.prepare(`UPDATE items SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id = ?`)
          .run(...keys.map((k) => (k === 'step' && patch[k] ? JSON.stringify(patch[k]) : patch[k])), id);
      }
      return this.get(id);
    },
    list: () => db.prepare(`SELECT * FROM items WHERE status != 'dropped' ORDER BY due IS NULL, due, id`).all().map(hydrate),
    openTasks: (exceptId = -1) => db.prepare(`SELECT * FROM items WHERE status='open' AND due IS NOT NULL AND id != ?`).all(exceptId).map(hydrate),
    settings() {
      const s = { ...DEFAULTS };
      for (const r of db.prepare('SELECT * FROM settings').all()) s[r.key] = JSON.parse(r.value);
      return s;
    },
    set(key, value) {
      db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
    },
    verdict: (title, task) => db.prepare('SELECT useful FROM verdicts WHERE title=? AND task=?').get(title, task)?.useful,
    saveVerdict: (title, task, useful) => db.prepare('INSERT OR REPLACE INTO verdicts VALUES (?,?,?)').run(title, task, useful ? 1 : 0),
    log: (item_id, type, data = {}) => db.prepare('INSERT INTO events (item_id, type, data) VALUES (?,?,?)').run(item_id ?? null, type, JSON.stringify(data)),
    unlog: (item_id, type) => db.prepare('DELETE FROM events WHERE id = (SELECT MAX(id) FROM events WHERE item_id=? AND type=?)').run(item_id, type),
    events: () => db.prepare('SELECT * FROM events ORDER BY id').all().map((r) => ({ ...r, data: JSON.parse(r.data) })),
    forgetEvents: () => db.exec('DELETE FROM events'),
    /** Counts one paid call if there is room under the limit. Kept in the database so a restart doesn't reset it. */
    spend(day, service, max) {
      if (max < 1) return false;
      return db.prepare(`INSERT INTO usage VALUES (?,?,1) ON CONFLICT(day, service) DO UPDATE SET calls = calls + 1 WHERE calls < ?`).run(day, service, max).changes > 0;
    },
    close: () => db.close(),
  };
}
