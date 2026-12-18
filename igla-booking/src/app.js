'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { openDb, createSettings } = require('./db');
const { createTbank } = require('./tbank');
const { createMailer } = require('./mailer');
const { createNotifier } = require('./notify');
const { createLive } = require('./live');
const { createBookingService } = require('./booking');
const { createAdminApi, hashPassword } = require('./admin');
const pages = require('./pages');
const U = require('./util');
const { HttpError } = U;
const { send, json, html, redirect, readBody, readJson, readForm, sendError, createRouter, SECURITY_HEADERS } = require('./http');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VENDOR_QR = path.join(__dirname, '..', 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js');

function createLogger(level = 'info') {
  const quiet = level === 'silent';
  const ts = () => new Date().toISOString();
  return {
    info: (...a) => { if (!quiet && level !== 'error') console.log(ts(), ...a); },
    error: (...a) => { if (!quiet) console.error(ts(), 'ERROR', ...a); },
  };
}

/** Статические файлы с кешем в памяти и ETag. */
function createStatic() {
  const cache = new Map();
  return function serve(req, res, file, type, cacheControl, extraHeaders = {}) {
    let st;
    try { st = fs.statSync(file); } catch { throw new HttpError(404, 'NOT_FOUND', 'Не найдено'); }
    let entry = cache.get(file);
    if (!entry || entry.mtime !== st.mtimeMs) {
      const body = fs.readFileSync(file);
      entry = { mtime: st.mtimeMs, body, etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20)}"` };
      if (cache.size > 500) cache.clear();
      cache.set(file, entry);
    }
    const headers = { 'Content-Type': type, 'Cache-Control': cacheControl, ETag: entry.etag, ...extraHeaders };
    if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, { ...SECURITY_HEADERS, ...headers }); res.end(); return; }
    send(res, 200, req.method === 'HEAD' ? '' : entry.body, headers);
  };
}

function seedDemo(db) {
  if (db.get('SELECT COUNT(*) AS n FROM films').n) return;
  const now = Date.now();
  const films = [
    ['lalaland', 'Ла-Ла Ленд', '2016', 'драма', 'США', '128', '16+', 'Миа — начинающая актриса, которая между прослушиваниями работает бариста, а Себастьян — джазовый пианист, мечтающий открыть собственный клуб. Они знакомятся в автомобильной пробке, поначалу конфликтуют, но постепенно их взаимная симпатия перерастает в роман. Однако когда каждому из них выпадает шанс осуществить мечту, перед парой встаёт сложный выбор.'],
    ['menu', 'Меню', '2022', 'триллер', 'США', '107', '18+', 'Молодая пара отправляется на уединённый остров, чтобы попасть в ресторан знаменитого шеф-повара. Изысканный ужин постепенно превращается в спектакль, где у каждого гостя своя роль.'],
    ['krasotka', 'Красотка', '1990', 'мелодрама', 'США', '115', '18+', 'Успешный бизнесмен приезжает по делам в Лос-Анджелес и случайно знакомится с яркой и непосредственной Вивьен. Деловое соглашение на неделю превращается в историю, которая меняет обоих.'],
    ['kinouzhin-v-razrabotke', 'Киноужин в разработке', '', '', '', '', '', 'Скоро расскажем подробности.'],
  ];
  db.tx(() => {
    films.forEach((f, i) => db.run('INSERT INTO films (id, title, year, genre, country, duration, age, description, show, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)', ...f, now - (10 - i) * 1000));
    const today = U.msk(now).date;
    const plan = [['lalaland', 3, '19:00'], ['lalaland', 3, '21:00'], ['lalaland', 4, '15:00'], ['lalaland', 4, '18:00'], ['lalaland', 5, '19:00'], ['lalaland', 6, '19:00'], ['menu', 10, '19:00'], ['menu', 11, '18:00'], ['krasotka', 17, '19:00'], ['krasotka', 18, '18:00']];
    for (const [film, d, time] of plan) {
      const date = U.addDays(today, d);
      db.run("INSERT INTO sessions (film_id, date, time, starts_at, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)", film, date, time, U.startsAt(date, time), now);
    }
  });
}

function createApp(config, { logger } = {}) {
  const log = logger || createLogger(config.logLevel);
  fs.mkdirSync(config.dataDir, { recursive: true });
  const uploadsDir = path.join(config.dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = openDb(path.join(config.dataDir, 'igla.db'));
  const settings = createSettings(db);
  if (!settings.get('adminPasswordHash')) {
    let pw = config.adminPassword;
    if (!pw) {
      pw = U.randomCode(12);
      fs.writeFileSync(path.join(config.dataDir, 'admin-password.txt'), `${pw}\n`, { mode: 0o600 });
      log.info(`Пароль для входа в админку: ${pw} (сохранён в ${path.join(config.dataDir, 'admin-password.txt')})`);
    }
    settings.set('adminPasswordHash', hashPassword(pw));
  }
  if (config.seedDemo) seedDemo(db);

  const tbank = config.paymentMode === 'tbank' ? createTbank(config.tbank) : null;
  const mailer = createMailer({ config, db, log });
  const live = createLive();
  const notifier = createNotifier({ settings, mailer, log });
  const svc = createBookingService({ db, config, settings, tbank, mailer, notifier, live, log });
  const admin = createAdminApi({ db, settings, config, svc, notifier, log });
  const serveStatic = createStatic();

  const limits = {
    booking: new U.RateLimiter(10, 10 * 60 * 1000),
    quote: new U.RateLimiter(30, 10 * 60 * 1000),
    waitlist: new U.RateLimiter(10, 60 * 60 * 1000),
    track: new U.RateLimiter(300, 10 * 60 * 1000),
    trackOnce: new U.RateLimiter(1, 30 * 60 * 1000),
    guest: new U.RateLimiter(40, 10 * 60 * 1000),
  };
  const limit = (lim, key, msg = 'Слишком много запросов. Попробуйте через несколько минут.') => { if (!lim.hit(key)) throw new HttpError(429, 'RATE_LIMIT', msg); };

  function clientIp(req) {
    if (config.trustProxy) {
      const real = req.headers['x-real-ip'];
      if (real) return String(real).trim();
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (fwd.length) return fwd[fwd.length - 1];
    }
    return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  }
  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin) return {};
    if (config.allowedOrigins.includes('*')) return { 'Access-Control-Allow-Origin': '*' };
    if (config.allowedOrigins.includes(origin)) return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    return {};
  }

  async function checkCaptcha(token, ip) {
    if (!config.captcha.serverKey) return true;
    if (!token || typeof token !== 'string' || token.length > 4000) return false;
    try {
      const r = await fetch(config.captcha.validateUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: config.captcha.serverKey, token, ip }).toString(),
        signal: AbortSignal.timeout(5000),
      });
      const j = await r.json();
      return j.status === 'ok';
    } catch (e) {
      log.error('captcha', e.message);
      return true; // сервис капчи недоступен — не блокируем продажи, остальные лимиты продолжают работать
    }
  }

  const r = createRouter();

  /* ================= публичное API для блоков на сайте ================= */
  r.get('/api/health', async (req, res) => json(res, 200, { ok: true, mode: config.paymentMode }));
  r.get('/api/afisha', async (req, res) => json(res, 200, { films: svc.afisha() }));
  r.get('/api/upcoming', async (req, res) => json(res, 200, { shows: svc.upcoming() }));
  r.get('/api/film', async (req, res, { url }) => json(res, 200, svc.filmState(url.searchParams.get('id'))));
  r.get('/api/stream', async (req, res, { ip }) => live.subscribe(req, res, ip, corsHeaders(req)));

  r.post('/api/quote', async (req, res, { ip }) => {
    limit(limits.quote, ip);
    json(res, 200, svc.quote(await readJson(req)));
  });

  r.post('/api/bookings', async (req, res, { ip }) => {
    limit(limits.booking, ip, 'Слишком много попыток бронирования. Попробуйте через 10 минут.');
    const body = await readJson(req);
    if (!(await checkCaptcha(body.captchaToken, ip))) throw new HttpError(400, 'CAPTCHA', 'Подтвердите, что вы не робот, и попробуйте ещё раз');
    json(res, 200, await svc.createHold(body, ip));
  });

  r.get('/api/bookings/:pid', async (req, res, { params, ip }) => {
    limit(limits.guest, ip);
    const b = svc.bookingByPublic(params.pid);
    if (!b) throw new HttpError(404, 'NOT_FOUND', 'Бронь не найдена');
    json(res, 200, svc.publicBooking(b));
  });
  r.post('/api/bookings/:pid/pay', async (req, res, { params, ip }) => {
    limit(limits.guest, ip);
    json(res, 200, { paymentUrl: await svc.payLink(params.pid) });
  });
  r.post('/api/bookings/:pid/cancel', async (req, res, { params, ip }) => {
    limit(limits.guest, ip);
    json(res, 200, await svc.abandon(params.pid));
  });

  r.post('/api/waitlist', async (req, res, { ip }) => {
    limit(limits.waitlist, ip);
    json(res, 200, svc.addWaitlist(await readJson(req)));
  });

  // принимает text/plain, чтобы браузер отправлял без лишнего предварительного запроса (keepalive)
  r.post('/api/track', async (req, res, { ip }) => {
    let b = {};
    try { b = JSON.parse((await readBody(req, 2048)).toString('utf8') || '{}') || {}; } catch { b = {}; }
    const kind = ['view', 'pick', 'pay'].includes(b.kind) ? b.kind : null;
    const filmId = U.cleanText(b.film, 60);
    if (kind && limits.track.hit(ip) && limits.trackOnce.hit(`${ip}|${filmId}|${kind}`) && (!filmId || svc.film(filmId))) {
      db.run('INSERT INTO events (day, film_id, kind, count) VALUES (?, ?, ?, 1) ON CONFLICT(day, film_id, kind) DO UPDATE SET count = count + 1', U.msk().date, filmId, kind);
    }
    json(res, 200, { ok: true });
  });

  /* ================= уведомления Т-Банка ================= */
  r.post('/api/tbank/notify', async (req, res) => {
    const body = await readJson(req, 64 * 1024);
    if (svc.handleNotification(body)) send(res, 200, 'OK', { 'Content-Type': 'text/plain; charset=utf-8' });
    else send(res, 403, 'BAD TOKEN', { 'Content-Type': 'text/plain; charset=utf-8' });
  });

  /* ================= статика ================= */
  r.get('/widget.js', async (req, res) => serveStatic(req, res, path.join(PUBLIC_DIR, 'widget.js'), 'application/javascript; charset=utf-8', 'public, max-age=300', { 'Access-Control-Allow-Origin': '*' }));
  r.get('/fonts/:file', async (req, res, { params }) => {
    if (!/^[A-Za-z0-9-]+\.woff2$/.test(params.file)) throw new HttpError(404, 'NOT_FOUND', 'Не найдено');
    serveStatic(req, res, path.join(PUBLIC_DIR, 'fonts', params.file), 'font/woff2', 'public, max-age=31536000, immutable', { 'Access-Control-Allow-Origin': '*' });
  });
  r.get('/uploads/:file', async (req, res, { params }) => {
    const m = /^[a-z0-9_-]+\.(jpg|png|webp)$/i.exec(params.file);
    if (!m) throw new HttpError(404, 'NOT_FOUND', 'Не найдено');
    const type = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[m[1].toLowerCase()];
    serveStatic(req, res, path.join(uploadsDir, params.file), type, 'public, max-age=31536000, immutable', { 'Access-Control-Allow-Origin': '*' });
  });

  /* ================= билет ================= */
  r.get('/ticket/:pid', async (req, res, { params }) => {
    const isIcs = params.pid.endsWith('.ics');
    const b = svc.bookingByPublic(isIcs ? params.pid.slice(0, -4) : params.pid);
    if (!b) return html(res, 404, '<p style="font-family:Arial;padding:30px">Билет не найден</p>');
    const c = svc.ctx(b);
    if (isIcs) {
      if (b.status !== 'paid') throw new HttpError(404, 'NOT_FOUND', 'Не найдено');
      return send(res, 200, pages.ticketIcs(c, 180), { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="kinouzhin-${b.code}.ics"` });
    }
    html(res, 200, await pages.ticketPage(c), { 'X-Frame-Options': 'DENY' });
  });

  /* ================= тестовая оплата ================= */
  if (config.paymentMode === 'mock') {
    r.get('/mock-pay/:pid', async (req, res, { params }) => {
      const b = svc.bookingByPublic(params.pid);
      if (!b) throw new HttpError(404, 'NOT_FOUND', 'Бронь не найдена');
      const pay = svc.payment(b.payment_ref);
      if (b.status !== 'pending' || !pay) return redirect(res, `${svc.bookingPageFor(svc.session(b.session_id).film_id)}&igla_paid=${b.public_id}`);
      html(res, 200, pages.mockPayPage({ ...svc.ctx(b), pay }));
    });
    r.post('/mock-pay/:pid', async (req, res, { params }) => {
      const b = svc.bookingByPublic(params.pid);
      if (!b) throw new HttpError(404, 'NOT_FOUND', 'Бронь не найдена');
      const form = await readForm(req);
      const pay = svc.payment(Number(form.pay));
      if (!pay || pay.booking_id !== b.id) throw new HttpError(400, 'BAD', 'Неверный платёж');
      const back = svc.bookingPageFor(svc.session(b.session_id).film_id);
      if (form.action === 'pay') { svc.onPaid(pay, pay.amount * 100); return redirect(res, `${back}&igla_paid=${b.public_id}`); }
      db.run("UPDATE payments SET status = 'REJECTED', updated_at = ? WHERE id = ?", Date.now(), pay.id);
      redirect(res, `${back}&igla_fail=${b.public_id}`);
    });
  }

  /* ================= страницы-имитации Тильды ================= */
  if (config.devPages) {
    r.get('/dev/site', async (req, res) => html(res, 200, pages.devPage('site', { bookingPath: '/dev/booking' })));
    r.get('/dev/booking', async (req, res) => html(res, 200, pages.devPage('booking', {})));
  }

  /* ================= админка ================= */
  const ADMIN_CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  const adminHeaders = { 'Content-Security-Policy': ADMIN_CSP, 'X-Frame-Options': 'DENY' };
  r.get('/admin', async (req, res) => serveStatic(req, res, path.join(PUBLIC_DIR, 'admin', 'index.html'), 'text/html; charset=utf-8', 'no-cache', adminHeaders));
  r.get('/admin/admin.js', async (req, res) => serveStatic(req, res, path.join(PUBLIC_DIR, 'admin', 'admin.js'), 'application/javascript; charset=utf-8', 'no-cache'));
  r.get('/admin/admin.css', async (req, res) => serveStatic(req, res, path.join(PUBLIC_DIR, 'admin', 'admin.css'), 'text/css; charset=utf-8', 'no-cache'));
  r.get('/admin/vendor/html5-qrcode.min.js', async (req, res) => serveStatic(req, res, VENDOR_QR, 'application/javascript; charset=utf-8', 'public, max-age=86400'));

  r.get('/', async (req, res) => html(res, 200, `<!doctype html><meta charset="utf-8"><title>ИГЛА — бронирование</title><body style="font-family:Arial;padding:40px;color:#333">Сервер бронирования работает. <a href="/admin">Админка</a>${config.devPages ? ' · <a href="/dev/site">тестовая страница сайта</a>' : ''}</body>`));

  /* ================= обработчик запросов ================= */
  async function handler(req, res) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, 'Bad request'); }
    const ip = clientIp(req);
    const p = url.pathname;
    try {
      if (p.startsWith('/api/') && p !== '/api/tbank/notify') {
        const cors = corsHeaders(req);
        for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
        if (req.method === 'OPTIONS') {
          return send(res, 204, '', { ...cors, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
        }
      }
      if (p.startsWith('/admin/api/')) return await admin.handle(req, res, url, ip);
      const m = r.match(req.method, p);
      if (!m) throw new HttpError(404, 'NOT_FOUND', 'Не найдено');
      if (m.methodNotAllowed) throw new HttpError(405, 'METHOD', 'Метод не поддерживается');
      await m.handler(req, res, { params: m.params, url, ip });
    } catch (e) {
      sendError(res, e, log);
    }
  }

  /* ================= фоновые задачи ================= */
  const timers = [];
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try { await svc.expireDue(); } catch (e) { log.error('job expire', e.message); } finally { running = false; }
  }
  function backupIfNeeded(force = false) {
    const m = U.msk();
    if (!force && m.hh < 4) return null;
    const dir = path.join(config.dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `igla-${m.date}.db`);
    if (fs.existsSync(file)) return file;
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const all = fs.readdirSync(dir).filter((f) => /^igla-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - 14))) fs.rmSync(path.join(dir, old), { force: true });
    log.info('backup', file);
    return file;
  }
  function maintenance() {
    try { backupIfNeeded(); } catch (e) { log.error('backup', e.message); }
    try {
      db.run('DELETE FROM admin_sessions WHERE expires_at < ?', Date.now());
      db.run('DELETE FROM payment_log WHERE at < ?', Date.now() - 400 * 24 * 3600 * 1000);
      for (const l of Object.values(limits)) l.sweep();
    } catch (e) { log.error('maintenance', e.message); }
  }
  function startJobs() {
    timers.push(setInterval(tick, config.jobsIntervalMs));
    timers.push(setInterval(() => svc.sendReminders().catch((e) => log.error('reminders', e.message)), 10 * 60 * 1000));
    timers.push(setInterval(maintenance, 60 * 60 * 1000));
    timers.push(setTimeout(tick, 1500));
    timers.push(setTimeout(maintenance, 5000));
  }

  const server = http.createServer(handler);
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;

  return {
    config, db, settings, svc, live, mailer, server, log, tick, backupIfNeeded,
    listen(port = config.port, host = config.host) { return new Promise((resolve) => server.listen(port, host, () => resolve(server.address()))); },
    startJobs,
    async close() {
      for (const t of timers) { clearInterval(t); clearTimeout(t); }
      live.close();
      await new Promise((resolve) => server.close(() => resolve()));
      mailer.close();
      db.close();
    },
  };
}

module.exports = { createApp, createLogger };
