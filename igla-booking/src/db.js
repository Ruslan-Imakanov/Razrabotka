'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DEFAULT_PRICES } = require('./hall');

const MIGRATIONS = [
  // v1
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE films (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    year TEXT NOT NULL DEFAULT '',
    genre TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT '',
    duration TEXT NOT NULL DEFAULT '',
    age TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    poster TEXT,
    show INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    film_id TEXT NOT NULL REFERENCES films(id),
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_film ON sessions(film_id, starts_at);

  CREATE TABLE table_prices (table_no INTEGER PRIMARY KEY, price INTEGER NOT NULL);

  CREATE TABLE bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL UNIQUE,
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    tables TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '[]',
    seats INTEGER NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    wishes TEXT NOT NULL DEFAULT '',
    newsletter INTEGER NOT NULL DEFAULT 0,
    base_amount INTEGER NOT NULL,
    discount INTEGER NOT NULL DEFAULT 0,
    amount INTEGER NOT NULL,
    promo_code TEXT,
    status TEXT NOT NULL,
    expires_at INTEGER,
    payment_ref INTEGER,
    paid_at INTEGER,
    cancelled_at INTEGER,
    refund_status TEXT,
    checked_in_at INTEGER,
    reminder_sent_at INTEGER,
    ip TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX bookings_session ON bookings(session_id, status);
  CREATE INDEX bookings_status ON bookings(status, expires_at);

  CREATE TABLE payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id INTEGER NOT NULL REFERENCES bookings(id),
    order_id TEXT NOT NULL UNIQUE,
    payment_id TEXT,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'INIT',
    url TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX payments_booking ON payments(booking_id);
  CREATE INDEX payments_pid ON payments(payment_id);

  CREATE TABLE locks (
    session_id INTEGER NOT NULL,
    table_no INTEGER NOT NULL,
    kind TEXT NOT NULL,
    booking_id INTEGER,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, table_no)
  );
  CREATE INDEX locks_booking ON locks(booking_id);

  CREATE TABLE promos (
    code TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    value INTEGER NOT NULL,
    max_uses INTEGER NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE waitlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    notified_at INTEGER,
    UNIQUE (session_id, email)
  );

  CREATE TABLE events (
    day TEXT NOT NULL,
    film_id TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, film_id, kind)
  );

  CREATE TABLE mail_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    to_addr TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    error TEXT,
    booking_id INTEGER
  );

  CREATE TABLE payment_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    booking_id INTEGER,
    kind TEXT NOT NULL,
    body TEXT NOT NULL
  );

  CREATE TABLE admin_sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  `,
];

const DEFAULT_SETTINGS = {
  holdMinutes: 15,          // сколько минут стол держится за гостем на время оплаты
  bookingCloseMinutes: 0,   // за сколько минут до начала закрывать продажу
  reminderEnabled: true,    // письмо-напоминание за день
  waitlistEnabled: true,    // письма листу ожидания
  notifyEmails: '',         // кому писать о новых бронях (через запятую)
  tgToken: '',              // токен Telegram-бота для уведомлений о бронях
  tgChats: [],              // чаты, куда бот присылает уведомления
  tgBotName: '',
  adminPasswordHash: '',
};

function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');

  const version = raw.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    raw.exec('BEGIN');
    try {
      raw.exec(MIGRATIONS[v]);
      raw.exec(`PRAGMA user_version = ${v + 1}`);
      raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
  }

  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) { s = raw.prepare(sql); cache.set(sql, s); } return s; };
  let depth = 0;
  const db = {
    raw,
    get: (sql, ...p) => st(sql).get(...p),
    all: (sql, ...p) => st(sql).all(...p),
    run: (sql, ...p) => { const r = st(sql).run(...p); return { changes: Number(r.changes), id: Number(r.lastInsertRowid) }; },
    exec: (sql) => raw.exec(sql),
    /** Синхронная транзакция: всё внутри fn выполняется атомарно. */
    tx(fn) {
      if (depth > 0) return fn();
      raw.exec('BEGIN IMMEDIATE');
      depth++;
      try { const r = fn(); raw.exec('COMMIT'); return r; }
      catch (e) { try { raw.exec('ROLLBACK'); } catch { /* уже откатилось */ } throw e; }
      finally { depth--; }
    },
    close: () => raw.close(),
  };

  // начальные цены
  if (!db.get('SELECT COUNT(*) AS n FROM table_prices').n) {
    db.tx(() => { for (const [no, price] of Object.entries(DEFAULT_PRICES)) db.run('INSERT INTO table_prices (table_no, price) VALUES (?, ?)', Number(no), price); });
  }
  return db;
}

function createSettings(db) {
  const cache = {};
  for (const r of db.all('SELECT key, value FROM settings')) { try { cache[r.key] = JSON.parse(r.value); } catch { /* пропускаем битое значение */ } }
  return {
    get(key) { return key in cache ? cache[key] : DEFAULT_SETTINGS[key]; },
    set(key, value) {
      cache[key] = value;
      db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
    },
    all() { const o = { ...DEFAULT_SETTINGS, ...cache }; delete o.adminPasswordHash; delete o.tgToken; return o; },
  };
}

module.exports = { openDb, createSettings, DEFAULT_SETTINGS };
