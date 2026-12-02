'use strict';
const crypto = require('node:crypto');

/* ---------- время: Москва, UTC+3 (без перехода на летнее время) ---------- */
const MSK_OFFSET = 3 * 3600 * 1000;
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

const pad = (n) => String(n).padStart(2, '0');

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const isValidTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '');

/** Момент начала сеанса (мс UTC) по московской дате и времени. */
function startsAt(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mi] = time.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh, mi) - MSK_OFFSET;
}

/** Части московского времени для момента ms. */
function msk(ms = Date.now()) {
  const d = new Date(ms + MSK_OFFSET);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  return { y, m, d: day, wd: d.getUTCDay(), hh: d.getUTCHours(), mi: d.getUTCMinutes(), date: `${y}-${pad(m)}-${pad(day)}`, time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function weekday(date) {
  const [y, m, d] = date.split('-').map(Number);
  return WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
const dateLabel = (date) => { const [, m, d] = date.split('-').map(Number); return `${d} ${MONTHS[m - 1]}`; };
const sessionLabel = (s) => `${weekday(s.date)}, ${dateLabel(s.date)}, ${s.time}`;
const sessionShort = (s) => `${dateLabel(s.date)}, ${s.time}`;

/** ISO-строка с московским смещением: 2026-12-05T19:00:00+03:00 */
function isoMsk(ms) {
  const p = msk(ms);
  const sec = pad(new Date(ms + MSK_OFFSET).getUTCSeconds());
  return `${p.date}T${p.time}:${sec}+03:00`;
}
const stamp = (ms) => { const p = msk(ms); return `${p.d} ${MONTHS[p.m - 1].slice(0, 3)}, ${p.time}`; };

/* ---------- деньги и тексты ---------- */
const fmtRub = (n) => `${Math.round(n).toLocaleString('ru-RU').replace(/\s/g, ' ')} ₽`;
function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function cleanText(v, max) {
  if (v == null) return '';
  return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function cleanMultiline(v, max) {
  if (v == null) return '';
  return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
const isEmail = (s) => typeof s === 'string' && s.length <= 120 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/.test(s);

/** Нормализует российский телефон в +7XXXXXXXXXX. Иностранные номера (10–15 цифр) — как +XXXXXXXX. */
function normPhone(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '8' || d[0] === '7')) d = '7' + d.slice(1);
  else if (d.length === 10 && d[0] === '9') d = '7' + d;
  if (d.length < 10 || d.length > 15) return null;
  return '+' + d;
}
function fmtPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '7') return `+7 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9)}`;
  return p || '';
}

const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
function slugify(title) {
  const s = String(title || '').toLowerCase().split('').map((c) => (TRANSLIT[c] !== undefined ? TRANSLIT[c] : c)).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s || 'film';
}

/* ---------- случайные идентификаторы ---------- */
const randomToken = (bytes = 18) => crypto.randomBytes(bytes).toString('base64url');
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomCode(len = 8) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---------- ограничение частоты запросов ---------- */
class RateLimiter {
  constructor(limit, windowMs) { this.limit = limit; this.windowMs = windowMs; this.hits = new Map(); }
  hit(key, now = Date.now()) {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false; }
    arr.push(now); this.hits.set(key, arr);
    if (this.hits.size > 20000) this.sweep(now);
    return true;
  }
  count(key, now = Date.now()) { return (this.hits.get(key) || []).filter((t) => now - t < this.windowMs).length; }
  reset(key) { this.hits.delete(key); }
  sweep(now = Date.now()) {
    for (const [k, arr] of this.hits) { const a = arr.filter((t) => now - t < this.windowMs); if (a.length) this.hits.set(k, a); else this.hits.delete(k); }
  }
}

class HttpError extends Error {
  constructor(status, code, message, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

module.exports = {
  MSK_OFFSET, MONTHS, WD, pad, isValidDate, isValidTime, startsAt, msk, addDays, weekday, dateLabel, sessionLabel, sessionShort, isoMsk, stamp,
  fmtRub, plural, escapeHtml, cleanText, cleanMultiline, isEmail, normPhone, fmtPhone, slugify,
  randomToken, randomCode, sha256, safeEqual, RateLimiter, HttpError,
};
