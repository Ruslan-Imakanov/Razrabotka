'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, startMockBank, TERMINAL, PASSWORD } = require('./helpers');
const { makeToken } = require('../src/tbank');
const U = require('../src/util');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('подпись Т-Банка совпадает с примером из документации', () => {
  const token = makeToken({ TerminalKey: 'MerchantTerminalKey', Amount: 19200, OrderId: '21090', Description: 'Подарочная карта на 1000 рублей', Receipt: { x: 1 } }, 'usaf8fw8fsw21g');
  assert.equal(token, '0024a00af7c350a3a67ca168ce06502aa72772456662e38696d48b56ee9c97d9');
});

test('утилиты: телефон, время по Москве, склонения', () => {
  assert.equal(U.normPhone('8 (999) 123-45-67'), '+79991234567');
  assert.equal(U.normPhone('9991234567'), '+79991234567');
  assert.equal(U.normPhone('123'), null);
  assert.equal(U.startsAt('2026-12-05', '19:00'), Date.UTC(2026, 11, 5, 16, 0));
  assert.equal(U.isoMsk(Date.UTC(2026, 11, 5, 16, 0)), '2026-12-05T19:00:00+03:00');
  assert.equal(U.sessionLabel({ date: '2026-12-05', time: '19:00' }), 'Сб, 5 декабря, 19:00');
  assert.equal(U.plural(21, 'место', 'места', 'мест'), 'место');
  assert.equal(U.plural(12, 'место', 'места', 'мест'), 'мест');
  assert.ok(!U.isValidDate('2026-02-30'));
  assert.equal(U.slugify('Завтрак у Тиффани'), 'zavtrak-u-tiffani');
});

test('оплата через Т-Банк: полный путь, защита и все крайние случаи', async (t) => {
  const bank = await startMockBank();
  const T = await startApp({ PAYMENT_MODE: 'tbank', TBANK_TERMINAL_KEY: TERMINAL, TBANK_PASSWORD: PASSWORD, TBANK_API_URL: bank.url });
  t.after(async () => { await T.close(); await bank.close(); });

  await t.test('админка закрыта без входа, неверный пароль и CSRF отклоняются', async () => {
    assert.equal((await T.req('GET', '/admin/api/state')).status, 401);
    assert.equal((await T.login('wrong')).status, 401);
    const noCsrf = await T.req('POST', '/admin/api/login', { password: 'admin-pass-123' });
    assert.equal(noCsrf.status, 403);
    assert.equal((await T.login()).status, 200);
    assert.equal((await T.admin('GET', '/admin/api/state')).status, 200);
  });

  const { film, session } = await T.createFilmWithSession();

  await t.test('афиша и состояние фильма', async () => {
    const a = await T.req('GET', '/api/afisha');
    assert.equal(a.json.films.length, 1);
    assert.equal(a.json.films[0].sessions, 1);
    const f = await T.req('GET', `/api/film?id=${film.id}`);
    assert.equal(f.json.film.title, 'Ла-Ла Ленд');
    assert.equal(f.json.sessions[0].freeSeats, 30);
    assert.equal(f.json.minPrice, 7500);
    assert.equal(f.json.hall.tables.length, 14);
    const u = await T.req('GET', '/api/upcoming');
    assert.equal(u.json.shows.length, 1);
    assert.equal(u.json.shows[0].title, 'Ла-Ла Ленд');
    assert.equal(u.json.shows[0].freeSeats, 30);
    assert.equal(u.json.shows[0].minPrice, 7500);
    assert.equal(u.json.shows[0].sessionId, session.id);
  });

  await t.test('проверка формы на сервере', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [1], ...T.guestForm({ email: 'плохой', agree: false, phone: '12' }) });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'VALIDATION');
    assert.ok(r.json.fields.email && r.json.fields.agree && r.json.fields.phone);
    const bad = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [99], ...T.guestForm() });
    assert.equal(bad.status, 400);
  });

  let pid, payment;
  await t.test('временная бронь создаёт платёж с чеком и закрывает столы', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [1, 5], ...T.guestForm({ email: 'anna@example.com' }) });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.status, 'pending');
    assert.match(r.json.paymentUrl, /^https:\/\/securepay\.example\/pay\//);
    assert.equal(r.json.amount, 8500 * 3 + 8500 * 2);
    pid = r.json.publicId;
    const init = bank.calls.find((c) => c.method === 'Init');
    assert.equal(init.body.Amount, (8500 * 5) * 100);
    assert.equal(init.body.Receipt.Items.length, 2);
    assert.equal(init.body.Receipt.Items.reduce((a, i) => a + i.Amount, 0), init.body.Amount);
    assert.match(init.body.SuccessURL, /^https:\/\/site\.example\/booking\?film=.+&igla_paid=/);
    assert.match(init.body.RedirectDueDate, /\+03:00$/);
    payment = [...bank.payments.values()].pop();
    const st = await T.req('GET', `/api/film?id=${film.id}`);
    assert.deepEqual(st.json.sessions[0].taken, [1, 5]);
    assert.equal(st.json.sessions[0].freeSeats, 25);
  });

  await t.test('уведомление с неверной подписью отклоняется', async () => {
    const body = { TerminalKey: TERMINAL, OrderId: payment.orderId, Success: true, Status: 'CONFIRMED', PaymentId: Number(payment.id), ErrorCode: '0', Amount: payment.amount, Token: 'deadbeef' };
    const r = await T.req('POST', '/api/tbank/notify', body);
    assert.equal(r.status, 403);
    assert.equal((await T.req('GET', `/api/bookings/${pid}`)).json.status, 'pending');
  });

  await t.test('подтверждение оплаты → бронь оплачена, билет с QR на почте', async () => {
    const n = await bank.notify(T.base, payment.id, 'CONFIRMED');
    assert.equal(n.status, 200);
    assert.equal(n.text, 'OK');
    const again = await bank.notify(T.base, payment.id, 'CONFIRMED'); // повтор уведомления не ломает ничего
    assert.equal(again.text, 'OK');
    const b = await T.req('GET', `/api/bookings/${pid}`);
    assert.equal(b.json.status, 'paid');
    assert.ok(b.json.ticketUrl);
    await sleep(300);
    const mails = T.outbox().filter((m) => m.name.includes('-ticket-'));
    assert.equal(mails.length, 1, 'ровно одно письмо с билетом');
    assert.match(mails[0].html, /data:image\/png;base64,/);
    assert.match(mails[0].html, /Ваш билет на киноужин/i);
    const page = await T.req('GET', new URL(b.json.ticketUrl).pathname);
    assert.equal(page.status, 200);
    const ics = await T.req('GET', new URL(b.json.ticketUrl).pathname + '.ics');
    assert.match(ics.text, /BEGIN:VEVENT/);
  });

  await t.test('нельзя забронировать уже занятый стол', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [5, 6], ...T.guestForm() });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'TAKEN');
  });

  await t.test('25 одновременных попыток занять один стол — успешна ровно одна', async () => {
    const tries = await Promise.all(Array.from({ length: 25 }, () => T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [9], ...T.guestForm() })));
    const ok = tries.filter((x) => x.status === 200);
    assert.equal(ok.length, 1, tries.map((x) => x.status).join(','));
    assert.ok(tries.filter((x) => x.status === 409).length === 24);
  });

  await t.test('неоплаченная бронь истекает: стол освобождается, деньги в банке не трогаем', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [3], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    T.app.db.run('UPDATE bookings SET expires_at = ? WHERE id = ?', Date.now() - 1000, bk.id);
    await T.app.tick();
    assert.equal(T.app.svc.booking(bk.id).status, 'expired');
    const p = bank.lastPaymentFor(bk.code);
    assert.ok(bank.calls.some((c) => c.method === 'GetState' && c.body.PaymentId === p.id), 'перед истечением спросили статус у банка');
    assert.ok(!bank.calls.some((c) => c.method === 'Cancel' && c.body.PaymentId === p.id), 'платёж не отменяли (ссылку закрывает сам банк по сроку)');
    assert.ok(!T.app.svc.takenTables(session.id).includes(3));
  });

  await t.test('если гость успел оплатить к моменту истечения — бронь подтверждается, а не снимается', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [12], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    const p = bank.lastPaymentFor(bk.code);
    p.status = 'CONFIRMED'; // банк провёл оплату, но уведомление ещё не дошло
    T.app.db.run('UPDATE bookings SET expires_at = ? WHERE id = ?', Date.now() - 1000, bk.id);
    await T.app.tick();
    assert.equal(T.app.svc.booking(bk.id).status, 'paid');
    assert.ok(T.app.svc.takenTables(session.id).includes(12));
  });

  await t.test('оплата после окончания брони: стол свободен — бронь всё равно оформляется', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [4], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    T.app.db.run("UPDATE bookings SET status = 'expired', expires_at = NULL WHERE id = ?", bk.id);
    T.app.db.run('DELETE FROM locks WHERE booking_id = ?', bk.id);
    const p = bank.lastPaymentFor(bk.code);
    await bank.notify(T.base, p.id, 'CONFIRMED');
    assert.equal(T.app.svc.booking(bk.id).status, 'paid');
    assert.ok(T.app.svc.takenTables(session.id).includes(4));
  });

  await t.test('оплата после окончания брони: стол уже заняли — автоматический возврат', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [7], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    T.app.db.run("UPDATE bookings SET status = 'expired', expires_at = NULL WHERE id = ?", bk.id);
    T.app.db.run('DELETE FROM locks WHERE booking_id = ?', bk.id);
    await T.admin('POST', `/admin/api/sessions/${session.id}/locks`, { table: 7, note: 'по телефону' });
    const p = bank.lastPaymentFor(bk.code);
    await bank.notify(T.base, p.id, 'CONFIRMED');
    await sleep(300);
    assert.equal(T.app.svc.booking(bk.id).status, 'conflict');
    assert.equal(p.status, 'REFUNDED');
    assert.ok(T.outbox().some((m) => m.name.includes('-conflict-')));
  });

  await t.test('неверная сумма в уведомлении не подтверждает бронь', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [8], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    const p = bank.lastPaymentFor(bk.code);
    p.amount = 100; // банк сообщает другую сумму
    await bank.notify(T.base, p.id, 'CONFIRMED');
    assert.equal(T.app.svc.booking(bk.id).status, 'pending');
  });

  await t.test('отказ банка → повторная оплата создаёт новый платёж; гость может отменить бронь', async () => {
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [10], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    const p1 = bank.lastPaymentFor(bk.code);
    await bank.notify(T.base, p1.id, 'REJECTED');
    const st = await T.req('GET', `/api/bookings/${r.json.publicId}`);
    assert.equal(st.json.paymentFailed, true);
    const again = await T.req('POST', `/api/bookings/${r.json.publicId}/pay`);
    assert.equal(again.status, 200);
    assert.notEqual(again.json.paymentUrl, r.json.paymentUrl);
    const c = await T.req('POST', `/api/bookings/${r.json.publicId}/cancel`);
    assert.equal(c.json.status, 'abandoned');
    assert.ok(!T.app.svc.takenTables(session.id).includes(10));
    // запоздалое «оплачено» по отменённому платежу бронь не возвращает
    const p2 = bank.lastPaymentFor(bk.code);
    assert.equal(p2.status, 'CANCELED');
    await bank.notify(T.base, p2.id, 'CONFIRMED');
    assert.equal(T.app.svc.booking(bk.id).status, 'abandoned');
    assert.ok(!T.app.svc.takenTables(session.id).includes(10));
  });

  await t.test('отмена оплаченной брони администратором: возврат денег, письмо, лист ожидания', async () => {
    // занимаем весь оставшийся зал, чтобы можно было встать в лист ожидания
    const free = T.app.svc.filmState(film.id).sessions[0];
    const freeTables = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].filter((x) => !free.taken.includes(x));
    for (const tb of freeTables) await T.admin('POST', `/admin/api/sessions/${session.id}/locks`, { table: tb });
    const w = await T.guest('POST', '/api/waitlist', { sessionId: session.id, name: 'Светлана', email: 'svetlana@example.com' });
    assert.equal(w.status, 200, w.text);
    const bk = T.app.svc.bookingByPublic(pid);
    const seatsBefore = (await T.req('GET', '/api/upcoming')).json.shows[0].freeSeats;
    const r = await T.admin('POST', `/admin/api/bookings/${bk.id}/cancel`, { refund: true, notify: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.booking.status, 'cancelled');
    assert.equal((await T.req('GET', '/api/upcoming')).json.shows[0].freeSeats, seatsBefore + 5, 'после возврата места снова свободны (столы 1 и 5 = 5 мест)');
    assert.equal(payment.status, 'REFUNDED');
    assert.ok(payment.cancelBody.Receipt, 'чек возврата передан в банк');
    await sleep(300);
    const names = T.outbox().map((m) => m.name);
    assert.ok(names.some((n) => n.includes('-cancel-anna@example.com')));
    assert.ok(names.some((n) => n.includes('-waitlist-svetlana@example.com')));
    assert.ok(!T.app.svc.takenTables(session.id).includes(1));
  });

  await t.test('возврат из личного кабинета банка снимает бронь', async () => {
    await T.admin('DELETE', `/admin/api/sessions/${session.id}/locks/11`);
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [11], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    const p = bank.lastPaymentFor(bk.code);
    await bank.notify(T.base, p.id, 'CONFIRMED');
    assert.equal(T.app.svc.booking(bk.id).status, 'paid');
    await bank.notify(T.base, p.id, 'REFUNDED');
    assert.equal(T.app.svc.booking(bk.id).status, 'cancelled');
    assert.ok(!T.app.svc.takenTables(session.id).includes(11));
  });

  await t.test('ошибка банка при создании платежа освобождает стол', async () => {
    bank.setFailInit(true);
    const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [11], ...T.guestForm() });
    bank.setFailInit(false);
    assert.equal(r.status, 502);
    assert.ok(!T.app.svc.takenTables(session.id).includes(11));
  });

  await t.test('вход по QR: пропуск, повтор, чужой день, отменённый билет', async () => {
    const s2 = await T.admin('POST', '/admin/api/sessions', { filmId: film.id, date: U.msk(Date.now() + 3600e3 * 6).date, time: '23:59' });
    const r = await T.guest('POST', '/api/bookings', { sessionId: s2.json.session.id, tables: [2], ...T.guestForm() });
    const bk = T.app.svc.bookingByPublic(r.json.publicId);
    await bank.notify(T.base, bank.lastPaymentFor(bk.code).id, 'CONFIRMED');
    const ok = await T.admin('POST', '/admin/api/checkin', { code: bk.code.toLowerCase() });
    assert.ok(['ok', 'wrong_day'].includes(ok.json.result));
    const forced = ok.json.result === 'wrong_day' ? await T.admin('POST', '/admin/api/checkin', { code: bk.code, force: true }) : ok;
    assert.equal(forced.json.result, 'ok');
    assert.equal((await T.admin('POST', '/admin/api/checkin', { code: bk.code })).json.result, 'already');
    assert.equal((await T.admin('POST', '/admin/api/checkin', { code: 'NOPE1234' })).json.result, 'not_found');
    const cancelled = T.app.db.get("SELECT code FROM bookings WHERE status = 'cancelled' LIMIT 1");
    assert.equal((await T.admin('POST', '/admin/api/checkin', { code: cancelled.code })).json.result, 'cancelled');
  });

  await t.test('нельзя удалить фильм и сеанс с бронями; выгрузка CSV', async () => {
    assert.equal((await T.admin('DELETE', `/admin/api/films/${film.id}`)).status, 409);
    assert.equal((await T.admin('DELETE', `/admin/api/sessions/${session.id}`)).status, 409);
    const csv = await T.admin('GET', `/admin/api/bookings.csv?session=${session.id}`);
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Петрова/);
    assert.match(csv.headers.get('content-disposition'), /attachment; filename="broni-/);
    const cookie = (await T.login()).headers.get('set-cookie').split(';')[0];
    const raw = Buffer.from(await (await fetch(`${T.base}/admin/api/bookings.csv`, { headers: { Cookie: cookie } })).arrayBuffer());
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM для Excel');
  });

  await t.test('гости на вечер и аналитика', async () => {
    const g = await T.admin('GET', `/admin/api/guests/${session.id}`);
    assert.equal(g.status, 200);
    assert.ok(g.json.manual.length > 0);
    const s = await T.admin('GET', '/admin/api/stats');
    assert.ok(s.json.paidCount >= 2);
    assert.ok(s.json.revenue > 0);
  });
});

test('промокоды, сертификаты, лимиты использований', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { session } = await T.createFilmWithSession('Меню', 5);

  assert.equal((await T.admin('POST', '/admin/api/promos', { code: 'КИНО10', kind: 'pct', value: 10, maxUses: 1 })).status, 200);
  assert.equal((await T.admin('POST', '/admin/api/promos', { code: 'кино10', kind: 'pct', value: 10 })).status, 409);
  assert.equal((await T.admin('POST', '/admin/api/promos', { code: 'CERT-BIG', kind: 'rub', value: 100000 })).status, 200);

  const q = await T.guest('POST', '/api/quote', { sessionId: session.id, tables: [1], promo: 'кино10' });
  assert.equal(q.json.ok, true);
  assert.equal(q.json.discount, 2550);
  assert.equal(q.json.amount, 22950);

  const b1 = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [1], promo: 'КИНО10', ...T.guestForm() });
  assert.equal(b1.status, 200, b1.text);
  assert.equal(b1.json.amount, 22950);
  // код на одно использование «забронирован» неоплаченной бронью
  const b2 = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [2], promo: 'КИНО10', ...T.guestForm() });
  assert.equal(b2.status, 400);
  assert.equal(b2.json.error, 'PROMO');

  // сертификат покрывает всю сумму — оплата не нужна, бронь сразу оплачена
  const b3 = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [3], promo: 'cert-big', ...T.guestForm() });
  assert.equal(b3.status, 200, b3.text);
  assert.equal(b3.json.status, 'paid');
  assert.equal(b3.json.amount, 0);
  const again = await T.guest('POST', '/api/quote', { sessionId: session.id, tables: [4], promo: 'CERT-BIG' });
  assert.equal(again.json.ok, false);
});

test('тестовый режим оплаты (mock): страница оплаты и возврат на сайт', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { session } = await T.createFilmWithSession('Красотка', 4);
  const r = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [13], ...T.guestForm() });
  assert.match(r.json.paymentUrl, /\/mock-pay\//);
  const page = await T.req('GET', new URL(r.json.paymentUrl).pathname);
  assert.equal(page.status, 200);
  const payId = /name="pay" value="(\d+)"/.exec(page.text)[1];
  const post = await fetch(r.json.paymentUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `action=pay&pay=${payId}`, redirect: 'manual' });
  assert.equal(post.status, 303);
  assert.match(post.headers.get('location'), /igla_paid=/);
  assert.equal((await T.req('GET', `/api/bookings/${r.json.publicId}`)).json.status, 'paid');
});

test('сеансы: закрытие продаж, скрытые фильмы, перенос сеанса, постер', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { film, session } = await T.createFilmWithSession('Амели', 2);

  // прошлое время сеанса нельзя
  const past = await T.admin('POST', '/admin/api/sessions', { filmId: film.id, date: '2020-01-01', time: '19:00' });
  assert.equal(past.status, 400);
  // дубликат
  const dup = await T.admin('POST', '/admin/api/sessions', { filmId: film.id, date: session.date, time: session.time });
  assert.equal(dup.status, 409);

  // скрытый фильм не виден в афише и не бронируется
  await T.admin('PUT', `/admin/api/films/${film.id}`, { show: false });
  assert.equal((await T.req('GET', '/api/afisha')).json.films.length, 0);
  const closed = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [1], ...T.guestForm() });
  assert.equal(closed.status, 409);
  await T.admin('PUT', `/admin/api/films/${film.id}`, { show: true });

  // закрытие продаж за сутки до начала: сеанс через 2 дня открыт, сеанс через ~10 часов — уже нет
  const soon = U.msk(Date.now() + 10 * 3600e3);
  const s10 = await T.admin('POST', '/admin/api/sessions', { filmId: film.id, date: soon.date, time: soon.time });
  assert.equal(s10.status, 200, s10.text);
  assert.equal((await T.req('GET', `/api/film?id=${film.id}`)).json.sessions.length, 2);
  assert.equal((await T.admin('PUT', '/admin/api/settings', { bookingCloseMinutes: 1440 })).status, 200);
  const st = (await T.req('GET', `/api/film?id=${film.id}`)).json.sessions;
  assert.deepEqual(st.map((x) => x.id), [session.id]);
  assert.equal((await T.guest('POST', '/api/bookings', { sessionId: s10.json.session.id, tables: [1], ...T.guestForm() })).status, 409);
  assert.equal((await T.admin('PUT', '/admin/api/settings', { bookingCloseMinutes: 5000 })).status, 400);
  await T.admin('PUT', '/admin/api/settings', { bookingCloseMinutes: 0 });

  // перенос сеанса с оплаченной бронью — предупреждение
  const b = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [6], ...T.guestForm() });
  T.app.svc.onPaid(T.app.svc.payment(T.app.svc.bookingByPublic(b.json.publicId).payment_ref), null);
  const moved = await T.admin('PUT', `/admin/api/sessions/${session.id}`, { time: '20:30' });
  assert.equal(moved.status, 200);
  assert.match(moved.json.warning, /сообщите гостям/);

  // постер: только картинки
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const anon = await T.req('PUT', `/admin/api/films/${film.id}/poster`, jpg, { 'X-Requested-With': 'igla-admin' });
  assert.equal(anon.status, 401, 'без входа постер не загрузить');
  const up = await T.admin('PUT', `/admin/api/films/${film.id}/poster`, jpg);
  assert.equal(up.status, 200, up.text);
  assert.match(up.json.film.poster, /\/uploads\/.+\.jpg$/);
  const img = await T.req('GET', new URL(up.json.film.poster).pathname);
  assert.equal(img.status, 200);
  const bad = await T.admin('PUT', `/admin/api/films/${film.id}/poster`, Buffer.from('<svg onload=alert(1)>'));
  assert.equal(bad.status, 400);
});

test('напоминание за день уходит один раз и в правильное время', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { session } = await T.createFilmWithSession('Меню', 1, '19:00');
  const b = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [2], ...T.guestForm({ email: 'remind@example.com' }) });
  const bk = T.app.svc.bookingByPublic(b.json.publicId);
  T.app.svc.onPaid(T.app.svc.payment(bk.payment_ref), null);
  T.app.db.run('UPDATE bookings SET paid_at = ? WHERE id = ?', Date.now() - 24 * 3600e3, bk.id);
  const n1 = await T.app.svc.sendReminders();
  const hour = U.msk().hh;
  if (hour >= 12) {
    assert.equal(n1, 1);
    assert.equal(await T.app.svc.sendReminders(), 0, 'повторно не отправляется');
    await sleep(100);
    assert.ok(T.outbox().some((m) => m.name.includes('-reminder-remind@example.com')));
  } else {
    assert.equal(n1, 0, 'до 12:00 по Москве напоминания не отправляются');
  }
});

test('живые обновления: подписчики получают событие при брони', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { film, session } = await T.createFilmWithSession('Ла-Ла Ленд', 3);
  const ac = new AbortController();
  const res = await fetch(`${T.base}/api/stream`, { signal: ac.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader();
  const got = (async () => {
    let buf = '';
    while (!buf.includes('event: change')) { const { value, done } = await reader.read(); if (done) break; buf += Buffer.from(value).toString(); }
    return buf;
  })();
  await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [12], ...T.guestForm() });
  const text = await Promise.race([got, sleep(3000).then(() => 'timeout')]);
  ac.abort();
  assert.match(text, new RegExp(`"film":"${film.id}"`));
});

test('ограничения: частые брони с одного адреса и висящие брони', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { session } = await T.createFilmWithSession('Меню', 3);
  const ip = '203.0.113.7';
  const results = [];
  for (let i = 1; i <= 4; i++) results.push((await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [i], ...T.guestForm() }, ip)).status);
  assert.deepEqual(results.slice(0, 3), [200, 200, 200]);
  assert.equal(results[3], 429, 'не больше трёх неоплаченных броней с одного адреса');
  const login = [];
  for (let i = 0; i < 7; i++) login.push((await T.req('POST', '/admin/api/login', { password: 'x' }, { 'X-Requested-With': 'igla-admin', 'X-Real-IP': '198.51.100.9' })).status);
  assert.equal(login[6], 429, 'подбор пароля блокируется');
});

test('уведомления владельцам о новых бронях: почта и Telegram', async (t) => {
  const T = await startApp({ PAYMENT_MODE: 'mock' });
  t.after(() => T.close());
  await T.login();
  const { session } = await T.createFilmWithSession('Уведомления', 4);

  assert.equal((await T.admin('PUT', '/admin/api/settings', { notifyEmails: 'не-почта' })).status, 400);
  const ok = await T.admin('PUT', '/admin/api/settings', { notifyEmails: 'Owner@Example.com; boss@example.com' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.settings.notifyEmails, 'owner@example.com, boss@example.com');
  assert.equal('tgToken' in ok.json.settings, false);

  const test1 = await T.admin('POST', '/admin/api/notify-test');
  assert.equal(test1.status, 200, test1.text);

  await T.admin('POST', '/admin/api/promos', { code: 'FREE-ALL', kind: 'rub', value: 100000 });
  const b = await T.guest('POST', '/api/bookings', { sessionId: session.id, tables: [3], promo: 'FREE-ALL', ...T.guestForm({ phone: '+7 911 000-11-22' }) });
  assert.equal(b.json.status, 'paid');
  await new Promise((r) => setTimeout(r, 300));
  const staff = T.outbox().find((m) => m.name.includes('-staff-') && m.html.includes('Уведомления'));
  assert.ok(staff, 'письмо владельцу о брони');
  assert.match(staff.html, /Стол: 3/);
  assert.match(staff.html, /\+7 911 000-11-22|79110001122/);

  const tgRoutes = (await T.admin('POST', '/admin/api/telegram', { token: 'abc' }));
  assert.equal(tgRoutes.status, 400);
});

test('Telegram: подключение бота и отправка уведомления', async () => {
  const { createNotifier } = require('../src/notify');
  const store = {};
  const settings = { get: (k) => store[k], set: (k, v) => { store[k] = v; } };
  const sent = [];
  let updates = [];
  const fetchImpl = async (url, opt) => {
    const method = url.split('/').pop();
    const body = JSON.parse(opt.body);
    const ok = (result) => ({ status: 200, json: async () => ({ ok: true, result }) });
    if (method === 'getMe') return ok({ username: 'igla_test_bot' });
    if (method === 'getUpdates') return ok(updates);
    if (method === 'sendMessage') { sent.push(body); return ok({}); }
    return { status: 404, json: async () => ({ ok: false, description: 'Not Found' }) };
  };
  const n = createNotifier({ settings, mailer: { send: async () => ({ ok: true }) }, log: { error() {} }, fetchImpl });
  const token = '123456789:AAHabcdefghijklmnopqrstuvwxyz0123456';
  await assert.rejects(n.connectTelegram(token), /никто не написал/);
  updates = [{ message: { chat: { id: 42, first_name: 'Глеб' } } }, { my_chat_member: { chat: { id: -100, title: 'ИГЛА брони' } } }];
  const r = await n.connectTelegram(token);
  assert.equal(r.chats.length, 2);
  await n.paid({
    booking: { id: 1, tables: '[5]', seats: 2, first_name: 'Анна', last_name: 'Петрова', phone: '+79991234567', email: 'a@example.com', amount: 5000, code: 'ABC123', promo_code: null },
    session: { date: '2026-12-20', time: '19:00', starts_at: Date.parse('2026-12-20T16:00:00Z') },
    film: { title: 'Токио' },
  });
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /Токио/);
  assert.match(sent[0].text, /Стол: 5/);
});
