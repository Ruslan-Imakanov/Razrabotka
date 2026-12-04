/* Админка ИГЛА: фильмы, сеансы, столы, брони, гости, вход по QR, промокоды, лист ожидания, аналитика, настройки. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  var STATUS = {
    paid: ['Оплачено', ''], pending: ['Ждёт оплаты', 'warn'], cancelled: ['Отменено', 'red'], conflict: ['Возврат: оплата опоздала', 'red'],
    expired: ['Время истекло', 'gray'], abandoned: ['Гость отказался', 'gray'], failed: ['Ошибка платежа', 'gray'],
  };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtRub(n) { return Math.round(n || 0).toLocaleString('ru-RU').replace(/\s/g, ' ') + ' ₽'; }
  function plural(n, a, b, c) { var m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : (m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c); }
  function stamp(ms) {
    if (!ms) return '';
    var d = new Date(ms + 3 * 3600e3);
    return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()].slice(0, 3) + ', ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
  function todayMsk() { var d = new Date(Date.now() + 3 * 3600e3); return d.toISOString().slice(0, 10); }
  function addDays(date, n) { var p = date.split('-').map(Number); var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)); return d.toISOString().slice(0, 10); }
  function debounce(fn, ms) { var t; return function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); }; }

  function api(method, url, body, raw) {
    var opt = { method: method, credentials: 'same-origin', headers: { 'X-Requested-With': 'igla-admin' } };
    if (raw) { opt.headers['Content-Type'] = raw.type; opt.body = raw.body; }
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(url, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401 && url.indexOf('/login') < 0) { showLogin(); var e0 = new Error('Нужно войти'); e0.silent = true; throw e0; }
        if (!r.ok) { var e = new Error(d.message || 'Ошибка ' + r.status); e.data = d; e.status = r.status; throw e; }
        return d;
      });
    }, function () { throw new Error('Нет связи с сервером'); });
  }
  function toast(html, bad, ms) {
    var box = $('#toasts');
    while (box.children.length >= 3) box.firstChild.remove();
    var t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.innerHTML = html; box.appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 5000);
  }
  function fail(e) { if (!e.silent) toast('<b>Не получилось</b>' + esc(e.message), true, 7000); }

  /* ---------- модальное окно ---------- */
  function modal(html) {
    $('#mod').innerHTML = html; $('#ov').classList.add('show');
    var f = $('#mod [data-focus]') || $('#mod input, #mod button'); if (f) setTimeout(function () { f.focus(); }, 30);
    return $('#mod');
  }
  function closeModal() { $('#ov').classList.remove('show'); }
  $('#ov').addEventListener('click', function (e) { if (e.target.id === 'ov') closeModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
  function confirmBox(title, text, okText, danger) {
    return new Promise(function (resolve) {
      var m = modal('<h3>' + esc(title) + '</h3><p>' + text + '</p><div class="row-actions"><button class="mini" type="button" data-r="0">Отмена</button><button class="mini ' + (danger ? 'red' : 'solid') + '" type="button" data-r="1" data-focus>' + esc(okText || 'OK') + '</button></div>');
      $$('[data-r]', m).forEach(function (b) { b.onclick = function () { closeModal(); resolve(b.getAttribute('data-r') === '1'); }; });
    });
  }

  /* ---------- вход ---------- */
  function showLogin() { $('#app').hidden = true; $('#login').hidden = false; setTimeout(function () { $('#loginPass').focus(); }, 30); }
  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    $('#loginErr').textContent = '';
    api('POST', '/admin/api/login', { password: $('#loginPass').value }).then(function () { $('#loginPass').value = ''; boot(); }, function (er) { $('#loginErr').textContent = er.message; });
  });
  $('#logout').onclick = function () { api('POST', '/admin/api/logout').then(function () { location.reload(); }); };

  /* ---------- состояние ---------- */
  var ST = null, tab = 'films';
  var sel = { sessFilm: null, man: null, book: 'all', guest: null, door: null };
  function film(id) { return ST.films.find(function (f) { return f.id === id; }); }
  function session(id) { return ST.sessions.find(function (s) { return s.id === Number(id); }); }
  function sessionTitle(s) { var f = film(s.filmId); return (f ? f.title + ' · ' : '') + s.label; }

  /** Администратор сейчас что-то вводит на открытой вкладке — не перерисовываем её, чтобы не сбить ввод. */
  function isEditing() {
    var a = document.activeElement, pane = $('.pane.on');
    return !!(a && pane && pane.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && a.id !== 'scanIn') || $('#ov').classList.contains('show');
  }
  function refresh(soft) {
    return api('GET', '/admin/api/state').then(function (d) { ST = d; renderChrome(); if (soft && isEditing()) return; renderTab(); }, fail);
  }
  function renderChrome() {
    var e = ST.env;
    var b = $('#modeBadge');
    b.textContent = e.paymentMode === 'tbank' ? 'Оплата: Т-Банк' : 'Тестовый режим оплаты';
    b.classList.toggle('live', e.paymentMode === 'tbank');
    $('#siteLink').href = e.siteUrl;
    var wn = ST.waitlist.filter(function (w) { return !w.notified_at; }).length;
    $('#waitBadge').hidden = !wn; $('#waitBadge').textContent = wn;
  }
  $$('#tabs button').forEach(function (b) {
    b.onclick = function () {
      tab = b.getAttribute('data-tab');
      $$('#tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
      $$('.pane').forEach(function (p) { p.classList.toggle('on', p.getAttribute('data-pane') === tab); });
      if (tab !== 'door') stopCam();
      renderTab();
    };
  });
  function renderTab() {
    if (!ST) return;
    ({ films: rFilms, sess: rSess, book: rBook, guests: rGuests, door: rDoor, promo: rPromo, wait: rWait, stats: rStats, settings: rSettings })[tab]();
  }

  function fillSessionSelect(node, key, opts) {
    opts = opts || {};
    var list = ST.sessions.filter(function (s) { return opts.includePast ? true : !s.past || s.startsAt > Date.now() - 12 * 3600e3; });
    if (opts.filmId) list = list.filter(function (s) { return s.filmId === opts.filmId; });
    var cur = sel[key];
    if (!cur || (cur !== 'all' && !list.some(function (s) { return String(s.id) === String(cur); }))) {
      if (opts.withAll) cur = 'all';
      else {
        var today = todayMsk();
        var pick = list.find(function (s) { return s.date === today; }) || list.find(function (s) { return !s.past; }) || list[list.length - 1];
        cur = pick ? String(pick.id) : '';
      }
    }
    node.innerHTML = (opts.withAll ? '<option value="all">Все сеансы</option>' : '') + list.map(function (s) { return '<option value="' + s.id + '">' + esc(sessionTitle(s)) + (s.past ? ' (прошёл)' : '') + '</option>'; }).join('') || '<option value="">Сеансов нет</option>';
    node.value = cur; sel[key] = node.value;
    node.onchange = function () { sel[key] = node.value; renderTab(); };
  }

  /* ================= Фильмы ================= */
  var fEdit = null, fPosterBlob = null, fPosterRemove = false;
  function posterStyle(f) { return f && f.poster ? 'background-image:url(' + JSON.stringify(f.poster) + ')' : ''; }
  function rFilms() {
    var t = $('#filmTbl');
    if (!ST.films.length) { t.innerHTML = '<tr><td class="empty">Фильмов пока нет — добавьте первый.</td></tr>'; return; }
    t.innerHTML = '<tr><th></th><th>Фильм</th><th>Сеансов</th><th>Ближайший</th><th>В афише</th><th></th></tr>' + ST.films.map(function (f) {
      var meta = [f.year, f.genre, f.country, f.duration ? f.duration + ' мин' : '', f.age].filter(Boolean).join(', ');
      return '<tr data-f="' + esc(f.id) + '"><td><div class="thumb" style=\'' + esc(posterStyle(f)) + '\'>' + (f.poster ? '' : esc(f.title)) + '</div></td>' +
        '<td><b>' + esc(f.title) + '</b><br><small>' + esc(meta) + '</small></td><td>' + f.upcoming + (f.sessions !== f.upcoming ? ' <small>(всего ' + f.sessions + ')</small>' : '') + '</td><td>' + esc(f.next || '—') + '</td>' +
        '<td><input type="checkbox" data-show ' + (f.show ? 'checked' : '') + ' style="width:18px;height:18px;min-width:0" aria-label="Показывать в афише"></td>' +
        '<td class="actions"><button class="mini" data-edit type="button">Изменить</button><button class="mini" data-sess type="button">Сеансы</button><button class="mini red" data-del type="button">Удалить</button></td></tr>';
    }).join('');
    $$('tr[data-f]', t).forEach(function (row) {
      var f = film(row.getAttribute('data-f'));
      $('[data-show]', row).onchange = function (e) { api('PUT', '/admin/api/films/' + encodeURIComponent(f.id), { show: e.target.checked }).then(function () { toast('<b>' + esc(f.title) + '</b>' + (e.target.checked ? 'Показывается в афише' : 'Скрыт с сайта')); refresh(); }, fail); };
      $('[data-edit]', row).onclick = function () { openFilmForm(f); };
      $('[data-sess]', row).onclick = function () { sel.sessFilm = f.id; $('#tabs [data-tab="sess"]').click(); };
      $('[data-del]', row).onclick = function () {
        confirmBox('Удалить «' + f.title + '»?', 'Фильм и все его сеансы будут удалены. Если на фильм есть брони, удаление не получится — тогда просто снимите галочку «В афише».', 'Удалить', true).then(function (ok) {
          if (ok) api('DELETE', '/admin/api/films/' + encodeURIComponent(f.id)).then(function () { toast('<b>Фильм удалён</b>'); refresh(); }, fail);
        });
      };
    });
  }
  function openFilmForm(f) {
    fEdit = f ? f.id : null; fPosterBlob = null; fPosterRemove = false;
    var form = $('#filmForm');
    form.reset();
    $('#filmFormTitle').textContent = f ? 'Редактировать «' + f.title + '»' : 'Новый фильм';
    ['title', 'year', 'genre', 'country', 'duration', 'description'].forEach(function (k) { form[k].value = f ? (f[k] || '') : ''; });
    form.age.value = f ? (f.age || '') : '16+';
    $('#ffErr').textContent = '';
    setThumb(f && f.poster ? { url: f.poster } : null);
    $('#filmFormCard').hidden = false;
    $('#filmFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(function () { form.title.focus(); }, 300);
  }
  function setThumb(p) {
    var t = $('#ffThumb');
    t.style.backgroundImage = p ? 'url(' + JSON.stringify(p.url) + ')' : '';
    t.textContent = p ? '' : ($('#filmForm').title.value || 'Постер');
    $('#ffPosterDel').hidden = !p;
  }
  $('#filmNew').onclick = function () { openFilmForm(null); };
  $('#ffCancel').onclick = function () { $('#filmFormCard').hidden = true; };
  $('#filmForm').title.addEventListener('input', function () { if (!$('#ffThumb').style.backgroundImage) $('#ffThumb').textContent = this.value || 'Постер'; });
  $('#ffPosterDel').onclick = function () { fPosterBlob = null; fPosterRemove = true; setThumb(null); };
  $('#ffPoster').onchange = function (e) {
    var file = e.target.files[0]; if (!file) return;
    if (file.size > 25 * 1024 * 1024) { $('#ffErr').textContent = 'Файл слишком большой'; return; }
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      var k = Math.min(1, 900 / img.width), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(function (blob) { fPosterBlob = blob; fPosterRemove = false; setThumb({ url: URL.createObjectURL(blob) }); URL.revokeObjectURL(url); }, 'image/jpeg', 0.86);
    };
    img.onerror = function () { $('#ffErr').textContent = 'Не удалось открыть картинку'; };
    img.src = url;
  };
  $('#filmForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.target, data = {};
    ['title', 'year', 'genre', 'country', 'duration', 'age', 'description'].forEach(function (k) { data[k] = form[k].value.trim(); });
    if (!data.title) { $('#ffErr').textContent = 'Укажите название'; return; }
    var btn = $('#ffSave'); btn.disabled = true; $('#ffErr').textContent = '';
    var req = fEdit ? api('PUT', '/admin/api/films/' + encodeURIComponent(fEdit), data) : api('POST', '/admin/api/films', data);
    req.then(function (r) {
      var id = r.film.id;
      if (fPosterBlob) return api('PUT', '/admin/api/films/' + encodeURIComponent(id) + '/poster', undefined, { type: 'image/jpeg', body: fPosterBlob }).then(function () { return r; });
      if (fPosterRemove && fEdit) return api('DELETE', '/admin/api/films/' + encodeURIComponent(id) + '/poster').then(function () { return r; });
      return r;
    }).then(function (r) {
      $('#filmFormCard').hidden = true;
      toast('<b>«' + esc(data.title) + '» сохранён</b>' + (fEdit ? 'Изменения уже на сайте' : 'Фильм в афише. Добавьте ему сеансы во вкладке «Сеансы и столы».'));
      if (!fEdit) sel.sessFilm = r.film.id;
      refresh();
    }, function (er) { $('#ffErr').textContent = er.message; }).then(function () { btn.disabled = false; });
  });

  /* ================= Сеансы и столы ================= */
  function rSess() {
    var fs = $('#sessFilm');
    if (!ST.films.length) { fs.innerHTML = '<option>Сначала добавьте фильм</option>'; $('#sessTbl').innerHTML = ''; }
    else {
      if (!sel.sessFilm || !film(sel.sessFilm)) sel.sessFilm = ST.films[0].id;
      fs.innerHTML = ST.films.map(function (f) { return '<option value="' + esc(f.id) + '">' + esc(f.title) + '</option>'; }).join('');
      fs.value = sel.sessFilm;
      fs.onchange = function () { sel.sessFilm = fs.value; rSess(); };
      var list = ST.sessions.filter(function (s) { return s.filmId === sel.sessFilm; });
      var t = $('#sessTbl');
      t.innerHTML = list.length ? '<tr><th>Дата</th><th>Время</th><th>На сайте</th><th>Свободно</th><th>Продано</th><th>Выручка</th><th></th></tr>' + list.map(function (s) {
        return '<tr data-id="' + s.id + '" class="' + (s.past ? 'past' : '') + '"><td><input type="date" value="' + s.date + '" data-f="date"' + (s.past ? ' disabled' : '') + '></td>' +
          '<td><input type="time" value="' + s.time + '" data-f="time"' + (s.past ? ' disabled' : '') + '></td>' +
          '<td><select data-f="status"' + (s.past ? ' disabled' : '') + '><option value="active"' + (s.status === 'active' ? ' selected' : '') + '>Показывать</option><option value="hidden"' + (s.status === 'hidden' ? ' selected' : '') + '>Скрыт</option></select></td>' +
          '<td>' + (s.past ? 'прошёл' : (s.freeSeats ? s.freeSeats + ' из 30' : '<span class="tag red">Распродано</span>')) + '</td><td>' + s.paidCount + ' ' + plural(s.paidCount, 'бронь', 'брони', 'броней') + ' · ' + s.seatsSold + ' мест</td>' +
          '<td>' + fmtRub(s.revenue) + '</td><td class="actions"><button class="mini solid" data-save type="button" hidden>Сохранить</button><button class="mini red" data-del type="button">Удалить</button></td></tr>';
      }).join('') : '<tr><td class="empty">У этого фильма пока нет сеансов — добавьте первый ниже.</td></tr>';
      $$('tr[data-id]', t).forEach(function (row) {
        var s = session(row.getAttribute('data-id'));
        var save = $('[data-save]', row);
        // дата и время сохраняются кнопкой — иначе браузер присылал бы промежуточные значения, пока вводится год
        $$('[data-f="date"], [data-f="time"]', row).forEach(function (inp) { inp.addEventListener('input', function () { save.hidden = false; }); inp.addEventListener('change', function () { save.hidden = false; }); });
        save.onclick = function () {
          var body = { date: $('[data-f="date"]', row).value, time: $('[data-f="time"]', row).value };
          if (!body.date || !body.time) { toast('<b>Укажите дату и время</b>', true); return; }
          var go = function () { api('PUT', '/admin/api/sessions/' + s.id, body).then(function (r) { if (r.warning) toast('<b>Сеанс перенесён</b>' + esc(r.warning), true, 9000); else toast('<b>Сохранено</b>'); refresh(); }, function (er) { fail(er); }); };
          var moved = body.date !== s.date || body.time !== s.time;
          if (moved && s.paidCount) confirmBox('Перенести сеанс?', 'На этот сеанс ' + s.paidCount + ' ' + plural(s.paidCount, 'оплаченная бронь', 'оплаченные брони', 'оплаченных броней') + '. Гостям нужно будет сообщить о переносе.', 'Перенести').then(function (ok) { if (ok) go(); });
          else go();
        };
        $('[data-f="status"]', row).onchange = function () {
          api('PUT', '/admin/api/sessions/' + s.id, { status: this.value }).then(function () { toast('<b>Сохранено</b>'); refresh(); }, function (er) { fail(er); refresh(); });
        };
        $('[data-del]', row).onclick = function () {
          confirmBox('Удалить сеанс?', esc(s.label) + '. Если на сеанс есть брони, сначала отмените их во вкладке «Брони».', 'Удалить', true).then(function (ok) {
            if (ok) api('DELETE', '/admin/api/sessions/' + s.id).then(function () { toast('<b>Сеанс удалён</b>'); refresh(); }, fail);
          });
        };
      });
    }
    // ручное закрытие столов
    fillSessionSelect($('#manSid'), 'man');
    drawAdminHall();
    // цены
    $('#priceTbl').innerHTML = '<tr><th>Стол</th><th>Мест</th><th>За место, ₽</th><th>Стол целиком</th></tr>' + ST.hall.tables.map(function (tb) {
      return '<tr><td>№ ' + tb.id + '</td><td>' + tb.seats + '</td><td><input type="number" min="100" step="100" value="' + ST.prices[tb.id] + '" data-t="' + tb.id + '"></td><td data-sum="' + tb.id + '">' + fmtRub(ST.prices[tb.id] * tb.seats) + '</td></tr>';
    }).join('');
    $$('#priceTbl input').forEach(function (inp) { inp.oninput = function () { var tb = ST.hall.tables.find(function (x) { return x.id === Number(inp.getAttribute('data-t')); }); $('[data-sum="' + tb.id + '"]').textContent = fmtRub((Number(inp.value) || 0) * tb.seats); }; });
  }
  $('#savePrices').onclick = function () {
    var prices = {}; $$('#priceTbl input').forEach(function (i) { prices[i.getAttribute('data-t')] = Number(i.value); });
    $('#priceErr').textContent = '';
    api('PUT', '/admin/api/prices', { prices: prices }).then(function () { toast('<b>Цены сохранены</b>Уже на сайте'); refresh(); }, function (e) { $('#priceErr').textContent = e.message; });
  };
  $('#newDate').value = addDays(todayMsk(), 1);
  $('#addSess').onclick = function () {
    $('#sessErr').textContent = '';
    if (!sel.sessFilm) { $('#sessErr').textContent = 'Сначала добавьте фильм'; return; }
    api('POST', '/admin/api/sessions', { filmId: sel.sessFilm, date: $('#newDate').value, time: $('#newTime').value }).then(function () {
      toast('<b>Сеанс добавлен</b>«' + esc(film(sel.sessFilm).title) + '» — уже на сайте'); refresh();
    }, function (e) { $('#sessErr').textContent = e.message; });
  };

  var NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, a, p) { var e = document.createElementNS(NS, tag); for (var k in a) e.setAttribute(k, a[k]); p.appendChild(e); return e; }
  function drawAdminHall() {
    var svg = $('#ahall'); while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.setAttribute('viewBox', '160 80 600 720');
    var defs = svgEl('defs', {}, svg);
    var pat = svgEl('pattern', { id: 'hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
    svgEl('rect', { width: 6, height: 6, fill: '#fff' }, pat); svgEl('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#c9cbe6', 'stroke-width': 3 }, pat);
    var sc = ST.hall.screen;
    svgEl('rect', { x: sc.x, y: sc.y, width: sc.w, height: sc.h, fill: '#1f2253' }, svg);
    var s = session(sel.man);
    if (!s) return;
    var locks = {}; s.locks.forEach(function (l) { locks[l.table] = l; });
    ST.hall.tables.forEach(function (t) {
      var l = locks[t.id], k = l ? l.kind : 'free';
      var g = svgEl('g', { class: 'tbl ' + k }, svg);
      var half = t.shape === 'round' ? t.r : t.s / 2, chW = 20, gap = 6, rowW = t.seats * chW + (t.seats - 1) * gap;
      for (var i = 0; i < t.seats; i++) svgEl('rect', { class: 'ch', x: t.x - rowW / 2 + i * (chW + gap), y: t.y - half - 32, width: chW, height: chW }, g);
      if (t.shape === 'round') svgEl('circle', { class: 'shape', cx: t.x, cy: t.y, r: t.r }, g); else svgEl('rect', { class: 'shape', x: t.x - t.s / 2, y: t.y - t.s / 2, width: t.s, height: t.s }, g);
      svgEl('text', { x: t.x, y: t.y + 5, 'text-anchor': 'middle' }, g).textContent = t.id;
      var info = k === 'booked' ? 'Стол ' + t.id + ' · продан<br>' + esc(l.name) : k === 'manual' ? 'Стол ' + t.id + ' · закрыт вручную' + (l.note ? '<br>' + esc(l.note) : '') + '<br>нажмите, чтобы открыть' : k === 'hold' ? 'Стол ' + t.id + ' · гость сейчас оплачивает' : 'Стол ' + t.id + ' · свободен<br>нажмите, чтобы закрыть';
      g.addEventListener('mousemove', function (e) { var tip = $('#tip'); tip.innerHTML = info; tip.style.left = Math.min(e.clientX + 14, innerWidth - 220) + 'px'; tip.style.top = (e.clientY + 16) + 'px'; tip.classList.add('show'); });
      g.addEventListener('mouseleave', function () { $('#tip').classList.remove('show'); });
      g.addEventListener('click', function () {
        $('#tip').classList.remove('show');
        if (s.past) { toast('<b>Сеанс уже прошёл</b>', true); return; }
        if (k === 'free') {
          var m = modal('<h3>Закрыть стол ' + t.id + '</h3><p>' + esc(sessionTitle(s)) + '. Стол станет занятым на сайте.</p><label class="fld"><span>Для кого (необязательно)</span><input id="lockNote" maxlength="120" placeholder="Например: Иванов, бронь по телефону" data-focus></label>' +
            '<div class="row-actions"><button class="mini" type="button" id="lc0">Отмена</button><button class="mini solid" type="button" id="lc1">Закрыть стол</button></div>');
          $('#lc0', m).onclick = closeModal;
          $('#lc1', m).onclick = function () { api('POST', '/admin/api/sessions/' + s.id + '/locks', { table: t.id, note: $('#lockNote').value }).then(function () { closeModal(); toast('<b>Стол ' + t.id + ' закрыт</b>На сайте он теперь занят'); refresh(); }, function (e) { closeModal(); fail(e); refresh(); }); };
        } else if (k === 'manual') {
          confirmBox('Открыть стол ' + t.id + '?', 'Стол снова станет доступен для брони на сайте.', 'Открыть').then(function (ok) {
            if (ok) api('DELETE', '/admin/api/sessions/' + s.id + '/locks/' + t.id).then(function () { toast('<b>Стол ' + t.id + ' открыт</b>Снова доступен на сайте'); refresh(); }, fail);
          });
        } else if (k === 'booked') toast('<b>Стол ' + t.id + ' продан</b>Отменить бронь можно во вкладке «Брони»');
      });
    });
  }

  /* ================= Брони ================= */
  var bookReq = 0;
  function rBook() {
    fillSessionSelect($('#bookSid'), 'book', { withAll: true, includePast: true });
    var q = { session: sel.book || 'all', status: $('#bookStatus').value, q: $('#bookQ').value.trim() };
    var qs = Object.keys(q).filter(function (k) { return q[k]; }).map(function (k) { return k + '=' + encodeURIComponent(q[k]); }).join('&');
    $('#csvLink').href = '/admin/api/bookings.csv?' + qs;
    var my = ++bookReq;
    api('GET', '/admin/api/bookings?' + qs).then(function (d) {
      if (my !== bookReq) return;
      var t = $('#bookTbl');
      if (!d.bookings.length) { t.innerHTML = '<tr><td class="empty">Броней нет.</td></tr>'; return; }
      t.innerHTML = '<tr><th>Билет</th><th>Сеанс</th><th>Стол</th><th>Гость</th><th>Телефон</th><th>Сумма</th><th>Статус</th><th></th></tr>' + d.bookings.map(function (b) {
        var st = STATUS[b.status] || [b.status, 'gray'];
        var extra = b.status === 'paid' && b.checkedInAt ? ' <span class="tag navy">Пришёл ' + stamp(b.checkedInAt).split(', ')[1] + '</span>' : '';
        if (b.status === 'cancelled' && b.refundStatus) extra = ' <small>' + (b.refundStatus === 'NO_REFUND' ? 'без возврата' : 'возврат оформлен') + '</small>';
        if (b.status === 'pending') extra = ' <small>до ' + stamp(b.expiresAt).split(', ')[1] + '</small>';
        return '<tr data-id="' + b.id + '"><td>' + esc(b.code) + '<br><small>' + stamp(b.createdAt) + '</small></td><td>' + esc(b.film) + '<br><small>' + esc(b.sessionShort) + '</small></td>' +
          '<td>' + b.tables.join(', ') + '<br><small>' + b.seats + ' мест</small></td><td>' + esc(b.firstName + ' ' + b.lastName) + '<br><small>' + esc(b.email) + '</small>' + (b.wishes ? '<br><span class="allergy">' + esc(b.wishes) + '</span>' : '') + '</td>' +
          '<td>' + esc(b.phone) + '</td><td>' + fmtRub(b.amount) + (b.promo ? '<br><small>код ' + esc(b.promo) + '</small>' : '') + '</td>' +
          '<td><span class="tag ' + st[1] + '">' + st[0] + '</span>' + extra + '</td><td class="actions">' +
          (b.ticketUrl ? '<a class="mini" href="' + esc(b.ticketUrl) + '" target="_blank" rel="noopener">Билет</a><button class="mini" data-resend type="button">Отправить ещё раз</button>' : '') +
          (b.status === 'paid' || b.status === 'pending' ? '<button class="mini red" data-cancel type="button">Отменить</button>' : '') + '</td></tr>';
      }).join('');
      $$('tr[data-id]', t).forEach(function (row) {
        var b = d.bookings.find(function (x) { return x.id === Number(row.getAttribute('data-id')); });
        var rs = $('[data-resend]', row); if (rs) rs.onclick = function () { rs.disabled = true; api('POST', '/admin/api/bookings/' + b.id + '/resend').then(function () { toast('<b>Билет отправлен</b>' + esc(b.email)); }, fail).then(function () { rs.disabled = false; }); };
        var cn = $('[data-cancel]', row); if (cn) cn.onclick = function () { cancelBooking(b); };
      });
    }, fail);
  }
  function cancelBooking(b) {
    var paid = b.status === 'paid';
    var m = modal('<h3>Отменить бронь ' + esc(b.code) + '?</h3><p>' + esc(b.firstName + ' ' + b.lastName) + ' · ' + esc(b.film) + ', ' + esc(b.sessionShort) + ' · стол ' + b.tables.join(', ') + '</p>' +
      (paid && b.amount ? '<label class="cb"><input type="checkbox" id="cRef" checked> Вернуть гостю ' + fmtRub(b.amount) + ' на карту</label>' : '') +
      (paid ? '<label class="cb"><input type="checkbox" id="cMail" checked> Отправить гостю письмо об отмене</label>' : '<p class="hint">Бронь ещё не оплачена — стол просто освободится.</p>') +
      '<div class="row-actions"><button class="mini" type="button" id="cc0">Не отменять</button><button class="mini red" type="button" id="cc1" data-focus>Отменить бронь</button></div>');
    $('#cc0', m).onclick = closeModal;
    $('#cc1', m).onclick = function () {
      var btn = this; btn.disabled = true; btn.textContent = 'Отменяем…';
      api('POST', '/admin/api/bookings/' + b.id + '/cancel', { refund: $('#cRef') ? $('#cRef').checked : false, notify: $('#cMail') ? $('#cMail').checked : false })
        .then(function () { closeModal(); toast('<b>Бронь отменена</b>Стол снова свободен на сайте'); refresh(); }, function (e) { closeModal(); fail(e); });
    };
  }
  $('#bookStatus').onchange = function () { rBook(); };
  $('#bookQ').addEventListener('input', debounce(function () { rBook(); }, 300));

  /* ================= Гости на вечер ================= */
  function rGuests() {
    fillSessionSelect($('#guestSid'), 'guest', { includePast: true });
    if (!sel.guest) { $('#guestTbl').innerHTML = '<tr><td class="empty">Сеансов нет</td></tr>'; $('#guestSummary').textContent = ''; return; }
    api('GET', '/admin/api/guests/' + sel.guest).then(function (d) {
      var people = d.bookings.reduce(function (a, b) { return a + b.seats; }, 0);
      var withWishes = d.bookings.filter(function (b) { return b.wishes; }).length;
      $('#printTitle').textContent = 'Гости — «' + d.film + '», ' + d.session.label + ' · ' + people + ' ' + plural(people, 'гость', 'гостя', 'гостей');
      $('#guestSummary').textContent = d.bookings.length + ' ' + plural(d.bookings.length, 'бронь', 'брони', 'броней') + ', ' + people + ' ' + plural(people, 'гость', 'гостя', 'гостей') + ' · особые пожелания: ' + withWishes + (d.manual.length ? ' · закрыто вручную: ' + d.manual.length : '');
      var rows = d.bookings.map(function (b) { return { t: b.tables[0], html: '<tr><td><b>' + b.tables.join(', ') + '</b></td><td>' + b.seats + '</td><td>' + esc(b.firstName + ' ' + b.lastName) + '</td><td>' + esc(b.phone) + '</td><td>' + (b.wishes ? '<span class="allergy">' + esc(b.wishes) + '</span>' : '—') + '</td><td>' + (b.checkedInAt ? '✓' : '') + '</td></tr>' }; })
        .concat(d.manual.map(function (m) { var tb = ST.hall.tables.find(function (x) { return x.id === m.table_no; }); return { t: m.table_no, html: '<tr><td><b>' + m.table_no + '</b></td><td>' + tb.seats + '</td><td colspan="2">' + esc(m.note || 'Закрыт вручную') + ' <small>(вручную)</small></td><td>—</td><td></td></tr>' }; }))
        .sort(function (a, b) { return a.t - b.t; });
      $('#guestTbl').innerHTML = rows.length ? '<tr><th>Стол</th><th>Мест</th><th>Гость</th><th>Телефон</th><th>Пожелания и аллергии</th><th>Пришёл</th></tr>' + rows.map(function (r) { return r.html; }).join('') : '<tr><td class="empty">Пока никто не забронировал</td></tr>';
    }, fail);
  }
  $('#printBtn').onclick = function () { window.print(); };

  /* ================= Вход по QR ================= */
  function rDoor() {
    fillSessionSelect($('#doorSid'), 'door', { includePast: true });
    if (!sel.door) { $('#doorTbl').innerHTML = ''; $('#doorStat').textContent = 'Сеансов нет'; return; }
    api('GET', '/admin/api/guests/' + sel.door).then(function (d) {
      var came = d.bookings.filter(function (b) { return b.checkedInAt; }).length;
      $('#doorStat').innerHTML = 'Пришли <b>' + came + '</b> из ' + d.bookings.length + ' ' + plural(d.bookings.length, 'брони', 'броней', 'броней');
      $('#doorTbl').innerHTML = d.bookings.length ? '<tr><th>Стол</th><th>Гость</th><th>Билет</th><th>Вход</th><th></th></tr>' + d.bookings.map(function (b) {
        return '<tr data-id="' + b.id + '"><td>' + b.tables.join(', ') + '</td><td>' + esc(b.firstName + ' ' + b.lastName) + '</td><td>' + esc(b.code) + '</td><td>' + (b.checkedInAt ? '<span class="tag">' + stamp(b.checkedInAt).split(', ')[1] + '</span>' : '<span class="tag gray">ждём</span>') + '</td>' +
          '<td class="actions">' + (b.checkedInAt ? '<button class="mini" data-undo type="button">Снять отметку</button>' : '<button class="mini" data-in type="button">Отметить</button>') + '</td></tr>';
      }).join('') : '<tr><td class="empty">На этот сеанс броней нет</td></tr>';
      $$('#doorTbl tr[data-id]').forEach(function (row) {
        var b = d.bookings.find(function (x) { return x.id === Number(row.getAttribute('data-id')); });
        var u = $('[data-undo]', row); if (u) u.onclick = function () { api('POST', '/admin/api/bookings/' + b.id + '/checkin-undo').then(rDoor, fail); };
        var i = $('[data-in]', row); if (i) i.onclick = function () { checkTicket(b.code, true); };
      });
    }, fail);
  }
  var lastScan = { code: '', at: 0 };
  function checkTicket(code, force) {
    code = String(code || '').trim(); if (!code) return;
    api('POST', '/admin/api/checkin', { code: code, force: !!force }).then(function (r) {
      var box = $('#scanRes'), b = r.booking;
      box.className = 'scanres show';
      var who = b ? esc(b.name) + ' · стол ' + b.tables.join(', ') + ' · ' + b.seats + ' мест<br>' + esc(b.film) + ', ' + esc(b.session) + (b.wishes ? '<br>⚠️ ' + esc(b.wishes) : '') : '';
      if (r.result === 'ok') { box.classList.add('ok'); box.innerHTML = '<b>✓ Проходите</b>' + who; }
      else if (r.result === 'already') { box.classList.add('bad'); box.innerHTML = '<b>Уже прошёл в ' + stamp(r.at).split(', ')[1] + '</b>' + who + '<br>Повторный вход по этому билету.'; }
      else if (r.result === 'wrong_day') { box.classList.add('warn'); box.innerHTML = '<b>Билет на другой день</b>' + who + '<br><button class="mini" type="button" id="forceIn">Всё равно пропустить</button>'; $('#forceIn').onclick = function () { checkTicket(b.code, true); }; }
      else if (r.result === 'cancelled') { box.classList.add('bad'); box.innerHTML = '<b>Бронь отменена</b>' + who; }
      else { box.classList.add('none'); box.innerHTML = '<b>Билет не найден</b>Проверьте номер.'; }
      if (navigator.vibrate) navigator.vibrate(r.result === 'ok' ? 80 : [60, 60, 60]);
      $('#scanIn').value = '';
      if (b && b.sessionId && String(sel.door) !== String(b.sessionId)) sel.door = String(b.sessionId);
      rDoor();
    }, fail);
  }
  $('#scanBtn').onclick = function () { checkTicket($('#scanIn').value); };
  $('#scanIn').addEventListener('keydown', function (e) { if (e.key === 'Enter') checkTicket(this.value); });
  var cam = null;
  $('#camBtn').onclick = function () {
    if (cam) { stopCam(); return; }
    if (!window.Html5Qrcode) { toast('<b>Сканер не загрузился</b>Введите номер билета вручную', true); return; }
    cam = new window.Html5Qrcode('reader');
    cam.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 230, height: 230 } }, function (txt) {
      var now = Date.now();
      if (txt === lastScan.code && now - lastScan.at < 4000) return;
      lastScan = { code: txt, at: now };
      checkTicket(txt);
    }, function () { /* кадр без кода */ }).then(function () { $('#camBtn').textContent = 'Выключить камеру'; }, function () {
      cam = null; toast('<b>Нет доступа к камере</b>Разрешите доступ к камере в браузере или введите номер вручную', true, 8000);
    });
  };
  function stopCam() {
    if (cam) { var c = cam; cam = null; c.stop().catch(function () { /* */ }).then(function () { try { c.clear(); } catch (e) { /* */ } }); }
    $('#camBtn').textContent = '📷 Камера';
  }

  /* ================= Промокоды ================= */
  function rPromo() {
    var t = $('#promoTbl');
    if (!ST.promos.length) { t.innerHTML = '<tr><td class="empty">Кодов пока нет.</td></tr>'; return; }
    t.innerHTML = '<tr><th>Код</th><th>Тип</th><th>Размер</th><th>Использовано</th><th>Статус</th><th></th></tr>' + ST.promos.map(function (p) {
      var exhausted = p.uses >= p.maxUses;
      var st = !p.active ? '<span class="tag gray">Отключён</span>' : exhausted ? '<span class="tag gray">Исчерпан</span>' : '<span class="tag">Действует</span>';
      return '<tr data-c="' + esc(p.code) + '"><td><b>' + esc(p.code) + '</b></td><td>' + (p.kind === 'pct' ? 'Промокод' : 'Сертификат') + '</td><td>' + (p.kind === 'pct' ? p.value + '%' : fmtRub(p.value)) + '</td>' +
        '<td>' + p.uses + ' из ' + p.maxUses + (p.reserved ? ' <small>(+' + p.reserved + ' в оплате)</small>' : '') + '</td><td>' + st + '</td>' +
        '<td class="actions"><button class="mini" data-toggle type="button">' + (p.active ? 'Отключить' : 'Включить') + '</button><button class="mini red" data-del type="button">Удалить</button></td></tr>';
    }).join('');
    $$('tr[data-c]', t).forEach(function (row) {
      var p = ST.promos.find(function (x) { return x.code === row.getAttribute('data-c'); });
      $('[data-toggle]', row).onclick = function () { api('PUT', '/admin/api/promos/' + encodeURIComponent(p.code), { active: !p.active }).then(refresh, fail); };
      $('[data-del]', row).onclick = function () {
        confirmBox('Удалить код ' + p.code + '?', p.uses ? 'Код уже использовали — он будет отключён, а история сохранится.' : 'Код будет удалён.', 'Удалить', true).then(function (ok) {
          if (ok) api('DELETE', '/admin/api/promos/' + encodeURIComponent(p.code)).then(function (r) { toast(r.deactivated ? '<b>Код отключён</b>' : '<b>Код удалён</b>'); refresh(); }, fail);
        });
      };
    });
  }
  $('#genCode').onclick = function () {
    var A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '', rnd = new Uint32Array(8); crypto.getRandomValues(rnd);
    for (var i = 0; i < 8; i++) s += A[rnd[i] % A.length];
    var f = $('#promoForm'); f.code.value = (f.kind.value === 'rub' ? 'CERT-' : 'PROMO-') + s;
  };
  $('#promoForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target; $('#promoErr').textContent = '';
    api('POST', '/admin/api/promos', { code: f.code.value, kind: f.kind.value, value: Number(f.value.value), maxUses: f.maxUses.value === '' ? '' : Number(f.maxUses.value) })
      .then(function () { toast('<b>Код ' + esc(f.code.value.toUpperCase()) + ' добавлен</b>'); f.reset(); refresh(); }, function (er) { $('#promoErr').textContent = er.message; });
  });

  /* ================= Лист ожидания ================= */
  function rWait() {
    var t = $('#waitTbl');
    if (!ST.waitlist.length) { t.innerHTML = '<tr><td class="empty">Пока никого.</td></tr>'; return; }
    t.innerHTML = '<tr><th>Сеанс</th><th>Гость</th><th>Почта</th><th>Записался</th><th>Статус</th><th></th></tr>' + ST.waitlist.map(function (w) {
      var s = session(w.session_id);
      return '<tr data-id="' + w.id + '"><td>' + (s ? esc(sessionTitle(s)) : '—') + '</td><td>' + esc(w.name || '—') + '</td><td>' + esc(w.email) + '</td><td>' + stamp(w.created_at) + '</td>' +
        '<td>' + (w.notified_at ? '<span class="tag">Письмо отправлено ' + stamp(w.notified_at) + '</span>' : '<span class="tag warn">Ждёт</span>') + '</td><td class="actions"><button class="mini red" data-del type="button">Удалить</button></td></tr>';
    }).join('');
    $$('tr[data-id]', t).forEach(function (row) { $('[data-del]', row).onclick = function () { api('DELETE', '/admin/api/waitlist/' + row.getAttribute('data-id')).then(refresh, fail); }; });
  }

  /* ================= Аналитика ================= */
  function rStats() {
    api('GET', '/admin/api/stats').then(function (d) {
      $('#kpis').innerHTML = [[fmtRub(d.revenue), 'Выручка (оплаченные брони)'], [d.paidCount, 'Оплаченных броней · ' + d.seatsSold + ' мест'], [d.occupancy + '%', 'Заполняемость зала за 60 дней'], [fmtRub(d.avgCheck), 'Средний чек']]
        .map(function (k) { return '<div class="kpi"><b>' + k[0] + '</b><span>' + k[1] + '</span></div>'; }).join('');
      var f = d.funnel, steps = [['Открыли страницу', f.views], ['Выбрали стол', f.picks], ['Перешли к оплате', f.toPay], ['Оплатили', f.paid]];
      $('#funnel').innerHTML = steps.map(function (s, i) {
        var pct = f.views ? Math.min(100, (s[1] / f.views) * 100) : 0;
        var conv = i && steps[i - 1][1] ? ' · ' + Math.round((s[1] / steps[i - 1][1]) * 100) + '%' : '';
        return '<div class="st"><span>' + s[0] + '</span><div class="bar"><i style="width:' + pct + '%"></i></div><span class="pc">' + s[1] + conv + '</span></div>';
      }).join('') + '<p class="hint" style="margin-top:14px">Если многие выбирают стол, но не переходят к оплате — возможно, пугает цена или форма. Если уходят на странице банка — стоит проверить способы оплаты.</p>';
      $('#occTbl').innerHTML = d.sessions.length ? '<tr><th>Сеанс</th><th>Занято</th><th>Выручка</th></tr>' + d.sessions.map(function (s) {
        var f2 = film(s.filmId);
        return '<tr class="' + (s.past ? 'past' : '') + '"><td>' + esc(f2 ? f2.title : '') + '<br><small>' + esc(s.label) + '</small></td><td><span class="minibar"><i style="width:' + (s.sold / 30) * 100 + '%"></i></span>' + s.sold + '/30</td><td>' + fmtRub(s.revenue) + '</td></tr>';
      }).join('') : '<tr><td class="empty">Сеансов пока нет</td></tr>';
    }, fail);
  }

  /* ================= Письма и настройки ================= */
  function rSettings() {
    var s = ST.settings;
    $('#setHold').value = String(s.holdMinutes); $('#setClose').value = String(s.bookingCloseMinutes);
    if (!$('#setClose').value) { var o = document.createElement('option'); o.value = String(s.bookingCloseMinutes); o.textContent = 'за ' + s.bookingCloseMinutes + ' мин'; $('#setClose').appendChild(o); $('#setClose').value = o.value; }
    $('#setRemind').checked = !!s.reminderEnabled; $('#setWait').checked = !!s.waitlistEnabled;
    rNotify();
    var e = ST.env;
    var afisha = '<div data-igla="afisha" data-booking-url="' + e.bookingPageUrl + '"></div>\n<script src="' + e.publicUrl + '/widget.js" defer></' + 'script>';
    var booking = '<div data-igla="booking"></div>\n<script src="' + e.publicUrl + '/widget.js" defer></' + 'script>';
    $('#codeAfisha').value = afisha; $('#codeBooking').value = booking;
    $('#envInfo').innerHTML = 'Оплата: <b>' + (e.paymentMode === 'tbank' ? 'Т-Банк (реальные платежи)' : 'тестовый режим — деньги не списываются') + '</b><br>' +
      'Почта: <b>' + (e.mailTransport === 'smtp' ? 'отправляется гостям' : e.mailTransport === 'file' ? 'тестовый режим — письма сохраняются на сервере' : 'выключена') + '</b><br>' +
      'Капча: <b>' + (e.captcha ? 'включена' : 'выключена') + '</b><br>Страница бронирования: <a href="' + esc(e.bookingPageUrl) + '" target="_blank" rel="noopener">' + esc(e.bookingPageUrl) + '</a>';
    $('#mailFrame').src = '/admin/api/mail-preview/' + $('#mailPick').value;
    api('GET', '/admin/api/mail-log').then(function (d) {
      var KIND = { staff: 'Уведомление о брони', ticket: 'Билет', reminder: 'Напоминание', waitlist: 'Лист ожидания', cancel: 'Отмена брони', conflict: 'Возврат (оплата опоздала)' };
      var ST2 = { sent: '', saved: ' (тестовый режим)', error: ' — ошибка', skipped: ' (почта выключена)' };
      $('#mailLog').innerHTML = d.log.length ? d.log.map(function (l) { return '<li><small>' + stamp(l.at) + '</small><br>' + (KIND[l.kind] || l.kind) + ' → ' + esc(l.to_addr) + '<span class="' + (l.status === 'error' ? 'err' : '') + '">' + (ST2[l.status] || '') + (l.error ? ': ' + esc(l.error) : '') + '</span></li>'; }).join('') : '<li class="empty">Писем пока не было</li>';
    }, fail);
  }
  function rNotify() {
    var s = ST.settings, chats = s.tgChats || [], on = !!(s.tgBotName && chats.length);
    if (document.activeElement !== $('#ntfEmails')) $('#ntfEmails').value = s.notifyEmails || '';
    $('#tgState').innerHTML = on ? 'Telegram подключён: бот <b>@' + esc(s.tgBotName) + '</b>, пишет в: ' + chats.map(function (c) { return esc(c.name); }).join(', ') + '. Чтобы добавить ещё человека или группу — пусть напишет боту, затем нажмите «Обновить чаты».' : 'Telegram не подключён.';
    $('#tgSetup').style.display = on ? 'none' : '';
    $('#tgConnect').textContent = on ? 'Обновить чаты' : 'Подключить Telegram';
    $('#tgOff').style.display = on ? '' : 'none';
  }
  $('#ntfForm').addEventListener('submit', function (e) {
    e.preventDefault(); $('#ntfErr').textContent = '';
    api('PUT', '/admin/api/settings', { notifyEmails: $('#ntfEmails').value }).then(function (r) { ST.settings = r.settings; rNotify(); toast('<b>Сохранено</b>'); }, function (er) { $('#ntfErr').textContent = er.message; });
  });
  $('#tgConnect').onclick = function () {
    var btn = this; $('#ntfErr').textContent = ''; btn.disabled = true;
    api('POST', '/admin/api/telegram', { token: $('#tgToken').value.trim() }).then(function (r) { ST.settings = r.settings; $('#tgToken').value = ''; rNotify(); toast('<b>Telegram подключён</b>'); }, function (er) { $('#ntfErr').textContent = er.message; }).then(function () { btn.disabled = false; });
  };
  $('#tgOff').onclick = function () {
    if (!confirm('Отключить уведомления в Telegram?')) return;
    api('DELETE', '/admin/api/telegram').then(function (r) { ST.settings = r.settings; rNotify(); toast('<b>Telegram отключён</b>'); }, fail);
  };
  $('#ntfTest').onclick = function () {
    var btn = this; $('#ntfErr').textContent = ''; btn.disabled = true;
    api('POST', '/admin/api/notify-test').then(function (r) { toast('<b>Проверка</b>' + r.result.map(esc).join('<br>')); }, function (er) { $('#ntfErr').textContent = er.message; }).then(function () { btn.disabled = false; });
  };
  function saveSetting(body) { api('PUT', '/admin/api/settings', body).then(function (r) { ST.settings = r.settings; toast('<b>Сохранено</b>'); }, fail); }
  $('#setHold').onchange = function () { saveSetting({ holdMinutes: Number(this.value) }); };
  $('#setClose').onchange = function () { saveSetting({ bookingCloseMinutes: Number(this.value) }); };
  $('#setRemind').onchange = function () { saveSetting({ reminderEnabled: this.checked }); };
  $('#setWait').onchange = function () { saveSetting({ waitlistEnabled: this.checked }); };
  $('#mailPick').onchange = function () { $('#mailFrame').src = '/admin/api/mail-preview/' + this.value; };
  $$('.code-l textarea').forEach(function (ta) { ta.addEventListener('focus', function () { ta.select(); }); });
  $('#pwForm').addEventListener('submit', function (e) {
    e.preventDefault(); var f = e.target; $('#pwErr').textContent = '';
    api('POST', '/admin/api/password', { current: f.current.value, next: f.next.value }).then(function () { toast('<b>Пароль изменён</b>Войдите заново'); setTimeout(function () { location.reload(); }, 1200); }, function (er) { $('#pwErr').textContent = er.message; });
  });

  /* ---------- живые обновления ---------- */
  var liveRefresh = debounce(function () { refresh(true); }, 600);
  function startLive() {
    if (!window.EventSource) return;
    try { var es = new EventSource('/api/stream'); es.addEventListener('change', liveRefresh); } catch (e) { /* */ }
  }

  /* ---------- старт ---------- */
  var started = false;
  function boot() {
    api('GET', '/admin/api/me').then(function (me) {
      if (!me.ok) { showLogin(); return; }
      $('#login').hidden = true; $('#app').hidden = false;
      refresh();
      if (!started) { started = true; startLive(); setInterval(function () { if (!document.hidden) refresh(true); }, 60000); }
    }, function (e) { if (!e.silent) showLogin(); });
  }
  boot();
})();
