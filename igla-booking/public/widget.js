/*! ИГЛА · мастерская кино — блоки «Афиша» и «Бронирование» для сайта на Тильде.
 *  Вставка (блок T123 «HTML-код»):
 *    <div data-igla="afisha" data-booking-url="/booking"></div>
 *    <div data-igla="upcoming" data-booking-url="/booking"></div>   (блок «Ближайшие кинопоказы»)
 *    <div data-igla="booking"></div>
 *    <script src="https://АДРЕС-СЕРВЕРА/widget.js" defer></script>
 */
(function () {
  'use strict';
  if (window.__iglaWidget) { window.__iglaWidget.scan(); return; }

  var scriptEl = document.currentScript || (function () { var s = document.querySelectorAll('script[src*="widget.js"]'); return s[s.length - 1]; })();
  var API = new URL(scriptEl.src, location.href).origin;
  var MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  var PENDING_KEY = 'igla_pending_v1';

  /* ================= утилиты ================= */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtRub(n) { return Math.round(n).toLocaleString('ru-RU').replace(/\s/g, ' ') + ' ₽'; }
  function fmtNum(n) { return Math.round(n).toLocaleString('ru-RU').replace(/\s/g, ' '); }
  function plural(n, a, b, c) { var m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : (m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c); }
  function seatsWord(n) { return n + ' ' + plural(n, 'место', 'места', 'мест'); }
  function mmss(ms) { var s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function store(key, val) { try { if (val === undefined) return JSON.parse(localStorage.getItem(key) || 'null'); if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(val)); } catch (e) { return null; } return null; }
  function el(tag, attrs, html) { var e = document.createElement(tag); if (attrs) for (var k in attrs) e.setAttribute(k, attrs[k]); if (html != null) e.innerHTML = html; return e; }
  function api(method, path, body) {
    var opt = { method: method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    // GET не должен «висеть» бесконечно (плохая связь, занятые соединения): через 15 с считаем ошибкой и даём повторить
    var timer = null;
    if (method === 'GET' && window.AbortController) { var ac = new AbortController(); opt.signal = ac.signal; timer = setTimeout(function () { ac.abort(); }, 15000); }
    return fetch(API + path, opt).then(function (r) {
      clearTimeout(timer);
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var err = new Error(d.message || 'Ошибка сети. Попробуйте ещё раз.'); err.status = r.status; err.data = d; throw err; }
        return d;
      });
    }, function () { clearTimeout(timer); var err = new Error('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.'); err.status = 0; err.data = {}; throw err; });
  }
  function track(kind, film, metrikaId) {
    try { fetch(API + '/api/track', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ kind: kind, film: film || '' }), keepalive: true }).catch(function () { /* аналитика не важнее брони */ }); } catch (e) { /* */ }
    try { if (metrikaId && window.ym) window.ym(Number(metrikaId), 'reachGoal', 'igla_' + kind); } catch (e) { /* */ }
  }
  function getParam(name) { try { return new URL(location.href).searchParams.get(name); } catch (e) { return null; } }
  function filmFromUrl() { var f = getParam('film'); if (f) return f; var m = /[#&]film=([\w-]+)/.exec(location.hash); return m ? m[1] : null; }

  /* ================= шрифты (подключаются один раз на страницу) ================= */
  (function injectFonts() {
    if (document.getElementById('igla-fonts')) return;
    var css = '@font-face{font-family:"IglaKaisei";src:url(' + API + '/fonts/KaiseiTokumin-Regular.woff2) format("woff2");font-weight:400;font-display:swap}' +
      '@font-face{font-family:"IglaInter";src:url(' + API + '/fonts/Inter-Regular.woff2) format("woff2");font-weight:400;font-display:swap}' +
      '@font-face{font-family:"IglaInter";src:url(' + API + '/fonts/Inter-Medium.woff2) format("woff2");font-weight:500;font-display:swap}' +
      '@font-face{font-family:"IglaInter";src:url(' + API + '/fonts/Inter-Bold.woff2) format("woff2");font-weight:700;font-display:swap}';
    var st = el('style', { id: 'igla-fonts' }); st.textContent = css; document.head.appendChild(st);
  })();

  /* ================= стили ================= */
  var BASE = ':host{all:initial;display:block;color:#1a1a1a;font-family:"IglaInter","Helvetica Neue",Helvetica,Arial,sans-serif;font-size:15px;line-height:1.4;-webkit-font-smoothing:antialiased;font-variant-numeric:lining-nums;text-align:left}' +
    '*{box-sizing:border-box}button{font:inherit;cursor:pointer;color:inherit}a{color:inherit}' +
    '.serif{font-family:"IglaKaisei",Georgia,"Times New Roman",serif;font-weight:400;text-transform:uppercase}' +
    '.btn{display:inline-block;background:#1f2253;color:#fff;border:1px solid #1f2253;padding:15px 30px;font-size:14px;letter-spacing:.04em;text-transform:uppercase;text-decoration:none;text-align:center;transition:background .15s,opacity .15s}' +
    '.btn:hover{background:#2c3070}.btn.ghost{background:transparent;color:#1f2253}.btn.ghost:hover{background:#1f2253;color:#fff}.btn:disabled{background:#9fa0b8;border-color:#9fa0b8;cursor:not-allowed}' +
    '.empty{color:#8a8585;font-size:14px;padding:18px 0}' +
    '.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}';

  var AFISHA_CSS = BASE +
    '.af{max-width:1920px;margin:0 auto;padding:0 30px}' +
    '.grid>.empty{grid-column:1/-1}.retry{background:none;border:0;padding:0;color:#1f2253;text-decoration:underline;font-size:inherit}' +
    '.af-h{font-size:clamp(30px,3.4vw,52px);letter-spacing:.04em;margin:0 0 30px;line-height:1.1}' +
    '.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:34px 14px}' +
    '.card{display:flex;flex-direction:column;min-width:0}' +
    '.poster{position:relative;display:block;aspect-ratio:2/3;background:#1f2253 center/cover no-repeat;overflow:hidden;cursor:pointer;border:0;padding:0;width:100%}' +
    '.poster .ph{position:absolute;inset:auto 0 0 0;padding:18px;color:#fff;font-size:clamp(18px,1.6vw,26px);line-height:1.15;text-align:left}' +
    '.card.soon .poster{cursor:default}' +
    '.title{font-size:clamp(15px,1.25vw,20px);margin:16px 0 4px;line-height:1.25;font-weight:400}' +
    '.meta{font-size:clamp(11px,.85vw,14px);color:#9a9595;line-height:1.4}' +
    '.go{align-self:flex-start;margin-top:22px;background:transparent;color:#1f2253;border:1px solid #1f2253;padding:clamp(10px,.9vw,15px) clamp(16px,1.4vw,24px);font-size:clamp(11px,.8vw,13px);letter-spacing:.04em;text-transform:uppercase;cursor:pointer;transition:background-color .5s ease-in-out,color .5s ease-in-out}' +
    '.go:hover{background:#1f2253;color:#fff}' +
    ':host(.w-m) .grid{grid-template-columns:repeat(3,1fr)}' +
    ':host(.w-s) .grid{grid-template-columns:1fr 1fr;gap:28px 12px}:host(.w-s) .af{padding:0 16px}' +
    ':host(.w-xs) .grid{grid-template-columns:1fr;gap:40px}:host(.w-xs) .go{align-self:stretch;padding:13px;font-size:13px}:host(.w-xs) .title{font-size:18px}:host(.w-xs) .meta{font-size:13px}';

  var BOOKING_CSS = BASE +
    '.bk{max-width:922px;margin:0 auto;padding:0 16px 100px}' +
    '.film{text-align:center;padding-top:50px}' +
    '.film h1{font-size:clamp(24px,7.6vw,82px);letter-spacing:0;margin:0 0 40px;line-height:1.05}' +
    '.film .desc{text-transform:uppercase;font-size:16px;line-height:1.12;margin:0 auto;white-space:pre-line}' +
    '.info{margin-top:44px;text-align:left}.info div{display:flex;justify-content:space-between;gap:16px;padding:26px 0 16px;border-bottom:1px solid #3e3d3d;font-size:16px}' +
    '.info div:last-child{border-bottom:0}.info span{color:#b9b3b3}.info b{text-align:right;font-weight:700}' +
    '.lbl{font-size:13px;margin:0 0 14px}' +
    '.sessions{background:#f2ede5;padding:38px 70px 40px;margin-top:40px}' +
    '.sgrid{display:grid;grid-template-columns:1fr 1fr;grid-auto-flow:column;gap:10px 16px}' +
    '.sess{border:1.5px solid #1f2253;background:transparent;color:#1f2253;padding:10px 14px 12px;text-align:left;display:grid;grid-template-columns:auto 1fr auto;align-items:baseline;row-gap:12px;transition:background .15s}' +
    '.sess:hover{background:#e9e3d9}.sess .d{font-size:21px;font-weight:700;text-align:center}.sess .wd,.sess .t{font-size:21px}' +
    '.sess .left{grid-column:1/-1;text-align:center;font-size:12px;color:#777}' +
    '.sess.on{background:#1f2253;color:#fff}.sess.on .left{color:#c9cbe6}' +
    '.sess.full{border-style:dashed;color:#8d8fa8}.sess.full .left{color:#1f2253;text-decoration:underline;text-underline-offset:2px}' +
    '.hall-lbl{margin:68px 0 14px}.hall{border:2px solid #1f2253;position:relative;background:transparent}.hall svg{display:block;width:100%;height:auto}' +
    '.tbl{cursor:pointer;outline:none}.tbl .shape,.tbl .ch{fill:#f9f6f1;stroke:#1f2253;stroke-width:1.2;transition:fill .15s}' +
    '.tbl:hover .shape{fill:#e7e3f3}.tbl.sel .shape,.tbl.sel .ch{fill:#1f2253}.tbl.busy{cursor:not-allowed}.tbl.busy .shape,.tbl.busy .ch{fill:#d9d9d9;stroke:#d9d9d9}' +
    '.tbl:focus-visible .shape{stroke-width:3.5}.tbl.flash .shape{animation:flash 1.1s ease 2}@keyframes flash{50%{fill:#f0c36d}}' +
    '.under{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-top:14px;flex-wrap:wrap}' +
    '.legend{display:flex;gap:20px;font-size:13px;align-items:center;flex-wrap:wrap}.legend i{display:inline-block;width:18px;height:18px;vertical-align:-4px;margin-right:6px;border:1.2px solid #1f2253}' +
    '.legend .l2{background:#1f2253}.legend .l3{background:#d9d9d9;border-color:#d9d9d9}' +
    '.live{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#777;margin-top:8px}.live i{width:7px;height:7px;border-radius:50%;background:#3aa45b}' +
    '.price{display:flex;align-items:flex-end;gap:16px}.price small{font-size:12px;padding-bottom:4px}' +
    '.sum{background:#1f2253;color:#fff;font-family:"IglaKaisei",Georgia,serif;font-size:24px;min-width:182px;padding:5px 20px;text-align:center}.sum s{font-size:16px;opacity:.6;margin-right:8px}' +
    '.picked{font-size:13px;color:#555;margin-top:10px;min-height:18px}' +
    'form{margin-top:60px}.row{display:grid;grid-template-columns:1fr 1fr;gap:0 10px}' +
    '.fld{display:block;margin-bottom:20px;position:relative}.fld>span{display:block;font-family:"IglaKaisei",Georgia,serif;font-size:14px;letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px}' +
    '.fld input,.fld textarea{width:100%;border:0;border-bottom:1px solid #3e3d3d;background:transparent;padding:8px 0 14px;font:inherit;font-size:16px;color:#1a1a1a;outline:none;border-radius:0;-webkit-appearance:none;appearance:none}' +
    '.fld textarea{resize:vertical;min-height:44px}.fld input::placeholder,.fld textarea::placeholder{color:#c4bfbf;font-style:italic}' +
    '.fld input:focus,.fld textarea:focus{border-bottom-color:#1f2253}.fld.err input{border-bottom-color:#b03a2e}' +
    '.ferr{display:block;color:#b03a2e;font-size:12px;margin-top:4px;min-height:0}' +
    '.promo{display:flex;gap:10px;align-items:flex-end}.promo .fld{flex:1;margin-bottom:0}' +
    '.promo button{background:none;border:1px solid #1f2253;color:#1f2253;padding:9px 18px;font-size:13px;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}' +
    '.pmsg{font-size:13px;margin:8px 0 20px;min-height:18px}.pmsg.ok{color:#2d6a3a}.pmsg.bad{color:#b03a2e}' +
    '.chk{display:flex;gap:16px;align-items:flex-start;font-size:13px;line-height:1.2;margin:22px 0;cursor:pointer}' +
    '.chk input{-webkit-appearance:none;appearance:none;flex:0 0 20px;width:20px;height:20px;border:1px solid #888;border-radius:3px;margin:0;background:transparent;cursor:pointer;position:relative}' +
    '.chk input:checked{background:#1f2253;border-color:#1f2253}.chk input:checked::after{content:"";position:absolute;left:6px;top:2px;width:5px;height:10px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}' +
    '.chk.err input{border-color:#b03a2e}.chk a{text-decoration:underline;text-underline-offset:2px}' +
    '.pay{width:100%;margin-top:36px;padding:16px}' +
    '.note{text-align:center;color:#8f8a8a;font-size:13px;line-height:1.15;max-width:470px;margin:18px auto 0}' +
    '.formerr{color:#b03a2e;font-size:14px;margin-top:12px;text-align:center;min-height:18px}' +
    '.nofilm{text-align:center;padding:60px 0;color:#555}' +
    '.captcha{margin-top:16px}' +
    ':host(.w-s) .sessions{padding:22px 14px}:host(.w-s) .sgrid{grid-template-columns:1fr;grid-auto-flow:row}' +
    ':host(.w-s) .row{grid-template-columns:1fr}:host(.w-s) .film{padding-top:30px}:host(.w-s) .film h1{margin-bottom:24px}' +
    ':host(.w-s) .film .desc{font-size:13px}:host(.w-s) .info div{font-size:14px;padding:20px 0 12px}' +
    ':host(.w-s) .price{width:100%;flex-direction:column-reverse;align-items:stretch;gap:10px}:host(.w-s) .price small{text-align:center;padding:0}:host(.w-s) .sum{width:100%}' +
    ':host(.w-s) .fld>span,:host(.w-s) .fld input,:host(.w-s) .fld textarea{text-align:center}:host(.w-s) .ferr{text-align:center}' +
    ':host(.w-s) .hall-lbl{margin-top:44px}:host(.w-s) .sess .d,:host(.w-s) .sess .wd,:host(.w-s) .sess .t{font-size:18px}' +
    ':host(.w-s) .fld>span{letter-spacing:.03em}:host(.w-s) .promo{flex-direction:column;align-items:stretch;gap:12px}:host(.w-s) .promo button{padding:12px}:host(.w-s) .pmsg{text-align:center}';

  var OVERLAY_CSS = BASE + ':host{position:fixed;inset:0;pointer-events:none;z-index:2147483000}' +
    '.ov{position:fixed;inset:0;background:rgba(20,20,40,.45);display:none;align-items:center;justify-content:center;padding:16px;pointer-events:auto}.ov.show{display:flex}' +
    '.mod{background:#f9f6f1;width:100%;max-width:520px;padding:44px 34px 32px;position:relative;text-align:center;max-height:92vh;overflow:auto;box-shadow:0 20px 60px rgba(0,0,0,.25)}' +
    '.x{position:absolute;right:14px;top:10px;background:none;border:0;font-size:26px;line-height:1;color:#1f2253;padding:6px}' +
    '.mod h3{font-size:26px;margin:0 0 16px;line-height:1.25;letter-spacing:.02em}.mod p{margin:0 0 22px;font-size:14px}' +
    '.mod .btn{width:100%;margin-top:10px}.timer{font-family:"IglaKaisei",Georgia,serif;font-size:42px;color:#1f2253;margin:4px 0 6px}' +
    '.box{border:1px dashed #b9b3b3;padding:14px 16px;margin:0 0 18px;font-size:13px;color:#555;text-align:left}.box b{color:#1a1a1a}' +
    '.spin{width:34px;height:34px;border:3px solid #d9d4f0;border-top-color:#1f2253;border-radius:50%;margin:6px auto 18px;animation:sp 1s linear infinite}@keyframes sp{to{transform:rotate(360deg)}}' +
    '.fld{display:block;margin-bottom:18px;text-align:left}.fld>span{display:block;font-family:"IglaKaisei",Georgia,serif;font-size:13px;letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px}' +
    '.fld input{width:100%;border:0;border-bottom:1px solid #3e3d3d;background:transparent;padding:8px 0 12px;font:inherit;font-size:16px;outline:none;border-radius:0}' +
    '.err{color:#b03a2e;font-size:13px;min-height:18px;margin-bottom:6px}' +
    '.toasts{position:fixed;right:16px;bottom:16px;display:flex;flex-direction:column;gap:10px;max-width:340px;width:calc(100% - 32px);pointer-events:none}' +
    '.toast{background:#fff;border:1px solid #e3ddd2;border-left:3px solid #3aa45b;box-shadow:0 8px 30px rgba(20,20,40,.15);padding:12px 14px;font-size:13px;line-height:1.4;animation:tin .25s ease;pointer-events:auto}.toast b{display:block;margin-bottom:2px}' +
    '@keyframes tin{from{transform:translateY(10px);opacity:0}}' +
    '.tip{position:fixed;background:#1f2253;color:#fff;font-size:12px;padding:7px 10px;line-height:1.35;opacity:0;transition:opacity .1s;white-space:nowrap;pointer-events:none}.tip.show{opacity:1}' +
    '@media(max-width:480px){.mod{padding:40px 20px 22px}.mod h3{font-size:22px}}';

  /* ================= общий слой: модальные окна, подсказки, уведомления ================= */
  var overlay = (function () {
    var host = null, root, ov, mod, toasts, tip, onClose = null, lastFocus = null;
    function ensure() {
      if (host) return;
      host = el('div', { 'data-igla-overlay': '' });
      document.body.appendChild(host);
      root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>' + OVERLAY_CSS + '</style><div class="ov" role="dialog" aria-modal="true"><div class="mod"></div></div><div class="toasts" aria-live="polite"></div><div class="tip"></div>';
      ov = root.querySelector('.ov'); mod = root.querySelector('.mod'); toasts = root.querySelector('.toasts'); tip = root.querySelector('.tip');
      ov.addEventListener('click', function (e) { if (e.target === ov && onClose) close(); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && ov.classList.contains('show') && onClose) close(); });
    }
    function open(html, opts) {
      ensure();
      opts = opts || {};
      onClose = opts.closable === false ? null : (opts.onClose || function () {});
      mod.innerHTML = (onClose ? '<button class="x" type="button" aria-label="Закрыть">×</button>' : '') + html;
      if (onClose) mod.querySelector('.x').onclick = close;
      if (!ov.classList.contains('show')) { lastFocus = document.activeElement; document.documentElement.style.overflow = 'hidden'; }
      ov.classList.add('show');
      var f = mod.querySelector('[data-focus]') || mod.querySelector('button.btn, input');
      if (f) setTimeout(function () { try { f.focus(); } catch (e) { /* */ } }, 30);
      return mod;
    }
    function close() {
      if (!ov || !ov.classList.contains('show')) return;
      ov.classList.remove('show');
      document.documentElement.style.overflow = '';
      var cb = onClose; onClose = null;
      if (cb) cb();
      if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) { /* */ }
    }
    function toast(html, ms) {
      ensure();
      while (toasts.children.length >= 3) toasts.firstChild.remove();
      var t = el('div', { class: 'toast' }, html);
      toasts.appendChild(t);
      setTimeout(function () { t.remove(); }, ms || 6000);
    }
    function showTip(x, y, html) { ensure(); tip.innerHTML = html; tip.style.left = Math.min(x + 14, innerWidth - 200) + 'px'; tip.style.top = (y + 16) + 'px'; tip.classList.add('show'); }
    function hideTip() { if (tip) tip.classList.remove('show'); }
    return { open: open, close: close, toast: toast, showTip: showTip, hideTip: hideTip, isOpen: function () { return !!(ov && ov.classList.contains('show')); } };
  })();

  /* ================= живые обновления ================= */
  var live = (function () {
    var subs = [], es = null, pollTimer = null;
    function stop() { if (es) { try { es.close(); } catch (e) { /* */ } es = null; } }
    function start() {
      if (es || pollTimer || !subs.length || document.hidden) return;
      if (!window.EventSource) { pollTimer = setInterval(function () { emit({ all: true }); }, 30000); return; }
      try {
        es = new EventSource(API + '/api/stream');
        es.addEventListener('change', function (e) { var d = {}; try { d = JSON.parse(e.data); } catch (x) { /* */ } emit(d); });
        var fails = 0;
        es.onerror = function () { if (++fails > 6 && !pollTimer) { pollTimer = setInterval(function () { emit({ all: true }); }, 30000); } };
        es.onopen = function () { fails = 0; };
      } catch (e) { pollTimer = setInterval(function () { emit({ all: true }); }, 30000); }
    }
    function emit(d) { subs.forEach(function (fn) { try { fn(d); } catch (e) { /* */ } }); }
    // фоновые вкладки не держат соединение: браузер даёт на один сервер всего ~6 соединений,
    // и несколько открытых вкладок с «живым» потоком могли не пустить запрос афиши
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { stop(); return; }
      start(); emit({ all: true, wake: true });
    });
    addEventListener('pagehide', stop);
    addEventListener('pageshow', function (e) { if (e.persisted) { start(); emit({ all: true, wake: true }); } });
    return { on: function (fn) { subs.push(fn); start(); } };
  })();

  var UPCOMING_CSS = BASE +
    '.up{max-width:1920px;margin:0 auto;padding:0 30px}' +
    '.up-h{font-size:clamp(15px,1.2vw,20px);font-weight:700;letter-spacing:.02em;text-transform:uppercase;margin:0 0 22px;line-height:1.2}' +
    '.retry{background:none;border:0;padding:0;color:#1f2253;text-decoration:underline;font-size:inherit}' +
    '.ug{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}.ug>.empty{grid-column:1/-1}' +
    '.uc{display:flex;gap:10px;min-width:0;border:1px solid #1a1a1a;padding:8px;color:inherit;text-decoration:none;background:transparent;transition:background-color .3s ease-in-out}' +
    '.uc:hover{background:rgba(31,34,83,.06)}.uc:focus-visible{outline:2px solid #1f2253;outline-offset:2px}' +
    '.up-p{flex:0 0 36%;aspect-ratio:1/1;background:#1f2253 center/cover no-repeat}' +
    '.up-i{display:flex;flex-direction:column;min-width:0;flex:1}' +
    '.up-t{font-size:clamp(15px,1.3vw,21px);font-weight:700;text-transform:uppercase;line-height:1.15;margin:0 0 10px;overflow-wrap:anywhere}' +
    '.up-d,.up-pr{font-size:clamp(11px,.85vw,14px);line-height:1.5}' +
    '.up-f{margin-top:auto;padding-top:10px;font-size:clamp(11px,.9vw,14px);color:#8a8585}.up-f.out{color:#b03a2e}' +
    ':host(.w-m) .ug{grid-template-columns:repeat(2,1fr)}' +
    ':host(.w-s) .up{padding:0 16px}:host(.w-s) .ug{grid-template-columns:1fr 1fr;gap:12px}' +
    ':host(.w-xs) .ug{grid-template-columns:1fr}:host(.w-xs) .up-p{flex-basis:34%}:host(.w-xs) .up-t{font-size:17px}:host(.w-xs) .up-d,:host(.w-xs) .up-pr{font-size:13px}:host(.w-xs) .up-f{font-size:13px}';

  function watchWidth(host, sizes) {
    function apply(w) {
      host.classList.toggle('w-m', w < sizes.m && w >= sizes.s);
      host.classList.toggle('w-s', w < sizes.s);
      host.classList.toggle('w-xs', w < sizes.xs);
    }
    apply(host.getBoundingClientRect().width || innerWidth);
    if (window.ResizeObserver) new ResizeObserver(function (en) { apply(en[0].contentRect.width); }).observe(host);
    else addEventListener('resize', function () { apply(host.getBoundingClientRect().width); });
  }

  var bookingInstance = null;

  /* ================= АФИША ================= */
  function mountAfisha(host) {
    var root = host.attachShadow({ mode: 'open' });
    var bookingUrl = host.getAttribute('data-booking-url') || '/booking';
    var title = host.hasAttribute('data-title') ? host.getAttribute('data-title') : 'Афиша';
    root.innerHTML = '<style>' + AFISHA_CSS + '</style><section class="af">' + (title ? '<h2 class="af-h serif">' + esc(title) + '</h2>' : '') + '<div class="grid" aria-busy="true"><div class="empty">Загружаем афишу…</div></div></section>';
    var grid = root.querySelector('.grid');
    watchWidth(host, { m: 1000, s: 760, xs: 480 });

    function linkFor(id) {
      var u = new URL(bookingUrl, location.href);
      u.searchParams.set('film', id);
      return u;
    }
    // заглушка, пока заказчик не загрузил постер: цвета из палитры сайта
    var PALETTE = ['#2c3070', '#5a2a35', '#3a3530', '#2f4a3a', '#4a3a6e', '#6e4a2a'];
    function gradient(id) { var h = 0; for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return 'linear-gradient(160deg,' + PALETTE[h % PALETTE.length] + ',#12142e)'; }
    function render(films) {
      grid.removeAttribute('aria-busy');
      if (!films.length) { grid.innerHTML = '<div class="empty">Скоро здесь появятся новые показы.</div>'; return; }
      grid.innerHTML = '';
      films.forEach(function (f) {
        var meta = [f.year, f.genre, f.country, f.duration ? f.duration + ' мин' : '', f.age].filter(Boolean).join(', ');
        var card = el('article', { class: 'card' + (f.sessions ? '' : ' soon') });
        var bg = f.poster ? 'background-image:url(' + JSON.stringify(f.poster) + ')' : 'background:' + gradient(f.id);
        card.innerHTML = '<button class="poster" type="button" style=\'' + esc(bg) + '\' aria-label="' + esc(f.title) + '"' + (f.sessions ? '' : ' tabindex="-1"') + '>' + (f.poster ? '' : '<span class="ph">' + esc(f.title) + '</span>') + '</button>' +
          '<h3 class="title">' + esc(f.title) + '</h3><div class="meta">' + (f.sessions ? esc(meta) : 'Нет ближайших показов') + '</div>' +
          (f.sessions ? '<button class="go" type="button">Забронировать</button>' : '');
        if (f.sessions) {
          var go = function () {
            var u = linkFor(f.id);
            if (bookingInstance && u.pathname === location.pathname) { history.pushState(null, '', u.pathname + u.search + u.hash); bookingInstance.load(f.id, true); }
            else location.href = u.href;
          };
          card.querySelector('.go').onclick = go;
          card.querySelector('.poster').onclick = go;
        }
        grid.appendChild(card);
      });
    }
    var t = null, loaded = false, tries = 0, retryTimer = null;
    function load() {
      clearTimeout(retryTimer);
      api('GET', '/api/afisha').then(function (d) { loaded = true; tries = 0; render(d.films || []); }, function () {
        if (loaded) return; // афиша уже на экране — не затираем её из-за разового сбоя
        tries++;
        grid.innerHTML = '<div class="empty">Не удалось загрузить афишу. <button class="retry" type="button">Обновить</button></div>';
        grid.querySelector('.retry').onclick = function () { grid.innerHTML = '<div class="empty">Загружаем афишу…</div>'; load(); };
        if (tries < 6) retryTimer = setTimeout(load, Math.min(30000, 3000 * tries));
      });
    }
    live.on(function () { clearTimeout(t); t = setTimeout(load, 800); });
    load();
  }

  /* ================= БЛИЖАЙШИЕ КИНОПОКАЗЫ ================= */
  function mountUpcoming(host) {
    var root = host.attachShadow({ mode: 'open' });
    var bookingUrl = host.getAttribute('data-booking-url') || '/booking';
    var title = host.hasAttribute('data-title') ? host.getAttribute('data-title') : 'Ближайшие кинопоказы';
    var limit = Math.max(1, parseInt(host.getAttribute('data-limit'), 10) || 4);
    root.innerHTML = '<style>' + UPCOMING_CSS + '</style><section class="up">' + (title ? '<h2 class="up-h">' + esc(title) + '</h2>' : '') + '<div class="ug" aria-busy="true"><div class="empty">Загружаем сеансы…</div></div></section>';
    var grid = root.querySelector('.ug');
    watchWidth(host, { m: 1000, s: 760, xs: 480 });

    function linkFor(id) { var u = new URL(bookingUrl, location.href); u.searchParams.set('film', id); return u; }
    function render(shows) {
      grid.removeAttribute('aria-busy');
      shows = shows.slice(0, limit);
      if (!shows.length) { grid.innerHTML = '<div class="empty">Скоро здесь появятся новые показы.</div>'; return; }
      grid.innerHTML = '';
      shows.forEach(function (x) {
        var u = linkFor(x.id);
        var bg = x.poster ? 'background-image:url(' + JSON.stringify(x.poster) + ')' : 'background:#1f2253';
        var left = x.freeSeats > 0 ? 'Свободно ' + x.freeSeats + ' ' + plural(x.freeSeats, 'билет', 'билета', 'билетов') : 'Мест нет';
        var a = el('a', { class: 'uc', href: u.href }, '<div class="up-p" style=\'' + esc(bg) + '\' role="img" aria-label="' + esc(x.title) + '"></div>' +
          '<div class="up-i"><h3 class="up-t">' + esc(x.title) + '</h3><div class="up-d">' + esc(x.weekday + ' ' + x.dateLabel + ', ' + x.time) + '</div>' +
          '<div class="up-pr">От ' + Math.round(x.minPrice) + '₽</div><div class="up-f' + (x.freeSeats > 0 ? '' : ' out') + '">' + esc(left) + '</div></div>');
        a.onclick = function (e) {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
          if (bookingInstance && u.pathname === location.pathname) { e.preventDefault(); history.pushState(null, '', u.pathname + u.search + u.hash); bookingInstance.load(x.id, true); }
        };
        grid.appendChild(a);
      });
    }
    var t = null, loaded = false, tries = 0, retryTimer = null;
    function load() {
      clearTimeout(retryTimer);
      api('GET', '/api/upcoming').then(function (d) { loaded = true; tries = 0; render(d.shows || []); }, function () {
        if (loaded) return;
        tries++;
        grid.innerHTML = '<div class="empty">Не удалось загрузить сеансы. <button class="retry" type="button">Обновить</button></div>';
        grid.querySelector('.retry').onclick = function () { grid.innerHTML = '<div class="empty">Загружаем сеансы…</div>'; load(); };
        if (tries < 6) retryTimer = setTimeout(load, Math.min(30000, 3000 * tries));
      });
    }
    live.on(function () { clearTimeout(t); t = setTimeout(load, 800); });
    load();
  }

  /* ================= БРОНИРОВАНИЕ ================= */
  function mountBooking(host) {
    var root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + BOOKING_CSS + '</style><div class="bk"><div class="empty" style="text-align:center;padding:60px 0">Загружаем сеансы…</div></div>';
    var wrap = root.querySelector('.bk');
    watchWidth(host, { m: 99999, s: 700, xs: 420 });

    var S = { data: null, filmId: filmFromUrl(), cur: null, picked: new Set(), promo: null, quote: null, myHold: null, viewed: {}, picked1: false, flash: [], captchaId: null, sending: false };
    var NS = 'http://www.w3.org/2000/svg';

    function sessionById(id) { return (S.data.sessions || []).find(function (s) { return s.id === id; }) || null; }
    function tableById(id) { return S.data.hall.tables.find(function (t) { return t.id === id; }); }
    function isMine(tableId) { return S.myHold && S.cur && S.myHold.sessionId === S.cur.id && S.myHold.tables.indexOf(tableId) >= 0; }
    function isTaken(tableId) { return S.cur && S.cur.taken.indexOf(tableId) >= 0 && !isMine(tableId); }
    function tablePrice(t) { return S.data.prices[t.id] * t.seats; }

    /* ---------- загрузка ---------- */
    function load(filmId, scroll) {
      if (filmId !== undefined) { S.filmId = filmId; S.cur = null; S.picked.clear(); S.promo = null; S.quote = null; }
      return api('GET', '/api/film' + (S.filmId ? '?id=' + encodeURIComponent(S.filmId) : '')).then(function (d) {
        var prevTaken = S.cur ? S.cur.taken.slice() : null;
        var prevCurId = S.cur ? S.cur.id : null;
        S.data = d;
        if (d.film) S.filmId = d.film.id;
        S.cur = prevCurId ? sessionById(prevCurId) : null;
        if (!S.cur) S.cur = (d.sessions || []).find(function (s) { return s.freeSeats > 0; }) || null;
        if (prevCurId && (!S.cur || S.cur.id !== prevCurId)) { S.picked.clear(); S.quote = null; } // сеанс сняли с продажи — выбор сбрасываем
        if (S.cur && prevTaken && prevCurId === S.cur.id) {
          var newly = S.cur.taken.filter(function (t) { return prevTaken.indexOf(t) < 0 && !isMine(t); });
          var lost = newly.filter(function (t) { return S.picked.has(t); });
          lost.forEach(function (t) { S.picked.delete(t); });
          if (newly.length) {
            S.flash = newly;
            setTimeout(function () { S.flash = []; renderHall(); }, 2400);
            overlay.toast('<b>' + (newly.length > 1 ? 'Столы ' + newly.join(', ') + ' только что заняли' : 'Стол ' + newly[0] + ' только что заняли') + '</b>' + (lost.length ? 'Вы его выбирали — выберите, пожалуйста, другой.' : 'Схема обновилась сама.'));
          }
        }
        render(scroll);
        if (d.film && !S.viewed[d.film.id]) { S.viewed[d.film.id] = true; track('view', d.film.id, d.metrikaId); }
      }, function (e) {
        if (!S.data) wrap.innerHTML = '<div class="nofilm">' + esc(e.message) + '<br><br><button class="btn ghost" type="button">Обновить</button></div>', wrap.querySelector('button').onclick = function () { load(); };
      });
    }

    /* ---------- отрисовка ----------
       Каркас (заголовок, схема, форма) строится один раз на фильм. Живые обновления меняют только
       сеансы, схему и цену — то, что гость вводит в форму, не сбрасывается. */
    function render(scroll) {
      var d = S.data;
      var key = d.film ? d.film.id + '|' + (d.sessions.length ? 1 : 0) : 'none';
      if (S.shellKey !== key) { S.shellKey = key; buildShell(); }
      if (d.film) {
        renderHeader();
        if (d.sessions.length) { renderSessions(); renderHall(); renderPrice(); validate(); }
      }
      if (scroll) setTimeout(function () { host.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
    }

    function buildShell() {
      var d = S.data;
      if (!d.film) { wrap.innerHTML = '<div class="nofilm">Сейчас нет открытых показов. Загляните позже — афиша обновляется.</div>'; return; }
      var html = '<section class="film"><h1 class="serif"></h1><p class="desc"></p><div class="info"></div></section>';
      if (!d.sessions.length) {
        wrap.innerHTML = html + '<div class="sessions"><p class="lbl">Выберите дату</p><div class="empty">Ближайших показов пока нет — загляните позже.</div></div>';
        return;
      }
      html += '<div class="sessions"><p class="lbl">Выберите дату</p><div class="sgrid" role="list"></div></div>' +
        '<p class="lbl hall-lbl">Выберите стол — бронируется целиком</p><div class="hall"><svg role="group" aria-label="Схема зала"></svg></div>' +
        '<div class="under"><div><div class="legend"><span><i></i>Свободно</span><span><i class="l2"></i>Ваш выбор</span><span><i class="l3"></i>Занято</span></div>' +
        '<div class="live"><i></i>Места обновляются в реальном времени</div></div>' +
        '<div class="price"><small class="from"></small><div class="sum" aria-live="polite">0 ₽</div></div></div>' +
        '<div class="picked"></div>' + formHtml();
      var keep = captureForm();
      wrap.innerHTML = html;
      restoreForm(keep);
      bindForm();
    }

    function renderHeader() {
      var d = S.data, f = d.film, v = d.venue || {};
      wrap.querySelector('.film h1').textContent = f.title;
      var desc = wrap.querySelector('.film .desc');
      desc.textContent = f.description || '';
      desc.style.display = f.description ? '' : 'none';
      wrap.querySelector('.info').innerHTML = (f.age ? '<div><span>Возраст</span><b>' + esc(f.age) + '</b></div>' : '') +
        '<div><span>Стоимость</span><b>От ' + fmtNum(d.minPrice) + ' / место</b></div>' +
        '<div><span>Бронь</span><b>Стол целиком, не место за столом</b></div>' +
        '<div><span>Место</span><b>' + esc(v.place || '') + '<br>' + esc(v.address || '') + '</b></div>';
      var from = wrap.querySelector('.from');
      if (from) from.textContent = 'от ' + fmtNum(d.minPrice) + ' ₽ / место';
    }

    function renderSessions() {
      var g = wrap.querySelector('.sgrid'); if (!g) return;
      var list = S.data.sessions;
      g.style.gridTemplateRows = host.classList.contains('w-s') ? '' : 'repeat(' + Math.ceil(list.length / 2) + ', auto)';
      g.innerHTML = '';
      list.forEach(function (s) {
        var full = s.freeSeats === 0;
        var b = el('button', { type: 'button', role: 'listitem', class: 'sess' + (S.cur && S.cur.id === s.id ? ' on' : '') + (full ? ' full' : ''), 'aria-pressed': S.cur && S.cur.id === s.id ? 'true' : 'false' });
        b.innerHTML = '<span class="wd">' + esc(s.weekday) + '</span><span class="d">' + esc(s.dateLabel) + '</span><span class="t">' + esc(s.time.replace(':', '.')) + '</span><span class="left">' +
          (full ? 'Мест нет · встать в лист ожидания' : 'Осталось ' + seatsWord(s.freeSeats)) + '</span>';
        b.onclick = function () {
          if (full) { openWaitlist(s); return; }
          if (S.cur && S.cur.id === s.id) return;
          S.cur = s; S.picked.clear(); S.quote = null; renderSessions(); renderHall(); renderPrice(); validate();
        };
        g.appendChild(b);
      });
    }

    function renderHall() {
      var svg = wrap.querySelector('.hall svg'); if (!svg) return;
      var hall = S.data.hall;
      var narrow = host.classList.contains('w-s');
      svg.setAttribute('viewBox', narrow ? hall.mobileViewBox : hall.viewBox);
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      function n(tag, a, p) { var e = document.createElementNS(NS, tag); for (var k in a) e.setAttribute(k, a[k]); (p || svg).appendChild(e); return e; }
      var sc = hall.screen;
      n('rect', { x: sc.x, y: sc.y, width: sc.w, height: sc.h, fill: '#1f2253' });
      var lbl = n('text', { x: sc.x + sc.w / 2, y: sc.labelY, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 700, 'letter-spacing': 1, fill: '#1f2253', 'font-family': 'IglaInter, Arial, sans-serif' });
      lbl.textContent = 'ЭКРАН';
      hall.tables.forEach(function (t) {
        var busy = !S.cur || isTaken(t.id);
        var sel = S.picked.has(t.id) || isMine(t.id);
        var g = n('g', { class: 'tbl' + (busy ? ' busy' : '') + (sel ? ' sel' : '') + (S.flash.indexOf(t.id) >= 0 ? ' flash' : ''), tabindex: busy ? '-1' : '0', role: 'button',
          'aria-pressed': sel ? 'true' : 'false', 'aria-label': 'Стол ' + t.id + ', ' + seatsWord(t.seats) + ', ' + fmtNum(S.data.prices[t.id]) + ' рублей за место' + (busy ? ', занят' : '') });
        var half = t.shape === 'round' ? t.r : t.s / 2, chW = 20, gap = 6, rowW = t.seats * chW + (t.seats - 1) * gap;
        for (var i = 0; i < t.seats; i++) n('rect', { class: 'ch', x: t.x - rowW / 2 + i * (chW + gap), y: t.y - half - 32, width: chW, height: chW }, g);
        if (t.shape === 'round') n('circle', { class: 'shape', cx: t.x, cy: t.y, r: t.r }, g);
        else n('rect', { class: 'shape', x: t.x - t.s / 2, y: t.y - t.s / 2, width: t.s, height: t.s }, g);
        if (!busy) {
          g.addEventListener('click', function () { toggle(t); if (matchMedia('(hover: none)').matches) overlay.hideTip(); });
          g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(t); } });
        }
        g.addEventListener('mousemove', function (e) {
          if (matchMedia('(hover: none)').matches) return;
          overlay.showTip(e.clientX, e.clientY, busy ? 'Стол ' + t.id + ' · занят' : 'Стол ' + t.id + ' · ' + seatsWord(t.seats) + '<br><b>' + fmtRub(S.data.prices[t.id]) + '</b> за место');
        });
        g.addEventListener('mouseleave', overlay.hideTip);
      });
    }

    function toggle(t) {
      if (!S.cur || S.myHold) return;
      if (S.picked.has(t.id)) S.picked.delete(t.id); else S.picked.add(t.id);
      if (!S.picked1 && S.picked.size) { S.picked1 = true; track('pick', S.data.film.id, S.data.metrikaId); }
      setFormError('');
      renderHall(); renderPrice(); validate();
      if (S.promo) requote();
    }

    function selection() {
      var sel = Array.from(S.picked).sort(function (a, b) { return a - b; }).map(tableById);
      var base = sel.reduce(function (a, t) { return a + tablePrice(t); }, 0);
      var disc = S.quote && S.quote.ok ? S.quote.discount : 0;
      return { sel: sel, base: base, discount: disc, total: base - disc, seats: sel.reduce(function (a, t) { return a + t.seats; }, 0) };
    }

    function renderPrice() {
      var sumEl = wrap.querySelector('.sum'); if (!sumEl) return;
      var c = selection();
      sumEl.innerHTML = c.discount ? '<s>' + fmtNum(c.base) + '</s>' + fmtRub(c.total) : fmtRub(c.total);
      var txt;
      if (!S.cur) txt = 'Выберите дату и время.';
      else if (!c.sel.length) txt = 'Наведите на стол, чтобы увидеть цену за место. Нажмите, чтобы выбрать.';
      else if (c.sel.length > 3) txt = 'Выбрано ' + c.sel.length + ' ' + plural(c.sel.length, 'стол', 'стола', 'столов') + ' (№ ' + c.sel.map(function (t) { return t.id; }).join(', ') + '), ' + seatsWord(c.seats);
      else txt = c.sel.map(function (t) { return 'Стол ' + t.id + ': ' + t.seats + ' × ' + fmtRub(S.data.prices[t.id]) + ' = ' + fmtRub(tablePrice(t)); }).join(' · ');
      if (c.discount) txt += ' · скидка ' + fmtRub(c.discount);
      wrap.querySelector('.picked').textContent = txt;
    }

    /* ---------- форма ---------- */
    function policyLink(url, text) { return url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + text + '</a>' : text; }
    function formHtml() {
      var p = S.data.policy || {};
      return '<form novalidate><div class="row">' +
        '<label class="fld"><span>Имя</span><input name="firstName" placeholder="Иван" autocomplete="given-name" maxlength="60"><em class="ferr"></em></label>' +
        '<label class="fld"><span>Фамилия</span><input name="lastName" placeholder="Иванов" autocomplete="family-name" maxlength="60"><em class="ferr"></em></label>' +
        '<label class="fld"><span>E-mail</span><input name="email" type="email" inputmode="email" placeholder="you@example.com" autocomplete="email" maxlength="120"><em class="ferr"></em></label>' +
        '<label class="fld"><span>Телефон</span><input name="phone" type="tel" inputmode="tel" placeholder="+7 (945) 545-66-75" autocomplete="tel" maxlength="22"><em class="ferr"></em></label></div>' +
        '<label class="fld"><span>Пожелания и аллергии</span><textarea name="wishes" rows="1" placeholder="Особые пожелания, аллергии..." maxlength="500"></textarea></label>' +
        '<div class="promo"><label class="fld"><span>Промокод или сертификат</span><input name="promo" placeholder="Если есть" autocomplete="off" maxlength="40"></label><button type="button" class="apply">Применить</button></div>' +
        '<div class="pmsg"></div>' +
        '<label class="chk"><input type="checkbox" name="agree"><span>Нажимая кнопку «Перейти к оплате», я подтверждаю ознакомление с ' + policyLink(p.agreementUrl, 'пользовательским соглашением') + ', даю своё ' + policyLink(p.consentUrl, 'согласие на обработку персональных данных') + ' и соглашаюсь с ' + policyLink(p.privacyUrl, 'политикой обработки персональных данных') + '.</span></label>' +
        '<label class="chk"><input type="checkbox" name="newsletter"><span>Хочу получать письма с анонсами следующих показов и даю согласие на получение рассылки.</span></label>' +
        '<div class="captcha"></div>' +
        '<button class="btn pay" type="submit" disabled>Перейти к оплате</button><div class="formerr" role="alert"></div>' +
        '<p class="note">После оплаты подтверждение брони придёт на указанную почту — если письма нет несколько минут, загляните в папку «Спам».</p></form>';
    }
    function captureForm() {
      var f = wrap.querySelector('form'); if (!f) return null;
      var o = {}; Array.prototype.forEach.call(f.elements, function (i) { if (i.name) o[i.name] = i.type === 'checkbox' ? i.checked : i.value; });
      o.__pmsg = (wrap.querySelector('.pmsg') || {}).outerHTML; return o;
    }
    function restoreForm(o) {
      var f = wrap.querySelector('form'); if (!f || !o) return;
      Array.prototype.forEach.call(f.elements, function (i) { if (i.name && o[i.name] !== undefined) { if (i.type === 'checkbox') i.checked = o[i.name]; else i.value = o[i.name]; } });
      if (o.__pmsg) wrap.querySelector('.pmsg').outerHTML = o.__pmsg;
    }
    function fields() {
      var f = wrap.querySelector('form');
      return { firstName: f.firstName.value.trim(), lastName: f.lastName.value.trim(), email: f.email.value.trim(), phone: f.phone.value.trim(), wishes: f.wishes.value.trim(), promo: f.promo.value.trim(), agree: f.agree.checked, newsletter: f.newsletter.checked };
    }
    function clientErrors(v) {
      var e = {};
      if (!v.firstName) e.firstName = 'Укажите имя';
      if (!v.lastName) e.lastName = 'Укажите фамилию';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) e.email = 'Проверьте e-mail';
      if (v.phone.replace(/\D/g, '').length < 11) e.phone = 'Проверьте номер телефона';
      if (!v.agree) e.agree = 'Нужно согласие';
      return e;
    }
    function validate() {
      var btn = wrap.querySelector('.pay'); if (!btn) return false;
      var v = fields();
      var ok = !!S.cur && S.picked.size > 0 && !Object.keys(clientErrors(v)).length && !S.sending;
      btn.disabled = !ok;
      return ok;
    }
    function showFieldErrors(errs) {
      var f = wrap.querySelector('form');
      ['firstName', 'lastName', 'email', 'phone'].forEach(function (k) {
        var lab = f[k].closest('.fld'); lab.classList.toggle('err', !!errs[k]); lab.querySelector('.ferr').textContent = errs[k] || '';
      });
      f.agree.closest('.chk').classList.toggle('err', !!errs.agree);
    }
    function setFormError(m) { var e = wrap.querySelector('.formerr'); if (e) e.textContent = m || ''; }

    var quoteTimer = null;
    function requote() {
      clearTimeout(quoteTimer);
      quoteTimer = setTimeout(function () {
        if (!S.promo || !S.cur || !S.picked.size) { S.quote = null; renderPrice(); return; }
        api('POST', '/api/quote', { sessionId: S.cur.id, tables: Array.from(S.picked), promo: S.promo }).then(function (q) { S.quote = q; renderPrice(); }, function () { /* оставляем как было */ });
      }, 250);
    }

    function bindForm() {
      var f = wrap.querySelector('form');
      f.addEventListener('input', function (e) {
        if (e.target.name === 'phone') maskPhone(e.target);
        var lab = e.target.closest('.fld'); if (lab) { lab.classList.remove('err'); var fe = lab.querySelector('.ferr'); if (fe) fe.textContent = ''; }
        if (e.target.name === 'promo' && S.promo && e.target.value.trim().toUpperCase() !== S.promo) { S.promo = null; S.quote = null; var pm = wrap.querySelector('.pmsg'); pm.textContent = ''; pm.className = 'pmsg'; renderPrice(); }
        setFormError(''); validate();
      });
      f.addEventListener('change', function (e) { if (e.target.type === 'checkbox') { e.target.closest('.chk').classList.remove('err'); validate(); } });
      f.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
      f.querySelector('.apply').onclick = applyPromo;
      f.promo.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); applyPromo(); } });
      if (S.data.captchaKey) setupCaptcha(f.querySelector('.captcha'));
      validate();
    }
    function maskPhone(inp) {
      var d = inp.value.replace(/\D/g, '');
      if (!d) { inp.value = ''; return; }
      if (d[0] === '8') d = '7' + d.slice(1);
      if (d[0] !== '7') d = '7' + d;
      d = d.slice(0, 11);
      var p = [d.slice(1, 4), d.slice(4, 7), d.slice(7, 9), d.slice(9, 11)];
      inp.value = '+7' + (p[0] ? ' (' + p[0] : '') + (p[0].length === 3 ? ')' : '') + (p[1] ? ' ' + p[1] : '') + (p[2] ? '-' + p[2] : '') + (p[3] ? '-' + p[3] : '');
    }
    function applyPromo() {
      var f = wrap.querySelector('form'), pm = wrap.querySelector('.pmsg');
      var code = f.promo.value.trim().toUpperCase();
      if (!code) { S.promo = null; S.quote = null; pm.textContent = ''; pm.className = 'pmsg'; renderPrice(); return; }
      if (!S.cur || !S.picked.size) { pm.className = 'pmsg bad'; pm.textContent = 'Сначала выберите стол'; return; }
      api('POST', '/api/quote', { sessionId: S.cur.id, tables: Array.from(S.picked), promo: code }).then(function (q) {
        if (q.ok) { S.promo = code; S.quote = q; pm.className = 'pmsg ok'; pm.textContent = q.message; }
        else { S.promo = null; S.quote = null; pm.className = 'pmsg bad'; pm.textContent = q.message || 'Код не подошёл'; }
        renderPrice();
      }, function (e) { pm.className = 'pmsg bad'; pm.textContent = e.message; });
    }

    /* ---------- капча (Яндекс SmartCaptcha, если включена) ---------- */
    var captchaResolve = null;
    function setupCaptcha(box) {
      var key = S.data.captchaKey;
      var lightBox = document.getElementById('igla-captcha-box');
      if (!lightBox) { lightBox = el('div', { id: 'igla-captcha-box' }); document.body.appendChild(lightBox); }
      function render() {
        if (S.captchaId !== null || !window.smartCaptcha) return;
        S.captchaId = window.smartCaptcha.render(lightBox, { sitekey: key, invisible: true, callback: function (token) { if (captchaResolve) { captchaResolve(token); captchaResolve = null; } } });
      }
      if (window.smartCaptcha) render();
      else if (!document.getElementById('igla-captcha-js')) {
        window.__iglaCaptchaReady = render;
        var s = el('script', { id: 'igla-captcha-js', src: 'https://smartcaptcha.yandexcloud.net/captcha.js?render=onload&onload=__iglaCaptchaReady', defer: '' });
        document.head.appendChild(s);
      } else { var prev = window.__iglaCaptchaReady; window.__iglaCaptchaReady = function () { if (prev) prev(); render(); }; }
    }
    function captchaToken() {
      if (!S.data.captchaKey) return Promise.resolve('');
      if (!window.smartCaptcha || S.captchaId === null) return Promise.resolve('');
      return new Promise(function (resolve) {
        captchaResolve = resolve;
        try { window.smartCaptcha.execute(S.captchaId); } catch (e) { resolve(''); }
        setTimeout(function () { if (captchaResolve) { captchaResolve(''); captchaResolve = null; } }, 60000);
      });
    }

    /* ---------- оплата ---------- */
    function submit() {
      if (S.sending) return;
      var v = fields(), errs = clientErrors(v);
      showFieldErrors(errs);
      if (!S.cur || !S.picked.size) { setFormError('Выберите стол на схеме'); return; }
      if (Object.keys(errs).length) { setFormError('Проверьте поля формы'); return; }
      S.sending = true; validate();
      var btn = wrap.querySelector('.pay'); btn.textContent = 'Секунду…';
      track('pay', S.data.film.id, S.data.metrikaId);
      var tables = Array.from(S.picked);
      captchaToken().then(function (token) {
        return api('POST', '/api/bookings', { sessionId: S.cur.id, tables: tables, firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, wishes: v.wishes, newsletter: v.newsletter, agree: v.agree, promo: S.promo || '', captchaToken: token });
      }).then(function (r) {
        if (r.status === 'paid') { store(PENDING_KEY, null); showSuccess({ status: 'paid', email: v.email, ticketUrl: null }); S.picked.clear(); load(); return; }
        S.myHold = { publicId: r.publicId, sessionId: S.cur.id, tables: tables };
        store(PENDING_KEY, { publicId: r.publicId, expiresAt: r.expiresAt, filmId: S.data.film.id });
        showRedirect(r);
      }, function (e) {
        var d = e.data || {};
        if (d.error === 'VALIDATION' && d.fields) { showFieldErrors(d.fields); setFormError(e.message); }
        else if (d.error === 'PROMO') { var pm = wrap.querySelector('.pmsg'); pm.className = 'pmsg bad'; pm.textContent = e.message; S.promo = null; S.quote = null; renderPrice(); setFormError(e.message); }
        else if (d.error === 'TAKEN') { if (d.taken && S.cur) S.cur.taken = d.taken; tables.forEach(function (t) { if (d.taken && d.taken.indexOf(t) >= 0) S.picked.delete(t); }); renderHall(); renderPrice(); setFormError(e.message); load(); }
        else setFormError(e.message);
      }).then(function () {
        S.sending = false;
        var b = wrap.querySelector('.pay'); if (b) b.textContent = 'Перейти к оплате';
        validate();
      });
    }

    var timerId = null;
    function startTimer(node, expiresAt, onEnd) {
      clearInterval(timerId);
      function t() { var left = expiresAt - Date.now(); node.textContent = mmss(left); if (left <= 0) { clearInterval(timerId); if (onEnd) onEnd(); } }
      t(); timerId = setInterval(t, 1000);
    }

    function showRedirect(r) {
      var c = selection();
      var m = overlay.open('<h3 class="serif">Стол закреплён за вами</h3><p>Оплатите в течение</p><div class="timer">—</div>' +
        '<p>иначе стол снова станет свободным</p><div class="box"><b>' + esc(S.cur.weekday + ', ' + S.cur.dateLabel + ', ' + S.cur.time) + '</b><br>' +
        (c.sel.length > 1 ? 'Столы ' : 'Стол ') + c.sel.map(function (t) { return t.id; }).join(', ') + ' · к оплате <b>' + fmtRub(r.amount) + '</b></div>' +
        '<a class="btn" data-focus href="' + esc(r.paymentUrl) + '">Перейти к оплате</a><button class="btn ghost cancel" type="button">Отменить бронь</button>', { closable: false });
      startTimer(m.querySelector('.timer'), r.expiresAt, function () { holdExpired(); });
      m.querySelector('.cancel').onclick = function () { cancelHold(r.publicId); };
      setTimeout(function () { if (overlay.isOpen() && S.myHold && S.myHold.publicId === r.publicId) location.href = r.paymentUrl; }, 1500);
    }

    function cancelHold(publicId) {
      clearInterval(timerId);
      api('POST', '/api/bookings/' + encodeURIComponent(publicId) + '/cancel').catch(function () { /* истечёт сама */ });
      store(PENDING_KEY, null); S.myHold = null; S.picked.clear();
      overlay.close(); load();
    }
    function holdExpired() {
      store(PENDING_KEY, null); S.myHold = null; S.picked.clear();
      overlay.open('<h3 class="serif">Время брони истекло</h3><p>Стол снова свободен. Если его ещё не заняли — выберите заново.</p><button class="btn" type="button" data-focus>Понятно</button>', { onClose: function () { load(); } })
        .querySelector('.btn').onclick = overlay.close;
    }

    function showSuccess(b) {
      clearInterval(timerId);
      var afishaUrl = host.getAttribute('data-afisha-url') || '';
      var m = overlay.open('<h3 class="serif">До встречи на киноужине!</h3><p>Оплата прошла успешно. Билеты отправили на вашу почту' + (b.email ? ' <b>' + esc(b.email) + '</b>' : '') + '.</p>' +
        (b.ticketUrl ? '<a class="btn ghost" href="' + esc(b.ticketUrl) + '" target="_blank" rel="noopener">Открыть билет</a>' : '') +
        '<button class="btn back" type="button" data-focus>Вернуться к афише</button>', {});
      m.querySelector('.back').onclick = function () { overlay.close(); if (afishaUrl) location.href = afishaUrl; };
    }

    function showFail(pid, b) {
      var m = overlay.open('<h3 class="serif">Оплата не прошла</h3><p>Банк не подтвердил платёж. Стол пока закреплён за вами — можно попробовать ещё раз, например другой картой или через СБП.</p>' +
        '<div class="timer">—</div><p>осталось на оплату</p><button class="btn retry" type="button" data-focus>Попробовать ещё раз</button><button class="btn ghost cancel" type="button">Отменить бронь</button>', { closable: false });
      startTimer(m.querySelector('.timer'), b.expiresAt, function () { holdExpired(); });
      m.querySelector('.retry').onclick = function () {
        var btn = this; btn.disabled = true; btn.textContent = 'Секунду…';
        api('POST', '/api/bookings/' + encodeURIComponent(pid) + '/pay').then(function (r) { location.href = r.paymentUrl; }, function (e) { btn.disabled = false; btn.textContent = 'Попробовать ещё раз'; overlay.toast('<b>Не получилось</b>' + esc(e.message)); if (e.status === 410) holdExpired(); });
      };
      m.querySelector('.cancel').onclick = function () { cancelHold(pid); };
    }

    function showPending(pid, b) {
      S.myHold = { publicId: pid, sessionId: b.session.id, tables: b.tables };
      var m = overlay.open('<h3 class="serif">У вас есть неоплаченная бронь</h3><div class="box"><b>' + esc(b.film.title) + '</b><br>' + esc(b.session.label) + '<br>' +
        (b.tables.length > 1 ? 'Столы ' : 'Стол ') + b.tables.join(', ') + ' · к оплате <b>' + fmtRub(b.amount) + '</b></div>' +
        '<p>Стол закреплён ещё</p><div class="timer">—</div><button class="btn pay2" type="button" data-focus>Оплатить</button><button class="btn ghost cancel" type="button">Отменить бронь</button>', { closable: false });
      startTimer(m.querySelector('.timer'), b.expiresAt, function () { holdExpired(); });
      m.querySelector('.pay2').onclick = function () {
        var btn = this; btn.disabled = true;
        api('POST', '/api/bookings/' + encodeURIComponent(pid) + '/pay').then(function (r) { location.href = r.paymentUrl; }, function (e) { btn.disabled = false; overlay.toast('<b>Не получилось</b>' + esc(e.message)); if (e.status === 410) holdExpired(); });
      };
      m.querySelector('.cancel').onclick = function () { cancelHold(pid); };
    }

    /* Возврат со страницы банка: проверяем статус, пока банк не пришлёт подтверждение. */
    function checkReturn(pid, fromFail) {
      var started = Date.now();
      overlay.open('<h3 class="serif">Проверяем оплату</h3><div class="spin"></div><p>Это займёт несколько секунд.</p>', { closable: false });
      (function poll() {
        api('GET', '/api/bookings/' + encodeURIComponent(pid)).then(function (b) {
          if (b.status === 'paid') { store(PENDING_KEY, null); S.myHold = null; S.picked.clear(); showSuccess(b); load(); return; }
          if (b.status === 'pending') {
            if (fromFail || b.paymentFailed) { showFail(pid, b); return; }
            if (Date.now() - started < 45000) { setTimeout(poll, 1500); return; }
            showPending(pid, b); return;
          }
          store(PENDING_KEY, null); S.myHold = null;
          if (b.status === 'conflict') {
            overlay.open('<h3 class="serif">Оплата пришла слишком поздно</h3><p>Пока шла оплата, время брони истекло и стол успели занять. Деньги уже возвращаются на вашу карту — мы написали об этом на почту.</p><button class="btn" type="button" data-focus>Понятно</button>', { onClose: function () { load(); } }).querySelector('.btn').onclick = overlay.close;
          } else {
            overlay.open('<h3 class="serif">Бронь не оплачена</h3><p>Время брони истекло, деньги не списаны. Выберите стол заново — если он ещё свободен.</p><button class="btn" type="button" data-focus>Выбрать стол</button>', { onClose: function () { load(); } }).querySelector('.btn').onclick = overlay.close;
          }
        }, function (e) {
          if (Date.now() - started < 45000) { setTimeout(poll, 2500); return; }
          overlay.open('<h3 class="serif">Не удалось проверить оплату</h3><p>' + esc(e.message) + ' Если деньги списались — билет придёт на почту.</p><button class="btn" type="button">Понятно</button>', {}).querySelector('.btn').onclick = overlay.close;
        });
      })();
    }

    /* ---------- лист ожидания ---------- */
    function openWaitlist(s) {
      var m = overlay.open('<h3 class="serif">Мест нет, но может освободиться</h3><p>' + esc(S.data.film.title) + ', ' + esc(s.weekday + ', ' + s.dateLabel + ', ' + s.time) + ' — все столы заняты. Оставьте почту: если кто-то откажется от брони, мы напишем вам первым.</p>' +
        '<label class="fld"><span>Имя</span><input name="n" autocomplete="name" maxlength="60" data-focus></label><label class="fld"><span>E-mail</span><input name="e" type="email" autocomplete="email" maxlength="120"></label>' +
        '<div class="err"></div><button class="btn send" type="button">Сообщить мне</button>', {});
      m.querySelector('.send').onclick = function () {
        var btn = this, name = m.querySelector('[name=n]').value.trim(), email = m.querySelector('[name=e]').value.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { m.querySelector('.err').textContent = 'Проверьте e-mail'; return; }
        btn.disabled = true;
        api('POST', '/api/waitlist', { sessionId: s.id, name: name, email: email }).then(function () {
          overlay.close(); overlay.toast('<b>Вы в листе ожидания</b>Напишем на ' + esc(email) + ', как только освободится стол.');
        }, function (e) { btn.disabled = false; m.querySelector('.err').textContent = e.message; if (e.data && e.data.error === 'HAS_SEATS') load(); });
      };
    }

    /* ---------- старт ---------- */
    bookingInstance = { load: load };
    var lt = null;
    live.on(function (d) {
      if (!S.data) return;
      if (d.all || !S.data.film || d.film === S.data.film.id) { clearTimeout(lt); lt = setTimeout(function () { load(); }, d.wake ? 0 : 300); }
    });
    if (window.ResizeObserver) { var lastNarrow = null; new ResizeObserver(function () { var n = host.classList.contains('w-s'); if (n !== lastNarrow && S.data && S.data.film) { lastNarrow = n; renderSessions(); renderHall(); } }).observe(host); }
    addEventListener('popstate', function () { var f = filmFromUrl(); if (f && (!S.data || !S.data.film || S.data.film.id !== f)) load(f, true); });

    var paidPid = getParam('igla_paid'), failPid = getParam('igla_fail');
    if (paidPid || failPid) {
      try { var u = new URL(location.href); u.searchParams.delete('igla_paid'); u.searchParams.delete('igla_fail'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (e) { /* */ }
    }
    load().then(function () {
      if (paidPid || failPid) { checkReturn(paidPid || failPid, !!failPid && !paidPid); return; }
      var pend = store(PENDING_KEY);
      if (pend && pend.publicId) {
        if (pend.expiresAt && pend.expiresAt < Date.now() - 60000) { store(PENDING_KEY, null); return; }
        resumePending(pend.publicId);
      }
    });
    // вернулись кнопкой «Назад» со страницы банка (страница из кеша браузера)
    addEventListener('pageshow', function (e) { if (e.persisted) { var p = store(PENDING_KEY); if (p && p.publicId) resumePending(p.publicId); else load(); } });

    function resumePending(pid) {
      clearInterval(timerId);
      api('GET', '/api/bookings/' + encodeURIComponent(pid)).then(function (b) {
        if (b.status === 'paid') { store(PENDING_KEY, null); S.myHold = null; S.picked.clear(); showSuccess(b); load(); }
        else if (b.status === 'pending' && b.expiresAt > Date.now()) { if (b.paymentFailed) showFail(pid, b); else showPending(pid, b); }
        else { store(PENDING_KEY, null); S.myHold = null; if (overlay.isOpen()) overlay.close(); load(); }
      }, function () { /* нет связи — попробуем при следующем открытии */ });
    }
  }

  /* ================= поиск мест для блоков ================= */
  function scan() {
    var nodes = document.querySelectorAll('[data-igla]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.__igla) continue;
      n.__igla = true;
      var kind = n.getAttribute('data-igla');
      try {
        if (kind === 'afisha') mountAfisha(n);
        else if (kind === 'upcoming') mountUpcoming(n);
        else if (kind === 'booking') { if (bookingInstance) { n.textContent = ''; continue; } mountBooking(n); }
      } catch (e) { if (window.console) console.error('[igla]', e); }
    }
  }
  window.__iglaWidget = { scan: scan, api: API };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan); else scan();
  if (window.MutationObserver) new MutationObserver(function (list) { for (var i = 0; i < list.length; i++) if (list[i].addedNodes.length) { scan(); break; } }).observe(document.documentElement, { childList: true, subtree: true });
})();
