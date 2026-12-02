'use strict';
const QRCode = require('qrcode');
const U = require('./util');

const FONT_FACES = `
@font-face{font-family:"IglaKaisei";src:url(/fonts/KaiseiTokumin-Regular.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"IglaInter";src:url(/fonts/Inter-Regular.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"IglaInter";src:url(/fonts/Inter-Medium.woff2) format("woff2");font-weight:500;font-display:swap}
@font-face{font-family:"IglaInter";src:url(/fonts/Inter-Bold.woff2) format("woff2");font-weight:700;font-display:swap}`;

const BASE_CSS = `${FONT_FACES}
*{box-sizing:border-box}html,body{margin:0}
body{background:#f9f6f1;color:#1a1a1a;font-family:"IglaInter","Helvetica Neue",Arial,sans-serif;font-size:15px;line-height:1.45;-webkit-font-smoothing:antialiased}
.serif{font-family:"IglaKaisei",Georgia,serif;text-transform:uppercase;font-weight:400}
.logo{font-family:"IglaKaisei",Georgia,serif;line-height:1;text-decoration:none;color:inherit;display:inline-block}
.logo b{display:block;font-weight:400;font-size:30px;letter-spacing:.3em}.logo small{display:block;font-size:9px;letter-spacing:.26em;margin-top:3px}
.btn{display:inline-block;background:#1f2253;color:#fff;border:0;padding:15px 34px;font:inherit;font-size:13px;letter-spacing:.05em;text-transform:uppercase;text-decoration:none;cursor:pointer}
.btn.ghost{background:transparent;color:#1f2253;border:1px solid #1f2253}`;

const page = (title, body, extraCss = '', extraHead = '') => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${U.escapeHtml(title)}</title><style>${BASE_CSS}${extraCss}</style>${extraHead}</head><body>${body}</body></html>`;

/* ---------- страница билета ---------- */
async function ticketPage({ booking: b, session: s, film, venue, ticketUrl }) {
  const css = `.wrap{max-width:520px;margin:0 auto;padding:28px 16px 60px}.card{background:#fff;border:1.5px solid #1f2253;padding:26px 24px;margin-top:22px;text-align:center}
h1{font-size:24px;margin:16px 0 6px;letter-spacing:.03em;line-height:1.2}.meta{color:#555;font-size:14px}.qr{width:240px;height:240px;margin:18px auto 6px;display:block}
.code{font-size:22px;letter-spacing:.18em;font-weight:700;margin:6px 0 2px}.rows{text-align:left;margin-top:18px;border-top:1px solid #eee}.rows div{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #eee;font-size:14px}
.rows span{color:#8a8585}.rows b{text-align:right}.status{margin-top:22px;padding:16px;background:#fbe9e7;color:#b03a2e}.actions{margin-top:20px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
@media print{.actions{display:none}}`;
  if (b.status !== 'paid') {
    const text = b.status === 'pending' ? 'Бронь ещё не оплачена.' : 'Эта бронь отменена — билет недействителен.';
    return page('Билет', `<div class="wrap"><span class="logo"><b>ИГЛА</b><small>мастерская кино</small></span><div class="status">${text}</div></div>`, css);
  }
  const qr = await QRCode.toDataURL(b.code, { width: 480, margin: 1, color: { dark: '#1f2253', light: '#ffffff' } });
  const tables = JSON.parse(b.tables);
  const body = `<div class="wrap"><span class="logo"><b>ИГЛА</b><small>мастерская кино</small></span>
<div class="card"><div class="meta">Билет на киноужин</div><h1 class="serif">${U.escapeHtml(film.title)}</h1><div class="meta">${U.escapeHtml(U.sessionLabel(s))}</div>
<img class="qr" src="${qr}" alt="QR-код билета"><div class="code">${U.escapeHtml(b.code)}</div><div class="meta">Покажите QR-код на входе</div>
<div class="rows"><div><span>Гость</span><b>${U.escapeHtml(b.first_name)} ${U.escapeHtml(b.last_name)}</b></div>
<div><span>${tables.length > 1 ? 'Столы' : 'Стол'}</span><b>${tables.join(', ')} · ${b.seats} ${U.plural(b.seats, 'место', 'места', 'мест')}</b></div>
<div><span>Где</span><b>${U.escapeHtml(venue.place)}<br>${U.escapeHtml(venue.address)}</b></div></div></div>
<div class="actions"><a class="btn ghost" href="${U.escapeHtml(ticketUrl)}.ics">Добавить в календарь</a>${venue.howToGetUrl ? `<a class="btn ghost" href="${U.escapeHtml(venue.howToGetUrl)}">Как добраться</a>` : ''}</div></div>`;
  return page(`Билет — ${film.title}`, body, css);
}

function ticketIcs({ booking: b, session: s, film, venue, ticketUrl }, durationMin = 180) {
  const fmt = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (t) => String(t).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//IGLA//booking//RU', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
    `UID:${b.public_id}@igla`, `DTSTAMP:${fmt(Date.now())}`, `DTSTART:${fmt(s.starts_at)}`, `DTEND:${fmt(s.starts_at + durationMin * 60000)}`,
    `SUMMARY:${esc(`Киноужин «${film.title}»`)}`, `LOCATION:${esc(`${venue.place}, ${venue.address}`)}`,
    `DESCRIPTION:${esc(`Стол ${JSON.parse(b.tables).join(', ')}. Билет № ${b.code}. ${ticketUrl}`)}`,
    'BEGIN:VALARM', 'TRIGGER:-PT3H', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`Киноужин «${film.title}»`)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

/* ---------- тестовая оплата (PAYMENT_MODE=mock) ---------- */
function mockPayPage({ booking: b, session: s, film, pay }) {
  const css = `.wrap{max-width:460px;margin:0 auto;padding:30px 16px 60px}.box{background:#fff;border:1px solid #e3ddd2;padding:26px;margin-top:20px}
.warn{background:#fff4dc;color:#7a4e00;padding:12px 14px;font-size:13px;margin-top:20px}h1{font-size:20px;margin:0 0 6px}.sum{font-size:30px;margin:16px 0}
.timer{color:#555;font-size:13px}form{margin:0}.row{display:flex;gap:10px;margin-top:18px;flex-wrap:wrap}.row .btn{flex:1;text-align:center}`;
  const left = Math.max(0, b.expires_at - Date.now());
  return page('Тестовая оплата', `<div class="wrap"><span class="logo"><b>ИГЛА</b><small>мастерская кино</small></span>
<div class="warn"><b>Тестовый режим.</b> Здесь будет страница оплаты Т-Банка (карта или СБП). Деньги не списываются.</div>
<div class="box"><h1 class="serif">${U.escapeHtml(film.title)}</h1><div>${U.escapeHtml(U.sessionLabel(s))} · стол ${JSON.parse(b.tables).join(', ')}</div>
<div class="sum">${U.fmtRub(b.amount)}</div><div class="timer">Стол закреплён ещё <b id="t">—</b></div>
<div class="row"><form method="post"><input type="hidden" name="action" value="pay"><input type="hidden" name="pay" value="${pay.id}"><button class="btn" type="submit">Оплатить (тест)</button></form>
<form method="post"><input type="hidden" name="action" value="fail"><input type="hidden" name="pay" value="${pay.id}"><button class="btn ghost" type="submit">Отказ банка</button></form></div></div></div>
<script>(function(){var end=Date.now()+${left};function t(){var s=Math.max(0,Math.round((end-Date.now())/1000));document.getElementById('t').textContent=Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}t();setInterval(t,1000);})();</script>`, css);
}

/* ---------- страницы-имитации сайта на Тильде (DEV_PAGES=1) ---------- */
function devPage(kind, { bookingPath }) {
  const css = `header{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:26px 30px}nav{display:flex;gap:26px;font-size:14px}nav a{color:inherit}
.note{max-width:1100px;margin:0 auto;padding:10px 16px;font-size:12px;color:#8a8585;text-align:center;border:1px dashed #cfc8bb}
.hero{text-align:center;padding:70px 16px 30px}.hero h1{font-size:clamp(30px,6vw,64px);margin:0;letter-spacing:.02em}.hero p{max-width:640px;margin:18px auto 0;color:#555}
.how{max-width:1860px;margin:0 auto;padding:70px 30px}.how h2{font-size:clamp(26px,3.4vw,46px);margin:0 0 20px}.how ol{display:flex;gap:28px;flex-wrap:wrap;padding:0;margin:0;list-style:none;font-size:12px;text-transform:uppercase}
footer{background:#1f2253;color:#c9cbe6;padding:40px 30px;font-size:13px;margin-top:40px}
@media(max-width:860px){nav{display:none}header{padding:16px}}`;
  const header = `<header><a class="logo" href="/dev/site"><b>ИГЛА</b><small>мастерская кино</small></a><nav><a href="/dev/site#afisha">Афиша</a><a href="#">О проекте</a><a href="#">Как это работает</a><a href="#">Частные киноужины</a><a href="#">Контакты</a></nav><a class="btn" href="/dev/site">На главную</a></header>`;
  const note = `<div class="note">Это тестовая страница, имитирующая сайт на Тильде. Блоки ниже вставляются в Тильду так же — одним HTML-блоком T123.</div>`;
  const footer = `<footer>© ИГЛА · мастерская кино · тестовая страница</footer>`;
  const body = kind === 'site'
    ? `${header}${note}<section class="hero"><h1 class="serif">Киноужины в Москве</h1><p>Любимое кино и ужин, который повторяет блюда из фильма.</p></section>
<div id="afisha" data-igla="afisha" data-booking-url="${U.escapeHtml(bookingPath)}"></div>
<section class="how"><h2 class="serif">Как это работает</h2><ol><li>[01] Выберите фильм и дату</li><li>[02] Выберите удобный столик</li><li>[03] Оплатите и подтвердите бронирование</li><li>[04] Билеты придут на вашу почту после оплаты</li></ol></section>${footer}`
    : `${header}${note}<div data-igla="booking"></div>${footer}`;
  return page(kind === 'site' ? 'ИГЛА — киноужины' : 'Бронирование — ИГЛА', `${body}<script src="/widget.js" defer></script>`, css);
}

module.exports = { ticketPage, ticketIcs, mockPayPage, devPage, FONT_FACES };
