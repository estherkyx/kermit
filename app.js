/* Kermit: shared trip-expense tracker for two. */
(function () {
  'use strict';
  var K = window.KittyCore;
  var APP_VERSION = '2026-12-26 · 237d713099';
  var BASE = K.BASE;
  var CURRENCIES = ['AUD', 'CAD', 'CHF', 'CNY', 'EUR', 'GBP', 'HKD', 'IDR', 'INR', 'JPY', 'KRW', 'MYR', 'NZD', 'PHP', 'THB', 'TWD', 'USD', 'VND'];

  /* ---------- helpers ---------- */
  function $(s, el) { return (el || document).querySelector(s); }
  function $$(s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Could not save on this phone (storage full?)', 'warn'); } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  function money(n, cur) {
    if (n == null || n === '') return '—';
    cur = cur || BASE;
    var v = Number(n), s = Math.abs(v).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (v < 0 ? '−' : '') + (cur === BASE ? 'S$' + s : s + ' ' + cur);
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function nowLocal() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dayLabel(dt) {
    var p = String(dt).slice(0, 10).split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }
  function timeLabel(dt) { return String(dt).slice(11, 16); }
  function parseAmount(s) { s = String(s || '').replace(/[,\s]/g, '').replace(/^S?\$/, ''); return s === '' ? NaN : Number(s); }
  function toast(msg, kind) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    var box = $('#toasts');
    while (box.children.length >= 2) box.removeChild(box.firstChild);
    box.appendChild(el);
    setTimeout(function () { el.remove(); }, kind === 'warn' ? 6000 : 2600);
  }

  /* ---------- state ---------- */
  var cfg = store.get('kitty.cfg', { me: {} });   // {url, token, demo, spaceId, me:{spaceId:'A'|'B'}}
  cfg.me = cfg.me || {};
  var S = null;        // {space, holidays, categories, txns}
  var Q = [];          // queued changes not yet confirmed by the backend
  var spacesCache = store.get('kitty.spaces', []);
  var syncState = { busy: false, err: null, at: store.get('kitty.lastSync', null), again: false };
  var ui = { filter: null, tab: 'list', who: null, showArchived: false };

  function saveCfg() { store.set('kitty.cfg', cfg); }
  function loadSpace(id) {
    cfg.spaceId = id; saveCfg();
    S = store.get('kitty.state.' + id, null);
    Q = store.get('kitty.queue.' + id, []);
    if (S) Q.forEach(applyLocal);
  }
  function persist() {
    if (!cfg.spaceId) return;
    var base = clone(S);
    store.set('kitty.state.' + cfg.spaceId, base);
    store.set('kitty.queue.' + cfg.spaceId, Q);
  }
  function me() { return (cfg.me || {})[cfg.spaceId]; }
  function other(P) { return (P || me()) === 'A' ? 'B' : 'A'; }
  function pname(P) { return S && S.space && S.space.people[P] ? S.space.people[P].name : P; }
  function label(P) { return P === me() ? 'You' : pname(P); }
  function cats() { return (S.categories || []); }
  function catById(id) { return cats().find(function (c) { return c.id === id; }); }
  function topCats(includeArchived) { return cats().filter(function (c) { return !c.parentId && (includeArchived || !c.archived); }).sort(K.bySort); }
  function subCats(pid, includeArchived) { return cats().filter(function (c) { return c.parentId === pid && (includeArchived || !c.archived); }).sort(K.bySort); }
  function holiday(id) { return (S.holidays || []).find(function (h) { return h.id === id; }); }
  function queuedIds() { var m = {}; Q.forEach(function (o) { m[o.rec.id] = true; }); return m; }

  function upsert(list, rec) {
    var i = list.findIndex(function (x) { return x.id === rec.id; });
    if (i >= 0) list[i] = rec; else list.push(rec);
  }
  function applyLocal(op) {
    var r = clone(op.rec);
    if (op.kind === 'txn') {
      if (r.deleted) { S.txns = S.txns.filter(function (t) { return t.id !== r.id; }); return; }
      try { r = K.normalizeTxn(r); } catch (e) { /* server will report */ }
      upsert(S.txns, r);
    } else if (op.kind === 'holiday') {
      var old = holiday(r.id); r.tabs = old && old.tabs; upsert(S.holidays, r);
    } else if (op.kind === 'category') {
      upsert(S.categories, r);
    } else if (op.kind === 'space') {
      S.space.name = r.name || S.space.name; S.space.archived = !!r.archived;
      ['A', 'B'].forEach(function (P) { if (r.people && r.people[P] && r.people[P].name) S.space.people[P].name = r.people[P].name; });
    }
  }
  function commit(kind, rec) {
    rec = clone(rec);
    rec.updatedAt = Date.now();
    var op = { opId: K.uid('o_'), kind: kind, rec: rec };
    applyLocal(op);
    if (!cfg.demo) Q.push(op);
    persist();
    render();
    scheduleSync(600);
  }

  /* ---------- backend ---------- */
  function api(action, body) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl && setTimeout(function () { ctrl.abort(); }, 60000);
    var payload = Object.assign({ action: action, token: cfg.token }, body || {});
    return fetch(cfg.url, {
      method: 'POST', redirect: 'follow', signal: ctrl && ctrl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload)
    }).then(function (res) {
      if (!res.ok) throw new Error('Backend error ' + res.status);
      return res.text();
    }).then(function (txt) {
      var j;
      try { j = JSON.parse(txt); } catch (e) { throw new Error('The backend URL did not answer like Kermit. Check it ends in /exec and access is set to “Anyone”.'); }
      if (!j.ok) throw new Error(j.error || 'Unknown backend error');
      return j;
    }).finally(function () { if (timer) clearTimeout(timer); });
  }

  var syncTimer = null;
  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(doSync, ms || 0); }
  function doSync() {
    if (cfg.demo || !cfg.url || !cfg.spaceId || !S) return Promise.resolve();
    if (syncState.busy) { syncState.again = true; return Promise.resolve(); }
    if (!navigator.onLine) { syncState.err = 'offline'; renderStatus(); return Promise.resolve(); }
    syncState.busy = true; renderStatus();
    var ops = Q.slice();
    return api('sync', { spaceId: cfg.spaceId, ops: ops }).then(function (r) {
      var acked = {}; (r.acked || []).forEach(function (id) { acked[id] = true; });
      Q = Q.filter(function (o) { return !acked[o.opId]; });
      S = r.state;
      Q.forEach(applyLocal);
      syncState.err = null; syncState.at = Date.now(); store.set('kitty.lastSync', syncState.at);
      persist();
      (r.errors || []).forEach(function (m) { toast('Not saved: ' + m, 'warn'); });
      (r.warnings || []).forEach(function (m) { toast(m, 'warn'); });
    }).catch(function (e) {
      syncState.err = e.name === 'AbortError' ? 'Timed out' : (e.message || 'Sync failed');
    }).then(function () {
      syncState.busy = false;
      render();
      if (syncState.again) { syncState.again = false; scheduleSync(300); }
    });
  }
  window.addEventListener('online', function () { scheduleSync(200); });
  window.addEventListener('offline', function () { syncState.err = 'offline'; renderStatus(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) scheduleSync(100); });
  setInterval(function () { if (!document.hidden && !sheetOpen()) doSync(); }, 60000);

  function statusPill() {
    var cls = 'pill', text;
    if (cfg.demo) { cls += ' off'; text = 'Demo'; }
    else if (syncState.busy) { cls += ' busy pending'; text = 'Syncing'; }
    else if (syncState.err === 'offline' || !navigator.onLine) { cls += ' off'; text = Q.length ? 'Offline · ' + Q.length + ' to sync' : 'Offline'; }
    else if (syncState.err) { cls += ' err'; text = 'Sync problem'; }
    else if (Q.length) { cls += ' pending'; text = Q.length + ' to sync'; }
    else { text = 'Synced'; cls += ' compact'; }
    return '<button class="' + cls + '" data-act="sync" id="status" title="' + esc(text) + '" aria-label="' + esc(text) + '"><span class="dot"></span><span class="ptext">' + esc(text) + '</span></button>';
  }
  function renderStatus() { var el = $('#status'); if (el) el.outerHTML = statusPill(); }

  /* ---------- rates ---------- */
  function fetchRate(cur, date) {
    var today = new Date().toISOString().slice(0, 10);
    var urls = [];
    if (date && date < today) urls.push('https://api.frankfurter.app/' + date + '?from=' + cur + '&to=SGD');
    urls.push('https://api.frankfurter.app/latest?from=' + cur + '&to=SGD');
    urls.push('https://open.er-api.com/v6/latest/' + cur);
    var i = 0;
    function next() {
      if (i >= urls.length) return Promise.resolve(null);
      return fetch(urls[i++]).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        var v = j && j.rates && j.rates.SGD;
        return v > 0 ? Math.round(v * 1e6) / 1e6 : next();
      }).catch(next);
    }
    return next();
  }

  /* ---------- routing ---------- */
  function route() {
    var parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    return { name: parts[0] || 'home', id: parts[1] ? decodeURIComponent(parts[1]) : null };
  }
  function go(hash) { location.hash = hash; }
  window.addEventListener('hashchange', function () { ui.filter = null; ui.tab = 'list'; ui.who = null; ui.sel = null; render(); window.scrollTo(0, 0); });

  function checkSetupLink() {
    var m = location.hash.match(/^#setup=(.+)$/);
    if (!m) return;
    try {
      var j = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
      cfg.url = j.u; cfg.token = j.k; cfg.demo = false;
      if (j.s) { cfg.spaceId = j.s; }
      saveCfg();
      toast('Connected from setup link');
    } catch (e) { toast('That setup link looks broken.', 'warn'); }
    history.replaceState(null, '', location.pathname + location.search);
  }

  /* ---------- rendering ---------- */
  var app = $('#app');
  function render() {
    if (!cfg.demo && (!cfg.url || !cfg.token)) return renderConnect();
    if (!cfg.spaceId || !S) return renderSpaces();
    if (!me()) return renderWho();
    var r = route();
    if (r.name === 'h' && holiday(r.id)) return renderHoliday(holiday(r.id));
    if (r.name === 'settings') return renderSettings();
    if (r.name === 'categories') return renderCategories();
    if (r.name === 'spaces') return renderSpaces(true);
    return renderHome();
  }

  function renderConnect() {
    app.innerHTML =
      '<div class="hero"><div class="brand" style="font-size:40px">🐸 Kermit</div>' +
      '<p class="muted">Shared trip money for two, synced to your Google Sheets.</p></div>' +
      '<div class="card"><b>Connect to your backend</b>' +
      '<p class="hint">Paste the Web app URL and access key from the Apps Script setup. If your partner already set it up, open the setup link they sent you instead.</p>' +
      '<label class="f">Web app URL (or paste a setup link)</label><input class="input" id="c-url" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" value="' + esc(cfg.url || '') + '">' +
      '<label class="f">Access key</label><input class="input" id="c-key" autocomplete="off" value="' + esc(cfg.token || '') + '">' +
      '<div class="err" id="c-err"></div>' +
      '<button class="btn block" data-act="connect">Connect</button></div>' +
      '<button class="btn ghost block" data-act="demo">Try the demo (stays on this phone, no sync)</button>';
  }

  function renderSpaces(fromSettings) {
    var list = cfg.demo ? store.get('kitty.demoSpaces', []) : spacesCache;
    var active = list.filter(function (s) { return !s.archived; }), archived = list.filter(function (s) { return s.archived; });
    function item(s) {
      return '<button class="list-btn" data-act="pick-space" data-id="' + esc(s.id) + '"><span><b>' + esc(s.name) + '</b><br><span class="small muted">' +
        esc(s.people.A.name + ' & ' + s.people.B.name) + '</span></span><span>' + (s.id === cfg.spaceId ? '✓' : '›') + '</span></button>';
    }
    app.innerHTML =
      '<div class="top">' + (fromSettings ? '<button class="icon-btn" data-act="back">‹</button>' : '') + '<h1>Chapters</h1>' +
      (cfg.demo ? '' : '<button class="icon-btn" data-act="refresh-spaces" title="Refresh">↻</button>') + '</div>' +
      '<p class="hint">A chapter is one stretch of life (e.g. “Exchange 2026”). Each chapter has its own holidays, categories and two new spreadsheets. Old chapters and their spreadsheets are never deleted.</p>' +
      (active.length ? '<div class="group">' + active.map(item).join('') + '</div>' : '<div class="empty"><div class="big">🗂️</div>No chapters yet. Create your first one.</div>') +
      (archived.length ? '<h2 class="sec">Archived</h2><div class="group">' + archived.map(item).join('') + '</div>' : '') +
      '<button class="btn block" style="margin-top:14px" data-act="new-space">+ New chapter</button>' +
      (fromSettings ? '' : '<p style="text-align:center"><button class="btn ghost sm" data-act="disconnect">Disconnect</button></p>');
    if (!fromSettings && !cfg.demo && !list.length && !renderSpaces.loaded) { renderSpaces.loaded = true; refreshSpaces(); }
  }
  function refreshSpaces() {
    if (cfg.demo) return Promise.resolve();
    return api('listSpaces').then(function (r) { spacesCache = r.spaces; store.set('kitty.spaces', spacesCache); render(); })
      .catch(function (e) { toast(e.message, 'warn'); });
  }

  function renderWho() {
    var s = S.space;
    app.innerHTML = '<div class="hero"><h1>Who’s using this phone?</h1><p class="muted">For “' + esc(s.name) + '”. You can change this later in Settings.</p></div>' +
      '<div class="who-pick"><button data-act="set-me" data-p="A">' + esc(s.people.A.name) + '</button><button data-act="set-me" data-p="B">' + esc(s.people.B.name) + '</button></div>';
  }

  function myTotal(hid) {
    var c = 0, P = me();
    S.txns.forEach(function (t) { if ((!hid || t.holidayId === hid) && K.participates(t, P) && t.shares[P].sgd != null) c += K.toC(t.shares[P].sgd); });
    return K.fromC(c);
  }
  function myNet(hid) { var a = K.netA(S.txns, hid); return me() === 'A' ? a : -a; } // cents; + = partner owes me
  function balanceText(cents) {
    var o = pname(other());
    if (Math.abs(cents) < 1) return { cls: 'zero', text: 'All square with ' + o };
    return cents > 0 ? { cls: 'pos', text: o + ' owes you ' + money(K.fromC(cents)) } : { cls: 'neg', text: 'You owe ' + o + ' ' + money(K.fromC(-cents)) };
  }

  function renderHome() {
    var hs = K.sortHolidays(S.holidays);
    var live = hs.filter(function (h) { return !h.archived; }), arch = hs.filter(function (h) { return h.archived; });
    var standing = live.filter(function (h) { return h.standing; }), trips = live.filter(function (h) { return !h.standing; });
    function card(h) {
      var n = S.txns.filter(function (t) { return t.holidayId === h.id && !K.isSettlement(t); }).length;
      var b = myNet(h.id);
      return '<button class="hcard" data-act="open-h" data-id="' + esc(h.id) + '"><div class="grow"><div class="t">' + esc(h.name) +
        (h.altCurrency ? ' <span class="badge">' + esc(h.altCurrency) + '</span>' : '') + '</div>' +
        '<div class="small muted">' + n + ' item' + (n === 1 ? '' : 's') +
        (Math.abs(b) >= 1 ? ' · <span class="chipline ' + (b > 0 ? 'pos' : 'neg') + '">' + (b > 0 ? 'owed ' : 'you owe ') + money(K.fromC(Math.abs(b))) + '</span>' : '') +
        '</div></div><div class="amt num">' + money(myTotal(h.id)) + '<div class="small muted" style="font-weight:500">your spend</div></div></button>';
    }
    var bal = balanceText(myNet(null));
    app.innerHTML =
      '<div class="top"><h1 data-act="go-spaces" title="Switch chapter" style="cursor:pointer;font-size:24px">' + esc(S.space.name) + ' <span class="muted" style="font-size:15px">▾</span></h1>' +
      statusPill() + '<button class="icon-btn" data-act="go-settings" title="Settings">⚙︎</button></div>' +
      '<div class="balance ' + bal.cls + '"><div class="grow"><div class="small" style="font-weight:600;opacity:.8">Across all holidays</div><div class="big">' + esc(bal.text) + '</div></div>' +
      (bal.cls !== 'zero' ? '<button class="btn sm" data-act="settle-all">Settle up</button>' : '') + '</div>' +
      (standing.length ? '<h2 class="sec">Ongoing</h2>' + standing.map(card).join('') : '') +
      '<h2 class="sec">Holidays</h2>' + (trips.length ? trips.map(card).join('') : '<p class="hint">No holidays yet.</p>') +
      '<button class="btn ghost block" style="margin-top:8px" data-act="new-h">+ New holiday</button>' +
      (arch.length ? '<details style="margin-top:20px"' + (ui.showArchived ? ' open' : '') + '><summary class="sec" style="margin-left:4px;color:var(--muted);font-weight:700;font-size:13px">ARCHIVED (' + arch.length + ') ▾</summary>' + arch.map(card).join('') + '</details>' : '');
  }

  function catIcon(t) { var c = catById(t.categoryId); return (c && c.emoji) || '🏷️'; }

  function renderHoliday(h) {
    var P = me(), O = other();
    var bal = balanceText(myNet(h.id));
    var txns = S.txns.filter(function (t) { return t.holidayId === h.id; }).sort(function (a, b) { return K.byDate(b, a); });
    var pend = queuedIds();
    var together = 0;
    txns.forEach(function (t) { if (!K.isSettlement(t) && t.shares) ['A', 'B'].forEach(function (p) { if (K.participates(t, p) && t.shares[p].sgd != null) together += K.toC(t.shares[p].sgd); }); });
    var usedCats = topCats(true).filter(function (c) { return txns.some(function (t) { return t.categoryId === c.id; }); });
    var head =
      '<div class="top"><button class="icon-btn" data-act="back">‹</button><h1>' + esc(h.name) + (h.altCurrency ? ' <span class="badge">' + esc(h.altCurrency) + '</span>' : '') + '</h1>' +
      statusPill() + '<button class="icon-btn" data-act="edit-h" data-id="' + esc(h.id) + '" title="Holiday settings">⚙︎</button></div>' +
      '<div class="balance ' + bal.cls + '"><div class="grow"><div class="big">' + esc(bal.text) + '</div><div class="small" style="opacity:.8">Only counts expenses not tracked elsewhere</div></div>' +
      (bal.cls !== 'zero' ? '<button class="btn sm" data-act="settle" data-id="' + esc(h.id) + '">Settle up</button>' : '<button class="btn ghost sm" data-act="settle" data-id="' + esc(h.id) + '">Record payment</button>') + '</div>' +
      '<div class="stats"><div class="stat"><span class="small muted">Your spend</span><b class="num">' + money(myTotal(h.id)) + '</b></div>' +
      '<div class="stat"><span class="small muted">You two together</span><b class="num">' + money(K.fromC(together)) + '</b></div></div>' +
      '<div class="seg"><button data-act="tab" data-tab="list" class="' + (ui.tab === 'list' ? 'on' : '') + '">Transactions</button>' +
      '<button data-act="tab" data-tab="summary" class="' + (ui.tab === 'summary' ? 'on' : '') + '">Summary</button>' +
      (h.monthly ? '<button data-act="tab" data-tab="monthly" class="' + (ui.tab === 'monthly' ? 'on' : '') + '">Monthly</button>' : '') + '</div>';
    var body = '';
    if (ui.tab === 'list') {
      if (usedCats.length > 1) {
        body += '<div class="chips"><button class="chip ' + (!ui.filter ? 'on' : '') + '" data-act="filter" data-id="">All</button>' +
          usedCats.map(function (c) { return '<button class="chip ' + (ui.filter === c.id ? 'on' : '') + '" data-act="filter" data-id="' + esc(c.id) + '">' + esc((c.emoji ? c.emoji + ' ' : '') + c.name) + '</button>'; }).join('') + '</div>';
      }
      var shown = ui.filter ? txns.filter(function (t) { return t.categoryId === ui.filter; }) : txns;
      if (!shown.length) body += '<div class="empty"><div class="big">🧾</div>Nothing here yet. Tap + to add your first expense.</div>';
      var days = {};
      shown.forEach(function (t) { var d = String(t.datetime).slice(0, 10); (days[d] = days[d] || []).push(t); });
      Object.keys(days).sort().reverse().forEach(function (d) {
        var list = days[d], dayMine = 0;
        list.forEach(function (t) { if (K.participates(t, P) && t.shares[P].sgd != null) dayMine += K.toC(t.shares[P].sgd); });
        body += '<div class="day"><span>' + esc(dayLabel(d)) + '</span><span class="num">' + money(K.fromC(dayMine)) + '</span></div><div class="txlist">' +
          list.map(function (t) { return txRow(t, pend[t.id]); }).join('') + '</div>';
      });
    } else {
      var who = ui.who || P;
      body += '<div class="seg" style="margin-top:4px"><button data-act="who" data-p="' + P + '" class="' + (who === P ? 'on' : '') + '">Yours</button>' +
        '<button data-act="who" data-p="' + O + '" class="' + (who === O ? 'on' : '') + '">' + esc(pname(O)) + '’s</button></div>';
      body += ui.tab === 'summary' ? donutSummary(h, who) : monthlyTable(h, who) + '<p class="hint">The same table is in each of your spreadsheets.</p>';
    }
    app.innerHTML = head + body + '<button class="fab" data-act="new-tx" data-id="' + esc(h.id) + '" aria-label="Add expense">+</button>';
  }

  function txRow(t, queued) {
    var P = me();
    if (K.isSettlement(t)) {
      return '<button class="tx settle-row" data-act="edit-settle" data-id="' + esc(t.id) + '"><span class="tx-ico">🤝</span><span class="tx-main"><b>' +
        esc(label(t.payer) + ' paid ' + (t.to === P ? 'you' : pname(t.to))) + (queued ? '<span class="qdot"></span>' : '') + '</b><small>' + esc(timeLabel(t.datetime) + (t.notes ? ' · ' + t.notes : '')) +
        '</small></span><span class="tx-amt"><b class="num">' + money(t.amount) + '</b><small>' + (t.group ? 'all holidays' : 'settle up') + '</small></span></button>';
    }
    var c = catById(t.categoryId), sub = catById(t.subcategoryId);
    var payer = t.payer === 'A' || t.payer === 'B' ? label(t.payer) : (t.payerName || 'Someone else');
    var bits = [timeLabel(t.datetime), (sub ? sub.name : c ? c.name : ''), payer + ' paid'];
    var mine = K.participates(t, P) ? t.shares[P] : null;
    var foreign = t.currency && t.currency !== BASE;
    var main = mine ? (mine.sgd != null ? money(mine.sgd) : money(mine.orig, t.currency)) : '—';
    var subAmt = mine ? 'of ' + (foreign ? money(t.amount, t.currency) : money(t.amount)) : 'not yours';
    return '<button class="tx" data-act="edit-tx" data-id="' + esc(t.id) + '"><span class="tx-ico">' + esc(catIcon(t)) + '</span><span class="tx-main"><b>' + esc(t.name || (c && c.name) || 'Expense') +
      (t.tracked ? '<span class="tag">elsewhere</span>' : '') + (queued ? '<span class="qdot" title="Waiting to sync"></span>' : '') +
      '</b><small>' + esc(bits.filter(Boolean).join(' · ')) + (foreign && mine && mine.sgd == null ? ' · rate pending' : '') + '</small></span>' +
      '<span class="tx-amt"><b class="num">' + main + '</b><small class="num">' + esc(subAmt) + '</small></span></button>';
  }

  function summaryTable(h, P) {
    var s = K.buildSummary(h, S.categories, S.txns, P);
    if (!s.groups.length) return '<div class="empty">No expenses yet for ' + esc(P === me() ? 'you' : pname(P)) + '.</div>';
    var rows = '';
    s.groups.forEach(function (g) {
      g.rows.forEach(function (r, i) {
        rows += '<tr>' + (i === 0 ? '<td class="cat" rowspan="' + g.rows.length + '">' + esc((g.emoji ? g.emoji + ' ' : '') + g.name) + '</td>' : '') +
          '<td>' + esc(r.label) + '</td>' + (s.alt ? '<td class="n num">' + (r.orig == null ? '' : money(r.orig, s.alt).replace(' ' + s.alt, '')) + '</td>' : '') +
          '<td class="n num">' + (r.sgd == null ? 'pending' : money(r.sgd).replace('S$', '')) + '</td></tr>';
      });
    });
    rows += '<tr class="total"><td colspan="2" style="text-align:center">Total</td>' + (s.alt ? '<td class="n num">' + (s.totalOrig == null ? '' : money(s.totalOrig, s.alt).replace(' ' + s.alt, '')) + '</td>' : '') +
      '<td class="n num">' + money(s.totalSgd).replace('S$', '') + '</td></tr>';
    return '<div class="tablewrap"><table class="sumtable"><tr><th colspan="2">' + esc(h.name.toUpperCase()) + '</th>' + (s.alt ? '<th>' + esc(s.alt) + '</th>' : '') + '<th>SGD</th></tr>' + rows + '</table></div>' +
      (s.pending ? '<p class="note">Some cash amounts are waiting for an exchange rate. It’s filled in automatically next time you’re online.</p>' : '');
  }

  /* Category colours: fixed per category (by its position in the category list), never by rank. */
  var SLOT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
  var SLOT_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  function catColor(id) {
    var dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
    var i = topCats(true).findIndex(function (c) { return c.id === id; });
    if (i < 0 || i >= SLOT.length) return dark ? '#7d7a74' : '#9b968c';
    return (dark ? SLOT_DARK : SLOT)[i];
  }
  function donutSummary(h, P) {
    var mine = S.txns.filter(function (t) { return t.holidayId === h.id && K.participates(t, P); });
    var groups = {}, total = 0, pending = 0;
    mine.forEach(function (t) {
      var v = t.shares[P].sgd; if (v == null) { pending++; return; }
      var c = K.toC(v), g = groups[t.categoryId] = groups[t.categoryId] || { id: t.categoryId, c: 0, n: 0, subs: {} };
      g.c += c; g.n++; total += c;
      var sk = t.subcategoryId || '_', sg = g.subs[sk] = g.subs[sk] || { id: sk, c: 0, n: 0 }; sg.c += c; sg.n++;
    });
    if (!mine.length) return '<div class="empty"><div class="big">🥧</div>No expenses yet for ' + esc(P === me() ? 'you' : pname(P)) + '.</div>';
    var order = topCats(true).map(function (c) { return c.id; });
    var list = Object.keys(groups).map(function (k) { return groups[k]; });
    var arcs = list.slice().sort(function (a, b) { var ia = order.indexOf(a.id), ib = order.indexOf(b.id); return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib); });
    var sel = ui.sel && groups[ui.sel] ? groups[ui.sel] : null;
    var R = 70, C = 2 * Math.PI * R, acc = 0, gap = arcs.length > 1 ? 3 : 0, svg = '';
    arcs.forEach(function (g) {
      var frac = total > 0 ? g.c / total : 0, len = Math.max(frac * C - gap, 0.5);
      var cat = catById(g.id);
      svg += '<circle data-act="pie" data-id="' + esc(g.id) + '" cx="90" cy="90" r="' + R + '" fill="none" stroke="' + catColor(g.id) + '" stroke-width="' + (sel && sel.id === g.id ? 34 : 26) + '"' +
        ' stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" stroke-dashoffset="' + (-acc).toFixed(2) + '" transform="rotate(-90 90 90)"' +
        ' opacity="' + (sel && sel.id !== g.id ? 0.35 : 1) + '" style="cursor:pointer;transition:stroke-width .15s,opacity .15s"><title>' + esc((cat ? cat.name : 'Uncategorised') + ': ' + money(K.fromC(g.c))) + '</title></circle>';
      acc += frac * C;
    });
    var centerName = sel ? (catById(sel.id) || { name: 'Uncategorised' }).name : 'Total';
    var centerVal = money(K.fromC(sel ? sel.c : total));
    var centerSub = sel ? Math.round(sel.c / total * 100) + '% · ' + sel.n + ' item' + (sel.n === 1 ? '' : 's') : mine.length + ' item' + (mine.length === 1 ? '' : 's');
    var rows = list.sort(function (a, b) { return b.c - a.c; }).map(function (g) {
      var cat = catById(g.id), open = sel && sel.id === g.id;
      var html = '<button class="legend-row' + (open ? ' open' : '') + '" data-act="pie" data-id="' + esc(g.id) + '"><span class="swatch" style="background:' + catColor(g.id) + '"></span>' +
        '<span class="grow">' + esc((cat && cat.emoji ? cat.emoji + ' ' : '') + (cat ? cat.name : 'Uncategorised')) + '</span>' +
        '<span class="muted small num">' + Math.round(g.c / total * 100) + '%</span><b class="num">' + money(K.fromC(g.c)) + '</b></button>';
      if (open) {
        var subs = Object.keys(g.subs).map(function (k) { return g.subs[k]; }).sort(function (a, b) { return b.c - a.c; });
        html += '<div class="legend-subs">' + subs.map(function (sg) {
          var sc = catById(sg.id);
          var nm = sc ? sc.name : (subs.length > 1 ? 'Other' : 'All ' + (cat ? cat.name.toLowerCase() : 'items'));
          return '<div class="legend-sub"><span class="grow">' + esc(nm) + ' <span class="muted small">· ' + sg.n + '</span></span><span class="num">' + money(K.fromC(sg.c)) + '</span></div>';
        }).join('') + '</div>';
      }
      return html;
    }).join('');
    return '<div class="card donut-card"><div class="donut-wrap"><svg viewBox="0 0 180 180" class="donut" role="img" aria-label="Spending by category">' + svg + '</svg>' +
      '<div class="donut-center"><div class="small muted">' + esc(centerName) + '</div><div class="donut-val num">' + esc(centerVal) + '</div><div class="small muted">' + esc(centerSub) + '</div></div></div>' +
      '<div class="legend">' + rows + '</div></div>' +
      (pending ? '<p class="note">' + pending + ' cash item' + (pending === 1 ? ' is' : 's are') + ' waiting for an exchange rate and not in the chart yet.</p>' : '') +
      '<p class="hint">Tap a category to see its subcategories. Full item-by-item tables are in your spreadsheet.</p>';
  }

  function monthlyTable(h, P) {
    var m = K.buildMonthly(h, S.categories, S.txns, P);
    if (!m.rows.length) return '<div class="empty">No expenses yet.</div>';
    function n(v) { return v ? money(v).replace('S$', '') : '–'; }
    return '<div class="tablewrap"><table class="sumtable"><tr><th>Month</th>' + m.cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '<th>Total</th></tr>' +
      m.rows.map(function (r) { return '<tr><td><b>' + esc(r.label) + '</b></td>' + r.values.map(function (v) { return '<td class="n num">' + n(v) + '</td>'; }).join('') + '<td class="n num"><b>' + n(r.total) + '</b></td></tr>'; }).join('') +
      '<tr class="total"><td>Total</td>' + m.colTotals.map(function (v) { return '<td class="n num">' + n(v) + '</td>'; }).join('') + '<td class="n num">' + n(m.total) + '</td></tr></table></div>';
  }

  function renderSettings() {
    var s = S.space, P = me();
    var sheetLink = function (p) {
      return s.sheets && s.sheets[p] ? '<a class="list-btn" target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/' + esc(s.sheets[p]) + '/edit">' + esc(pname(p)) + '’s spreadsheet<span>↗</span></a>' : '';
    };
    var last = syncState.at ? new Date(syncState.at).toLocaleString('en-SG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never';
    app.innerHTML =
      '<div class="top"><button class="icon-btn" data-act="back">‹</button><h1>Settings</h1>' + statusPill() + '</div>' +
      '<h2 class="sec">This chapter</h2><div class="card">' +
      '<label class="f" style="margin-top:0">Chapter name</label><input class="input" id="s-name" value="' + esc(s.name) + '">' +
      '<div class="row"><div class="grow"><label class="f">Person 1</label><input class="input" id="s-a" value="' + esc(s.people.A.name) + '"></div>' +
      '<div class="grow"><label class="f">Person 2</label><input class="input" id="s-b" value="' + esc(s.people.B.name) + '"></div></div>' +
      '<button class="btn sm" style="margin-top:12px" data-act="save-space">Save names</button></div>' +
      '<div class="group"><button class="list-btn" data-act="switch-me">This phone belongs to <b>' + esc(pname(P)) + '</b><span>Switch</span></button>' +
      '<button class="list-btn" data-act="go-categories">Categories<span>›</span></button>' +
      '<button class="list-btn" data-act="go-spaces">Switch or create chapter<span>›</span></button></div>' +
      (cfg.demo ? '<p class="note">Demo mode: nothing leaves this phone and there are no spreadsheets. Disconnect and set up the backend to sync.</p>' :
        '<h2 class="sec">Spreadsheets</h2><div class="group">' + sheetLink(P) + sheetLink(other()) + '</div>' +
        '<h2 class="sec">Sync</h2><div class="group">' +
        '<div class="list-btn"><span>Last synced</span><span class="muted">' + esc(last) + '</span></div>' +
        (Q.length ? '<div class="list-btn"><span>Waiting to sync</span><span class="muted">' + Q.length + '</span></div>' : '') +
        (syncState.err && syncState.err !== 'offline' ? '<div class="list-btn" style="color:var(--neg)">' + esc(syncState.err) + '</div>' : '') +
        '<button class="list-btn" data-act="sync">Sync now<span>↻</span></button>' +
        '<button class="list-btn" data-act="rebuild">Rebuild spreadsheets<span class="small muted">rewrites all tabs</span></button>' +
        '<button class="list-btn" data-act="share-link">Send setup link to ' + esc(pname(other())) + '<span>↗</span></button></div>' +
        '<p class="hint">The setup link contains your access key. Only send it to each other.</p>') +
      '<p class="hint" style="text-align:center">Kermit version ' + APP_VERSION + '</p>' +
      '<h2 class="sec">Danger zone</h2><div class="group">' +
      '<button class="list-btn" data-act="archive-space">' + (s.archived ? 'Unarchive this chapter' : 'Archive this chapter') + '<span class="small muted">spreadsheets are kept</span></button>' +
      '<button class="list-btn" data-act="disconnect" style="color:var(--neg)">Disconnect this phone</button></div>';
  }

  function renderCategories() {
    var tops = topCats(true);
    app.innerHTML =
      '<div class="top"><button class="icon-btn" data-act="back">‹</button><h1>Categories</h1></div>' +
      '<p class="hint">Shared by both of you in “' + esc(S.space.name) + '”. “Itemised” categories list every item in the Summary tab (like flights and stays). The rest show one total per subcategory.</p>' +
      tops.map(function (c) {
        var subs = subCats(c.id, true);
        return '<div class="group" style="' + (c.archived ? 'opacity:.5' : '') + '"><button class="list-btn" data-act="edit-cat" data-id="' + esc(c.id) + '"><span>' + esc((c.emoji || '🏷️') + '  ' + c.name) +
          (c.itemized ? ' <span class="tag">itemised</span>' : '') + (c.archived ? ' <span class="tag">hidden</span>' : '') + '</span><span>›</span></button>' +
          subs.map(function (s) { return '<button class="list-btn" data-act="edit-cat" data-id="' + esc(s.id) + '" style="padding-left:44px;' + (s.archived ? 'opacity:.5' : '') + '"><span class="small">' + esc(s.name) + (s.archived ? ' (hidden)' : '') + '</span><span>›</span></button>'; }).join('') +
          '<button class="list-btn small muted" data-act="new-cat" data-parent="' + esc(c.id) + '" style="padding-left:44px">+ Subcategory</button></div>';
      }).join('') +
      '<button class="btn block" style="margin-top:12px" data-act="new-cat">+ New category</button>';
  }

  /* ---------- bottom sheets ---------- */
  var sheetRoot = $('#sheet-root');
  function sheetOpen() { return !!sheetRoot.firstChild; }
  function openSheet(title, body, foot) {
    sheetRoot.innerHTML = '<div class="backdrop" data-act="close-sheet"></div><div class="sheet" role="dialog" aria-label="' + esc(title) + '">' +
      '<div class="sheet-head"><h3>' + esc(title) + '</h3><button class="icon-btn" data-act="close-sheet" aria-label="Close">✕</button></div>' +
      '<div class="sheet-body">' + body + '</div>' + (foot ? '<div class="sheet-foot">' + foot + '</div>' : '') + '</div>';
    document.body.style.overflow = 'hidden';
    return $('.sheet', sheetRoot);
  }
  function closeSheet() { sheetRoot.innerHTML = ''; document.body.style.overflow = ''; sheetCtx = null; }
  var sheetCtx = null;

  function switchRow(id, title, sub, on) {
    return '<label class="switch-row"><div class="grow"><b>' + esc(title) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</div>' +
      '<span class="switch"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '><span></span></span></label>';
  }

  function dtField(id, value) {
    return '<div class="dt-row"><input class="input" type="datetime-local" id="' + id + '" value="' + esc(value) + '"><button class="btn ghost sm" data-act="dt-now" data-for="' + id + '">Now</button></div>';
  }

  /* Transaction editor */
  function openTxn(h, existing, dupFrom) {
    var P = me();
    var d = dupFrom ? Object.assign(clone(dupFrom), { id: K.uid('t_'), createdBy: P, createdAt: Date.now(), deleted: false }) : existing ? clone(existing) : {
      id: K.uid('t_'), type: 'expense', holidayId: h.id, name: '', amount: '', currency: BASE, rate: null,
      datetime: nowLocal(), categoryId: null, subcategoryId: null, payer: P, payerName: '', tracked: false,
      split: { mode: 'equal', A: { on: true, w: 1, x: '' }, B: { on: true, w: 1, x: '' }, others: { n: 0, w: '' } },
      notes: '', createdBy: P, createdAt: Date.now()
    };
    d.split.others = d.split.others || { n: 0, w: '' };
    sheetCtx = { kind: 'txn', d: d, h: h, isNew: !existing, isDup: !!dupFrom, catTouched: !!(existing || dupFrom) };
    var hopts = K.sortHolidays(S.holidays).filter(function (x) { return !x.archived || x.id === d.holidayId; });
    var names = {};
    S.txns.forEach(function (t) { if (t.name && !K.isSettlement(t)) names[t.name] = t; });
    var body =
      '<div class="card" style="margin-top:4px"><div class="amount-row"><input class="amount-input num" id="f-amount" inputmode="decimal" placeholder="0.00" value="' + esc(d.amount) + '" autocomplete="off">' +
      '<div class="cur-toggle" id="f-cur"></div></div><div id="f-rate"></div></div>' +
      '<label class="f">What was it?</label><input class="input" id="f-name" list="f-names" placeholder="e.g. Ramen at Kinton" value="' + esc(d.name) + '" autocomplete="off">' +
      '<datalist id="f-names">' + Object.keys(names).slice(-300).map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>' +
      '<label class="f">Category</label><div class="chips wrap" id="f-cats"></div><div class="chips wrap" id="f-subs"></div>' +
      '<label class="f">Date & time</label>' + dtField('f-dt', d.datetime) +
      (hopts.length > 1 ? '<label class="f">Holiday</label><select class="input" id="f-hol">' + hopts.map(function (x) {
        return '<option value="' + esc(x.id) + '"' + (x.id === d.holidayId ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select>' : '') +
      switchRow('f-tracked', 'Tracked elsewhere (e.g. Tricount)', 'Goes into your spreadsheets, but you won’t owe each other for it here.', d.tracked) +
      '<label class="f">Paid by</label><div class="seg" id="f-payer" style="margin-top:0"></div><div id="f-payername"></div>' +
      '<label class="f">Split</label><div class="card" style="margin-top:0;padding:6px 14px"><div class="seg" id="f-mode" style="margin:8px 0"></div><div id="f-split"></div></div>' +
      '<div class="err" id="f-err" style="margin-top:6px;min-height:0"></div>' +
      '<label class="f">Notes (optional)</label><input class="input" id="f-notes" value="' + esc(d.notes || '') + '">';
    var foot = (existing ? '<button class="btn danger" data-act="del-tx" aria-label="Delete">Delete</button><button class="btn ghost" data-act="dup-tx">Duplicate</button>' : '') + '<button class="btn block" data-act="save-tx">Save</button>';
    openSheet(existing ? 'Edit expense' : dupFrom ? 'Duplicate expense' : 'New expense', body, foot);
    drawTxnDynamic();
    if (!existing) setTimeout(function () { var a = $('#f-amount'); if (a) { a.focus(); if (dupFrom) a.select(); } }, 250);
    var hs = $('#f-hol');
    if (hs) hs.addEventListener('change', function () { var d = readStatic(); d.holidayId = this.value; sheetCtx.h = holiday(this.value); drawTxnDynamic(); });
    $('#f-name').addEventListener('change', function () {
      var t = names[this.value];
      if (t && !sheetCtx.catTouched) { sheetCtx.d.categoryId = t.categoryId; sheetCtx.d.subcategoryId = t.subcategoryId || null; drawTxnDynamic(); }
    });
    $('#f-amount').addEventListener('input', updatePreview);
    $('#f-dt').addEventListener('change', function () { sheetCtx.d.datetime = this.value; });
    $('#f-tracked').addEventListener('change', function () {
      var d = sheetCtx.d; d.tracked = this.checked;
      if (!d.tracked && d.payer === 'other') d.payer = me();
      if (!d.tracked) d.split.others.n = 0;
      drawTxnDynamic();
    });
  }

  function readStatic() {
    var d = sheetCtx.d;
    d.amount = $('#f-amount').value.trim();
    d.name = $('#f-name').value.trim();
    d.datetime = $('#f-dt').value || nowLocal();
    d.notes = $('#f-notes').value.trim();
    var pn = $('#f-payername input'); if (pn) d.payerName = pn.value.trim();
    var r = $('#f-rate input'); if (r) { var v = Number(r.value); d.rate = v > 0 ? v : null; }
    $$('#f-split input[data-k]').forEach(function (el) {
      var who = el.getAttribute('data-p'), k = el.getAttribute('data-k');
      d.split[who][k] = el.value;
    });
    return d;
  }

  function drawTxnDynamic() {
    var c = sheetCtx, d = c.d, h = c.h, P = me(), O = other();
    // currency
    var curs = [BASE];
    if (h.altCurrency && curs.indexOf(h.altCurrency) < 0) curs.push(h.altCurrency);
    if (d.currency && curs.indexOf(d.currency) < 0) curs.push(d.currency);
    if ($('#f-cur')) {
      $('#f-cur').innerHTML = curs.length < 2 ? '<span class="muted" style="font-weight:700;padding:6px 4px">SGD</span>' : curs.map(function (cur) { return '<button data-act="cur" data-cur="' + cur + '" class="' + (d.currency === cur ? 'on' : '') + '">' + cur + '</button>'; }).join('');
    }
    var rateEl = $('#f-rate');
    if (rateEl) {
      if (d.currency !== BASE) {
        rateEl.innerHTML = '<div class="rate-line">1 ' + esc(d.currency) + ' = <input class="input num" inputmode="decimal" value="' + esc(d.rate || '') + '" placeholder="auto"> SGD' +
          '<button class="btn ghost sm" data-act="refetch-rate" style="padding:4px 9px">↻</button><span id="f-conv" class="num"></span></div>' +
          '<div class="hint">For cash only. Card payments: enter the SGD amount from your statement instead.</div>';
        $('#f-rate input').addEventListener('input', updatePreview);
      } else rateEl.innerHTML = '';
    }
    // categories
    var tops = topCats(false);
    if (d.categoryId && !tops.some(function (x) { return x.id === d.categoryId; })) { var cc = catById(d.categoryId); if (cc) tops.push(cc); }
    $('#f-cats').innerHTML = tops.map(function (x) {
      return '<button class="chip ' + (d.categoryId === x.id ? 'on' : '') + '" data-act="pick-cat" data-id="' + esc(x.id) + '">' + esc((x.emoji ? x.emoji + ' ' : '') + x.name) + '</button>';
    }).join('') + '<button class="chip dashed" data-act="quick-cat">+ New</button>';
    var subs = d.categoryId ? subCats(d.categoryId, false) : [];
    $('#f-subs').innerHTML = d.categoryId ? subs.map(function (x) {
      return '<button class="chip ' + (d.subcategoryId === x.id ? 'on' : '') + '" data-act="pick-sub" data-id="' + esc(x.id) + '">' + esc(x.name) + '</button>';
    }).join('') + '<button class="chip dashed" data-act="quick-sub">+ Sub</button>' : '';
    // payer
    var opts = [[P, 'You'], [O, pname(O)]];
    if (d.tracked) opts.push(['other', 'Someone else']);
    $('#f-payer').innerHTML = opts.map(function (o) { return '<button data-act="payer" data-p="' + o[0] + '" class="' + (d.payer === o[0] ? 'on' : '') + '">' + esc(o[1]) + '</button>'; }).join('');
    $('#f-payername').innerHTML = d.payer === 'other' ? '<input class="input" style="margin-top:8px" placeholder="Who? (optional, e.g. Jess)" value="' + esc(d.payerName || '') + '">' : '';
    // mode
    $('#f-mode').innerHTML = [['equal', 'Equally'], ['shares', 'By shares'], ['exact', 'Exact amounts']].map(function (m) {
      return '<button data-act="mode" data-mode="' + m[0] + '" class="' + (d.split.mode === m[0] ? 'on' : '') + '">' + m[1] + '</button>';
    }).join('');
    // split rows
    var cur = d.currency;
    function personRow(p) {
      var s = d.split[p], input = '';
      if (d.split.mode === 'shares') input = '<input class="input num" inputmode="decimal" data-p="' + p + '" data-k="w" value="' + esc(s.w == null ? 1 : s.w) + '" ' + (s.on ? '' : 'disabled') + '>';
      if (d.split.mode === 'exact') input = '<input class="input num" inputmode="decimal" data-p="' + p + '" data-k="x" placeholder="0.00" value="' + esc(s.x || '') + '" ' + (s.on ? '' : 'disabled') + '>';
      return '<div class="split-row"><button class="who" data-act="toggle-p" data-p="' + p + '"><span class="check ' + (s.on ? 'on' : '') + '">✓</span>' + esc(p === P ? 'You' : pname(p)) + '</button>' + input + '<span class="prev num" id="pv-' + p + '"></span></div>';
    }
    var html = personRow(P) + personRow(O);
    if (d.tracked) {
      var n = parseInt(d.split.others.n, 10) || 0;
      var oInput = d.split.mode === 'shares' && n > 0 ? '<input class="input num" inputmode="decimal" data-p="others" data-k="w" placeholder="' + n + '" value="' + esc(d.split.others.w || '') + '">' : '';
      html += '<div class="split-row"><div class="who" style="cursor:default"><div class="stepper"><button data-act="others" data-d="-1">−</button><b class="num" style="min-width:18px;text-align:center">' + n + '</b><button data-act="others" data-d="1">+</button></div>' +
        '<span>' + (n === 1 ? 'other person' : 'other people') + '</span></div>' + oInput + '<span class="prev num" id="pv-others"></span></div>' +
        (d.split.mode === 'exact' ? '<div class="hint" style="margin-bottom:8px">Type your two shares from Tricount. The rest is counted as other people’s.</div>' : '');
    }
    $('#f-split').innerHTML = html;
    $$('#f-split input[data-k]').forEach(function (el) { el.addEventListener('input', updatePreview); });
    updatePreview();
  }

  function updatePreview() {
    if (!sheetCtx || sheetCtx.kind !== 'txn') return;
    var d = readStatic(), cur = d.currency;
    var amt = parseAmount(d.amount);
    var probe = clone(d); probe.amount = isNaN(amt) ? 0 : amt;
    var r = K.computeSplit(probe);
    ['A', 'B', 'others'].forEach(function (p) {
      var el = $('#pv-' + p); if (!el) return;
      var on = p === 'others' ? (parseInt(d.split.others.n, 10) || 0) > 0 || (d.split.mode === 'exact' && r.ok && r.shares.others.orig) : d.split[p].on;
      el.textContent = r.ok && on ? money(r.shares[p].orig, cur) : '';
    });
    var conv = $('#f-conv');
    if (conv) conv.textContent = r.ok && r.totalSgd != null ? '≈ ' + money(r.totalSgd) : (d.rate ? '' : '');
    var err = $('#f-err');
    if (err) err.textContent = !isNaN(amt) && amt !== 0 && !r.ok ? r.error : '';
  }

  function saveTxn() {
    var d = readStatic();
    var amt = parseAmount(d.amount);
    var err = $('#f-err');
    if (isNaN(amt) || amt === 0) { err.textContent = 'Enter an amount.'; return; }
    d.amount = Math.round(amt * 100) / 100;
    if (!d.categoryId) { err.textContent = 'Pick a category.'; return; }
    if (!d.name) { var c = catById(d.subcategoryId) || catById(d.categoryId); d.name = c ? c.name : 'Expense'; }
    if (d.payer !== 'other') d.payerName = '';
    if (!d.tracked) d.split.others = { n: 0, w: '' };
    if (d.currency === BASE) d.rate = null;
    var r = K.computeSplit(d);
    if (!r.ok) { err.textContent = r.error; return; }
    if (sheetCtx.isNew && !sheetCtx.isDup) {
      var t0 = new Date(d.datetime).getTime();
      var dup = S.txns.find(function (t) {
        return t.holidayId === d.holidayId && !K.isSettlement(t) && Number(t.amount) === d.amount && t.currency === d.currency &&
          Math.abs(new Date(t.datetime).getTime() - t0) <= 2 * 3600e3;
      });
      if (dup && !confirm('“' + dup.name + '” for ' + money(dup.amount, dup.currency) + ' was already added ' + (dup.createdBy && dup.createdBy !== me() ? 'by ' + pname(dup.createdBy) + ' ' : '') + 'around the same time.\n\nAdd this one anyway?')) return;
    }
    var wasNew = sheetCtx.isNew, cur = route();
    commit('txn', d);
    closeSheet();
    var moved = cur.name === 'h' && cur.id !== d.holidayId;
    toast(moved ? 'Saved to ' + holiday(d.holidayId).name : wasNew ? 'Saved' : 'Updated');
    if (d.currency !== BASE && !d.rate) toast('Exchange rate will be filled in when you’re online');
  }

  /* Settle up */
  function openSettle(h, existing) {
    var P = me(), O = other();
    var net = myNet(h.id);
    var d = existing ? clone(existing) : {
      id: K.uid('t_'), type: 'settlement', holidayId: h.id, name: 'Settle up', currency: BASE, datetime: nowLocal(),
      payer: net < 0 ? P : O, to: net < 0 ? O : P, amount: net ? (Math.abs(net) / 100).toFixed(2) : '', notes: '', createdBy: P, createdAt: Date.now()
    };
    sheetCtx = { kind: 'settle', d: d, h: h };
    function draw() {
      $('#st-dir').innerHTML = '<b>' + esc(label(d.payer)) + '</b> paid <b>' + esc(d.to === P ? 'you' : pname(d.to)) + '</b>';
    }
    openSheet(existing ? 'Edit payment' : 'Settle up',
      '<p class="hint">Record money you sent each other (PayNow, cash, bank transfer). It only changes the balance and is not added to your spreadsheets.</p>' +
      '<div class="card"><div class="row"><div class="grow" id="st-dir" style="font-size:18px"></div><button class="btn ghost sm" data-act="swap-settle">⇄ Swap</button></div>' +
      '<div class="amount-row" style="margin-top:8px"><span style="font:800 34px var(--display)">S$</span><input class="amount-input num" id="st-amt" inputmode="decimal" value="' + esc(d.amount) + '"></div></div>' +
      '<label class="f">Date & time</label>' + dtField('st-dt', d.datetime) +
      '<label class="f">Note (optional)</label><input class="input" id="st-note" value="' + esc(d.notes || '') + '"><div class="err" id="st-err"></div>',
      (existing ? '<button class="btn danger" data-act="del-settle">Delete</button>' : '') + '<button class="btn block" data-act="save-settle">Save</button>');
    sheetCtx.draw = draw;
    draw();
  }

  /* Settle up across all holidays: saved as one payment per holiday so every holiday's balance stays right. */
  function netOf(P, hid) { var a = K.netA(S.txns, hid); return P === 'A' ? a : -a; } // + = the other person owes P
  function planSettleAll(payer, amountC) {
    var to = other(payer);
    var hs = S.holidays.slice().sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    var owe = hs.map(function (h) { return { h: h, c: -netOf(payer, h.id) }; }).filter(function (x) { return x.c !== 0; });
    var total = owe.reduce(function (s, x) { return s + x.c; }, 0);
    var plan = [];
    if (amountC === total) {
      owe.forEach(function (x) { plan.push({ h: x.h, payer: x.c > 0 ? payer : to, to: x.c > 0 ? to : payer, c: Math.abs(x.c) }); });
    } else {
      var left = amountC;
      owe.filter(function (x) { return x.c > 0; }).forEach(function (x) {
        if (left <= 0) return;
        var take = Math.min(left, x.c); plan.push({ h: x.h, payer: payer, to: to, c: take }); left -= take;
      });
      if (left > 0 && hs.length) {
        var last = K.sortHolidays(hs.filter(function (h) { return !h.archived; }))[0] || hs[hs.length - 1];
        var ex = plan.find(function (x) { return x.h.id === last.id; });
        if (ex) ex.c += left; else plan.push({ h: last, payer: payer, to: to, c: left });
      }
    }
    return { plan: plan, full: amountC === total };
  }
  function openSettleAll() {
    var P = me(), O = other(), net = myNet(null);
    var d = { payer: net < 0 ? P : O, amount: (Math.abs(net) / 100).toFixed(2) };
    sheetCtx = { kind: 'settleAll', d: d };
    openSheet('Settle up · all holidays',
      '<p class="hint">Record one payment that settles everything. It’s saved as a payment in each holiday so every holiday’s balance stays right. Payments never go into your spreadsheets.</p>' +
      '<div class="card"><div class="row"><div class="grow" id="sa-dir" style="font-size:18px"></div><button class="btn ghost sm" data-act="swap-settle-all">⇄ Swap</button></div>' +
      '<div class="amount-row" style="margin-top:8px"><span style="font:800 34px var(--display)">S$</span><input class="amount-input num" id="sa-amt" inputmode="decimal" value="' + esc(d.amount) + '"></div></div>' +
      '<label class="f">Date & time</label>' + dtField('sa-dt', nowLocal()) +
      '<label class="f">Note (optional)</label><input class="input" id="sa-note">' +
      '<label class="f">How it’s recorded</label><div class="group" id="sa-plan"></div><div class="err" id="sa-err"></div>',
      '<button class="btn block" data-act="save-settle-all">Save</button>');
    $('#sa-amt').addEventListener('input', drawSettleAll);
    drawSettleAll();
  }
  function drawSettleAll() {
    var d = sheetCtx.d, P = me();
    $('#sa-dir').innerHTML = '<b>' + esc(label(d.payer)) + '</b> paid <b>' + esc(other(d.payer) === P ? 'you' : pname(other(d.payer))) + '</b>';
    var amt = parseAmount($('#sa-amt').value);
    var el = $('#sa-plan');
    if (isNaN(amt) || amt <= 0) { el.innerHTML = '<div class="list-btn muted">Enter an amount</div>'; return; }
    var r = planSettleAll(d.payer, Math.round(amt * 100));
    el.innerHTML = r.plan.map(function (x) {
      return '<div class="list-btn"><span>' + esc(x.h.name) + '<br><span class="small muted">' + esc(label(x.payer) + ' → ' + (x.to === P ? 'you' : pname(x.to))) + '</span></span><b class="num">' + money(K.fromC(x.c)) + '</b></div>';
    }).join('') + (r.full ? '' : '<div class="list-btn small muted">This isn’t the full balance, so it’s applied to the oldest holidays first.</div>');
  }

  /* Holiday editor */
  function openHoliday(h) {
    var d = h ? clone(h) : { id: K.uid('h_'), name: '', altCurrency: '', monthly: false, standing: false, archived: false, createdAt: Date.now() };
    sheetCtx = { kind: 'holiday', d: d, isNew: !h };
    openSheet(h ? 'Holiday settings' : 'New holiday',
      '<label class="f">Name</label><input class="input" id="h-name" placeholder="e.g. Banff + Jasper" value="' + esc(d.name) + '">' +
      '<label class="f">Cash currency (optional)</label><input class="input" id="h-cur" list="h-curs" maxlength="3" placeholder="e.g. CAD" style="text-transform:uppercase" value="' + esc(d.altCurrency || '') + '">' +
      '<datalist id="h-curs">' + CURRENCIES.map(function (c) { return '<option value="' + c + '">'; }).join('') + '</datalist>' +
      '<p class="hint">Everything is in SGD by default. Add a currency here for times you pay with foreign cash. It gets converted to SGD automatically.</p>' +
      switchRow('h-monthly', 'Monthly summary tab', 'Adds a tab with months as rows and categories as columns.', d.monthly) +
      switchRow('h-standing', 'Ongoing', 'For everyday life, with no end date. Pinned at the top.', d.standing) +
      (h ? switchRow('h-arch', 'Archived', 'Hidden from the main list. Spreadsheet tabs are kept.', d.archived) : '') +
      '<div class="err" id="h-err"></div>',
      '<button class="btn block" data-act="save-h">' + (h ? 'Save' : 'Create holiday') + '</button>');
    setTimeout(function () { if (!h) $('#h-name').focus(); }, 250);
  }

  /* Category editor */
  function openCategory(c, parentId) {
    var d = c ? clone(c) : { id: K.uid('c_'), name: '', emoji: '', itemized: false, parentId: parentId || null, sort: 0, archived: false };
    sheetCtx = { kind: 'category', d: d, isNew: !c };
    var isSub = !!d.parentId;
    openSheet(c ? 'Edit ' + (isSub ? 'subcategory' : 'category') : (isSub ? 'New subcategory of ' + catById(d.parentId).name : 'New category'),
      '<div class="row"><div style="width:76px"><label class="f">Icon</label><input class="input" id="cat-emoji" maxlength="4" style="text-align:center" placeholder="🏷️" value="' + esc(d.emoji || '') + '"></div>' +
      '<div class="grow"><label class="f">Name</label><input class="input" id="cat-name" value="' + esc(d.name) + '"></div></div>' +
      (isSub ? '' : switchRow('cat-item', 'Itemise in summary', 'List every item in the Summary tab (good for flights and stays).', d.itemized)) +
      (c ? switchRow('cat-arch', 'Hide', 'Stops it showing up when you add expenses. Past expenses keep it.', d.archived) : '') +
      '<div class="err" id="cat-err"></div>',
      '<button class="btn block" data-act="save-cat">Save</button>');
    setTimeout(function () { if (!c) $('#cat-name').focus(); }, 250);
  }

  /* New space */
  function openNewSpace() {
    var list = cfg.demo ? store.get('kitty.demoSpaces', []) : spacesCache;
    openSheet('New chapter',
      '<p class="hint">Creates two new spreadsheets (one each) in a “Kermit” folder in the Drive of whoever set up the backend. Existing chapters and spreadsheets are not touched.</p>' +
      '<label class="f">Chapter name</label><input class="input" id="ns-name" placeholder="e.g. Exchange 2026">' +
      '<label class="f">Your name</label><input class="input" id="ns-a" placeholder="e.g. Ann">' +
      '<label class="f">Partner’s name</label><input class="input" id="ns-b" placeholder="e.g. Tom">' +
      (cfg.demo ? '' : '<label class="f">Partner’s Google email (optional)</label><input class="input" id="ns-email" type="email" placeholder="Shares their spreadsheet with them">') +
      '<label class="f">Categories</label><select class="input" id="ns-copy"><option value="">Default list</option>' +
      list.map(function (s) { return '<option value="' + esc(s.id) + '">Copy from “' + esc(s.name) + '”</option>'; }).join('') + '</select>' +
      '<div class="err" id="ns-err"></div>',
      '<button class="btn block" data-act="create-space">Create chapter</button>');
  }

  /* ---------- actions ---------- */
  var actions = {
    'close-sheet': closeSheet,
    back: function () { if (history.length > 1) history.back(); else go('#/'); },
    'go-settings': function () { go('#/settings'); },
    'go-categories': function () { go('#/categories'); },
    'go-spaces': function () { go('#/spaces'); },
    'open-h': function (el) { go('#/h/' + encodeURIComponent(el.dataset.id)); },
    'new-h': function () { openHoliday(null); },
    'edit-h': function (el) { openHoliday(holiday(el.dataset.id)); },
    'new-tx': function (el) { openTxn(holiday(el.dataset.id), null); },
    'edit-tx': function (el) { var t = S.txns.find(function (x) { return x.id === el.dataset.id; }); openTxn(holiday(t.holidayId), t); },
    'edit-settle': function (el) { var t = S.txns.find(function (x) { return x.id === el.dataset.id; }); openSettle(holiday(t.holidayId), t); },
    settle: function (el) { openSettle(holiday(el.dataset.id), null); },
    tab: function (el) { ui.tab = el.dataset.tab; render(); },
    who: function (el) { ui.who = el.dataset.p; render(); },
    pie: function (el) { ui.sel = ui.sel === el.dataset.id ? null : el.dataset.id; render(); },
    filter: function (el) { ui.filter = el.dataset.id || null; render(); },
    sync: function () { if (cfg.demo) return toast('Demo mode has no sync'); doSync().then(function () { if (!syncState.err) toast('Synced'); else if (syncState.err !== 'offline') toast(syncState.err, 'warn'); else toast('You’re offline. Changes are saved on this phone.'); }); },

    connect: function () {
      var url = $('#c-url').value.trim(), key = $('#c-key').value.trim(), err = $('#c-err');
      var link = url.match(/#setup=(.+)$/);
      if (link) {
        try {
          var j = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(link[1])))));
          url = j.u; key = j.k; if (j.s) { cfg.spaceId = j.s; }
        } catch (e2) { err.textContent = 'That setup link looks broken.'; return; }
      }
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { err.textContent = 'That doesn’t look like an Apps Script web app URL.'; return; }
      cfg.url = url; cfg.token = key; cfg.demo = false;
      err.textContent = 'Connecting…';
      api('listSpaces').then(function (r) {
        saveCfg(); spacesCache = r.spaces; store.set('kitty.spaces', spacesCache);
        var pick = cfg.spaceId && spacesCache.some(function (x) { return x.id === cfg.spaceId; }) ? cfg.spaceId : (spacesCache.length === 1 ? spacesCache[0].id : null);
        if (pick) { loadSpace(pick); if (!S) S = { space: spacesCache.find(function (x) { return x.id === pick; }), holidays: [], categories: [], txns: [] }; return doSync().then(render); }
        render();
      }).catch(function (e) { cfg.url = null; cfg.token = null; err.textContent = e.message; });
    },
    demo: function () {
      cfg = { demo: true, me: {} }; saveCfg(); render();
    },
    'refresh-spaces': function () { refreshSpaces().then(function () { toast('Updated'); }); },
    'new-space': openNewSpace,
    'create-space': function (el) {
      var name = $('#ns-name').value.trim(), a = $('#ns-a').value.trim(), b = $('#ns-b').value.trim(), err = $('#ns-err');
      var copy = $('#ns-copy').value;
      if (!name || !a || !b) { err.textContent = 'Fill in the chapter name and both names.'; return; }
      if (cfg.demo) {
        var now = Date.now(), id = K.uid('s_');
        var space = { id: id, name: name, people: { A: { name: a }, B: { name: b } }, sheets: null, archived: false, createdAt: now, updatedAt: now };
        var src = copy ? store.get('kitty.state.' + copy, null) : null;
        var cs = src ? K.copyCategories(src.categories, id, now) : K.seedCategories(id, now);
        var list = store.get('kitty.demoSpaces', []); list.push(space); store.set('kitty.demoSpaces', list);
        store.set('kitty.state.' + id, { space: space, holidays: [], categories: cs, txns: [] });
        cfg.me[id] = 'A'; loadSpace(id); saveCfg(); closeSheet(); go('#/'); render();
        return;
      }
      if (!navigator.onLine) { err.textContent = 'You need to be online to create a chapter.'; return; }
      el.disabled = true; err.textContent = 'Creating spreadsheets… (takes a few seconds)';
      api('createSpace', { name: name, copyFrom: copy || null, people: { A: { name: a }, B: { name: b, email: ($('#ns-email') || {}).value || '' } } })
        .then(function (r) {
          spacesCache = spacesCache.filter(function (s) { return s.id !== r.space.id; }).concat([r.space]);
          store.set('kitty.spaces', spacesCache);
          store.set('kitty.state.' + r.space.id, r.state);
          cfg.me[r.space.id] = 'A'; loadSpace(r.space.id); saveCfg(); persist();
          closeSheet(); go('#/'); render(); toast('Chapter created');
        }).catch(function (e) { el.disabled = false; err.textContent = e.message; });
    },
    'pick-space': function (el) {
      var id = el.dataset.id;
      loadSpace(id);
      if (!S) {
        var sp = spacesCache.find(function (s) { return s.id === id; });
        S = { space: sp, holidays: [], categories: [], txns: [] };
      }
      go('#/'); render(); scheduleSync(0);
    },
    'set-me': function (el) { cfg.me[cfg.spaceId] = el.dataset.p; saveCfg(); render(); scheduleSync(0); },
    'switch-me': function () {
      if (!confirm('Switch this phone to ' + pname(other()) + '?')) return;
      cfg.me[cfg.spaceId] = other(); saveCfg(); render();
    },
    disconnect: function () {
      if (Q.length && !confirm(Q.length + ' change(s) haven’t synced yet and will be lost. Disconnect anyway?')) return;
      if (!Q.length && !confirm('Disconnect this phone? Your data stays safe in the backend.')) return;
      Object.keys(localStorage).forEach(function (k) { if (k.indexOf('kitty.') === 0) store.del(k); });
      cfg = { me: {} }; S = null; Q = []; spacesCache = []; renderSpaces.loaded = false; go('#/'); render();
    },
    'save-space': function () {
      var s = clone(S.space);
      s.name = $('#s-name').value.trim() || s.name;
      s.people.A.name = $('#s-a').value.trim() || s.people.A.name;
      s.people.B.name = $('#s-b').value.trim() || s.people.B.name;
      commit('space', { id: s.id, name: s.name, people: s.people, archived: s.archived });
      spacesCache = spacesCache.map(function (x) { return x.id === s.id ? Object.assign({}, x, { name: s.name, people: s.people }) : x; });
      store.set('kitty.spaces', spacesCache);
      if (cfg.demo) { var l = store.get('kitty.demoSpaces', []).map(function (x) { return x.id === s.id ? S.space : x; }); store.set('kitty.demoSpaces', l); }
      toast('Saved');
    },
    'archive-space': function () {
      var a = !S.space.archived;
      if (a && !confirm('Archive “' + S.space.name + '”? It moves to the Archived list. Nothing is deleted.')) return;
      commit('space', { id: S.space.id, name: S.space.name, people: S.space.people, archived: a });
      spacesCache = spacesCache.map(function (x) { return x.id === S.space.id ? Object.assign({}, x, { archived: a }) : x; });
      store.set('kitty.spaces', spacesCache);
      if (cfg.demo) { store.set('kitty.demoSpaces', store.get('kitty.demoSpaces', []).map(function (x) { return x.id === S.space.id ? Object.assign({}, x, { archived: a }) : x; })); }
    },
    rebuild: function (el) {
      if (!confirm('Rewrite every tab in both spreadsheets from the app’s data? Your sorting/filters in Breakdown tabs will reset.')) return;
      doSync().then(function () {
        toast('Rebuilding…');
        return api('rebuild', { spaceId: cfg.spaceId });
      }).then(function (r) { S = r.state; Q.forEach(applyLocal); persist(); render(); toast('Spreadsheets rebuilt'); })
        .catch(function (e) { toast(e.message, 'warn'); });
    },
    'share-link': function () {
      var payload = btoa(unescape(encodeURIComponent(JSON.stringify({ u: cfg.url, k: cfg.token, s: cfg.spaceId }))));
      var link = location.origin + location.pathname + '#setup=' + encodeURIComponent(payload);
      if (navigator.share) navigator.share({ title: 'Kermit setup', text: 'Open this to set up Kermit:', url: link }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(link).then(function () { toast('Link copied'); });
      else prompt('Copy this link:', link);
    },

    /* txn sheet */
    cur: function (el) {
      var d = readStatic(); d.currency = el.dataset.cur;
      if (d.currency !== BASE && !d.rate) {
        drawTxnDynamic();
        fetchRate(d.currency, d.datetime.slice(0, 10)).then(function (r) {
          if (r && sheetCtx && sheetCtx.d === d && !d.rate) { d.rate = r; drawTxnDynamic(); }
          else if (!r && sheetCtx) { var h = $('#f-conv'); if (h) h.textContent = 'offline: rate is added later'; }
        });
      } else drawTxnDynamic();
    },
    'refetch-rate': function () {
      var d = readStatic();
      fetchRate(d.currency, d.datetime.slice(0, 10)).then(function (r) {
        if (r && sheetCtx) { d.rate = r; drawTxnDynamic(); toast('Rate updated'); } else toast('Couldn’t get a rate (offline?)', 'warn');
      });
    },
    'pick-cat': function (el) {
      var d = readStatic(); sheetCtx.catTouched = true;
      if (d.categoryId !== el.dataset.id) d.subcategoryId = null;
      d.categoryId = el.dataset.id; drawTxnDynamic();
    },
    'pick-sub': function (el) { var d = readStatic(); d.subcategoryId = d.subcategoryId === el.dataset.id ? null : el.dataset.id; drawTxnDynamic(); },
    'quick-cat': function () {
      var n = (prompt('New category name') || '').trim(); if (!n) return;
      var d = readStatic();
      var rec = { id: K.uid('c_'), name: n, emoji: '', itemized: false, parentId: null, sort: topCats(true).length, archived: false };
      commit('category', rec); d.categoryId = rec.id; d.subcategoryId = null; sheetCtx.catTouched = true; drawTxnDynamic();
    },
    'quick-sub': function () {
      var d = readStatic(); if (!d.categoryId) return;
      var n = (prompt('New subcategory of ' + catById(d.categoryId).name) || '').trim(); if (!n) return;
      var rec = { id: K.uid('c_'), name: n, emoji: '', itemized: false, parentId: d.categoryId, sort: subCats(d.categoryId, true).length, archived: false };
      commit('category', rec); d.subcategoryId = rec.id; drawTxnDynamic();
    },
    payer: function (el) { var d = readStatic(); d.payer = el.dataset.p; drawTxnDynamic(); },
    mode: function (el) {
      var d = readStatic(); d.split.mode = el.dataset.mode;
      if (d.split.mode === 'exact') {
        var amt = parseAmount(d.amount);
        var r = K.computeSplit(Object.assign(clone(d), { amount: isNaN(amt) ? 0 : amt, split: Object.assign(clone(d.split), { mode: 'equal' }) }));
        ['A', 'B'].forEach(function (p) { if (!d.split[p].x && r.ok && d.split[p].on) d.split[p].x = r.shares[p].orig; });
      }
      drawTxnDynamic();
    },
    'toggle-p': function (el) { var d = readStatic(); var s = d.split[el.dataset.p]; s.on = !s.on; if (!s.on) s.x = ''; drawTxnDynamic(); },
    others: function (el) {
      var d = readStatic(); var n = Math.max(0, Math.min(30, (parseInt(d.split.others.n, 10) || 0) + Number(el.dataset.d)));
      d.split.others.n = n; drawTxnDynamic();
    },
    'save-tx': saveTxn,
    'dt-now': function (el) {
      var inp = $('#' + el.dataset.for); if (!inp) return;
      inp.value = nowLocal();
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    },
    'dup-tx': function () {
      var src = clone(readStatic()), h = holiday(src.holidayId);
      closeSheet();
      openTxn(h, null, src);
    },
    'del-tx': function () {
      if (!confirm('Delete this expense? It’s also removed from both spreadsheets.')) return;
      var d = clone(sheetCtx.d); d.deleted = true; commit('txn', d); closeSheet(); toast('Deleted');
    },

    /* settle sheet */
    'settle-all': openSettleAll,
    'swap-settle-all': function () { sheetCtx.d.payer = other(sheetCtx.d.payer); drawSettleAll(); },
    'save-settle-all': function () {
      var d = sheetCtx.d, amt = parseAmount($('#sa-amt').value);
      if (isNaN(amt) || amt <= 0) { $('#sa-err').textContent = 'Enter an amount.'; return; }
      var dt = $('#sa-dt').value || nowLocal(), note = $('#sa-note').value.trim();
      var r = planSettleAll(d.payer, Math.round(amt * 100)), gid = K.uid('g_'), P = me();
      if (!r.plan.length) { $('#sa-err').textContent = 'Nothing to settle.'; return; }
      closeSheet();
      r.plan.forEach(function (x) {
        commit('txn', { id: K.uid('t_'), type: 'settlement', holidayId: x.h.id, name: 'Settle up', currency: BASE, datetime: dt,
          payer: x.payer, to: x.to, amount: K.fromC(x.c), group: gid, notes: note, createdBy: P, createdAt: Date.now() });
      });
      toast('Settled across ' + r.plan.length + ' holiday' + (r.plan.length === 1 ? '' : 's'));
    },
    'swap-settle': function () { var d = sheetCtx.d; var t = d.payer; d.payer = d.to; d.to = t; sheetCtx.draw(); },
    'save-settle': function () {
      var d = sheetCtx.d, amt = parseAmount($('#st-amt').value);
      if (isNaN(amt) || amt <= 0) { $('#st-err').textContent = 'Enter an amount.'; return; }
      d.amount = Math.round(amt * 100) / 100; d.datetime = $('#st-dt').value || nowLocal(); d.notes = $('#st-note').value.trim();
      commit('txn', d); closeSheet(); toast('Payment recorded');
    },
    'del-settle': function () {
      if (!confirm('Delete this payment?')) return;
      var d = clone(sheetCtx.d); d.deleted = true; commit('txn', d); closeSheet();
    },

    /* holiday sheet */
    'save-h': function () {
      var d = sheetCtx.d;
      d.name = $('#h-name').value.trim();
      var cur = $('#h-cur').value.trim().toUpperCase();
      if (!d.name) { $('#h-err').textContent = 'Give it a name.'; return; }
      if (cur && !/^[A-Z]{3}$/.test(cur)) { $('#h-err').textContent = 'Use a 3-letter currency code, like CAD.'; return; }
      if (cur === BASE) cur = '';
      d.altCurrency = cur;
      d.monthly = $('#h-monthly').checked;
      d.standing = $('#h-standing').checked;
      if ($('#h-arch')) d.archived = $('#h-arch').checked;
      var isNew = sheetCtx.isNew;
      commit('holiday', d); closeSheet();
      if (isNew) go('#/h/' + encodeURIComponent(d.id));
      else if (d.archived) go('#/');
    },

    /* categories */
    'edit-cat': function (el) { openCategory(catById(el.dataset.id)); },
    'new-cat': function (el) { openCategory(null, el.dataset.parent || null); },
    'save-cat': function () {
      var d = sheetCtx.d;
      d.name = $('#cat-name').value.trim();
      if (!d.name) { $('#cat-err').textContent = 'Give it a name.'; return; }
      d.emoji = $('#cat-emoji').value.trim();
      if ($('#cat-item')) d.itemized = $('#cat-item').checked;
      if ($('#cat-arch')) d.archived = $('#cat-arch').checked;
      if (sheetCtx.isNew) d.sort = d.parentId ? subCats(d.parentId, true).length : topCats(true).length;
      commit('category', d); closeSheet();
    }
  };

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var fn = actions[el.getAttribute('data-act')];
    if (!fn) return;
    e.preventDefault();
    try { fn(el, e); } catch (err) { console.error(err); toast('Something went wrong: ' + err.message, 'warn'); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && sheetOpen()) closeSheet(); });

  /* Swipe in from the left edge = back (closes an open form, or goes to the previous page). */
  (function () {
    var t = null;
    function canGoBack() { return sheetOpen() || (cfg.spaceId && S && me() && route().name !== 'home'); }
    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1 || e.touches[0].clientX > 30 || !canGoBack()) { t = null; return; }
      var el = sheetOpen() ? $('.sheet') : app;
      t = { x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, el: el, sheet: sheetOpen(), on: false };
      el.style.transition = 'none';
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!t) return;
      var dx = e.touches[0].clientX - t.x, dy = e.touches[0].clientY - t.y;
      if (!t.on) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { t.el.style.transition = ''; t = null; return; }
        if (dx > 8) t.on = true; else return;
      }
      e.preventDefault();
      t.dx = Math.max(0, dx);
      t.el.style.transform = 'translateX(' + t.dx + 'px)';
    }, { passive: false });
    document.addEventListener('touchend', function () {
      if (!t) return;
      var g = t; t = null;
      g.el.style.transition = 'transform .18s ease-out';
      if (g.on && g.dx > Math.min(110, window.innerWidth * 0.28)) {
        g.el.style.transform = 'translateX(100%)';
        setTimeout(function () {
          g.el.style.transition = ''; g.el.style.transform = '';
          if (g.sheet) closeSheet(); else actions.back();
        }, 170);
      } else {
        g.el.style.transform = '';
        setTimeout(function () { g.el.style.transition = ''; }, 200);
      }
    });
  })();

  /* Behave like an app: no pinch-zoom, no double-tap zoom. */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (ev) {
    document.addEventListener(ev, function (e) { e.preventDefault(); }, { passive: false });
  });
  document.addEventListener('touchmove', function (e) { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

  /* ---------- boot ---------- */
  checkSetupLink();
  if (cfg.spaceId) {
    loadSpace(cfg.spaceId);
    if (!S && !cfg.demo && cfg.url) {
      S = null;
      api('sync', { spaceId: cfg.spaceId, ops: [] }).then(function (r) { S = r.state; persist(); render(); })
        .catch(function (e) { toast(e.message, 'warn'); cfg.spaceId = null; saveCfg(); render(); });
    }
  }
  render();
  scheduleSync(300);
})();
