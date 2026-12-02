'use strict';
const crypto = require('node:crypto');
const { safeEqual } = require('./util');

/**
 * Подпись запросов и уведомлений Т-Банка (интернет-эквайринг, API v2).
 * Берутся только параметры корневого уровня (вложенные объекты и массивы — Receipt, DATA — не участвуют),
 * добавляется пара Password, пары сортируются по ключу, значения склеиваются и хешируются SHA-256.
 */
function makeToken(params, password) {
  const pairs = Object.entries(params)
    .filter(([k, v]) => k !== 'Token' && v !== undefined && v !== null && typeof v !== 'object');
  pairs.push(['Password', password]);
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return crypto.createHash('sha256').update(pairs.map(([, v]) => String(v)).join(''), 'utf8').digest('hex');
}

function createTbank({ terminalKey, password, apiUrl }, { timeoutMs = 15000, fetchImpl = fetch } = {}) {
  async function call(method, params) {
    const body = { TerminalKey: terminalKey, ...params };
    body.Token = makeToken(body, password);
    let res;
    try {
      res = await fetchImpl(`${apiUrl}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const err = new Error(`Т-Банк ${method}: нет ответа (${e.name === 'TimeoutError' ? 'таймаут' : e.message})`);
      err.network = true; throw err;
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { const err = new Error(`Т-Банк ${method}: неожиданный ответ HTTP ${res.status}`); err.network = true; throw err; }
    return data;
  }

  return {
    init: (p) => call('Init', p),
    getState: (paymentId) => call('GetState', { PaymentId: String(paymentId) }),
    cancel: (paymentId, extra = {}) => call('Cancel', { PaymentId: String(paymentId), ...extra }),
    /** Проверка подписи входящего уведомления. */
    verifyNotification(body) {
      if (!body || typeof body !== 'object' || !body.Token) return false;
      if (String(body.TerminalKey) !== String(terminalKey)) return false;
      return safeEqual(makeToken(body, password), String(body.Token).toLowerCase());
    },
  };
}

module.exports = { makeToken, createTbank };
