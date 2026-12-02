'use strict';
/**
 * Сквозная проверка в настоящем браузере (Playwright + Chromium):
 *   node test/e2e.js [папка-для-скриншотов]
 * Запускает сервер в тестовом режиме оплаты, проходит путь гостя и администратора.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const { buildConfig } = require('../src/config');
const { createApp } = require('../src/app');

const SHOTS = process.argv[2] || path.join(os.tmpdir(), 'igla-e2e-shots');
const PORT = 4571;
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(SHOTS, { recursive: true });

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); steps.push(`✓ ${name} (${Date.now() - t0} мс)`); console.log(`✓ ${name}`); }
  catch (e) { steps.push(`✗ ${name}: ${e.message}`); console.log(`✗ ${name}\n  ${e.stack}`); throw e; }
};

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'igla-e2e-'));
  const config = buildConfig({ PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: BASE, PAYMENT_MODE: 'mock', MAIL_TRANSPORT: 'file', DEV_PAGES: '1', SEED_DEMO: '1', ADMIN_PASSWORD: 'admin-pass-123', LOG_LEVEL: 'silent', POLICY_PRIVACY_URL: 'https://example.com/privacy' });
  const app = createApp(config);
  await app.listen();
  app.startJobs();

  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    // 401 при вводе неверного пароля — ожидаемый ответ сервера, а не ошибка страницы
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|captcha|status of 401/i.test(m.text())) errors.push(`${label} console: ${m.text()}`); });
  };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'ru-RU' });
  const page = await ctx.newPage();
  watch(page, 'guest');
  const shot = (name, target) => (target || page).screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false });

  try {
    await step('афиша на главной рисует фильмы из админки', async () => {
      await page.goto(`${BASE}/dev/site`);
      await page.locator('[data-igla="afisha"] .card').first().waitFor();
      assert.equal(await page.locator('[data-igla="afisha"] .card').count(), 4);
      assert.equal(await page.locator('[data-igla="afisha"] .card.soon').count(), 1, 'фильм без сеансов — «Нет ближайших показов»');
      await page.locator('[data-igla="afisha"]').scrollIntoViewIfNeeded();
      await shot('01-afisha');
    });

    await step('кнопка «Забронировать» ведёт на страницу брони нужного фильма', async () => {
      await page.locator('[data-igla="afisha"] .go').first().click();
      await page.waitForURL(/\/dev\/booking\?film=lalaland/);
      await page.locator('[data-igla="booking"] .sess').first().waitFor();
      assert.equal(await page.locator('[data-igla="booking"] h1').textContent(), 'Ла-Ла Ленд');
      assert.equal(await page.locator('[data-igla="booking"] .sess').count(), 6);
    });

    await step('выбор стола, подсказка с ценой и сумма', async () => {
      const t1 = page.locator('[data-igla="booking"] .tbl').nth(0);
      await t1.hover();
      await t1.click();
      assert.match(await page.locator('[data-igla="booking"] .sum').textContent(), /25\s500/);
      await page.locator('[data-igla="booking"] .tbl').nth(4).click();
      assert.match(await page.locator('[data-igla="booking"] .sum').textContent(), /42\s500/);
      await page.locator('[data-igla="booking"] .tbl').nth(4).click(); // снять выбор
      assert.match(await page.locator('[data-igla="booking"] .sum').textContent(), /25\s500/);
      await page.locator('[data-igla="booking"] .hall').scrollIntoViewIfNeeded();
      await shot('02-booking-hall');
    });

    await step('форма: кнопка неактивна до заполнения, маска телефона', async () => {
      const B = page.locator('[data-igla="booking"]');
      assert.equal(await B.locator('.pay').isDisabled(), true);
      await B.locator('input[name=firstName]').fill('Анна');
      await B.locator('input[name=lastName]').fill('Петрова');
      await B.locator('input[name=email]').fill('anna@example.com');
      await B.locator('input[name=phone]').fill('89991234567');
      assert.equal(await B.locator('input[name=phone]').inputValue(), '+7 (999) 123-45-67');
      await B.locator('textarea[name=wishes]').fill('Аллергия на орехи');
      assert.equal(await B.locator('.pay').isDisabled(), true, 'без согласия нельзя');
      await B.locator('input[name=agree]').check();
      assert.equal(await B.locator('.pay').isDisabled(), false);
      assert.equal(await B.locator('a[href="https://example.com/privacy"]').count(), 1, 'ссылка на политику');
    });

    let firstPid;
    await step('оплата: бронь закрепляется, переход на страницу оплаты, возврат и «До встречи!»', async () => {
      await page.locator('[data-igla="booking"] .pay').click();
      await page.locator('[data-igla-overlay] .timer').waitFor();
      await shot('03-hold-modal');
      await page.waitForURL(/\/mock-pay\//, { timeout: 10000 });
      firstPid = page.url().split('/mock-pay/')[1];
      await shot('04-mock-pay');
      await page.locator('button:has-text("Оплатить (тест)")').click();
      await page.waitForURL(/\/dev\/booking\?film=lalaland/);
      await page.locator('[data-igla-overlay] h3:has-text("До встречи")').waitFor({ timeout: 15000 });
      assert.ok(!page.url().includes('igla_paid'), 'служебный параметр убран из адреса');
      await shot('05-success');
      const ticketHref = await page.locator('[data-igla-overlay] a:has-text("Открыть билет")').getAttribute('href');
      const tp = await ctx.newPage();
      await tp.goto(ticketHref);
      await tp.locator('.qr').waitFor();
      await shot('06-ticket', tp);
      await tp.close();
      await page.locator('[data-igla-overlay] .back').click();
      // стол стал занятым
      assert.match(await page.locator('[data-igla="booking"] .tbl').nth(0).getAttribute('class'), /busy/);
      const mails = fs.readdirSync(path.join(dataDir, 'outbox')).filter((f) => f.includes('-ticket-anna@example.com') && f.endsWith('.html'));
      assert.equal(mails.length, 1, 'письмо с билетом');
      fs.copyFileSync(path.join(dataDir, 'outbox', mails[0]), path.join(SHOTS, 'ticket-email.html'));
    });

    await step('две вкладки: бронь в одной сразу видна в другой', async () => {
      const p2 = await ctx.newPage(); watch(p2, 'guest2');
      await p2.goto(`${BASE}/dev/booking?film=lalaland`);
      await p2.locator('[data-igla="booking"] .tbl').first().waitFor();
      await p2.locator('[data-igla="booking"] .tbl').nth(12).click(); // гость 2 выбрал стол 13
      const r = await fetch(`${BASE}/api/bookings`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': '9.9.9.9' }, body: JSON.stringify({ sessionId: (await (await fetch(`${BASE}/api/film?id=lalaland`)).json()).sessions[0].id, tables: [13], firstName: 'Борис', lastName: 'Иванов', email: 'boris@example.com', phone: '+79990000000', agree: true }) });
      assert.equal(r.status, 200);
      await p2.locator('[data-igla-overlay] .toast:has-text("только что заняли")').waitFor({ timeout: 8000 });
      assert.match(await p2.locator('[data-igla="booking"] .tbl').nth(12).getAttribute('class'), /busy/);
      assert.match(await p2.locator('[data-igla="booking"] .sum').textContent(), /^0/);
      await shot('07-live-update', p2);
      await p2.close();
    });

    await step('отказ банка → «Попробовать ещё раз» → оплата проходит', async () => {
      await page.goto(`${BASE}/dev/booking?film=lalaland`);
      const B = page.locator('[data-igla="booking"]');
      await B.locator('.tbl').nth(1).click();
      await B.locator('input[name=firstName]').fill('Олег'); await B.locator('input[name=lastName]').fill('Смирнов');
      await B.locator('input[name=email]').fill('oleg@example.com'); await B.locator('input[name=phone]').fill('+7 916 000-11-22');
      await B.locator('input[name=agree]').check();
      await B.locator('.pay').click();
      await page.waitForURL(/\/mock-pay\//, { timeout: 10000 });
      await page.locator('button:has-text("Отказ банка")').click();
      await page.locator('[data-igla-overlay] h3:has-text("Оплата не прошла")').waitFor({ timeout: 10000 });
      await shot('08-payment-failed');
      await page.locator('[data-igla-overlay] .retry').click();
      await page.waitForURL(/\/mock-pay\//, { timeout: 10000 });
      await page.locator('button:has-text("Оплатить (тест)")').click();
      await page.locator('[data-igla-overlay] h3:has-text("До встречи")').waitFor({ timeout: 15000 });
    });

    await step('вернулся со страницы оплаты «Назад» → видит свою бронь с таймером → отменяет', async () => {
      await page.goto(`${BASE}/dev/booking?film=lalaland`);
      const B = page.locator('[data-igla="booking"]');
      await B.locator('.tbl').nth(2).click();
      await B.locator('input[name=firstName]').fill('Ирина'); await B.locator('input[name=lastName]').fill('Котова');
      await B.locator('input[name=email]').fill('irina@example.com'); await B.locator('input[name=phone]').fill('+79035556677');
      await B.locator('input[name=agree]').check();
      await B.locator('.pay').click();
      await page.waitForURL(/\/mock-pay\//, { timeout: 10000 });
      await page.goBack();
      await page.locator('[data-igla-overlay] h3:has-text("неоплаченная бронь")').waitFor({ timeout: 10000 });
      await shot('09-pending-resume');
      await page.locator('[data-igla-overlay] .cancel').click();
      await page.waitForTimeout(800);
      assert.doesNotMatch(await B.locator('.tbl').nth(2).getAttribute('class'), /busy/, 'стол снова свободен');
    });

    // ---------- админка ----------
    const admin = await ctx.newPage(); watch(admin, 'admin');
    await step('вход в админку', async () => {
      await admin.goto(`${BASE}/admin`);
      await admin.locator('#loginPass').fill('неверный');
      await admin.locator('#loginForm button').click();
      await admin.locator('#loginErr:has-text("Неверный пароль")').waitFor();
      await admin.locator('#loginPass').fill('admin-pass-123');
      await admin.locator('#loginForm button').click();
      await admin.locator('#filmTbl tr[data-f]').first().waitFor();
      await shot('10-admin-films', admin);
    });

    await step('новый фильм с постером появляется в афише', async () => {
      await admin.locator('#filmNew').click();
      const f = admin.locator('#filmForm');
      await f.locator('[name=title]').fill('Завтрак у Тиффани');
      await f.locator('[name=year]').fill('1961'); await f.locator('[name=genre]').fill('мелодрама');
      await f.locator('[name=country]').fill('США'); await f.locator('[name=duration]').fill('115');
      await f.locator('[name=age]').selectOption('12+');
      await f.locator('[name=description]').fill('Холли Голайтли мечтает о беззаботной жизни и завтракает у витрины ювелирного магазина.');
      await admin.locator('#ffPoster').setInputFiles(path.join(__dirname, 'fixtures', 'poster.png'));
      await admin.waitForTimeout(400);
      await shot('11-admin-film-form', admin);
      await admin.locator('#ffSave').click();
      await admin.locator('#filmTbl tr[data-f="zavtrak-u-tiffani"]').waitFor();
      // добавляем сеанс
      await admin.locator('#tabs [data-tab="sess"]').click();
      await admin.locator('#sessFilm').selectOption('zavtrak-u-tiffani');
      await admin.locator('#addSess').click();
      await admin.locator('#sessTbl tr[data-id]').first().waitFor();
      const site = await ctx.newPage(); watch(site, 'site2');
      await site.goto(`${BASE}/dev/site`);
      await site.locator('[data-igla="afisha"] .card').first().waitFor();
      const titles = await site.locator('[data-igla="afisha"] .title').allTextContents();
      assert.ok(titles.includes('Завтрак у Тиффани'), titles.join(','));
      const card = site.locator('[data-igla="afisha"] .card', { hasText: 'Завтрак у Тиффани' });
      assert.match(await card.locator('.poster').getAttribute('style'), /uploads/);
      assert.match(await card.locator('.meta').textContent(), /1961, мелодрама, США, 115 мин, 12\+/);
      await site.close();
    });

    await step('закрытие стола вручную сразу видно на сайте', async () => {
      await admin.locator('#tabs [data-tab="sess"]').click();
      await admin.locator('#sessFilm').selectOption('lalaland');
      const sid = await admin.locator('#manSid option').first().getAttribute('value');
      await admin.locator('#manSid').selectOption(sid);
      await admin.waitForTimeout(200);
      await admin.locator('#ahall .tbl.free').nth(0).click();
      await admin.locator('#lockNote').fill('Иванов, бронь по телефону');
      await admin.locator('#lc1').click();
      await admin.locator('#ahall .tbl.manual').first().waitFor();
      await shot('12-admin-sessions', admin);
    });

    await step('брони: список, отмена с возвратом', async () => {
      await admin.locator('#tabs [data-tab="book"]').click();
      await admin.locator('#bookTbl tr[data-id]').first().waitFor();
      await shot('13-admin-bookings', admin);
      const row = admin.locator('#bookTbl tr[data-id]', { hasText: 'Олег' });
      await row.locator('[data-cancel]').click();
      await admin.locator('#cc1').click();
      await admin.locator('#bookTbl tr[data-id]', { hasText: 'Олег' }).locator('.tag:has-text("Отменено")').waitFor();
    });

    await step('гости на вечер и вход по QR', async () => {
      await admin.locator('#tabs [data-tab="guests"]').click();
      await admin.locator('#guestTbl tr').nth(1).waitFor();
      await shot('14-admin-guests', admin);
      const code = app.db.get("SELECT code FROM bookings WHERE email = 'anna@example.com'").code;
      await admin.locator('#tabs [data-tab="door"]').click();
      await admin.locator('#scanIn').fill(code);
      await admin.locator('#scanBtn').click();
      await admin.locator('#scanRes.show').waitFor();
      const txt = await admin.locator('#scanRes').textContent();
      if (/другой день/.test(txt)) { await admin.locator('#forceIn').click(); await admin.locator('#scanRes.ok').waitFor(); }
      await shot('15-admin-door', admin);
      await admin.locator('#scanIn').fill(code);
      await admin.locator('#scanBtn').click();
      await admin.locator('#scanRes.bad:has-text("Уже прошёл")').waitFor();
    });

    await step('промокод из админки работает в форме', async () => {
      await admin.locator('#tabs [data-tab="promo"]').click();
      const pf = admin.locator('#promoForm');
      await pf.locator('[name=code]').fill('КИНО10'); await pf.locator('[name=value]').fill('10');
      await pf.locator('button[type=submit]').click();
      await admin.locator('#promoTbl tr[data-c="КИНО10"]').waitFor();
      await page.goto(`${BASE}/dev/booking?film=lalaland`);
      const B = page.locator('[data-igla="booking"]');
      await B.locator('.tbl').nth(5).click();
      await B.locator('input[name=promo]').fill('кино10');
      await B.locator('.apply').click();
      await B.locator('.pmsg.ok').waitFor();
      assert.match(await B.locator('.sum').textContent(), /17\s000.*15\s300/);
    });

    await step('лист ожидания на распроданный сеанс', async () => {
      const st = await (await fetch(`${BASE}/api/film?id=menu`)).json();
      const s = st.sessions[0];
      for (const t of st.hall.tables) if (!s.taken.includes(t.id)) app.svc.closeTable(s.id, t.id, 'тест');
      await page.goto(`${BASE}/dev/booking?film=menu`);
      const B = page.locator('[data-igla="booking"]');
      await B.locator('.sess.full').first().click();
      await page.locator('[data-igla-overlay] input[name=e]').fill('wait@example.com');
      await page.locator('[data-igla-overlay] .send').click();
      await page.locator('[data-igla-overlay] .toast:has-text("листе ожидания")').waitFor();
    });

    await step('аналитика и настройки открываются, пример письма загружается', async () => {
      await admin.locator('#tabs [data-tab="stats"]').click();
      await admin.locator('#kpis .kpi').first().waitFor();
      await shot('16-admin-stats', admin);
      await admin.locator('#tabs [data-tab="settings"]').click();
      await admin.locator('#mailLog li').first().waitFor();
      const frame = admin.frameLocator('#mailFrame');
      await frame.locator('text=Ваш билет на киноужин').waitFor();
      await shot('17-admin-settings', admin);
      assert.match(await admin.locator('#codeAfisha').inputValue(), /data-igla="afisha"/);
    });

    await step('телефон: страница брони без горизонтальной прокрутки, форма по центру', async () => {
      const m = await browser.newPage({ ...devices['iPhone 13'] }); watch(m, 'mobile');
      await m.goto(`${BASE}/dev/booking?film=lalaland`);
      await m.locator('[data-igla="booking"] .sess').first().waitFor();
      const overflow = await m.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, 'горизонтальная прокрутка: ' + overflow);
      await m.locator('[data-igla="booking"] .tbl').nth(3).tap();
      await m.locator('[data-igla="booking"] .hall').scrollIntoViewIfNeeded();
      await m.screenshot({ path: path.join(SHOTS, '18-mobile-hall.png') });
      await m.locator('[data-igla="booking"] form').scrollIntoViewIfNeeded();
      await m.screenshot({ path: path.join(SHOTS, '19-mobile-form.png') });
      await m.goto(`${BASE}/dev/site`);
      await m.locator('[data-igla="afisha"] .card').first().waitFor();
      await m.locator('[data-igla="afisha"]').scrollIntoViewIfNeeded();
      await m.screenshot({ path: path.join(SHOTS, '20-mobile-afisha.png') });
      const ov2 = await m.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(ov2 <= 0, 'афиша на телефоне: ' + ov2);
      await m.close();
    });

    await step('нет ошибок JavaScript ни на одной странице', async () => {
      assert.deepEqual(errors, []);
    });
  } finally {
    fs.writeFileSync(path.join(SHOTS, 'report.txt'), steps.join('\n') + '\n');
    await browser.close();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\nГотово: ${steps.length} шагов. Скриншоты: ${SHOTS}`);
})().catch((e) => { console.error(e); process.exit(1); });
