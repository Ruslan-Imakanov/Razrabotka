'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { buildConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { makeToken } = require('../src/tbank');

const TERMINAL = 'TestTerminalDEMO';
const PASSWORD = 'test-terminal-password';

/** Имитация API Т-Банка: проверяет подписи, хранит платежи, умеет присылать уведомления. */
async function startMockBank() {
  const payments = new Map();
  const calls = [];
  let next = 7000;
  let failInit = false;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const method = req.url.replace('/v2/', '');
      calls.push({ method, body });
      const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (body.TerminalKey !== TERMINAL || makeToken(body, PASSWORD) !== body.Token) return reply({ Success: false, ErrorCode: '204', Message: 'Неверный токен' });
      if (method === 'Init') {
        if (failInit) return reply({ Success: false, ErrorCode: '9999', Message: 'Ошибка банка' });
        const id = String(next++);
        payments.set(id, { id, orderId: body.OrderId, amount: body.Amount, status: 'NEW', init: body });
        return reply({ Success: true, ErrorCode: '0', TerminalKey: TERMINAL, Status: 'NEW', PaymentId: id, OrderId: body.OrderId, Amount: body.Amount, PaymentURL: `https://securepay.example/pay/${id}` });
      }
      const p = payments.get(String(body.PaymentId));
      if (!p) return reply({ Success: false, ErrorCode: '255', Message: 'Платёж не найден' });
      if (method === 'GetState') return reply({ Success: true, ErrorCode: '0', Status: p.status, PaymentId: p.id, OrderId: p.orderId, Amount: p.amount });
      if (method === 'Cancel') {
        p.status = p.status === 'CONFIRMED' ? 'REFUNDED' : 'CANCELED';
        p.cancelBody = body;
        return reply({ Success: true, ErrorCode: '0', Status: p.status, PaymentId: p.id, OrderId: p.orderId, OriginalAmount: p.amount, NewAmount: 0 });
      }
      return reply({ Success: false, ErrorCode: '404', Message: 'unknown' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v2`;

  async function notify(appUrl, paymentId, status, extra = {}) {
    const p = payments.get(String(paymentId));
    if (status === 'CONFIRMED' || status === 'REFUNDED') p.status = status;
    const body = { TerminalKey: TERMINAL, OrderId: p.orderId, Success: status !== 'REJECTED', Status: status, PaymentId: Number(p.id), ErrorCode: status === 'REJECTED' ? '1051' : '0', Amount: p.amount, CardId: 4321, Pan: '430000******0777', ExpDate: '1230', ...extra };
    body.Token = makeToken(body, PASSWORD);
    const r = await fetch(`${appUrl}/api/tbank/notify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  }

  return {
    url, payments, calls, notify,
    setFailInit: (v) => { failInit = v; },
    lastPaymentFor: (orderPrefix) => [...payments.values()].filter((p) => p.orderId.startsWith(orderPrefix)).pop(),
    close: () => new Promise((r) => server.close(r)),
  };
}

async function startApp(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'igla-test-'));
  const config = buildConfig({
    PORT: '0', DATA_DIR: dataDir, PUBLIC_URL: 'http://127.0.0.1:1', BOOKING_PAGE_URL: 'https://site.example/booking',
    ADMIN_PASSWORD: 'admin-pass-123', MAIL_TRANSPORT: 'file', LOG_LEVEL: 'silent', TRUST_PROXY: '1', JOBS_INTERVAL_SECONDS: '3600',
    HOLD_GRACE_SECONDS: '0', ...overrides,
  });
  const app = createApp(config);
  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  config.publicUrl = base; // ссылки в письмах и уведомлениях ведут на тестовый сервер

  let cookie = '';
  let ipCounter = 1;
  const req = async (method, p, body, headers = {}) => {
    const h = { ...headers };
    if (body !== undefined && !(body instanceof Buffer)) h['Content-Type'] = h['Content-Type'] || 'application/json';
    const r = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : body instanceof Buffer ? body : JSON.stringify(body), redirect: 'manual' });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* не JSON */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  const admin = async (method, p, body) => req(method, p, body, { Cookie: cookie, 'X-Requested-With': 'igla-admin' });
  const login = async (password = 'admin-pass-123') => {
    const r = await req('POST', '/admin/api/login', { password }, { 'X-Requested-With': 'igla-admin' });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  /** Публичный запрос «от отдельного посетителя» (свой IP, чтобы не упираться в лимиты). */
  const guest = (method, p, body, ip) => req(method, p, body, { 'X-Real-IP': ip || `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}` });

  async function createFilmWithSession(title = 'Ла-Ла Ленд', daysAhead = 3, time = '19:00') {
    const f = await admin('POST', '/admin/api/films', { title, year: '2016', genre: 'драма', country: 'США', duration: '128', age: '16+', description: 'Описание' });
    const d = new Date(Date.now() + 3 * 3600e3 + daysAhead * 86400e3).toISOString().slice(0, 10);
    const s = await admin('POST', '/admin/api/sessions', { filmId: f.json.film.id, date: d, time });
    return { film: f.json.film, session: s.json.session, date: d };
  }
  const guestForm = (over = {}) => ({ firstName: 'Анна', lastName: 'Петрова', email: `anna${Math.random().toString(36).slice(2, 8)}@example.com`, phone: '+7 999 123-45-67', wishes: 'Аллергия на орехи', newsletter: true, agree: true, ...over });
  const outbox = () => { const dir = path.join(dataDir, 'outbox'); return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => ({ name: f, html: fs.readFileSync(path.join(dir, f), 'utf8') })) : []; };

  return { app, base, config, dataDir, req, admin, login, guest, createFilmWithSession, guestForm, outbox,
    async close() { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}

module.exports = { startApp, startMockBank, TERMINAL, PASSWORD };
