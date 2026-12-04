'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const U = require('./util');
const { HttpError } = U;
const { TABLES, TABLE_BY_ID, SEATS_TOTAL, HALL } = require('./hall');
const { json, send, readJson, readBody, createRouter } = require('./http');

/* ---------- пароль администратора ---------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltB64, hashB64] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(got, expected);
}

const COOKIE = 'igla_admin';
const SESSION_MS = 14 * 24 * 3600 * 1000;
const PROMO_RE = /^[A-ZА-ЯЁ0-9_-]{3,40}$/;

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createAdminApi({ db, settings, config, svc, notifier, log }) {
  const loginLimiter = new U.RateLimiter(6, 15 * 60 * 1000);
  const uploadsDir = path.join(config.dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  function setCookie(res, token, maxAgeMs) {
    const parts = [`${COOKIE}=${token}`, 'Path=/admin', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
    if (config.secureCookies) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }
  function authed(req) {
    const t = parseCookies(req)[COOKIE];
    if (!t || t.length > 100) return false;
    const row = db.get('SELECT expires_at FROM admin_sessions WHERE token_hash = ?', U.sha256(t));
    return !!(row && row.expires_at > Date.now());
  }

  const r = createRouter();

  /* ---------- вход ---------- */
  r.post('/admin/api/login', async (req, res, { ip }) => {
    if (loginLimiter.count(ip) >= 6) throw new HttpError(429, 'TOO_MANY', 'Слишком много попыток. Подождите 15 минут.');
    const body = await readJson(req);
    const ok = verifyPassword(String(body.password || ''), settings.get('adminPasswordHash'));
    if (!ok) { loginLimiter.hit(ip); throw new HttpError(401, 'BAD_PASSWORD', 'Неверный пароль'); }
    loginLimiter.reset(ip);
    const token = U.randomToken(32);
    db.run('INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)', U.sha256(token), Date.now(), Date.now() + SESSION_MS);
    db.run('DELETE FROM admin_sessions WHERE expires_at < ?', Date.now());
    setCookie(res, token, SESSION_MS);
    json(res, 200, { ok: true });
  }, { public: true });

  r.post('/admin/api/logout', async (req, res) => {
    const t = parseCookies(req)[COOKIE];
    if (t) db.run('DELETE FROM admin_sessions WHERE token_hash = ?', U.sha256(t));
    setCookie(res, '', 0);
    json(res, 200, { ok: true });
  }, { public: true });

  r.get('/admin/api/me', async (req, res) => json(res, 200, { ok: authed(req) }));

  r.post('/admin/api/password', async (req, res) => {
    const b = await readJson(req);
    if (!verifyPassword(String(b.current || ''), settings.get('adminPasswordHash'))) throw new HttpError(400, 'BAD_PASSWORD', 'Текущий пароль указан неверно');
    const next = String(b.next || '');
    if (next.length < 8) throw new HttpError(400, 'WEAK', 'Новый пароль — минимум 8 символов');
    settings.set('adminPasswordHash', hashPassword(next));
    db.run('DELETE FROM admin_sessions');
    json(res, 200, { ok: true });
  });

  /* ---------- общее состояние ---------- */
  function sessionRow(s) {
    const locks = db.all('SELECT l.table_no, l.kind, l.note, l.booking_id, b.first_name, b.last_name, b.status FROM locks l LEFT JOIN bookings b ON b.id = l.booking_id WHERE l.session_id = ? ORDER BY l.table_no', s.id);
    const paid = db.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS rev, COALESCE(SUM(seats), 0) AS seats FROM bookings WHERE session_id = ? AND status = 'paid'", s.id);
    const takenSet = new Set(locks.map((l) => l.table_no));
    return {
      id: s.id, filmId: s.film_id, date: s.date, time: s.time, startsAt: s.starts_at, status: s.status, past: s.starts_at < Date.now(),
      label: U.sessionLabel(s), freeSeats: TABLES.filter((t) => !takenSet.has(t.id)).reduce((a, t) => a + t.seats, 0),
      paidCount: paid.n, revenue: paid.rev, seatsSold: paid.seats,
      locks: locks.map((l) => ({ table: l.table_no, kind: l.kind === 'manual' ? 'manual' : (l.status === 'pending' ? 'hold' : 'booked'), note: l.note, name: l.first_name ? `${l.first_name} ${l.last_name}` : '' })),
    };
  }
  function filmRow(f) {
    const ss = db.all('SELECT id, starts_at, date, time FROM sessions WHERE film_id = ? ORDER BY starts_at', f.id);
    const upcoming = ss.filter((s) => s.starts_at > Date.now());
    return { ...svc.publicFilm(f), show: !!f.show, sessions: ss.length, upcoming: upcoming.length, next: upcoming[0] ? U.sessionShort(upcoming[0]) : null, createdAt: f.created_at };
  }

  r.get('/admin/api/state', async (req, res) => {
    const films = db.all('SELECT * FROM films ORDER BY created_at').map(filmRow);
    const sessions = db.all('SELECT * FROM sessions WHERE starts_at > ? ORDER BY starts_at, id', Date.now() - 120 * 24 * 3600 * 1000).map(sessionRow);
    const promos = db.all('SELECT * FROM promos ORDER BY created_at DESC').map((p) => ({
      code: p.code, kind: p.kind, value: p.value, maxUses: p.max_uses, uses: p.uses, active: !!p.active,
      reserved: db.get("SELECT COUNT(*) AS n FROM bookings WHERE promo_code = ? AND status = 'pending'", p.code).n,
    }));
    const waitlist = db.all('SELECT w.*, s.film_id, s.date, s.time FROM waitlist w JOIN sessions s ON s.id = w.session_id ORDER BY w.id DESC LIMIT 500');
    json(res, 200, {
      films, sessions, promos, waitlist, prices: svc.prices(), settings: settings.all(), hall: HALL,
      env: {
        paymentMode: config.paymentMode, mailTransport: config.mail.transport, publicUrl: config.publicUrl,
        bookingPageUrl: config.bookingPageUrl, siteUrl: config.siteUrl, captcha: !!config.captcha.serverKey,
      },
    });
  });

  /* ---------- фильмы ---------- */
  function filmInput(b, partial) {
    const o = {};
    const take = (k, max) => { if (b[k] !== undefined) o[k] = U.cleanText(b[k], max); };
    take('title', 120); take('year', 10); take('genre', 60); take('country', 60); take('duration', 10); take('age', 5);
    if (b.description !== undefined) o.description = U.cleanMultiline(b.description, 3000);
    if (b.show !== undefined) o.show = b.show ? 1 : 0;
    if (!partial && !o.title) throw new HttpError(400, 'VALIDATION', 'Укажите название фильма');
    if (partial && 'title' in o && !o.title) throw new HttpError(400, 'VALIDATION', 'Название не может быть пустым');
    if (o.duration && !/^\d{1,3}$/.test(o.duration)) throw new HttpError(400, 'VALIDATION', 'Длительность — числом, в минутах');
    if (o.year && !/^\d{4}$/.test(o.year)) throw new HttpError(400, 'VALIDATION', 'Год — четыре цифры');
    if (o.age && !/^(0|6|12|16|18)\+$/.test(o.age)) throw new HttpError(400, 'VALIDATION', 'Возраст: 0+, 6+, 12+, 16+ или 18+');
    return o;
  }

  r.post('/admin/api/films', async (req, res) => {
    const o = filmInput(await readJson(req), false);
    let id = U.slugify(o.title), i = 2;
    while (db.get('SELECT 1 AS x FROM films WHERE id = ?', id)) id = `${U.slugify(o.title)}-${i++}`;
    db.run(`INSERT INTO films (id, title, year, genre, country, duration, age, description, show, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, o.title, o.year || '', o.genre || '', o.country || '', o.duration || '', o.age || '', o.description || '', o.show === undefined ? 1 : o.show, Date.now());
    svc.broadcastFilm(id);
    json(res, 200, { ok: true, film: filmRow(svc.film(id)) });
  });

  r.put('/admin/api/films/:id', async (req, res, { params }) => {
    const f = svc.film(params.id);
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'Фильм не найден');
    const o = filmInput(await readJson(req), true);
    const keys = Object.keys(o);
    if (keys.length) db.run(`UPDATE films SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => o[k]), f.id);
    svc.broadcastFilm(f.id);
    json(res, 200, { ok: true, film: filmRow(svc.film(f.id)) });
  });

  function bookingsBlockingDelete(whereSql, ...p) {
    return db.get(`SELECT COUNT(*) AS n FROM bookings WHERE status IN ('pending', 'paid', 'cancelled', 'conflict') AND ${whereSql}`, ...p).n;
  }
  function purgeSessions(ids) {
    for (const sid of ids) {
      const bids = db.all('SELECT id FROM bookings WHERE session_id = ?', sid).map((x) => x.id);
      for (const bid of bids) { db.run('DELETE FROM payments WHERE booking_id = ?', bid); db.run('DELETE FROM payment_log WHERE booking_id = ?', bid); }
      db.run('DELETE FROM bookings WHERE session_id = ?', sid);
      db.run('DELETE FROM locks WHERE session_id = ?', sid);
      db.run('DELETE FROM waitlist WHERE session_id = ?', sid);
      db.run('DELETE FROM sessions WHERE id = ?', sid);
    }
  }

  r.del('/admin/api/films/:id', async (req, res, { params }) => {
    const f = svc.film(params.id);
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'Фильм не найден');
    if (bookingsBlockingDelete('session_id IN (SELECT id FROM sessions WHERE film_id = ?)', f.id)) {
      throw new HttpError(409, 'HAS_BOOKINGS', 'У фильма есть брони, поэтому удалить его нельзя. Чтобы убрать фильм с сайта, снимите галочку «В афише».');
    }
    db.tx(() => {
      purgeSessions(db.all('SELECT id FROM sessions WHERE film_id = ?', f.id).map((x) => x.id));
      db.run('DELETE FROM films WHERE id = ?', f.id);
    });
    if (f.poster) fs.rm(path.join(uploadsDir, f.poster), { force: true }, () => {});
    svc.broadcastFilm(f.id);
    json(res, 200, { ok: true });
  });

  r.put('/admin/api/films/:id/poster', async (req, res, { params }) => {
    const f = svc.film(params.id);
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'Фильм не найден');
    const buf = await readBody(req, 6 * 1024 * 1024);
    let ext = null;
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = 'jpg';
    else if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ext = 'png';
    else if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') ext = 'webp';
    if (!ext) throw new HttpError(400, 'BAD_IMAGE', 'Постер должен быть картинкой JPG, PNG или WebP');
    const name = `${f.id.slice(0, 32)}-${U.randomToken(9)}.${ext}`;
    fs.writeFileSync(path.join(uploadsDir, name), buf);
    db.run('UPDATE films SET poster = ? WHERE id = ?', name, f.id);
    if (f.poster) fs.rm(path.join(uploadsDir, f.poster), { force: true }, () => {});
    svc.broadcastFilm(f.id);
    json(res, 200, { ok: true, film: filmRow(svc.film(f.id)) });
  });

  r.del('/admin/api/films/:id/poster', async (req, res, { params }) => {
    const f = svc.film(params.id);
    if (!f) throw new HttpError(404, 'NOT_FOUND', 'Фильм не найден');
    db.run('UPDATE films SET poster = NULL WHERE id = ?', f.id);
    if (f.poster) fs.rm(path.join(uploadsDir, f.poster), { force: true }, () => {});
    svc.broadcastFilm(f.id);
    json(res, 200, { ok: true });
  });

  /* ---------- сеансы ---------- */
  r.post('/admin/api/sessions', async (req, res) => {
    const b = await readJson(req);
    const f = svc.film(String(b.filmId || ''));
    if (!f) throw new HttpError(400, 'VALIDATION', 'Выберите фильм');
    if (!U.isValidDate(b.date) || !U.isValidTime(b.time)) throw new HttpError(400, 'VALIDATION', 'Укажите дату и время');
    const startsAt = U.startsAt(b.date, b.time);
    if (startsAt < Date.now()) throw new HttpError(400, 'VALIDATION', 'Это время уже прошло');
    if (db.get("SELECT 1 AS x FROM sessions WHERE film_id = ? AND starts_at = ?", f.id, startsAt)) throw new HttpError(409, 'DUPLICATE', 'Такой сеанс уже есть');
    const id = db.run("INSERT INTO sessions (film_id, date, time, starts_at, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)", f.id, b.date, b.time, startsAt, Date.now()).id;
    svc.broadcastSession(id);
    json(res, 200, { ok: true, session: sessionRow(svc.session(id)) });
  });

  r.put('/admin/api/sessions/:id', async (req, res, { params }) => {
    const s = svc.session(Number(params.id));
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'Сеанс не найден');
    const b = await readJson(req);
    const date = b.date !== undefined ? b.date : s.date;
    const time = b.time !== undefined ? b.time : s.time;
    if (!U.isValidDate(date) || !U.isValidTime(time)) throw new HttpError(400, 'VALIDATION', 'Укажите дату и время');
    const status = b.status !== undefined ? (b.status === 'hidden' ? 'hidden' : 'active') : s.status;
    const startsAt = U.startsAt(date, time);
    if (startsAt !== s.starts_at && startsAt < Date.now()) throw new HttpError(400, 'VALIDATION', 'Это время уже прошло');
    if (startsAt !== s.starts_at && db.get('SELECT 1 AS x FROM sessions WHERE film_id = ? AND starts_at = ? AND id != ?', s.film_id, startsAt, s.id)) throw new HttpError(409, 'DUPLICATE', 'Такой сеанс уже есть');
    db.run('UPDATE sessions SET date = ?, time = ?, starts_at = ?, status = ? WHERE id = ?', date, time, startsAt, status, s.id);
    if (startsAt !== s.starts_at) db.run("UPDATE bookings SET reminder_sent_at = NULL WHERE session_id = ? AND status = 'paid'", s.id);
    const paid = db.get("SELECT COUNT(*) AS n FROM bookings WHERE session_id = ? AND status = 'paid'", s.id).n;
    svc.broadcastSession(s.id);
    json(res, 200, { ok: true, session: sessionRow(svc.session(s.id)), warning: paid && startsAt !== s.starts_at ? `На этот сеанс ${paid} ${U.plural(paid, 'оплаченная бронь', 'оплаченные брони', 'оплаченных броней')} — сообщите гостям о переносе.` : undefined });
  });

  r.del('/admin/api/sessions/:id', async (req, res, { params }) => {
    const s = svc.session(Number(params.id));
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'Сеанс не найден');
    if (bookingsBlockingDelete('session_id = ?', s.id)) throw new HttpError(409, 'HAS_BOOKINGS', 'На сеанс есть брони. Сначала отмените их во вкладке «Брони» (деньги вернутся гостям) или скройте сеанс.');
    db.tx(() => purgeSessions([s.id]));
    svc.broadcastFilm(s.film_id);
    json(res, 200, { ok: true });
  });

  r.post('/admin/api/sessions/:id/locks', async (req, res, { params }) => {
    const b = await readJson(req);
    svc.closeTable(params.id, b.table, b.note);
    json(res, 200, { ok: true, session: sessionRow(svc.session(Number(params.id))) });
  });
  r.del('/admin/api/sessions/:id/locks/:table', async (req, res, { params }) => {
    await svc.openTable(params.id, params.table);
    json(res, 200, { ok: true, session: sessionRow(svc.session(Number(params.id))) });
  });

  r.put('/admin/api/prices', async (req, res) => {
    const b = await readJson(req);
    const p = b.prices || {};
    const upd = [];
    for (const [k, v] of Object.entries(p)) {
      const no = Number(k), price = Number(v);
      if (!TABLE_BY_ID.has(no)) throw new HttpError(400, 'VALIDATION', `Неизвестный стол ${k}`);
      if (!Number.isInteger(price) || price < 1 || price > 1000000) throw new HttpError(400, 'VALIDATION', `Цена за место за стол ${no} — от 1 до 1 000 000 ₽`);
      upd.push([no, price]);
    }
    db.tx(() => { for (const [no, price] of upd) db.run('UPDATE table_prices SET price = ? WHERE table_no = ?', price, no); });
    svc.broadcastAll();
    json(res, 200, { ok: true, prices: svc.prices() });
  });

  /* ---------- брони ---------- */
  function bookingRow(b) {
    const s = svc.session(b.session_id), f = svc.film(s.film_id);
    const pay = svc.payment(b.payment_ref);
    return {
      id: b.id, code: b.code, status: b.status, sessionId: s.id, filmId: f.id, film: f.title, session: U.sessionLabel(s), sessionShort: U.sessionShort(s),
      tables: JSON.parse(b.tables), seats: b.seats, firstName: b.first_name, lastName: b.last_name, email: b.email, phone: U.fmtPhone(b.phone),
      wishes: b.wishes, newsletter: !!b.newsletter, base: b.base_amount, discount: b.discount, amount: b.amount, promo: b.promo_code,
      createdAt: b.created_at, paidAt: b.paid_at, cancelledAt: b.cancelled_at, refundStatus: b.refund_status, checkedInAt: b.checked_in_at,
      expiresAt: b.expires_at, paymentStatus: pay ? pay.status : null, ticketUrl: b.status === 'paid' ? svc.ticketUrl(b) : null,
    };
  }
  function listBookings(url) {
    const where = [], p = [];
    const sid = url.searchParams.get('session');
    const status = url.searchParams.get('status');
    const q = U.cleanText(url.searchParams.get('q'), 60).toLowerCase();
    if (sid && sid !== 'all') { where.push('session_id = ?'); p.push(Number(sid)); }
    if (status === 'active') where.push("status IN ('paid', 'pending')");
    else if (status && status !== 'all') { where.push('status = ?'); p.push(status); }
    else where.push("status NOT IN ('expired', 'abandoned', 'failed')");
    if (q) { where.push("(lower(first_name || ' ' || last_name) LIKE ? OR lower(email) LIKE ? OR phone LIKE ? OR code LIKE ?)"); const like = `%${q}%`; p.push(like, like, `%${q.replace(/\D/g, '') || '~'}%`, `%${q.toUpperCase()}%`); }
    const limit = Math.min(2000, Number(url.searchParams.get('limit')) || 500);
    return db.all(`SELECT * FROM bookings WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ${limit}`, ...p).map(bookingRow);
  }

  r.get('/admin/api/bookings', async (req, res, { url }) => json(res, 200, { bookings: listBookings(url) }));

  r.get('/admin/api/bookings.csv', async (req, res, { url }) => {
    const rows = listBookings(url);
    const STATUS = { paid: 'Оплачено', pending: 'Ждёт оплаты', cancelled: 'Отменено', conflict: 'Возврат (опоздала оплата)', expired: 'Истекло', abandoned: 'Отказ', failed: 'Ошибка' };
    const head = ['Билет', 'Фильм', 'Сеанс', 'Столы', 'Мест', 'Имя', 'Фамилия', 'Телефон', 'E-mail', 'Пожелания и аллергии', 'Сумма, ₽', 'Скидка, ₽', 'Промокод', 'Статус', 'Оплачено', 'Пришёл', 'Рассылка'];
    const fmt = (ms) => (ms ? `${U.msk(ms).date} ${U.msk(ms).time}` : '');
    // «+7 …» Excel принимает за формулу — выгружаем номер в привычном виде «8 (…)»
    const phoneCsv = (p) => String(p || '').replace(/^\+7/, '8').replace(/^\+/, '');
    const lines = [head].concat(rows.map((b) => [b.code, b.film, b.session, b.tables.join(' '), b.seats, b.firstName, b.lastName, phoneCsv(b.phone), b.email, b.wishes, b.amount, b.discount, b.promo || '', STATUS[b.status] || b.status, fmt(b.paidAt), fmt(b.checkedInAt), b.newsletter ? 'да' : 'нет']));
    const csv = '﻿' + lines.map((r) => r.map((c) => `"${String(c == null ? '' : c).replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`).join(';')).join('\r\n');
    send(res, 200, csv, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="broni-${U.msk().date}.csv"`, 'Cache-Control': 'no-store' });
  });

  r.post('/admin/api/bookings/:id/cancel', async (req, res, { params }) => {
    const b = await readJson(req);
    const out = await svc.adminCancel(Number(params.id), { refund: b.refund !== false, notify: b.notify !== false });
    json(res, 200, { ok: true, booking: bookingRow(out) });
  });
  r.post('/admin/api/bookings/:id/resend', async (req, res, { params }) => {
    const b = svc.booking(Number(params.id));
    if (!b || b.status !== 'paid') throw new HttpError(409, 'NOT_PAID', 'Билет можно отправить только для оплаченной брони');
    const r2 = await svc.sendTicket(b.id);
    if (!r2.ok) throw new HttpError(502, 'MAIL', 'Письмо не ушло — проверьте настройки почты');
    json(res, 200, { ok: true });
  });
  r.post('/admin/api/bookings/:id/checkin-undo', async (req, res, { params }) => {
    db.run('UPDATE bookings SET checked_in_at = NULL WHERE id = ?', Number(params.id));
    json(res, 200, { ok: true });
  });

  r.get('/admin/api/guests/:sessionId', async (req, res, { params }) => {
    const s = svc.session(Number(params.sessionId));
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'Сеанс не найден');
    const bookings = db.all("SELECT * FROM bookings WHERE session_id = ? AND status = 'paid' ORDER BY id", s.id).map(bookingRow)
      .sort((a, b) => a.tables[0] - b.tables[0]);
    const manual = db.all("SELECT table_no, note FROM locks WHERE session_id = ? AND kind = 'manual' ORDER BY table_no", s.id);
    json(res, 200, { session: sessionRow(s), film: svc.film(s.film_id).title, bookings, manual });
  });

  r.post('/admin/api/checkin', async (req, res) => {
    const b = await readJson(req);
    json(res, 200, svc.checkIn(b.code, { force: b.force === true }));
  });

  /* ---------- промокоды ---------- */
  r.post('/admin/api/promos', async (req, res) => {
    const b = await readJson(req);
    const code = svc.normPromo(b.code);
    if (!PROMO_RE.test(code)) throw new HttpError(400, 'VALIDATION', 'Код: 3–40 символов, буквы, цифры, «-» и «_»');
    const kind = b.kind === 'rub' ? 'rub' : 'pct';
    const value = Number(b.value);
    if (!Number.isInteger(value) || value < 1 || (kind === 'pct' && value > 100) || value > 1000000) throw new HttpError(400, 'VALIDATION', kind === 'pct' ? 'Скидка — от 1 до 100%' : 'Сумма сертификата — от 1 до 1 000 000 ₽');
    const maxUses = b.maxUses === undefined || b.maxUses === '' ? (kind === 'rub' ? 1 : 100) : Number(b.maxUses);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100000) throw new HttpError(400, 'VALIDATION', 'Количество использований — от 1 до 100 000');
    if (db.get('SELECT 1 AS x FROM promos WHERE code = ?', code)) throw new HttpError(409, 'DUPLICATE', 'Такой код уже есть');
    db.run('INSERT INTO promos (code, kind, value, max_uses, uses, active, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)', code, kind, value, maxUses, Date.now());
    json(res, 200, { ok: true });
  });
  r.put('/admin/api/promos/:code', async (req, res, { params }) => {
    const p = db.get('SELECT * FROM promos WHERE code = ?', params.code);
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Код не найден');
    const b = await readJson(req);
    if (b.active !== undefined) db.run('UPDATE promos SET active = ? WHERE code = ?', b.active ? 1 : 0, p.code);
    if (b.maxUses !== undefined) {
      const m = Number(b.maxUses);
      if (!Number.isInteger(m) || m < p.uses || m > 100000) throw new HttpError(400, 'VALIDATION', `Не меньше уже использованных (${p.uses})`);
      db.run('UPDATE promos SET max_uses = ? WHERE code = ?', m, p.code);
    }
    json(res, 200, { ok: true });
  });
  r.del('/admin/api/promos/:code', async (req, res, { params }) => {
    const p = db.get('SELECT * FROM promos WHERE code = ?', params.code);
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'Код не найден');
    const used = p.uses || db.get('SELECT COUNT(*) AS n FROM bookings WHERE promo_code = ?', p.code).n;
    if (used) { db.run('UPDATE promos SET active = 0 WHERE code = ?', p.code); return json(res, 200, { ok: true, deactivated: true }); }
    db.run('DELETE FROM promos WHERE code = ?', p.code);
    json(res, 200, { ok: true });
  });

  /* ---------- лист ожидания ---------- */
  r.del('/admin/api/waitlist/:id', async (req, res, { params }) => {
    db.run('DELETE FROM waitlist WHERE id = ?', Number(params.id));
    json(res, 200, { ok: true });
  });

  /* ---------- аналитика ---------- */
  r.get('/admin/api/stats', async (req, res) => {
    const paid = db.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS rev, COALESCE(SUM(seats), 0) AS seats FROM bookings WHERE status = 'paid'");
    const sessions = db.all('SELECT * FROM sessions ORDER BY starts_at').map(sessionRow);
    const relevant = sessions.filter((s) => s.startsAt > Date.now() - 60 * 24 * 3600 * 1000);
    const sold = relevant.reduce((a, s) => a + (SEATS_TOTAL - s.freeSeats), 0);
    const ev = {};
    for (const r2 of db.all('SELECT kind, SUM(count) AS n FROM events GROUP BY kind')) ev[r2.kind] = r2.n;
    const paidEver = db.get('SELECT COUNT(*) AS n FROM bookings WHERE paid_at IS NOT NULL').n;
    json(res, 200, {
      revenue: paid.rev, paidCount: paid.n, seatsSold: paid.seats, avgCheck: paid.n ? Math.round(paid.rev / paid.n) : 0,
      occupancy: relevant.length ? Math.round((sold / (relevant.length * SEATS_TOTAL)) * 100) : 0,
      funnel: { views: ev.view || 0, picks: ev.pick || 0, toPay: ev.pay || 0, paid: paidEver },
      sessions: relevant.map((s) => ({ id: s.id, filmId: s.filmId, label: s.label, past: s.past, sold: SEATS_TOTAL - s.freeSeats, revenue: s.revenue })),
    });
  });

  r.get('/admin/api/mail-log', async (req, res) => {
    json(res, 200, { log: db.all('SELECT * FROM mail_log ORDER BY id DESC LIMIT 200') });
  });

  r.get('/admin/api/mail-preview/:kind', async (req, res, { params }) => {
    const b = db.get("SELECT * FROM bookings WHERE status = 'paid' ORDER BY id DESC LIMIT 1");
    const T = svc.mailTemplates;
    let out;
    if (b) {
      const c = svc.ctx(b);
      if (params.kind === 'ticket') out = T.ticketEmail(c);
      else if (params.kind === 'reminder') out = T.reminderEmail(c);
      else if (params.kind === 'cancel') out = T.cancelEmail({ ...c, refunded: true });
      else if (params.kind === 'waitlist') out = T.waitlistEmail({ entry: { name: b.first_name }, session: c.session, film: c.film, venue: config.venue, bookingUrl: svc.bookingPageFor(c.film.id) });
    }
    if (!out) return send(res, 200, '<p style="font-family:Arial;padding:20px;color:#777">Пример появится после первой оплаченной брони.</p>', { 'Content-Type': 'text/html; charset=utf-8' });
    let page = out.html;
    if (params.kind === 'ticket') page = page.replace('cid:ticket-qr', `data:image/png;base64,${(await svc.qrPng(b.code)).toString('base64')}`);
    send(res, 200, page, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  });

  /* ---------- настройки ---------- */
  r.put('/admin/api/settings', async (req, res) => {
    const b = await readJson(req);
    if (b.holdMinutes !== undefined) {
      const v = Number(b.holdMinutes);
      if (![10, 15, 20, 30].includes(v)) throw new HttpError(400, 'VALIDATION', 'Время на оплату: 10, 15, 20 или 30 минут');
      settings.set('holdMinutes', v);
    }
    if (b.bookingCloseMinutes !== undefined) {
      const v = Number(b.bookingCloseMinutes);
      if (!Number.isInteger(v) || v < 0 || v > 24 * 60) throw new HttpError(400, 'VALIDATION', 'Закрытие продаж — от 0 до 1440 минут');
      settings.set('bookingCloseMinutes', v);
    }
    if (b.reminderEnabled !== undefined) settings.set('reminderEnabled', !!b.reminderEnabled);
    if (b.waitlistEnabled !== undefined) settings.set('waitlistEnabled', !!b.waitlistEnabled);
    if (b.notifyEmails !== undefined) {
      const { list, bad } = notifier.parseEmails(b.notifyEmails);
      if (bad.length) throw new HttpError(400, 'VALIDATION', `Неверный адрес почты: ${bad[0]}`);
      if (list.length > 10) throw new HttpError(400, 'VALIDATION', 'Не больше 10 адресов');
      settings.set('notifyEmails', list.join(', '));
    }
    svc.broadcastAll();
    json(res, 200, { ok: true, settings: settings.all() });
  });

  /* ---------- уведомления о бронях ---------- */
  r.post('/admin/api/telegram', async (req, res) => {
    const b = await readJson(req);
    try { await notifier.connectTelegram(b.token || settings.get('tgToken')); } catch (e) { throw new HttpError(400, 'TELEGRAM', e.message); }
    json(res, 200, { ok: true, settings: settings.all() });
  });
  r.del('/admin/api/telegram', async (req, res) => {
    notifier.disconnectTelegram();
    json(res, 200, { ok: true, settings: settings.all() });
  });
  r.post('/admin/api/notify-test', async (req, res) => {
    let out;
    try { out = await notifier.test(); } catch (e) { throw new HttpError(400, 'NOTIFY', e.message); }
    json(res, 200, { ok: true, result: out });
  });

  /* ---------- обработчик ---------- */
  return {
    async handle(req, res, url, ip) {
      const m = r.match(req.method, url.pathname);
      if (!m) throw new HttpError(404, 'NOT_FOUND', 'Не найдено');
      if (m.methodNotAllowed) throw new HttpError(405, 'METHOD', 'Метод не поддерживается');
      const isPublic = ['/admin/api/login', '/admin/api/logout', '/admin/api/me'].includes(url.pathname.replace(/\/$/, ''));
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-requested-with'] !== 'igla-admin') throw new HttpError(403, 'CSRF', 'Запрос отклонён');
      if (!isPublic && !authed(req)) throw new HttpError(401, 'AUTH', 'Нужно войти');
      await m.handler(req, res, { params: m.params, url, ip });
    },
    hashPassword,
    verifyPassword,
  };
}

module.exports = { createAdminApi, hashPassword, verifyPassword };
