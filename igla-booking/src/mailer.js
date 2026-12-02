'use strict';
const fs = require('node:fs');
const path = require('node:path');
const nodemailer = require('nodemailer');
const QRCode = require('qrcode');
const U = require('./util');

const NAVY = '#1f2253';
const BG = '#f9f6f1';

function layout({ title, preheader, body, venue }) {
  const legal = venue.legal ? `<div style="margin-top:10px;color:#a09a92;font-size:11px;line-height:1.5">${U.escapeHtml(venue.legal)}</div>` : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${U.escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${BG};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${U.escapeHtml(preheader || '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};"><tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e6e0d6;">
<tr><td style="padding:26px 30px 6px;font-family:Georgia,'Times New Roman',serif;font-size:26px;letter-spacing:.3em;color:#1a1a1a;">ИГЛА<div style="font-size:10px;letter-spacing:.28em;margin-top:2px">мастерская кино</div></td></tr>
<tr><td style="padding:14px 30px 30px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;">${body}</td></tr>
<tr><td style="padding:16px 30px 22px;border-top:1px solid #eee7dc;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#8a8580;">
${U.escapeHtml(venue.place)}, ${U.escapeHtml(venue.address)}${venue.phone ? ' · ' + U.escapeHtml(venue.phone) : ''}${legal}</td></tr>
</table></td></tr></table></body></html>`;
}

const h1 = (t) => `<h1 style="margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-weight:400;font-size:22px;line-height:1.3;text-transform:uppercase;letter-spacing:.04em;color:#1a1a1a">${U.escapeHtml(t)}</h1>`;
const button = (href, text) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 6px"><tr><td style="background:${NAVY}"><a href="${U.escapeHtml(href)}" style="display:inline-block;padding:14px 28px;color:#ffffff;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:13px;letter-spacing:.06em;text-transform:uppercase">${U.escapeHtml(text)}</a></td></tr></table>`;
const row = (k, v) => `<tr><td style="padding:8px 0;border-bottom:1px solid #eee7dc;color:#8a8580;font-size:13px;width:38%;vertical-align:top">${U.escapeHtml(k)}</td><td style="padding:8px 0;border-bottom:1px solid #eee7dc;font-size:14px;font-weight:bold;text-align:right">${v}</td></tr>`;

function tablesText(b) {
  const t = JSON.parse(b.tables);
  return `${t.length > 1 ? 'Столы' : 'Стол'} ${t.join(', ')} · ${b.seats} ${U.plural(b.seats, 'место', 'места', 'мест')}`;
}

function ticketEmail({ booking: b, session: s, film, venue, ticketUrl }) {
  const subject = `Билет на киноужин «${film.title}» — ${U.sessionShort(s)}`;
  const body = `${h1('Ваш билет на киноужин')}
<p style="margin:0 0 18px">${U.escapeHtml(b.first_name)}, спасибо за бронь! Ждём вас на «${U.escapeHtml(film.title)}».</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:20px">
${row('Когда', U.escapeHtml(U.sessionLabel(s)))}
${row('Где', `${U.escapeHtml(venue.place)}<br>${U.escapeHtml(venue.address)}`)}
${row('Бронь', U.escapeHtml(tablesText(b)))}
${row('Оплачено', U.escapeHtml(U.fmtRub(b.amount)))}
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1.5px solid ${NAVY}"><tr>
<td style="padding:18px 20px;vertical-align:middle"><div style="font-family:Georgia,'Times New Roman',serif;font-size:18px;text-transform:uppercase;letter-spacing:.04em">${U.escapeHtml(film.title)}</div>
<div style="margin-top:8px;font-size:13px;color:#555">Билет № <b style="color:#1a1a1a;letter-spacing:.06em">${U.escapeHtml(b.code)}</b><br>Покажите QR-код на входе</div></td>
<td style="padding:12px;width:150px" align="right"><img src="cid:ticket-qr" width="140" height="140" alt="QR-код билета ${U.escapeHtml(b.code)}" style="display:block;width:140px;height:140px"></td></tr></table>
${button(ticketUrl, 'Открыть билет')}
<p style="margin:16px 0 0;color:#666;font-size:13px">Если планы изменились — просто ответьте на это письмо.${venue.howToGetUrl ? ` <a href="${U.escapeHtml(venue.howToGetUrl)}" style="color:${NAVY}">Как добраться</a>` : ''}</p>`;
  const text = `Ваш билет на киноужин «${film.title}»\n\n${U.sessionLabel(s)}\n${venue.place}, ${venue.address}\n${tablesText(b)}\nОплачено: ${U.fmtRub(b.amount)}\nБилет № ${b.code}\n\nОткрыть билет с QR-кодом: ${ticketUrl}\n\nЕсли планы изменились — ответьте на это письмо.`;
  return { subject, html: layout({ title: subject, preheader: `${U.sessionLabel(s)} · билет № ${b.code}`, body, venue }), text };
}

function reminderEmail({ booking: b, session: s, film, venue, ticketUrl }) {
  const subject = `Завтра — киноужин «${film.title}»`;
  const body = `${h1('Завтра — киноужин!')}
<p style="margin:0 0 14px">${U.escapeHtml(b.first_name)}, напоминаем: «${U.escapeHtml(film.title)}», <b>${U.escapeHtml(U.sessionLabel(s))}</b>, ${U.escapeHtml(tablesText(b))}.</p>
<p style="margin:0 0 8px">📍 ${U.escapeHtml(venue.place)}, ${U.escapeHtml(venue.address)}${venue.howToGetUrl ? ` — <a href="${U.escapeHtml(venue.howToGetUrl)}" style="color:${NAVY}">как добраться</a>` : ''}</p>
<p style="margin:0 0 8px">🕖 Приходите за 15 минут до начала.</p>
<p style="margin:0">🎫 Билет № <b>${U.escapeHtml(b.code)}</b> — QR-код покажите на входе.</p>
${button(ticketUrl, 'Открыть билет')}`;
  const text = `Завтра — киноужин «${film.title}»: ${U.sessionLabel(s)}, ${tablesText(b)}.\n${venue.place}, ${venue.address}\nБилет № ${b.code}: ${ticketUrl}`;
  return { subject, html: layout({ title: subject, preheader: `${U.sessionLabel(s)} · ${venue.address}`, body, venue }), text };
}

function waitlistEmail({ entry, session: s, film, venue, bookingUrl }) {
  const subject = `Освободился стол на «${film.title}», ${U.sessionShort(s)}`;
  const body = `${h1('Освободился стол')}
<p style="margin:0 0 12px">${entry.name ? U.escapeHtml(entry.name) + ', на' : 'На'} киноужин «${U.escapeHtml(film.title)}», <b>${U.escapeHtml(U.sessionLabel(s))}</b> появилось место — кто-то отказался от брони.</p>
<p style="margin:0">Стол достанется тому, кто первым оплатит, поэтому не откладывайте.</p>
${button(bookingUrl, 'Забронировать')}`;
  const text = `На киноужин «${film.title}», ${U.sessionLabel(s)} появилось место. Забронировать: ${bookingUrl}`;
  return { subject, html: layout({ title: subject, preheader: 'Кто-то отказался от брони — успейте занять стол', body, venue }), text };
}

function cancelEmail({ booking: b, session: s, film, venue, refunded }) {
  const subject = `Бронь на «${film.title}» отменена`;
  const body = `${h1('Бронь отменена')}
<p style="margin:0 0 12px">${U.escapeHtml(b.first_name)}, ваша бронь на «${U.escapeHtml(film.title)}», ${U.escapeHtml(U.sessionLabel(s))} (${U.escapeHtml(tablesText(b))}, билет № ${U.escapeHtml(b.code)}) отменена.</p>
${refunded ? `<p style="margin:0 0 12px">Мы оформили возврат ${U.escapeHtml(U.fmtRub(b.amount))}. Деньги вернутся на карту — обычно это занимает от нескольких минут до нескольких рабочих дней, в зависимости от банка.</p>` : ''}
<p style="margin:0;color:#666;font-size:13px">Если это ошибка или остались вопросы — ответьте на это письмо.</p>`;
  const text = `Ваша бронь на «${film.title}», ${U.sessionLabel(s)} отменена.${refunded ? ` Возврат ${U.fmtRub(b.amount)} оформлен.` : ''}`;
  return { subject, html: layout({ title: subject, preheader: 'Бронь отменена', body, venue }), text };
}

function conflictEmail({ booking: b, session: s, film, venue }) {
  const subject = `Оплата за «${film.title}» возвращена`;
  const body = `${h1('Оплата возвращена')}
<p style="margin:0 0 12px">${U.escapeHtml(b.first_name)}, оплата за «${U.escapeHtml(film.title)}», ${U.escapeHtml(U.sessionLabel(s))} пришла уже после того, как время брони истекло, и выбранный стол успели занять.</p>
<p style="margin:0 0 12px">Мы автоматически вернули ${U.escapeHtml(U.fmtRub(b.amount))} на вашу карту. Приносим извинения — будем рады видеть вас на другом показе.</p>`;
  const text = `Оплата за «${film.title}», ${U.sessionLabel(s)} пришла после окончания брони, стол успели занять. Возврат ${U.fmtRub(b.amount)} оформлен.`;
  return { subject, html: layout({ title: subject, preheader: 'Возврат оформлен', body, venue }), text };
}

function createMailer({ config, db, log }) {
  const m = config.mail;
  const outbox = path.join(config.dataDir, 'outbox');
  let transport = null;
  if (m.transport === 'smtp') {
    transport = nodemailer.createTransport({ host: m.host, port: m.port, secure: m.secure, auth: m.user ? { user: m.user, pass: m.pass } : undefined, pool: true, maxConnections: 2 });
  } else if (m.transport === 'file') {
    fs.mkdirSync(outbox, { recursive: true });
    transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  }

  async function send({ kind, to, subject, html, text, attachments = [], bookingId = null }) {
    const at = Date.now();
    const logRow = (status, error) => db.run('INSERT INTO mail_log (at, kind, to_addr, subject, status, error, booking_id) VALUES (?, ?, ?, ?, ?, ?, ?)', at, kind, to, subject, status, error || null, bookingId);
    if (!transport) { logRow('skipped'); return { ok: true, skipped: true }; }
    try {
      const info = await transport.sendMail({ from: m.from, to, replyTo: m.replyTo || undefined, subject, html, text, attachments });
      if (m.transport === 'file') {
        const base = `${at}-${kind}-${String(to).replace(/[^a-z0-9@._-]/gi, '_')}`;
        fs.writeFileSync(path.join(outbox, base + '.eml'), info.message);
        let preview = html;
        for (const a of attachments) if (a.cid && a.content) preview = preview.split(`cid:${a.cid}`).join(`data:${a.contentType || 'image/png'};base64,${Buffer.from(a.content).toString('base64')}`);
        fs.writeFileSync(path.join(outbox, base + '.html'), preview);
      }
      logRow(m.transport === 'file' ? 'saved' : 'sent');
      return { ok: true };
    } catch (e) {
      log.error('mail', kind, to, e.message);
      logRow('error', e.message.slice(0, 300));
      return { ok: false, error: e.message };
    }
  }

  async function qrPng(code) {
    return QRCode.toBuffer(code, { type: 'png', width: 360, margin: 1, errorCorrectionLevel: 'M', color: { dark: NAVY, light: '#ffffff' } });
  }

  return {
    send,
    qrPng,
    async sendTicket(ctx) {
      const t = ticketEmail(ctx);
      return send({ kind: 'ticket', to: ctx.booking.email, ...t, bookingId: ctx.booking.id, attachments: [{ filename: `bilet-${ctx.booking.code}.png`, content: await qrPng(ctx.booking.code), contentType: 'image/png', cid: 'ticket-qr' }] });
    },
    sendReminder: (ctx) => send({ kind: 'reminder', to: ctx.booking.email, ...reminderEmail(ctx), bookingId: ctx.booking.id }),
    sendWaitlist: (ctx) => send({ kind: 'waitlist', to: ctx.entry.email, ...waitlistEmail(ctx) }),
    sendCancel: (ctx) => send({ kind: 'cancel', to: ctx.booking.email, ...cancelEmail(ctx), bookingId: ctx.booking.id }),
    sendConflict: (ctx) => send({ kind: 'conflict', to: ctx.booking.email, ...conflictEmail(ctx), bookingId: ctx.booking.id }),
    templates: { ticketEmail, reminderEmail, waitlistEmail, cancelEmail, conflictEmail },
    close: () => { if (transport && transport.close) transport.close(); },
  };
}

module.exports = { createMailer };
