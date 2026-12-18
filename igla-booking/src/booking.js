'use strict';
const { TABLES, TABLE_BY_ID, SEATS_TOTAL, HALL } = require('./hall');
const U = require('./util');
const { HttpError } = U;

/** Статусы платежа Т-Банка, после которых по этой ссылке оплатить уже нельзя. */
const PAY_DEAD = new Set(['INIT_ERROR', 'REJECTED', 'AUTH_FAIL', 'CANCELED', 'DEADLINE_EXPIRED', 'REVERSED', 'REFUNDED', 'PARTIAL_REFUNDED']);
const PAY_REFUND = new Set(['REFUNDED', 'PARTIAL_REFUNDED', 'REVERSED']);
const PAY_FINAL = new Set(['CONFIRMED', ...PAY_REFUND]);
const PAY_IN_PROGRESS = new Set(['AUTHORIZING', '3DS_CHECKING', '3DS_CHECKED', 'AUTHORIZED', 'CONFIRMING']);

function createBookingService({ db, config, settings, tbank, mailer, notifier = null, live, log }) {
  const busy = new Set(); // брони, которые сейчас обрабатываются асинхронно (защита от гонок)

  /* ================= чтение ================= */
  const film = (id) => db.get('SELECT * FROM films WHERE id = ?', id);
  const session = (id) => db.get('SELECT * FROM sessions WHERE id = ?', id);
  const booking = (id) => db.get('SELECT * FROM bookings WHERE id = ?', id);
  const payment = (id) => (id ? db.get('SELECT * FROM payments WHERE id = ?', id) : null);
  const bookingByPublic = (pid) => (typeof pid === 'string' && pid.length <= 64 ? db.get('SELECT * FROM bookings WHERE public_id = ?', pid) : null);

  function prices() {
    const p = {};
    for (const r of db.all('SELECT table_no, price FROM table_prices')) p[r.table_no] = r.price;
    return p;
  }
  const takenTables = (sessionId) => db.all('SELECT table_no FROM locks WHERE session_id = ? ORDER BY table_no', sessionId).map((r) => r.table_no);
  function freeSeats(sessionId) {
    const taken = new Set(takenTables(sessionId));
    return TABLES.filter((t) => !taken.has(t.id)).reduce((a, t) => a + t.seats, 0);
  }
  const closeMs = () => settings.get('bookingCloseMinutes') * 60000;
  const isOpen = (s, f, now = Date.now()) => !!(s && f && s.status === 'active' && f.show === 1 && s.starts_at - closeMs() > now);
  const posterUrl = (f) => (f.poster ? `${config.publicUrl}/uploads/${f.poster}` : null);
  const bookingPageFor = (filmId) => `${config.bookingPageUrl}${config.bookingPageUrl.includes('?') ? '&' : '?'}film=${encodeURIComponent(filmId)}`;
  const ticketUrl = (b) => `${config.publicUrl}/ticket/${b.public_id}`;
  function ctx(b) {
    const s = session(b.session_id);
    return { booking: b, session: s, film: film(s.film_id), venue: config.venue, ticketUrl: ticketUrl(b) };
  }
  function logPayment(bookingId, kind, body) {
    try { db.run('INSERT INTO payment_log (at, booking_id, kind, body) VALUES (?, ?, ?, ?)', Date.now(), bookingId || null, kind, JSON.stringify(body).slice(0, 8000)); } catch (e) { log.error('payment_log', e.message); }
  }

  /* ================= публичные данные для сайта ================= */
  function publicFilm(f) {
    return { id: f.id, title: f.title, year: f.year, genre: f.genre, country: f.country, duration: f.duration, age: f.age, description: f.description, poster: posterUrl(f) };
  }
  function openSessions(filmId) {
    return db.all("SELECT * FROM sessions WHERE film_id = ? AND status = 'active' AND starts_at > ? ORDER BY starts_at, id", filmId, Date.now() + closeMs());
  }

  function afisha() {
    const films = db.all('SELECT * FROM films WHERE show = 1');
    const out = films.map((f) => {
      const ss = openSessions(f.id);
      const next = ss.find((s) => freeSeats(s.id) > 0) || ss[0] || null;
      return { ...publicFilm(f), description: undefined, sessions: ss.length, next: next ? { date: next.date, time: next.time, label: U.sessionShort(next), startsAt: next.starts_at } : null, createdAt: f.created_at };
    });
    out.sort((a, b) => {
      if (a.next && b.next) return a.next.startsAt - b.next.startsAt;
      if (a.next) return -1;
      if (b.next) return 1;
      return b.createdAt - a.createdAt;
    });
    return out.map(({ createdAt, ...x }) => x);
  }

  /** Блок «Ближайшие кинопоказы»: по одному ближайшему сеансу каждого фильма, с ценой и свободными местами. */
  function upcoming() {
    const minPrice = Math.min(...Object.values(prices()));
    const out = [];
    for (const f of db.all('SELECT * FROM films WHERE show = 1')) {
      const ss = openSessions(f.id);
      const s = ss.find((x) => freeSeats(x.id) > 0) || ss[0];
      if (!s) continue;
      const free = freeSeats(s.id);
      out.push({ id: f.id, title: f.title, poster: posterUrl(f), sessionId: s.id, date: s.date, time: s.time, weekday: U.weekday(s.date), dateLabel: U.dateLabel(s.date), startsAt: s.starts_at, freeSeats: free, minPrice });
    }
    return out.sort((a, b) => a.startsAt - b.startsAt);
  }

  function filmState(filmId) {
    let f = filmId ? db.get('SELECT * FROM films WHERE id = ? AND show = 1', String(filmId)) : null;
    let fallback = false;
    if (!f) {
      const first = afisha().find((x) => x.sessions) || null;
      f = first ? film(first.id) : null;
      fallback = !!filmId;
    }
    const pr = prices();
    const minPrice = Math.min(...Object.values(pr));
    const base = {
      hall: HALL, prices: pr, minPrice,
      settings: { holdMinutes: settings.get('holdMinutes') },
      policy: config.policy, venue: { place: config.venue.place, address: config.venue.address, city: config.venue.city },
      captchaKey: config.captcha.clientKey || '', metrikaId: config.metrikaId || '',
    };
    if (!f) return { film: null, sessions: [], notFound: !!filmId, ...base };
    const sessions = openSessions(f.id).map((s) => {
      const taken = takenTables(s.id);
      const takenSet = new Set(taken);
      return { id: s.id, date: s.date, time: s.time, weekday: U.weekday(s.date), dateLabel: U.dateLabel(s.date), taken, freeSeats: TABLES.filter((t) => !takenSet.has(t.id)).reduce((a, t) => a + t.seats, 0) };
    });
    return { film: publicFilm(f), sessions, notFound: fallback, ...base };
  }

  /* ================= цена и промокоды ================= */
  function normalizeTables(arr) {
    if (!Array.isArray(arr) || !arr.length) throw new HttpError(400, 'TABLES', 'Выберите хотя бы один стол');
    const set = new Set();
    for (const v of arr) {
      const n = Number(v);
      if (!Number.isInteger(n) || !TABLE_BY_ID.has(n)) throw new HttpError(400, 'TABLES', 'Неизвестный стол');
      set.add(n);
    }
    return [...set].sort((a, b) => a - b);
  }
  const normPromo = (code) => String(code || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 40);

  function findPromo(code) {
    const c = normPromo(code);
    if (!c) return { error: 'Введите код' };
    const p = db.get('SELECT * FROM promos WHERE code = ? AND active = 1', c);
    if (!p) return { error: 'Такого кода нет' };
    const reserved = db.get("SELECT COUNT(*) AS n FROM bookings WHERE promo_code = ? AND status = 'pending'", c).n;
    if (p.uses + reserved >= p.max_uses) return { error: p.kind === 'rub' ? 'Сертификат уже использован' : 'Промокод больше не действует' };
    return { promo: p };
  }
  const discountFor = (p, base) => (p.kind === 'pct' ? Math.round((base * Math.min(100, p.value)) / 100) : Math.min(p.value, base));

  function priceItems(tables) {
    const pr = prices();
    return tables.map((no) => ({ table: no, seats: TABLE_BY_ID.get(no).seats, price: pr[no] * TABLE_BY_ID.get(no).seats }));
  }

  function quote({ sessionId, tables, promo }) {
    const s = session(Number(sessionId));
    if (!s) throw new HttpError(404, 'SESSION', 'Сеанс не найден');
    const t = normalizeTables(tables);
    const base = priceItems(t).reduce((a, i) => a + i.price, 0);
    const r = findPromo(promo);
    if (!r.promo) return { ok: false, base, discount: 0, amount: base, message: r.error };
    const discount = discountFor(r.promo, base);
    return {
      ok: true, base, discount, amount: base - discount,
      promo: { code: r.promo.code, kind: r.promo.kind, value: r.promo.value },
      message: r.promo.kind === 'pct' ? `Скидка ${r.promo.value}% применена` : `Сертификат на ${U.fmtRub(r.promo.value)} применён`,
    };
  }

  function validateGuest(i) {
    const errors = {};
    const first = U.cleanText(i.firstName, 60);
    const last = U.cleanText(i.lastName, 60);
    const email = U.cleanText(i.email, 120).toLowerCase();
    const phone = U.normPhone(i.phone);
    if (!first) errors.firstName = 'Укажите имя';
    if (!last) errors.lastName = 'Укажите фамилию';
    if (!U.isEmail(email)) errors.email = 'Проверьте e-mail';
    if (!phone) errors.phone = 'Проверьте номер телефона';
    if (i.agree !== true) errors.agree = 'Нужно согласие с условиями';
    if (Object.keys(errors).length) throw new HttpError(400, 'VALIDATION', 'Проверьте поля формы', { fields: errors });
    return { first, last, email, phone, wishes: U.cleanMultiline(i.wishes, 500), newsletter: i.newsletter === true ? 1 : 0 };
  }

  /* ================= чек 54-ФЗ ================= */
  function receipt(b, s, f) {
    const items = JSON.parse(b.items);
    const totalKop = b.amount * 100;
    const baseKop = items.reduce((a, i) => a + i.price * 100, 0);
    let left = totalKop;
    const ffd12 = config.tbank.ffd === '1.2';
    const Items = items.map((it, idx) => {
      const amt = idx === items.length - 1 ? left : Math.round((it.price * 100 * totalKop) / baseKop);
      left -= amt;
      const item = {
        Name: `Киноужин «${f.title}», ${U.sessionShort(s)}, стол ${it.table} (${it.seats} ${U.plural(it.seats, 'место', 'места', 'мест')})`.slice(0, 128),
        Price: amt, Quantity: 1, Amount: amt, Tax: config.tbank.tax, PaymentMethod: 'full_prepayment', PaymentObject: 'service',
      };
      if (ffd12) item.MeasurementUnit = 'шт';
      return item;
    });
    const r = { Email: b.email, Phone: b.phone, Taxation: config.tbank.taxation, Items };
    if (ffd12) r.FfdVersion = '1.2';
    return r;
  }

  /* ================= временная бронь и оплата ================= */
  async function createHold(input, ip) {
    const now = Date.now();
    const s = session(Number(input.sessionId));
    const f = s ? film(s.film_id) : null;
    if (!isOpen(s, f, now)) throw new HttpError(409, 'CLOSED', 'Бронирование на этот сеанс уже закрыто');
    const tables = normalizeTables(input.tables);
    const guest = validateGuest(input);

    // не даём занимать зал бесконечными «висящими» бронями
    const activeByIp = ip ? db.get("SELECT COUNT(*) AS n FROM bookings WHERE status = 'pending' AND ip = ?", ip).n : 0;
    const activeByEmail = db.get("SELECT COUNT(*) AS n FROM bookings WHERE status = 'pending' AND email = ?", guest.email).n;
    if (activeByIp >= 3 || activeByEmail >= 2) throw new HttpError(429, 'TOO_MANY_HOLDS', 'У вас уже есть неоплаченные брони. Оплатите или отмените их, чтобы забронировать ещё.');

    const items = priceItems(tables);
    const base = items.reduce((a, i) => a + i.price, 0);
    let promo = null, discount = 0;
    if (input.promo && normPromo(input.promo)) {
      const r = findPromo(input.promo);
      if (!r.promo) throw new HttpError(400, 'PROMO', r.error, { fields: { promo: r.error } });
      promo = r.promo; discount = discountFor(promo, base);
    }
    const amount = base - discount;
    const seats = items.reduce((a, i) => a + i.seats, 0);
    const holdMs = settings.get('holdMinutes') * 60000;
    const expiresAt = Math.max(now + 3 * 60000, Math.min(now + holdMs, s.starts_at));

    let id;
    try {
      db.tx(() => {
        const taken = new Set(takenTables(s.id));
        const clash = tables.filter((t) => taken.has(t));
        if (clash.length) throw new HttpError(409, 'TAKEN', clash.length > 1 ? `Столы ${clash.join(', ')} только что заняли. Выберите, пожалуйста, другие.` : `Стол ${clash[0]} только что заняли. Выберите, пожалуйста, другой.`, { taken: [...taken] });
        if (promo && !findPromo(promo.code).promo) throw new HttpError(400, 'PROMO', 'Код только что использовали', { fields: { promo: 'Код только что использовали' } });
        let code;
        do { code = U.randomCode(8); } while (db.get('SELECT 1 AS x FROM bookings WHERE code = ?', code));
        id = db.run(`INSERT INTO bookings (public_id, code, session_id, tables, items, seats, first_name, last_name, email, phone, wishes, newsletter,
                       base_amount, discount, amount, promo_code, status, expires_at, ip, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        U.randomToken(18), code, s.id, JSON.stringify(tables), JSON.stringify(items), seats, guest.first, guest.last, guest.email, guest.phone, guest.wishes, guest.newsletter,
        base, discount, amount, promo ? promo.code : null, expiresAt, ip || null, now).id;
        for (const t of tables) db.run("INSERT INTO locks (session_id, table_no, kind, booking_id, created_at) VALUES (?, ?, 'booking', ?, ?)", s.id, t, id, now);
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (/constraint/i.test(e.message)) throw new HttpError(409, 'TAKEN', 'Этот стол только что заняли. Выберите, пожалуйста, другой.', { taken: takenTables(s.id) });
      throw e;
    }
    live.changed(s);
    const b = booking(id);

    if (amount === 0) { // всю сумму покрыл сертификат — оплата не нужна
      const payId = db.run("INSERT INTO payments (booking_id, order_id, amount, status, created_at, updated_at) VALUES (?, ?, 0, 'FREE', ?, ?)", id, `${b.code}-free`, now, now).id;
      db.run('UPDATE bookings SET payment_ref = ? WHERE id = ?', payId, id);
      onPaid(payment(payId), 0);
      return { publicId: b.public_id, status: 'paid', paymentUrl: null, expiresAt: null, amount: 0 };
    }

    busy.add(id);
    try {
      const pay = await startPayment(b);
      return { publicId: b.public_id, status: 'pending', paymentUrl: pay.url, expiresAt, amount };
    } catch (e) {
      log.error('payment init', e.message);
      release(id, 'failed');
      throw new HttpError(502, 'PAYMENT', 'Не удалось создать платёж. Попробуйте ещё раз через минуту.');
    } finally { busy.delete(id); }
  }

  async function startPayment(b) {
    const s = session(b.session_id), f = film(s.film_id);
    const attempt = db.get('SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?', b.id).n + 1;
    const orderId = `${b.code}-${attempt}`;
    const now = Date.now();
    const payId = db.run("INSERT INTO payments (booking_id, order_id, amount, status, created_at, updated_at) VALUES (?, ?, ?, 'INIT', ?, ?)", b.id, orderId, b.amount, now, now).id;
    db.run('UPDATE bookings SET payment_ref = ? WHERE id = ?', payId, b.id);
    const back = (k) => `${bookingPageFor(f.id)}&${k}=${encodeURIComponent(b.public_id)}`;
    let url, paymentId, status = 'NEW';
    if (config.paymentMode === 'mock') {
      url = `${config.publicUrl}/mock-pay/${b.public_id}`;
      paymentId = `mock-${orderId}`;
    } else {
      const params = {
        Amount: b.amount * 100,
        OrderId: orderId,
        Description: `Киноужин «${f.title}», ${U.sessionShort(s)}`.slice(0, 140),
        Language: 'ru',
        NotificationURL: `${config.publicUrl}/api/tbank/notify`,
        SuccessURL: back('igla_paid'),
        FailURL: back('igla_fail'),
        RedirectDueDate: U.isoMsk(b.expires_at),
      };
      if (config.tbank.receipt) params.Receipt = receipt(b, s, f);
      const res = await tbank.init(params);
      logPayment(b.id, 'init', { request: { ...params, Receipt: params.Receipt ? '[чек]' : undefined }, response: res });
      if (!res || !res.Success || !res.PaymentURL) {
        db.run("UPDATE payments SET status = 'INIT_ERROR', updated_at = ? WHERE id = ?", Date.now(), payId);
        throw new Error(`Init отклонён: ${res && res.ErrorCode} ${res && (res.Message || '')} ${res && (res.Details || '')}`.trim());
      }
      url = res.PaymentURL; paymentId = String(res.PaymentId); status = res.Status || 'NEW';
    }
    db.run('UPDATE payments SET payment_id = ?, url = ?, status = ?, updated_at = ? WHERE id = ?', paymentId, url, status, Date.now(), payId);
    return { url, paymentId };
  }

  /** Подтверждённая оплата (уведомление банка, проверка статуса или тестовая оплата). */
  function onPaid(payIn, amountKop) {
    const pay = payment(payIn.id) || payIn;
    const b = booking(pay.booking_id);
    if (!b) return 'missing';
    const now = Date.now();
    // платёж, который мы уже отменили или вернули, не может «оживить» бронь (запоздалое уведомление)
    if (['REFUNDED', 'PARTIAL_REFUNDED', 'REVERSED', 'CANCELED'].includes(pay.status)) {
      log.error('confirm for cancelled payment ignored', b.id, pay.id, pay.status);
      return 'ignored';
    }
    if (amountKop != null && Number(amountKop) !== pay.amount * 100) {
      log.error('amount mismatch', b.id, amountKop, pay.amount * 100);
      db.run("UPDATE payments SET status = 'AMOUNT_MISMATCH', updated_at = ? WHERE id = ?", now, pay.id);
      return 'mismatch';
    }
    if (pay.status !== 'FREE') db.run("UPDATE payments SET status = 'CONFIRMED', updated_at = ? WHERE id = ?", now, pay.id);

    let outcome;
    const tables = JSON.parse(b.tables);
    db.tx(() => {
      const cur = booking(b.id);
      if (cur.status === 'paid') { outcome = cur.payment_ref === pay.id ? 'already' : 'duplicate'; return; }
      if (cur.status !== 'pending') {
        // оплата пришла после окончания брони — пробуем вернуть столы
        const taken = new Set(takenTables(cur.session_id));
        if (tables.some((t) => taken.has(t))) {
          db.run("UPDATE bookings SET status = 'conflict', payment_ref = ? WHERE id = ?", pay.id, b.id);
          outcome = 'conflict';
          return;
        }
        for (const t of tables) db.run("INSERT INTO locks (session_id, table_no, kind, booking_id, created_at) VALUES (?, ?, 'booking', ?, ?)", cur.session_id, t, b.id, now);
      }
      db.run("UPDATE bookings SET status = 'paid', paid_at = ?, payment_ref = ?, expires_at = NULL, cancelled_at = NULL WHERE id = ?", now, pay.id, b.id);
      if (cur.promo_code) db.run('UPDATE promos SET uses = uses + 1 WHERE code = ?', cur.promo_code);
      outcome = 'paid';
    });

    if (outcome === 'paid') {
      live.changed(session(b.session_id));
      sendTicket(b.id).catch((e) => log.error('ticket', e.message));
      if (notifier) notifier.paid(ctx(booking(b.id))).catch((e) => log.error('notify', e.message));
    } else if (outcome === 'duplicate') {
      log.error('duplicate payment', b.id, pay.id);
      refundPayment(pay).catch((e) => log.error('refund duplicate', e.message));
    } else if (outcome === 'conflict') {
      log.error('late payment conflict', b.id);
      refundPayment(pay)
        .then((r) => {
          db.run('UPDATE bookings SET refund_status = ? WHERE id = ?', r.ok ? r.status : `ERROR: ${r.message}`, b.id);
          if (r.ok) return mailer.sendConflict(ctx(booking(b.id)));
          return null;
        })
        .catch((e) => log.error('conflict refund', e.message));
    }
    return outcome;
  }

  async function refundPayment(pay) {
    if (!pay) return { ok: false, message: 'нет платежа' };
    if (pay.status === 'FREE' || config.paymentMode === 'mock' || !pay.payment_id || pay.payment_id.startsWith('mock-')) {
      db.run("UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE id = ?", Date.now(), pay.id);
      return { ok: true, status: pay.status === 'FREE' ? 'FREE' : 'REFUNDED' };
    }
    const b = booking(pay.booking_id);
    const extra = {};
    if (config.tbank.receipt && b) { const s = session(b.session_id); extra.Receipt = receipt(b, s, film(s.film_id)); }
    const res = await tbank.cancel(pay.payment_id, extra);
    logPayment(pay.booking_id, 'cancel', res);
    if (!res || !res.Success) return { ok: false, message: (res && (res.Message || res.Details || res.ErrorCode)) || 'нет ответа банка' };
    db.run('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?', res.Status || 'REFUNDED', Date.now(), pay.id);
    return { ok: true, status: res.Status || 'REFUNDED' };
  }

  function release(id, status, extra = {}) {
    const b = booking(id);
    if (!b) return;
    db.tx(() => {
      db.run('DELETE FROM locks WHERE booking_id = ?', id);
      db.run('UPDATE bookings SET status = ?, expires_at = NULL, cancelled_at = COALESCE(?, cancelled_at), refund_status = COALESCE(?, refund_status) WHERE id = ?',
        status, extra.cancelledAt || null, extra.refundStatus || null, id);
    });
    live.changed(session(b.session_id));
  }

  /** Уведомление от Т-Банка. Возвращает true, если его можно подтвердить ответом «OK». */
  function handleNotification(body) {
    if (!tbank || !tbank.verifyNotification(body)) { log.error('tbank notify: bad token', body && body.OrderId); return false; }
    const pay = db.get('SELECT * FROM payments WHERE order_id = ?', String(body.OrderId || ''))
      || (body.PaymentId ? db.get('SELECT * FROM payments WHERE payment_id = ?', String(body.PaymentId)) : null);
    logPayment(pay ? pay.booking_id : null, 'notify', body);
    if (!pay) return true;
    if (body.PaymentId && !pay.payment_id) db.run('UPDATE payments SET payment_id = ? WHERE id = ?', String(body.PaymentId), pay.id);
    const st = String(body.Status || '');
    if (st === 'CONFIRMED') { onPaid(payment(pay.id), body.Amount); return true; }
    if (PAY_REFUND.has(st)) { onExternalRefund(payment(pay.id), st); return true; }
    if (!PAY_FINAL.has(pay.status)) db.run('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?', st || pay.status, Date.now(), pay.id);
    return true;
  }

  /** Возврат, сделанный в личном кабинете банка (или подтверждение нашего возврата). */
  function onExternalRefund(pay, st) {
    db.run('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?', st, Date.now(), pay.id);
    const b = booking(pay.booking_id);
    if (!b || b.status !== 'paid' || b.payment_ref !== pay.id) return;
    const tablesCount = JSON.parse(b.tables).length;
    release(b.id, 'cancelled', { cancelledAt: Date.now(), refundStatus: st });
    mailer.sendCancel({ ...ctx(booking(b.id)), refunded: true }).catch((e) => log.error('cancel mail', e.message));
    notifyWaitlist(b.session_id, tablesCount).catch((e) => log.error('waitlist', e.message));
  }

  /* ================= действия гостя ================= */
  function publicBooking(b) {
    const s = session(b.session_id), f = film(s.film_id);
    const pay = payment(b.payment_ref);
    return {
      status: b.status,
      paymentStatus: pay ? pay.status : null,
      paymentFailed: !!(pay && PAY_DEAD.has(pay.status) && b.status === 'pending'),
      expiresAt: b.status === 'pending' ? b.expires_at : null,
      film: { id: f.id, title: f.title },
      session: { id: s.id, date: s.date, time: s.time, label: U.sessionLabel(s) },
      tables: JSON.parse(b.tables), seats: b.seats, amount: b.amount,
      email: b.status === 'paid' ? b.email : undefined,
      ticketUrl: b.status === 'paid' ? ticketUrl(b) : undefined,
    };
  }

  async function payLink(publicId) {
    const b = bookingByPublic(publicId);
    if (!b) throw new HttpError(404, 'NOT_FOUND', 'Бронь не найдена');
    if (b.status !== 'pending' || b.expires_at < Date.now()) throw new HttpError(410, 'EXPIRED', 'Время брони истекло');
    const pay = payment(b.payment_ref);
    if (pay && pay.url && !PAY_DEAD.has(pay.status)) return pay.url;
    if (busy.has(b.id)) throw new HttpError(409, 'BUSY', 'Платёж уже создаётся, подождите пару секунд');
    busy.add(b.id);
    try { return (await startPayment(b)).url; }
    catch (e) { log.error('payment retry', e.message); throw new HttpError(502, 'PAYMENT', 'Не удалось создать платёж. Попробуйте ещё раз через минуту.'); }
    finally { busy.delete(b.id); }
  }

  async function abandon(publicId) {
    const b = bookingByPublic(publicId);
    if (!b) throw new HttpError(404, 'NOT_FOUND', 'Бронь не найдена');
    if (b.status !== 'pending') return publicBooking(b);
    await cancelOpenPayment(b);
    if (booking(b.id).status === 'pending') release(b.id, 'abandoned');
    return publicBooking(booking(b.id));
  }

  /** Закрывает неоплаченную форму оплаты в банке, чтобы по старой ссылке уже нельзя было заплатить. */
  async function cancelOpenPayment(b) {
    if (config.paymentMode !== 'tbank') return;
    const pay = payment(b.payment_ref);
    if (!pay || !pay.payment_id || PAY_DEAD.has(pay.status) || pay.status === 'CONFIRMED') return;
    try {
      const res = await tbank.cancel(pay.payment_id);
      logPayment(b.id, 'cancel-open', res);
      if (res && res.Success && res.Status) db.run('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?', res.Status, Date.now(), pay.id);
    } catch (e) { log.error('cancel open payment', e.message); }
  }

  /* ================= фоновые задачи ================= */
  async function expireDue() {
    const due = db.all("SELECT * FROM bookings WHERE status = 'pending' AND expires_at < ?", Date.now() - config.holdGraceMs);
    for (const b of due) {
      if (busy.has(b.id)) continue;
      busy.add(b.id);
      try { await expireOne(b); } catch (e) { log.error('expire', b.id, e.message); } finally { busy.delete(b.id); }
    }
  }

  /**
   * Истечение неоплаченной брони. Платёж в банке не отменяем: ссылка на оплату и так перестаёт работать
   * в момент RedirectDueDate (= конец брони), а отмена в момент, когда гость как раз платит, превратилась бы
   * в возврат денег. Если оплата всё-таки придёт позже — сработает логика «поздней оплаты» в onPaid.
   */
  async function expireOne(b) {
    const pay = payment(b.payment_ref);
    if (config.paymentMode === 'tbank' && pay && pay.payment_id) {
      let st = null;
      try { st = await tbank.getState(pay.payment_id); logPayment(b.id, 'getstate', st); } catch (e) { log.error('getstate', e.message); }
      if (!st && Date.now() < b.expires_at + 15 * 60000) return; // банк не ответил — проверим позже
      if (st && st.Success && st.Status === 'CONFIRMED') { onPaid(payment(pay.id), st.Amount); return; }
      if (st && st.Success && PAY_IN_PROGRESS.has(st.Status) && Date.now() < b.expires_at + 10 * 60000) return; // платёж ещё проходит
      if (st && st.Success && st.Status && !PAY_FINAL.has(pay.status)) db.run('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?', st.Status, Date.now(), pay.id);
    }
    if (booking(b.id).status === 'pending') release(b.id, 'expired');
  }

  async function sendTicket(id) {
    const b = booking(id);
    if (!b || b.status !== 'paid') return { ok: false };
    return mailer.sendTicket(ctx(b));
  }

  async function sendReminders() {
    if (!settings.get('reminderEnabled')) return 0;
    const now = Date.now();
    const m = U.msk(now);
    if (m.hh < 12) return 0;
    const tomorrow = U.addDays(m.date, 1);
    const rows = db.all(`SELECT b.id FROM bookings b JOIN sessions s ON s.id = b.session_id
                         WHERE b.status = 'paid' AND b.reminder_sent_at IS NULL AND s.date = ? AND s.status = 'active' AND b.paid_at < ?`, tomorrow, now - 3 * 3600 * 1000);
    let n = 0;
    for (const r of rows) {
      const upd = db.run('UPDATE bookings SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL', now, r.id);
      if (!upd.changes) continue;
      await mailer.sendReminder(ctx(booking(r.id)));
      n++;
    }
    return n;
  }

  async function notifyWaitlist(sessionId, count = 1) {
    if (!settings.get('waitlistEnabled')) return 0;
    const s = session(sessionId), f = s ? film(s.film_id) : null;
    if (!isOpen(s, f) || freeSeats(sessionId) === 0) return 0;
    const entries = db.all('SELECT * FROM waitlist WHERE session_id = ? AND notified_at IS NULL ORDER BY id LIMIT ?', sessionId, Math.max(1, count));
    for (const e of entries) {
      db.run('UPDATE waitlist SET notified_at = ? WHERE id = ?', Date.now(), e.id);
      await mailer.sendWaitlist({ entry: e, session: s, film: f, venue: config.venue, bookingUrl: bookingPageFor(f.id) });
    }
    return entries.length;
  }

  function addWaitlist(input) {
    const s = session(Number(input.sessionId));
    const f = s ? film(s.film_id) : null;
    if (!isOpen(s, f)) throw new HttpError(409, 'CLOSED', 'Этот сеанс уже недоступен');
    const email = U.cleanText(input.email, 120).toLowerCase();
    const name = U.cleanText(input.name, 60);
    if (!U.isEmail(email)) throw new HttpError(400, 'VALIDATION', 'Проверьте e-mail', { fields: { email: 'Проверьте e-mail' } });
    if (freeSeats(s.id) > 0) throw new HttpError(409, 'HAS_SEATS', 'На этот сеанс есть свободные столы — можно бронировать прямо сейчас');
    db.run('INSERT INTO waitlist (session_id, name, email, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, email) DO NOTHING', s.id, name, email, Date.now());
    return { ok: true };
  }

  /* ================= действия администратора ================= */
  async function adminCancel(id, { refund = true, notify = true } = {}) {
    const b = booking(Number(id));
    if (!b) throw new HttpError(404, 'NOT_FOUND', 'Бронь не найдена');
    if (busy.has(b.id)) throw new HttpError(409, 'BUSY', 'Бронь сейчас обрабатывается, повторите через несколько секунд');
    busy.add(b.id);
    try {
      if (b.status === 'pending') {
        await cancelOpenPayment(b);
        if (booking(b.id).status === 'pending') release(b.id, 'cancelled', { cancelledAt: Date.now() });
        return booking(b.id);
      }
      if (b.status !== 'paid') throw new HttpError(409, 'NOT_ACTIVE', 'Эта бронь уже не активна');
      let refundStatus = refund ? null : 'NO_REFUND';
      if (refund && b.amount > 0) {
        const r = await refundPayment(payment(b.payment_ref));
        if (!r.ok) throw new HttpError(502, 'REFUND', `Банк не принял возврат: ${r.message}. Бронь не отменена.`);
        refundStatus = r.status;
      }
      const tablesCount = JSON.parse(b.tables).length;
      release(b.id, 'cancelled', { cancelledAt: Date.now(), refundStatus });
      if (notify) mailer.sendCancel({ ...ctx(booking(b.id)), refunded: !!refund && b.amount > 0 }).catch((e) => log.error('cancel mail', e.message));
      notifyWaitlist(b.session_id, tablesCount).catch((e) => log.error('waitlist', e.message));
      return booking(b.id);
    } finally { busy.delete(b.id); }
  }

  function closeTable(sessionId, tableNo, note) {
    const s = session(Number(sessionId));
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'Сеанс не найден');
    const t = Number(tableNo);
    if (!TABLE_BY_ID.has(t)) throw new HttpError(400, 'TABLES', 'Неизвестный стол');
    try {
      db.run("INSERT INTO locks (session_id, table_no, kind, booking_id, note, created_at) VALUES (?, ?, 'manual', NULL, ?, ?)", s.id, t, U.cleanText(note, 120), Date.now());
    } catch (e) {
      if (/constraint/i.test(e.message)) throw new HttpError(409, 'TAKEN', 'Этот стол уже занят');
      throw e;
    }
    live.changed(s);
  }

  async function openTable(sessionId, tableNo) {
    const s = session(Number(sessionId));
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'Сеанс не найден');
    const r = db.run("DELETE FROM locks WHERE session_id = ? AND table_no = ? AND kind = 'manual'", s.id, Number(tableNo));
    if (!r.changes) throw new HttpError(409, 'NOT_MANUAL', 'Стол занят бронью гостя — отмените бронь во вкладке «Брони»');
    live.changed(s);
    await notifyWaitlist(s.id, 1).catch((e) => log.error('waitlist', e.message));
  }

  function checkIn(rawCode, { force = false } = {}) {
    const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    if (!code) return { result: 'not_found' };
    const b = db.get('SELECT * FROM bookings WHERE code = ?', code);
    if (!b) return { result: 'not_found', code };
    const s = session(b.session_id), f = film(s.film_id);
    const info = { id: b.id, code: b.code, name: `${b.first_name} ${b.last_name}`, tables: JSON.parse(b.tables), seats: b.seats, wishes: b.wishes, film: f.title, session: U.sessionLabel(s), sessionId: s.id, date: s.date };
    if (b.status !== 'paid') return { result: 'cancelled', booking: info };
    if (b.checked_in_at) return { result: 'already', at: b.checked_in_at, booking: info };
    if (s.date !== U.msk().date && !force) return { result: 'wrong_day', booking: info };
    const now = Date.now();
    db.run('UPDATE bookings SET checked_in_at = ? WHERE id = ? AND checked_in_at IS NULL', now, b.id);
    return { result: 'ok', at: now, booking: info };
  }

  return {
    film, session, booking, payment, bookingByPublic, prices, takenTables, freeSeats, isOpen, publicFilm, afisha, upcoming, filmState,
    quote, findPromo, normPromo, createHold, startPayment, onPaid, refundPayment, release, handleNotification,
    publicBooking, payLink, abandon, expireDue, sendTicket, sendReminders, notifyWaitlist, addWaitlist,
    adminCancel, closeTable, openTable, checkIn, bookingPageFor, ticketUrl, ctx, busy,
    broadcastFilm: (filmId) => live.broadcast('change', { film: filmId }),
    broadcastSession: (id) => live.changed(session(id)),
    broadcastAll: () => live.broadcast('change', { all: true }),
    mailTemplates: mailer.templates,
    qrPng: (code) => mailer.qrPng(code),
  };
}

module.exports = { createBookingService, PAY_DEAD };
