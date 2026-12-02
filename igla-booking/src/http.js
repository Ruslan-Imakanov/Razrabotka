'use strict';
const { HttpError } = require('./util');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function send(res, status, body, headers = {}) {
  if (res.headersSent) { try { res.end(); } catch { /* */ } return; }
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
function json(res, status, obj, headers = {}) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}
function html(res, status, body, headers = {}) {
  send(res, status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}
function redirect(res, location, status = 303) { send(res, status, '', { Location: location }); }

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0, failed = false;
    const chunks = [];
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > limit) { failed = true; reject(new HttpError(413, 'TOO_LARGE', 'Слишком большой запрос')); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => { if (!failed) { failed = true; reject(e); } });
  });
}

async function readJson(req, limit = 32 * 1024) {
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('application/json')) throw new HttpError(415, 'CONTENT_TYPE', 'Ожидается JSON');
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
    return v;
  } catch { throw new HttpError(400, 'BAD_JSON', 'Некорректный запрос'); }
}

async function readForm(req, limit = 8 * 1024) {
  const buf = await readBody(req, limit);
  return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
}

function sendError(res, e, log) {
  if (e instanceof HttpError) {
    json(res, e.status, { error: e.code, message: e.message, ...(e.extra || {}) }, e.status === 413 ? { Connection: 'close' } : {});
    return;
  }
  if (log) log.error('unhandled', e && e.stack ? e.stack : e);
  json(res, 500, { error: 'SERVER', message: 'Что-то пошло не так. Попробуйте ещё раз.' });
}

/** Простой роутер: [метод, шаблон пути с :параметрами, обработчик]. */
function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler });
  };
  const match = (method, pathname) => {
    let allowed = false;
    for (const r of routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      allowed = true;
      if (r.method !== method && !(r.method === 'GET' && method === 'HEAD')) continue;
      const params = {};
      r.keys.forEach((k, i) => { try { params[k] = decodeURIComponent(m[i + 1]); } catch { params[k] = m[i + 1]; } });
      return { handler: r.handler, params };
    }
    return allowed ? { methodNotAllowed: true } : null;
  };
  return { add, match, get: (p, h) => add('GET', p, h), post: (p, h) => add('POST', p, h), put: (p, h) => add('PUT', p, h), del: (p, h) => add('DELETE', p, h) };
}

module.exports = { SECURITY_HEADERS, send, json, html, redirect, readBody, readJson, readForm, sendError, createRouter };
