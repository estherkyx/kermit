/*
 * Kermit core logic, shared by the app (browser) and the backend (Google Apps Script).
 * Pure functions only: no DOM, no network.
 */
var KittyCore = (function () {
  'use strict';

  var BASE = 'SGD';

  var DEFAULT_CATEGORIES = [
    { name: 'Flight', emoji: '✈️', itemized: true },
    { name: 'Accoms', emoji: '🛏️', itemized: true },
    { name: 'Food', emoji: '🍜' },
    { name: 'Groceries', emoji: '🛒' },
    { name: 'Transport', emoji: '🚆', subs: ['Public transport', 'Taxi'] },
    { name: 'Shopping', emoji: '🛍️' },
    { name: 'Life & entertainment', emoji: '🎟️' },
    { name: 'Bills', emoji: '🧾' }
  ];

  function uid(prefix) {
    return (prefix || 'x_') + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function toC(x) {
    var n = Number(String(x == null ? '' : x).replace(/,/g, ''));
    return isFinite(n) ? Math.round(n * 100) : 0;
  }
  function fromC(c) { return c == null ? null : Math.round(c) / 100; }
  function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }

  /* Split integer `total` (cents) by weights. Leftover cents go to the largest
     fractional parts; ties go to `prefer` (the payer). Always sums to total. */
  function allocate(total, weights, prefer) {
    var sign = total < 0 ? -1 : 1, abs = Math.abs(total);
    var w = weights.map(function (x) { return Math.max(0, Number(x) || 0); });
    var s = sum(w);
    if (!(s > 0)) return w.map(function () { return 0; });
    var raw = w.map(function (x) { return abs * x / s; });
    var out = raw.map(function (r) { return Math.floor(r + 1e-9); });
    var rem = abs - sum(out);
    var order = [];
    for (var i = 0; i < w.length; i++) if (w[i] > 0) order.push(i);
    order.sort(function (i, j) {
      var d = (raw[j] - out[j]) - (raw[i] - out[i]);
      if (Math.abs(d) > 1e-9) return d;
      if (i === prefer) return -1;
      if (j === prefer) return 1;
      return i - j;
    });
    for (var k = 0; k < rem; k++) out[order[k % order.length]]++;
    return out.map(function (x) { return x * sign; });
  }

  function isSettlement(t) { return t && t.type === 'settlement'; }

  /* Work out each person's share of an expense.
     t.split = { mode: 'equal'|'shares'|'exact',
                 A: {on, w, x}, B: {on, w, x},
                 others: {n, w} }           (others only when t.tracked)
     Returns { ok, error, shares: {A:{orig,sgd}, B:{orig,sgd}, others:{orig,sgd}}, totalSgd } */
  function computeSplit(t) {
    function fail(msg) { return { ok: false, error: msg, shares: null, totalSgd: null }; }
    var totalC = toC(t.amount);
    if (totalC === 0) return fail('Enter an amount.');
    var sp = t.split || {};
    var A = sp.A || {}, B = sp.B || {}, O = sp.others || {};
    var tracked = !!t.tracked;
    var n = tracked ? Math.max(0, parseInt(O.n, 10) || 0) : 0;
    var mode = sp.mode || 'equal';
    if (!A.on && !B.on) return fail('Tick at least one of you.');
    if (!tracked && t.payer !== 'A' && t.payer !== 'B') return fail('Choose who paid.');
    if (tracked && !t.payer) return fail('Choose who paid.');
    var prefer = t.payer === 'A' ? 0 : t.payer === 'B' ? 1 : 2;
    var origC;
    if (mode === 'exact') {
      var a = A.on ? toC(A.x) : 0, b = B.on ? toC(B.x) : 0;
      var rest = totalC - a - b;
      var unit = (t.currency || BASE) === BASE ? 'S$' : (t.currency + ' ');
      var fmt = function (v) { return unit + fromC(Math.abs(v)).toFixed(2); };
      if (!tracked && rest !== 0) {
        return fail((rest > 0) === (totalC > 0) ? fmt(rest) + ' left to split' : 'Over by ' + fmt(rest));
      }
      if (tracked && rest !== 0 && (rest < 0) !== (totalC < 0)) return fail('Your shares are over the total by ' + fmt(rest));
      origC = [a, b, rest];
    } else {
      var w;
      if (mode === 'shares') {
        var ow = O.w === '' || O.w == null ? n : Number(O.w);
        w = [A.on ? Number(A.w) || 0 : 0, B.on ? Number(B.w) || 0 : 0, n > 0 ? Math.max(0, ow || 0) : 0];
      } else {
        w = [A.on ? 1 : 0, B.on ? 1 : 0, n];
      }
      if (!(w[0] + w[1] + w[2] > 0)) return fail('Shares must add up to more than 0.');
      if ((A.on && !(w[0] > 0)) || (B.on && !(w[1] > 0))) return fail('Each ticked person needs a share above 0.');
      origC = allocate(totalC, w, prefer);
    }
    var cur = t.currency || BASE;
    var sgdC = null, sgdAlloc = null;
    if (cur === BASE) { sgdC = totalC; sgdAlloc = origC.slice(); }
    else if (Number(t.rate) > 0) {
      sgdC = Math.round(totalC * Number(t.rate));
      sgdAlloc = allocate(sgdC, origC.map(Math.abs), prefer);
      if ((sgdC < 0)) sgdAlloc = sgdAlloc.map(function (v, i) { return origC[i] === 0 ? 0 : v; });
    }
    function part(i) { return { orig: fromC(origC[i]), sgd: sgdAlloc ? fromC(sgdAlloc[i]) : null }; }
    return { ok: true, error: null, shares: { A: part(0), B: part(1), others: part(2) }, totalSgd: fromC(sgdC) };
  }

  /* Returns a copy with shares and totalSgd filled in (throws on invalid). */
  function normalizeTxn(t) {
    var r = JSON.parse(JSON.stringify(t));
    if (r.deleted) return r;
    if (isSettlement(r)) {
      r.currency = BASE; r.rate = null; r.shares = null; r.tracked = false;
      r.totalSgd = fromC(toC(r.amount));
      return r;
    }
    var s = computeSplit(r);
    if (!s.ok) throw new Error(s.error + (r.name ? ' (' + r.name + ')' : ''));
    r.shares = s.shares; r.totalSgd = s.totalSgd;
    return r;
  }

  function participates(t, P) {
    return !!(t && !t.deleted && !isSettlement(t) && t.split && t.split[P] && t.split[P].on && t.shares && t.shares[P]);
  }

  /* Net position of person A in cents (positive = B owes A). */
  function netA(txns, holidayId) {
    var c = 0;
    for (var i = 0; i < txns.length; i++) {
      var t = txns[i];
      if (!t || t.deleted) continue;
      if (holidayId && t.holidayId !== holidayId) continue;
      if (isSettlement(t)) { var amt = toC(t.amount); c += t.payer === 'A' ? amt : -amt; continue; }
      if (t.tracked || !t.shares || t.totalSgd == null || t.shares.A.sgd == null) continue;
      if (t.payer === 'A') c += toC(t.totalSgd);
      c -= toC(t.shares.A.sgd);
    }
    return c;
  }

  function bySort(a, b) { return (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(String(b.name)); }
  function byDate(a, b) { return String(a.datetime).localeCompare(String(b.datetime)); }
  function indexBy(list) { var m = {}; list.forEach(function (x) { m[x.id] = x; }); return m; }

  /* Summary for one holiday and one person, laid out like the spreadsheet. */
  function buildSummary(holiday, categories, txns, P) {
    var cats = indexBy(categories);
    var tops = categories.filter(function (c) { return !c.parentId; }).sort(bySort);
    var alt = holiday.altCurrency || '';
    var mine = txns.filter(function (t) { return t.holidayId === holiday.id && participates(t, P); }).sort(byDate);
    var groups = [], totalSgd = 0, totalOrig = 0, pending = false, count = 0;
    function origOf(t) { return alt && t.currency === alt ? toC(t.shares[P].orig) : 0; }
    function add(list) {
      var o = 0, s = 0, pend = false;
      list.forEach(function (t) {
        o += origOf(t);
        if (t.shares[P].sgd == null) pend = true; else s += toC(t.shares[P].sgd);
      });
      return { orig: o ? fromC(o) : null, sgd: fromC(s), pending: pend };
    }
    var buckets = tops.map(function (c) { return { cat: c, list: [] }; });
    var other = { cat: { id: '_none', name: 'Uncategorised', emoji: '🏷️' }, list: [] };
    var bIdx = {}; buckets.forEach(function (b) { bIdx[b.cat.id] = b; });
    mine.forEach(function (t) { (bIdx[t.categoryId] || other).list.push(t); });
    buckets.push(other);
    buckets.forEach(function (b) {
      if (!b.list.length) return;
      var rows = [];
      if (b.cat.itemized) {
        b.list.forEach(function (t) {
          var x = add([t]);
          rows.push({ label: t.name || b.cat.name, orig: x.orig, sgd: x.pending ? null : x.sgd, count: 1, ids: [t.id] });
        });
      } else {
        var subs = categories.filter(function (c) { return c.parentId === b.cat.id; }).sort(bySort);
        var sIdx = {}, sb = subs.map(function (s) { var o = { sub: s, list: [] }; sIdx[s.id] = o; return o; });
        var rest = { sub: null, list: [] };
        b.list.forEach(function (t) { (sIdx[t.subcategoryId] || rest).list.push(t); });
        sb.push(rest);
        sb.forEach(function (g) {
          if (!g.list.length) return;
          var x = add(g.list);
          var name = g.sub ? g.sub.name : (subs.length ? 'Other' : 'All ' + b.cat.name.toLowerCase());
          rows.push({ label: name + ' (' + g.list.length + ')', orig: x.orig, sgd: x.pending && !x.sgd ? null : x.sgd, count: g.list.length });
        });
      }
      var tot = add(b.list);
      if (tot.pending) pending = true;
      totalSgd += toC(tot.sgd); if (tot.orig) totalOrig += toC(tot.orig);
      count += b.list.length;
      groups.push({ id: b.cat.id, name: b.cat.name, emoji: b.cat.emoji || '', rows: rows, orig: tot.orig, sgd: tot.sgd });
    });
    return { title: holiday.name, alt: alt, groups: groups, totalSgd: fromC(totalSgd), totalOrig: totalOrig ? fromC(totalOrig) : null, pending: pending, count: count };
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function monthLabel(key) { var p = key.split('-'); return MONTHS[Number(p[1]) - 1] + ' ' + p[0]; }

  /* Months as rows, top-level categories as columns, SGD. */
  function buildMonthly(holiday, categories, txns, P) {
    var tops = categories.filter(function (c) { return !c.parentId; }).sort(bySort);
    var mine = txns.filter(function (t) { return t.holidayId === holiday.id && participates(t, P); });
    var grid = {}, used = {}, months = {};
    mine.forEach(function (t) {
      var m = String(t.datetime).slice(0, 7);
      var c = t.categoryId;
      months[m] = true; used[c] = true;
      grid[m] = grid[m] || {};
      grid[m][c] = (grid[m][c] || 0) + toC(t.shares[P].sgd || 0);
    });
    var cols = tops.filter(function (c) { return used[c.id]; });
    var known = indexBy(tops);
    if (Object.keys(used).some(function (id) { return !known[id]; })) cols.push({ id: '_none', name: 'Uncategorised' });
    var keys = Object.keys(months).sort();
    var rows = keys.map(function (k) {
      var vals = cols.map(function (c) {
        if (c.id === '_none') {
          var s = 0; Object.keys(grid[k]).forEach(function (id) { if (!known[id]) s += grid[k][id]; }); return s;
        }
        return grid[k][c.id] || 0;
      });
      return { key: k, label: monthLabel(k), values: vals.map(fromC), total: fromC(sum(vals)) };
    });
    var colTotals = cols.map(function (_, i) { return fromC(sum(rows.map(function (r) { return toC(r.values[i]); }))); });
    return { cols: cols.map(function (c) { return c.name; }), rows: rows, colTotals: colTotals, total: fromC(sum(colTotals.map(toC))) };
  }

  function seedCategories(spaceId, now) {
    var out = [], sort = 0;
    DEFAULT_CATEGORIES.forEach(function (d) {
      var id = uid('c_');
      out.push({ id: id, spaceId: spaceId, name: d.name, emoji: d.emoji, itemized: !!d.itemized, parentId: null, sort: sort++, archived: false, updatedAt: now });
      (d.subs || []).forEach(function (s, i) {
        out.push({ id: uid('c_'), spaceId: spaceId, name: s, emoji: '', itemized: false, parentId: id, sort: i, archived: false, updatedAt: now });
      });
    });
    return out;
  }

  /* Copy a space's categories (with new ids) into another space. */
  function copyCategories(list, spaceId, now) {
    var map = {}, out = [];
    list.filter(function (c) { return !c.archived && !c.parentId; }).forEach(function (c) {
      map[c.id] = uid('c_');
      out.push(Object.assign({}, c, { id: map[c.id], spaceId: spaceId, updatedAt: now }));
    });
    list.filter(function (c) { return !c.archived && c.parentId && map[c.parentId]; }).forEach(function (c) {
      out.push(Object.assign({}, c, { id: uid('c_'), parentId: map[c.parentId], spaceId: spaceId, updatedAt: now }));
    });
    return out;
  }

  function sortHolidays(list) {
    return list.slice().sort(function (a, b) {
      if (!!a.standing !== !!b.standing) return a.standing ? -1 : 1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  return {
    BASE: BASE, DEFAULT_CATEGORIES: DEFAULT_CATEGORIES, uid: uid, toC: toC, fromC: fromC,
    allocate: allocate, computeSplit: computeSplit, normalizeTxn: normalizeTxn, participates: participates,
    netA: netA, buildSummary: buildSummary, buildMonthly: buildMonthly, monthLabel: monthLabel,
    seedCategories: seedCategories, copyCategories: copyCategories, sortHolidays: sortHolidays,
    bySort: bySort, byDate: byDate, isSettlement: isSettlement
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = KittyCore;
