'use strict';
const U = require('./util');

/**
 * Уведомления владельцам о новых оплаченных бронях: письмо на указанные адреса и/или сообщение в Telegram.
 * Всё настраивается в админке («Письма и настройки»), на сервере ничего править не нужно.
 */
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function parseEmails(str) {
  const list = String(str || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  const bad = list.filter((e) => !EMAIL_RE.test(e));
  return { list: [...new Set(list.map((e) => e.toLowerCase()))], bad };
}

function createNotifier({ settings, mailer, log, fetchImpl = fetch, apiBase = 'https://api.telegram.org' }) {
  async function tg(token, method, params) {
    let res;
    try {
      res = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params || {}), signal: AbortSignal.timeout(10000),
      });
    } catch (e) { throw new Error(`Telegram не отвечает (${e.name === 'TimeoutError' ? 'таймаут' : e.message})`); }
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) throw new Error(data && data.description ? `Telegram: ${data.description}` : `Telegram: HTTP ${res.status}`);
    return data.result;
  }

  function lines({ booking: b, session: s, film }) {
    const t = JSON.parse(b.tables);
    return [
      `Фильм: «${film.title}»`,
      `Сеанс: ${U.sessionLabel(s)}`,
      `${t.length > 1 ? 'Столы' : 'Стол'}: ${t.join(', ')} · ${b.seats} ${U.plural(b.seats, 'место', 'места', 'мест')}`,
      `Гость: ${b.first_name} ${b.last_name}`.trim(),
      `Телефон: ${b.phone}`,
      `Почта: ${b.email}`,
      `Оплачено: ${U.fmtRub(b.amount)}${b.promo_code ? ` (промокод ${b.promo_code})` : ''}`,
      `Билет № ${b.code}`,
    ];
  }

  async function sendEmail(to, subject, rows, bookingId) {
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a">
<p style="margin:0 0 12px;font-size:17px"><b>${U.escapeHtml(subject)}</b></p>
${rows.map((r) => `<div>${U.escapeHtml(r)}</div>`).join('')}
<p style="margin:16px 0 0;color:#888;font-size:12px">Все брони — в админке, вкладка «Брони». Адреса для этих писем меняются там же, во вкладке «Письма и настройки».</p></div>`;
    return mailer.send({ kind: 'staff', to: to.join(', '), subject, html, text: `${subject}\n\n${rows.join('\n')}`, bookingId });
  }

  async function sendTelegram(token, chats, text) {
    const results = await Promise.allSettled(chats.map((c) => tg(token, 'sendMessage', { chat_id: c.id, text, disable_web_page_preview: true })));
    const failed = results.filter((r) => r.status === 'rejected');
    for (const f of failed) log.error('telegram', f.reason.message);
    if (failed.length === results.length && results.length) throw failed[0].reason;
  }

  /** Новая оплаченная бронь. Ошибки только пишутся в журнал — гостю они не мешают. */
  async function paid(ctx) {
    const rows = lines(ctx);
    const subject = `Новая бронь: «${ctx.film.title}», ${U.sessionShort(ctx.session)}`;
    const jobs = [];
    const emails = parseEmails(settings.get('notifyEmails')).list;
    if (emails.length) jobs.push(sendEmail(emails, subject, rows, ctx.booking.id));
    const token = settings.get('tgToken');
    const chats = settings.get('tgChats') || [];
    if (token && chats.length) jobs.push(sendTelegram(token, chats, `🎬 ${subject}\n\n${rows.join('\n')}`).catch((e) => log.error('telegram', e.message)));
    await Promise.all(jobs);
  }

  /** Подключение бота: проверяем токен и собираем чаты, где боту уже написали. */
  async function connectTelegram(token) {
    token = String(token || '').trim();
    if (!/^\d{5,}:[\w-]{30,}$/.test(token)) throw new Error('Похоже, это не токен бота. Он выглядит так: 1234567890:AAH…');
    const me = await tg(token, 'getMe');
    const updates = await tg(token, 'getUpdates', { limit: 100, allowed_updates: ['message', 'my_chat_member'] });
    const found = new Map((settings.get('tgToken') === token ? settings.get('tgChats') || [] : []).map((c) => [String(c.id), c]));
    for (const u of updates) {
      const chat = (u.message && u.message.chat) || (u.my_chat_member && u.my_chat_member.chat);
      if (!chat) continue;
      const name = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || String(chat.id);
      found.set(String(chat.id), { id: chat.id, name });
    }
    const chats = [...found.values()];
    if (!chats.length) throw new Error(`Бот @${me.username} подключён, но ему ещё никто не написал. Откройте @${me.username} в Telegram, нажмите «Старт» (или добавьте бота в группу) и нажмите «Подключить» ещё раз.`);
    settings.set('tgToken', token);
    settings.set('tgChats', chats);
    settings.set('tgBotName', me.username);
    return { bot: me.username, chats };
  }

  function disconnectTelegram() {
    settings.set('tgToken', '');
    settings.set('tgChats', []);
    settings.set('tgBotName', '');
  }

  /** Тестовое уведомление из админки. */
  async function test() {
    const rows = ['Это проверка уведомлений о бронях.', 'Если вы видите это сообщение — всё настроено.'];
    const out = [];
    const emails = parseEmails(settings.get('notifyEmails')).list;
    if (emails.length) {
      const r = await sendEmail(emails, 'Проверка уведомлений о бронях', rows, null);
      out.push(r.ok ? `письмо отправлено на ${emails.join(', ')}` : `письмо не ушло: ${r.error || 'почта выключена'}`);
    }
    const token = settings.get('tgToken');
    const chats = settings.get('tgChats') || [];
    if (token && chats.length) {
      try { await sendTelegram(token, chats, `🎬 ${rows.join('\n')}`); out.push(`сообщение в Telegram отправлено (${chats.map((c) => c.name).join(', ')})`); }
      catch (e) { out.push(`Telegram: ${e.message}`); }
    }
    if (!out.length) throw new Error('Сначала укажите почту или подключите Telegram');
    return out;
  }

  return { paid, connectTelegram, disconnectTelegram, test, parseEmails };
}

module.exports = { createNotifier, parseEmails };
