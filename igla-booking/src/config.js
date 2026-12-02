'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Простейший загрузчик .env (без зависимостей). Переменные окружения имеют приоритет. */
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

function buildConfig(overrides = {}) {
  const E = { ...process.env, ...overrides };
  const get = (k, d) => (E[k] !== undefined && E[k] !== '' ? String(E[k]) : d);
  const bool = (k, d) => { const v = get(k); return v === undefined ? d : /^(1|true|yes|on)$/i.test(v); };
  const int = (k, d) => { const v = parseInt(get(k), 10); return Number.isFinite(v) ? v : d; };

  const port = int('PORT', 3000);
  const publicUrl = get('PUBLIC_URL', `http://localhost:${port}`).replace(/\/+$/, '');
  const devPages = bool('DEV_PAGES', false);
  const config = {
    port,
    host: get('HOST', '127.0.0.1'),
    publicUrl,
    // Страница бронирования на Тильде (куда ведут кнопки афиши и куда банк возвращает после оплаты)
    bookingPageUrl: get('BOOKING_PAGE_URL', devPages ? `${publicUrl}/dev/booking` : `${publicUrl}/dev/booking`).replace(/\/+$/, ''),
    siteUrl: get('SITE_URL', devPages ? `${publicUrl}/dev/site` : publicUrl).replace(/\/+$/, ''),
    allowedOrigins: get('ALLOWED_ORIGINS', '*').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
    dataDir: path.resolve(get('DATA_DIR', path.join(__dirname, '..', 'data'))),
    trustProxy: bool('TRUST_PROXY', false),
    devPages,
    adminPassword: get('ADMIN_PASSWORD', ''),
    paymentMode: get('PAYMENT_MODE', 'mock'), // mock | tbank
    tbank: {
      terminalKey: get('TBANK_TERMINAL_KEY', ''),
      password: get('TBANK_PASSWORD', ''),
      apiUrl: get('TBANK_API_URL', 'https://securepay.tinkoff.ru/v2').replace(/\/+$/, ''),
      receipt: bool('TBANK_RECEIPT', true),
      taxation: get('TBANK_TAXATION', 'usn_income'),
      tax: get('TBANK_TAX', 'none'),
      ffd: get('TBANK_FFD', '1.05'),
    },
    mail: {
      transport: get('MAIL_TRANSPORT', 'file'), // smtp | file | none
      host: get('SMTP_HOST', ''),
      port: int('SMTP_PORT', 465),
      secure: bool('SMTP_SECURE', true),
      user: get('SMTP_USER', ''),
      pass: get('SMTP_PASS', ''),
      from: get('MAIL_FROM', 'ИГЛА · мастерская кино <no-reply@example.com>'),
      replyTo: get('MAIL_REPLY_TO', ''),
    },
    venue: {
      brand: get('BRAND_NAME', 'ИГЛА · мастерская кино'),
      place: get('VENUE_PLACE', 'Культурно-деловое пространство «Место»'),
      address: get('VENUE_ADDRESS', 'ул. Восточная, 4к1с10'),
      city: get('VENUE_CITY', 'Москва'),
      howToGetUrl: get('HOW_TO_GET_URL', ''),
      phone: get('VENUE_PHONE', ''),
      legal: get('LEGAL_INFO', ''),
    },
    policy: {
      agreementUrl: get('POLICY_AGREEMENT_URL', ''),
      consentUrl: get('POLICY_CONSENT_URL', ''),
      privacyUrl: get('POLICY_PRIVACY_URL', ''),
    },
    captcha: {
      clientKey: get('SMARTCAPTCHA_CLIENT_KEY', ''),
      serverKey: get('SMARTCAPTCHA_SERVER_KEY', ''),
      validateUrl: get('SMARTCAPTCHA_VALIDATE_URL', 'https://smartcaptcha.yandexcloud.net/validate'),
    },
    metrikaId: get('METRIKA_ID', ''),
    seedDemo: bool('SEED_DEMO', false),
    holdGraceMs: int('HOLD_GRACE_SECONDS', 120) * 1000,
    jobsIntervalMs: int('JOBS_INTERVAL_SECONDS', 20) * 1000,
    logLevel: get('LOG_LEVEL', 'info'),
  };
  config.secureCookies = config.publicUrl.startsWith('https://');
  config.bookingPageExplicit = !!get('BOOKING_PAGE_URL');
  return config;
}

function validateConfig(c) {
  const problems = [];
  if (!['mock', 'tbank'].includes(c.paymentMode)) problems.push('PAYMENT_MODE должен быть mock или tbank');
  if (c.paymentMode === 'tbank' && (!c.tbank.terminalKey || !c.tbank.password)) problems.push('Для PAYMENT_MODE=tbank нужны TBANK_TERMINAL_KEY и TBANK_PASSWORD');
  if (!['smtp', 'file', 'none'].includes(c.mail.transport)) problems.push('MAIL_TRANSPORT должен быть smtp, file или none');
  if (c.mail.transport === 'smtp' && !c.mail.host) problems.push('Для MAIL_TRANSPORT=smtp нужен SMTP_HOST');
  if (c.paymentMode === 'tbank' && !c.publicUrl.startsWith('https://')) problems.push('Для реальной оплаты PUBLIC_URL должен начинаться с https://');
  if (c.paymentMode === 'tbank' && !c.bookingPageExplicit) problems.push('Укажите BOOKING_PAGE_URL — адрес страницы бронирования на Тильде (туда банк вернёт гостя после оплаты)');
  return problems;
}

module.exports = { loadDotEnv, buildConfig, validateConfig };
