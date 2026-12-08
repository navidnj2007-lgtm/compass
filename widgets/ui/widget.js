/* One file draws every widget; the window label (w-now, w-today, …) says which.
   Every widget has a fixed size on a grid (see WIDGETS in lib.rs) and draws to
   fill it: lists drop their last rows, with a "+N more", rather than spill.
   Opened in a plain browser (no Tauri) it reads ?w=now and shows demo data;
   ?at=2026-12-07T10:42 pins the clock and ?src=file.js loads a state, which is
   handy for working on the design. */
(function () {
"use strict";

var T = window.__TAURI__ || null;
var invoke = T ? T.core.invoke : function () { return Promise.resolve(null); };
var Q = location.search + location.hash;
var KIND = (function () {
  if (T) { try { return T.window.getCurrentWindow().label.replace(/^w-/, ""); } catch (e) {} }
  var m = /[?&#]w=(\w+)/.exec(Q);
  return m ? m[1] : "now";
})();
var PIN_AT = (function () { var m = !T && /[?&#]at=([\dT:-]+)/.exec(Q); return m ? new Date(m[1]) : null; })();

var card = document.getElementById("card");
var snap = null;

function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function agoTxt(ms) {
  var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return "just now"; if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 172800) return Math.round(s / 3600) + " h ago"; return Math.round(s / 86400) + " days ago";
}
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
var M = CW.mins, pad = CW.pad;
function hhmm(at) { return pad(at.getHours()) + ":" + pad(at.getMinutes()); }

var ARROW = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4"/></svg>';
var TICK = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m2.6 6.3 2.3 2.3 4.6-5"/></svg>';
var CROSS = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5"/></svg>';

function state() {
  if (window.PREVIEW_STATE) return window.PREVIEW_STATE;
  if (snap && snap.connected && snap.state) return snap.state;
  if (snap && snap.connected) return null;
  return window.demoState(now());
}
function now() { return PIN_AT ? new Date(PIN_AT.getTime()) : new Date(); }

/* Sync state, as quietly as possible: a dot that is green when fresh. */
function status() {
  if (window.PREVIEW_STATE) return "";
  if (!snap || !snap.connected) return '<span class="chip" title="Not connected yet: this is sample data. Use the tray icon → Connect and settings.">Demo</span>';
  if (snap.error) return '<i class="dot err" title="' + esc(snap.error + (snap.fetched_at ? " · last good fetch " + agoTxt(snap.fetched_at) : "")) + '"></i>';
  return '<i class="dot" title="' + esc("Synced " + (snap.fetched_at ? agoTxt(snap.fetched_at) : "") + (snap.device ? " · last saved on " + snap.device : "")) + '"></i>';
}
function go(extra) { return '<span class="hd-r">' + (extra || "") + status() + '<button class="go" data-open title="Open Compass">' + ARROW + '</button></span>'; }
function head(title, sub, extra) {
  return '<div class="hd"><div class="hd-l"><div class="ttl">' + title + '</div>' + (sub ? '<div class="sub">' + sub + '</div>' : "") + '</div>' + go(extra) + '</div>';
}
function pill(delta, suffix) {
  if (delta == null || !isFinite(delta)) return "";
  return '<span class="pill ' + (delta >= 0 ? "up" : "down") + '" title="Against last week, up to the same day">' + (delta >= 0 ? "+" : "−") + Math.abs(delta) + "%" + (suffix || "") + '</span>';
}

/* ═══ Now: up next, with a ruler of the next few hours ═══════════════ */
function ruler(items, a, nowX) {
  var W = 280, span = 240, x = function (t) { return clamp((t - a) / span * W, 0, W); }, s = "";
  /* items as capsules, in two lanes when they overlap */
  var lanes = [];
  items.forEach(function (it) {
    var s0 = M(it.s), e0 = M(it.e);
    if (e0 <= a || s0 >= a + span) return;
    var lane = 0; while (lanes[lane] != null && lanes[lane] > s0) lane++;
    lanes[lane] = e0;
    var x1 = x(s0), x2 = x(e0), past = nowX != null && x2 <= nowX + 0.5;
    s += '<rect x="' + (x1 + 1).toFixed(1) + '" y="' + (lane ? 10 : 2) + '" width="' + Math.max(3, x2 - x1 - 2).toFixed(1) + '" height="5" rx="2.5" fill="' + CW.color(it.sub) + '"' + (past || it.done ? ' opacity=".35"' : "") + (it.cancelled ? ' opacity=".2"' : "") + '/>';
  });
  for (var t = Math.ceil(a / 15) * 15; t <= a + span; t += 15) {
    var xx = x(t).toFixed(1), hour = t % 60 === 0;
    s += '<line x1="' + xx + '" x2="' + xx + '" y1="' + (hour ? 16 : 19) + '" y2="23" stroke="rgba(255,255,255,' + (hour ? .55 : .2) + ')" stroke-width="' + (hour ? 1.4 : 1) + '" stroke-linecap="round"/>';
    if (hour) s += '<text x="' + xx + '" y="35" text-anchor="middle">' + pad(Math.floor(t / 60) % 24) + 'h</text>';
  }
  if (nowX != null) s += '<line x1="' + nowX + '" x2="' + nowX + '" y1="0" y2="23" stroke="#fff" stroke-width="1.5"/><circle cx="' + nowX + '" cy="23" r="3.2" fill="var(--orange)" stroke="#141416" stroke-width="1.5"/>';
  return '<svg class="ruler" viewBox="0 0 ' + W + ' 38" preserveAspectRatio="none" aria-hidden="true">' + s + '</svg>';
}
function renderNow(S, at) {
  var nn = CW.nowNext(S, at), m = nn.m, cur = nn.cur, nx = nn.next[0], tw = nn.tomorrow;
  var left = nn.live.filter(function (x) { return M(x.e) > m && !x.done; });
  var lbl, big, it, right, items = nn.items, a = Math.floor((m - 45) / 15) * 15, nowX = (m - a) / 240 * 280;
  if (cur) {
    it = cur; lbl = '<i class="live" style="--c:' + CW.color(cur.sub) + '"></i>Now';
    big = CW.fmtHM(M(cur.e) - m) + '<small>left</small>'; right = "until " + cur.e;
  } else if (nx) {
    it = nx; lbl = "Up next"; big = '<small class="pre">in</small>' + CW.fmtHM(M(nx.s) - m); right = nx.s + "–" + nx.e;
    /* hours away (overnight): show the stretch around it rather than an empty night */
    if (M(nx.s) - m > 150) { a = Math.floor((M(nx.s) - 40) / 15) * 15; nowX = null; }
  } else if (tw) {
    it = tw.item; lbl = tw.offset === 1 ? "Tomorrow" : CW.dayLabel(tw.day); big = tw.item.s + '<small>' + (tw.offset === 1 && (m >= 21 * 60 || m < 5 * 60) ? "sleep well" : "first up") + '</small>';
    right = tw.item.e ? tw.item.s + "–" + tw.item.e : ""; items = tw.items; a = Math.floor((M(tw.item.s) - 40) / 15) * 15; nowX = null;
  } else {
    return '<div class="hd"><div class="hd-l"><div class="eyebrow">All clear</div></div>' + go() + '</div>'
      + '<div class="now-big">Free week</div><div class="now-ti"><span class="tt muted">Nothing planned in the next seven days.</span></div>';
  }
  var dots = left.slice(0, 6).map(function (x) { return '<i style="background:' + CW.color(x.sub) + '"></i>'; }).join("");
  var cnt = (cur || nx) ? '<span class="left">' + dots + '<b>' + left.length + '</b> left</span>' : "";
  card.style.setProperty("--tint", CW.color(it.sub));
  return '<div class="hd"><div class="hd-l"><div class="eyebrow">' + lbl + '</div></div>' + go(cnt) + '</div>'
    + '<div class="now-big">' + big + '</div>'
    + '<div class="now-ti" style="--c:' + CW.color(it.sub) + '"><i class="cb"></i><span class="tt">' + esc(it.title)
    + (it.topic ? '<em> · ' + esc(it.topic) + '</em>' : it.type === "block" ? '<em> · ' + esc(it.kind) + '</em>' : "") + '</span><span class="rt">' + esc(right) + '</span></div>'
    + ruler(items, a, nowX);
}

/* ═══ Today: the date, the day's shape, and the timeline ═════════════ */
function ring(p, size, stroke, colr, inner) {
  var r = (size - stroke) / 2, C = 2 * Math.PI * r, f = clamp(p, 0, 1);
  return '<div class="ring" style="width:' + size + 'px;height:' + size + 'px"><svg viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="true">'
    + '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="' + stroke + '"/>'
    + (f > 0 ? '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke="' + colr + '" stroke-width="' + stroke + '" stroke-linecap="round" stroke-dasharray="' + (C * f).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 ' + size / 2 + ' ' + size / 2 + ')"/>' : "")
    + '</svg><div class="ring-c">' + inner + '</div></div>';
}
function renderToday(S, at) {
  var d = CW.ymd(at), m = CW.nowMin(at), items = CW.itemsOn(S, d), st = CW.study(S, at);
  var live = items.filter(function (x) { return !x.cancelled; });
  var fin = live.filter(function (x) { return x.done || (x.type === "lesson" && M(x.e) <= m); }).length;
  var lessons = live.filter(function (x) { return x.type === "lesson"; }), lLeft = lessons.filter(function (x) { return M(x.e) > m; }).length;
  var blocks = live.filter(function (x) { return x.type === "block"; }), bDone = blocks.filter(function (x) { return x.done; }).length;
  var dt = CW.dateOf(d);
  var h = '<div class="td-hero"><div><div class="td-wd">' + dt.toLocaleDateString("en-GB", { weekday: "long" }) + '</div>'
    + '<div class="td-num">' + dt.getDate() + '</div>'
    + '<div class="sub">' + dt.toLocaleDateString("en-GB", { month: "long" }) + ' · Week ' + CW.isoWeek(d) + '</div></div>'
    + '<div class="td-side">' + go() + ring(live.length ? fin / live.length : 0, 66, 7, "var(--green)", '<b>' + fin + '<span>/' + live.length + '</span></b><small>done</small>') + '</div></div>';
  h += '<div class="stats">'
    + '<div class="stat"><span>Classes</span><b>' + lLeft + '<small> left</small></b><em>of ' + lessons.length + ' today</em></div>'
    + '<div class="stat"><span>Studied</span><b>' + CW.fmtHM(st.today) + '</b><em>goal ' + CW.fmtHM(st.goal) + '</em><i class="mini" style="--p:' + clamp(st.today / st.goal, 0, 1) + '"></i></div>'
    + '<div class="stat"><span>Blocks</span><b>' + bDone + '<small>/' + blocks.length + '</small></b><em>done</em></div></div>';
  if (!items.length) return h + '<div class="fill"><div class="empty">Nothing planned today. Enjoy it.</div></div>';
  var rows = "", lineDone = false, nowPill = '<div class="nowline" data-keep><span>' + hhmm(at) + '</span></div>';
  items.forEach(function (x) {
    var past = M(x.e) <= m, cur = !x.cancelled && M(x.s) <= m && m < M(x.e);
    if (!lineDone && !cur && M(x.s) > m) { rows += nowPill; lineDone = true; }
    if (cur) lineDone = true;
    var right = x.done ? '<span class="chk">' + TICK + '</span>' : x.cancelled ? '<span class="tag">cancelled</span>'
      : cur ? '<span class="tag on">' + CW.fmtHM(M(x.e) - m) + ' left</span>' : '<span class="dur">' + CW.fmtHM(M(x.e) - M(x.s)) + '</span>';
    var sub = x.type === "lesson" ? [x.topic, x.room].filter(Boolean).join(" · ") || "Lesson" : x.kind + " · " + x.short;
    rows += '<div class="ag' + (x.type === "block" ? " blk" : "") + (past && !cur ? " past" : "") + (cur ? " cur" : "") + (x.done ? " done" : "") + (x.cancelled ? " cx" : "")
      + '" data-past="' + (past && !cur ? 1 : 0) + '" style="--c:' + CW.color(x.sub) + '"><span class="tm">' + esc(x.s) + '</span>'
      + '<div class="ag-b"><div class="tt">' + esc(x.type === "lesson" ? x.title : x.title) + '</div><div class="nt">' + esc(sub) + '</div></div>' + right + '</div>';
  });
  if (!lineDone) rows += nowPill;
  return h + '<div class="fill agenda" data-trim="today">' + rows + '</div>';
}

/* ═══ This week: a calendar strip with every class and block ═════════ */
function renderWeek(S, at) {
  var W = CW.week(S, at), st = CW.study(S, at), m = CW.nowMin(at);
  var lo = 8 * 60, hi = 22 * 60;
  W.days.forEach(function (d) { d.items.forEach(function (x) { if (!x.cancelled) { lo = Math.min(lo, Math.floor(M(x.s) / 60) * 60); hi = Math.max(hi, Math.ceil(M(x.e) / 60) * 60); } }); });
  lo = Math.max(6 * 60, lo); hi = Math.min(24 * 60, hi);
  var span = hi - lo, pct = function (t) { return (clamp(t, lo, hi) - lo) / span * 100; };
  var nClasses = W.days.reduce(function (a, d) { return a + d.lessons; }, 0);
  var nBlocks = W.days.reduce(function (a, d) { return a + d.blocks.length; }, 0), nDone = W.days.reduce(function (a, d) { return a + d.blocks.filter(function (b) { return b.done; }).length; }, 0);
  var r1 = CW.dateOf(W.mon), r2 = CW.dateOf(W.sun);
  var range = r1.getDate() + (r1.getMonth() !== r2.getMonth() ? " " + r1.toLocaleDateString("en-GB", { month: "short" }) : "") + "–" + r2.getDate() + " " + r2.toLocaleDateString("en-GB", { month: "short" });
  var h = '<div class="hd"><div class="hd-l"><div class="ttl">This week</div><div class="sub">Week ' + W.week + ' · ' + range + ' · ' + nClasses + ' classes · ' + nDone + '/' + nBlocks + ' blocks</div></div>'
    + go('<span class="hd-stat"><b>' + CW.fmtHM(st.total) + '</b> studied</span>' + pill(st.delta)) + '</div>';
  var heads = '', cols = '', foot = '', maxS = Math.max(st.goal, 1);
  W.days.forEach(function (d) {
    var dt = CW.dateOf(d.k);
    heads += '<div class="wk-h' + (d.today ? " on" : "") + (d.past ? " past" : "") + '"><span>' + dt.toLocaleDateString("en-GB", { weekday: "short" }) + '</span><b>' + dt.getDate() + '</b></div>';
    /* Overlapping items share a row in lanes; each such cluster is laid out as one unit (layoutWeek). */
    var its = d.items.map(function (x) { return { x: x, s: M(x.s), e: Math.max(M(x.e), M(x.s) + 5) }; }), lanes = [], cluster = [], cEnd = -1, g = 0;
    function flush() { var n = lanes.length || 1; cluster.forEach(function (o) { o.n = n; }); cluster = []; lanes = []; g++; }
    its.forEach(function (o) {
      if (cluster.length && o.s >= cEnd) flush();
      var l = 0; while (l < lanes.length && lanes[l] > o.s) l++;
      lanes[l] = o.e; o.l = l; o.g = g; cluster.push(o); cEnd = Math.max(cEnd, o.e);
    });
    flush();
    var c = '<div class="wk-col' + (d.today ? " on" : "") + (d.past ? " past" : "") + '" data-lo="' + lo + '" data-hi="' + hi + '">';
    its.forEach(function (o) {
      var x = o.x, top = pct(o.s), ht = Math.max(pct(o.e) - top, 2.2);
      var label = x.type === "lesson" ? x.short : x.title;
      c += '<div class="wk-it ' + (x.type === "lesson" ? "les" : "blk") + (x.done ? " done" : "") + (x.cancelled ? " cx" : "") + (d.today && o.e <= m ? " gone" : "")
        + '" data-s="' + o.s + '" data-e="' + o.e + '" data-l="' + o.l + '" data-n="' + o.n + '" data-g="' + o.g + '"'
        + ' style="--c:' + CW.color(x.sub) + ';top:' + top + '%;height:' + ht + '%" title="' + esc(x.s + "–" + x.e + " · " + x.title + (x.topic ? " · " + x.topic : "")) + '">'
        + '<span>' + esc(label) + '</span><span class="tm">' + esc(x.s + "–" + x.e) + '</span></div>';
    });
    d.due.forEach(function (x) {
      var tt = M(CW.pad(x.at.getHours()) + ":" + CW.pad(x.at.getMinutes()));
      c += '<i class="wk-due" data-t="' + tt + '" style="top:' + pct(tt) + '%" title="' + esc("Due " + CW.pad(x.at.getHours()) + ":" + CW.pad(x.at.getMinutes()) + " · " + x.full) + '"></i>';
    });
    if (d.today && m >= lo && m <= hi) c += '<i class="wk-now" data-t="' + m + '" style="top:' + pct(m) + '%"></i>';
    cols += c + '</div>';
    var f = clamp(d.studied / maxS, 0, 1);
    foot += '<div class="wk-f' + (d.today ? " on" : "") + '"><i style="--p:' + f + '"></i><span>' + (d.studied ? CW.fmtHM(d.studied) : d.past || d.today ? "–" : "") + '</span></div>';
  });
  return h + '<div class="wk"><div class="wk-row wk-heads">' + heads + '</div><div class="wk-row wk-body">' + cols + '</div><div class="wk-row wk-foot">' + foot + '</div></div>';
}

/* ═══ Road to the exams: today → May, with every milestone ═══════════ */
function renderRoad(S, at) {
  var R = CW.road(S, at), W = 412, X = function (f) { return 10 + f * (W - 20); }, Y = 62, s = "";
  R.months.forEach(function (mo) { s += '<text class="mo" x="' + X(mo.x).toFixed(1) + '" y="11">' + esc(mo.label) + '</text><line x1="' + X(mo.x).toFixed(1) + '" x2="' + X(mo.x).toFixed(1) + '" y1="17" y2="' + (Y - 9) + '" stroke="rgba(255,255,255,.14)" stroke-dasharray="2 3"/>'; });
  s += '<line x1="' + X(0) + '" x2="' + X(1) + '" y1="' + Y + '" y2="' + Y + '" stroke="rgba(255,255,255,.35)" stroke-width="2" stroke-linecap="round"/>';
  /* labels go above or below the track, whichever row has room */
  var rows = { a1: -1e9, b1: -1e9, a2: -1e9, b2: -1e9 }, place = [];
  function slot(x, w, prefer) {
    var order = prefer === "b" ? ["b1", "a1", "b2", "a2"] : ["a1", "b1", "a2", "b2"];
    for (var i = 0; i < order.length; i++) if (x - w / 2 > rows[order[i]] + 6) { rows[order[i]] = x + w / 2; return order[i]; }
    return null;
  }
  var YR = { a1: Y - 13, a2: Y - 27, b1: Y + 22, b2: Y + 36 };
  R.breaks.forEach(function (b) {
    var x1 = X(b.x1), x2 = Math.max(X(b.x2), x1 + 4);
    s += '<rect x="' + x1.toFixed(1) + '" y="' + (Y - 5) + '" width="' + (x2 - x1).toFixed(1) + '" height="10" rx="5" fill="rgba(255,255,255,' + (b.ex ? .9 : .28) + ')"/>';
    if (!b.ex) place.push({ x: (x1 + x2) / 2, w: b.t.length * 5.4 + 4, t: '<tspan class="lb-b">' + esc(b.t) + '</tspan>', pref: "b" });
  });
  R.due.forEach(function (x) { s += '<line x1="' + X(x.x).toFixed(1) + '" x2="' + X(x.x).toFixed(1) + '" y1="' + (Y + 5) + '" y2="' + (Y + 10) + '" stroke="rgba(255,255,255,.7)" stroke-width="1.6" stroke-linecap="round"><title>' + esc(x.t) + '</title></line>'; });
  R.ms.forEach(function (x) {
    var cx = X(x.x);
    if (x.hot) s += '<rect x="' + (cx - 6) + '" y="' + (Y - 6) + '" width="12" height="12" rx="2.5" transform="rotate(45 ' + cx + ' ' + Y + ')" fill="#fff"/>';
    else s += '<circle cx="' + cx.toFixed(1) + '" cy="' + Y + '" r="4.6" fill="#fff" stroke="var(--orange)" stroke-width="2"/>';
    place.push({ x: cx, w: (x.t.length + String(x.days).length + 2) * 5.6 + 6, t: '<tspan class="lb-t">' + esc(x.t) + '</tspan><tspan class="lb-d"> ' + x.days + 'd</tspan>', pref: "a", hot: x.hot });
  });
  place.sort(function (a, b) { return a.x - b.x; }).forEach(function (p) {
    var x = clamp(p.x, p.w / 2, W - p.w / 2), r = slot(x, p.w, p.pref); if (!r) return;
    var y = YR[r], ty = r.charAt(0) === "a" ? y : y;
    if (Math.abs(x - p.x) > 1 || r === "a2" || r === "b2") s += '<line x1="' + p.x.toFixed(1) + '" x2="' + x.toFixed(1) + '" y1="' + (r.charAt(0) === "a" ? Y - 6 : Y + 6) + '" y2="' + (r.charAt(0) === "a" ? y + 3 : y - 10) + '" stroke="rgba(255,255,255,.3)"/>';
    s += '<text x="' + x.toFixed(1) + '" y="' + ty + '" text-anchor="middle">' + p.t + '</text>';
  });
  s += '<g><rect x="' + (X(0) - 6) + '" y="' + (Y - 6) + '" width="12" height="12" rx="6" fill="#fff"/><circle cx="' + X(0) + '" cy="' + Y + '" r="2.6" fill="var(--orange)"/></g>';
  return '<div class="rd"><div class="rd-l"><div class="hd"><div class="hd-l"><div class="eyebrow">IB exams</div></div>' + go() + '</div><div class="rd-big">' + R.left + '<small>days</small></div>'
    + '<div class="rd-bar"><i style="width:' + R.done + '%"></i></div><div class="rd-p"><span>Diploma</span><b>' + R.done + '%</b></div></div>'
    + '<div class="rd-r"><svg class="road" viewBox="0 0 ' + W + ' 112" aria-hidden="true">' + s + '</svg></div></div>';
}

/* ═══ Study time: this week against last, and six months of focus ════ */
function renderFocus(S, at) {
  var st = CW.study(S, at), weeks = 26, H = CW.heat(S, at, weeks);
  function lvl(mm) { return mm <= 0 ? 0 : mm < 30 ? 1 : mm < 60 ? 2 : mm < 120 ? 3 : 4; }
  var mo = '<div class="hm-mo"><span></span>', prev = "";
  H.forEach(function (col) { var k = col[0].k, mk = k.slice(0, 7); mo += '<span>' + (mk !== prev ? CW.dateOf(k).toLocaleDateString("en-GB", { month: "short" }) : "") + '</span>'; prev = mk; });
  mo += '</div>';
  var grid = '<div class="hm-grid"><div class="hm-dl"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span>Sun</span></div>';
  H.forEach(function (col) {
    grid += '<div class="hm-c">' + col.map(function (d) {
      return '<i class="l' + lvl(d.m) + (d.today ? " t" : "") + (d.future ? " z" : "") + '" title="' + esc(CW.dayLabel(d.k) + (d.future ? "" : " · " + (d.m ? CW.fmtHM(d.m) : "no focus"))) + '"></i>';
    }).join("") + '</div>';
  });
  grid += '</div>';
  var sub = st.streak ? '<b>' + st.streak + '-day</b> streak' : "No streak yet";
  return '<div class="fo"><div class="fo-l">' + head("Study time", "Focus sessions")
    + '<div class="fo-big">' + CW.fmtHM(st.total) + '</div><div class="fo-row"><span class="muted">this week</span>' + pill(st.delta) + '</div>'
    + '<div class="fo-foot">' + sub + (st.best ? ' · best day ' + CW.fmtHM(st.best) : "") + '</div></div>'
    + '<div class="fo-r">' + mo + grid + '</div></div>';
}

/* ═══ Past papers: average and ≈ grade per subject ══════════════════ */
function renderPapers(S) {
  var P = CW.papers(S), top;
  if (P.n && P.complete) top = '<div class="pp-big">' + P.total + '<small>/45</small></div><div class="sub">predicted from ' + P.n + ' paper' + (P.n === 1 ? "" : "s") + (P.core != null ? " + core" : "") + '</div>';
  else if (P.n) top = '<div class="pp-big">' + P.avg + '<small>% avg</small></div><div class="sub">' + P.n + ' paper' + (P.n === 1 ? "" : "s") + ' logged · ' + P.known + ' of ' + P.subs.length + ' graded</div>';
  else top = '<div class="pp-big">0<small>papers</small></div><div class="sub">Log one in Compass to see your ≈ grades</div>';
  var bars = '<div class="pp-bars">' + P.subs.map(function (su) {
    var v = su.avg, f = v == null ? 0 : clamp(v / 100, 0.08, 1);
    return '<div class="pp-col" style="--c:' + CW.color(su.code) + '" title="' + esc(su.name + (su.n ? " · " + su.n + " paper" + (su.n === 1 ? "" : "s") + " · last " + su.last + "%" : " · no papers yet")) + '">'
      + '<div class="pp-tr">' + (v != null ? '<div class="pp-fill" style="height:' + (f * 100).toFixed(1) + '%"><span>' + v + '%</span><i></i></div>' : '<span class="pp-none">–</span>') + '</div>'
      + '<b>' + esc(CW.abbr(su.code)) + '</b><em class="' + (su.grade ? "" : "none") + '">' + (su.grade ? (su.manual ? "" : "≈") + su.grade : "·") + '</em></div>';
  }).join("") + '</div>';
  var foot = P.latest ? '<div class="pp-foot"><i style="background:' + CW.color(P.latest.code) + '"></i>Last: ' + esc(CW.abbr(P.latest.code) + " P" + P.latest.paper + " · " + P.latest.ses + " " + P.latest.year) + '<b>' + P.latest.pct + '%</b></div>' : "";
  return head("Past papers", "") + top + bars + foot;
}

/* ═══ Revision: what's due, and how the Leitner boxes stand ═══════════ */
function renderRevise(S, at) {
  var R = CW.revision(S, at), n = R.due.length;
  var h = head("Revision", R.total ? R.total + " topics · " + R.started + " started" : "No topics yet");
  h += '<div class="rv-top"><div class="rv-big">' + n + '</div><div class="rv-lbl">' + (n === 1 ? "topic" : "topics") + '<br>due today</div>'
    + '<div class="rv-m"><b>' + R.mastery + '%</b><span>solid</span></div></div>';
  var tot = R.total || 1, segs = R.tally.map(function (c, b) { return c ? '<i class="b' + b + '" style="flex:' + c + '" title="' + (b ? "Box " + b : "Not started") + ' · ' + c + '"></i>' : ""; }).join("");
  h += '<div class="rv-lad">' + (R.total ? segs : '<i class="b0" style="flex:1"></i>') + '</div>'
    + '<div class="rv-key"><span><i class="b0"></i>' + R.tally[0] + ' new</span>' + [1, 2, 3, 4, 5].map(function (b) { return '<span><i class="b' + b + '"></i>' + R.tally[b] + '</span>'; }).join("") + '</div>';
  var row = function (x, fresh) { return '<div class="rv-it tr"><span class="tt">' + esc(x.t) + '</span><span class="rt">' + esc(CW.abbr(x.code)) + (fresh ? " · new" : " · box " + x.box) + '</span></div>'; };
  var list = R.due.map(function (x) { return row(x, false); }).join("");
  if (R.due.length < 3 && R.suggest.length) list += '<div class="rv-note' + (R.due.length ? " gap" : "") + '">' + (R.due.length ? "Ready to start" : "Nothing due. Start a few new ones") + '</div>'
    + R.suggest.slice(0, 4 - Math.min(R.due.length, 2)).map(function (x) { return row(x, true); }).join("");
  if (!R.total) list = '<div class="rv-note">Add topics on Compass’s Revision page.</div>';
  h += '<div class="fill rv-list" data-trim="list">' + list + '<div class="more" hidden></div></div>';
  var mx = Math.max.apply(null, R.forecast.map(function (f) { return f.n; }).concat([1]));
  /* The week ahead, once anything is scheduled in it. */
  if (R.forecast.slice(1).some(function (f) { return f.n > 0; })) h += '<div class="rv-fc">' + R.forecast.map(function (f, i) {
    return '<div title="' + esc(CW.dayLabel(f.k) + " · " + f.n + " due") + '"><i style="height:' + (f.n ? 4 + f.n / mx * 18 : 2) + 'px"' + (f.n ? "" : ' class="z"') + '></i><span>' + (i ? CW.dateOf(f.k).toLocaleDateString("en-GB", { weekday: "narrow" }) : "Now") + '</span></div>';
  }).join("") + '</div>';
  return h;
}

/* ═══ To-dos, focus and habits ════════════════════════════════════════ */
function renderHabits(S, at) {
  var td = CW.todos(S, at), done = td.filter(function (x) { return x.d; }).length, st = CW.study(S, at);
  var h = head("Today’s to-dos", td.length ? done + " of " + td.length + " done" : "Nothing set yet");
  h += '<div class="todo" data-trim="list">' + (td.length ? td.map(function (x) {
    return '<div class="td tr' + (x.d ? " d" : "") + '"><span class="cbx">' + (x.d ? TICK : "") + '</span><span class="tt">' + esc(x.t) + '</span><span class="mn">' + (x.mins ? CW.fmtHM(x.mins) : "") + '<i class="' + esc(x.pri) + '"></i></span></div>';
  }).join("") : '<div class="empty">Set your three for today in Compass.</div>') + '<div class="more" hidden></div></div>';
  h += '<div class="fbox">' + ring(st.today / st.goal, 46, 6, "var(--green)", '<b class="sm">' + Math.round(clamp(st.today / st.goal, 0, 9) * 100) + '%</b>')
    + '<div><div class="ttl sm">Focus today</div><div class="sub"><b>' + CW.fmtHM(st.today) + '</b> of ' + CW.fmtHM(st.goal) + (st.streak ? ' · ' + st.streak + '-day streak' : "") + '</div></div></div>';
  var hs = CW.habits(S, at);
  if (hs.length) {
    h += '<div class="hb-h"><span>Habits</span><span class="wkh">' + "MTWTFSS".split("").map(function (c) { return "<i>" + c + "</i>"; }).join("") + '</span><span class="ct"></span></div>';
    h += '<div class="fill" data-trim="list">' + hs.map(function (x) {
      return '<div class="hb tr"><span class="n" title="' + esc(x.n) + '">' + esc(x.n) + '</span><span class="wk7">'
        + x.week.map(function (d) {
          return '<i class="' + (d.done ? "f" : d.future ? "z" : d.today ? "t" : "x") + '">' + (d.done ? TICK : !d.future && !d.today ? CROSS : "") + '</i>';
        }).join("") + '</span><span class="ct' + (x.count >= x.target ? " met" : "") + '">' + x.count + '/' + x.target + '</span></div>';
    }).join("") + '<div class="more" hidden></div></div>';
  }
  return h;
}

/* ═══ Hand-ins ═══════════════════════════════════════════════════════ */
function renderDeadlines(S, at) {
  var list = CW.handins(S, at), h = head("Hand-ins", list.length ? list.length + " open" : "All clear");
  h += '<div class="fill" data-trim="list">' + (list.length ? list.map(function (x) {
    var c = CW.countdown(x.at, at), when = x.at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) + " " + pad(x.at.getHours()) + ":" + pad(x.at.getMinutes());
    return '<div class="dl tr" style="--c:' + CW.color(x.s) + '"><i></i><div class="dl-b"><div class="tt">' + esc(x.t) + '</div><div class="nt">' + esc((x.s === "gen" ? x.src : CW.subShort(x.s)) + " · " + when) + '</div></div><span class="cd ' + c.cls + '">' + esc(c.txt) + '</span></div>';
  }).join("") : '<div class="empty">No open hand-ins.</div>') + '<div class="more" hidden></div></div>';
  var ms = CW.milestones(S, at).slice(0, 3);
  if (ms.length) h += '<div class="tiles">' + ms.map(function (x) { return '<div class="tile' + (x.hot ? " hot" : "") + '"><b>' + x.days + '<small>d</small></b><span>' + esc(x.t) + '</span></div>'; }).join("") + '</div>';
  return h;
}

/* ═══ Nutrition ═════════════════════════════════════════════════════ */
function renderFuel(S, at) {
  var n = CW.nutrition(S, at), g = n.goals, s = n.sum, R = 46, cx = 60, cy = 58;
  var parts = [["var(--blue)", s.c * 4], ["var(--green)", s.p * 4], ["var(--orange)", s.f * 9]], tot = Math.max(g.kcal, s.kcal, 1);
  var a0 = Math.PI * 0.85, sweep = Math.PI * 1.3, arcs = "", acc = 0;
  function pt(a) { return (cx + R * Math.cos(a)).toFixed(1) + " " + (cy + R * Math.sin(a)).toFixed(1); }
  arcs += '<path d="M' + pt(a0) + ' A' + R + ' ' + R + ' 0 1 1 ' + pt(a0 + sweep) + '" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="9" stroke-linecap="round"/>';
  parts.forEach(function (p) {
    if (p[1] <= 0) return;
    var f1 = acc / tot, f2 = Math.min(1, (acc + p[1]) / tot); acc += p[1];
    if (f2 <= f1) return;
    var A = a0 + sweep * f1 + 0.04, B = a0 + sweep * f2 - 0.04; if (B <= A) return;
    arcs += '<path d="M' + pt(A) + ' A' + R + ' ' + R + ' 0 ' + (B - A > Math.PI ? 1 : 0) + ' 1 ' + pt(B) + '" fill="none" stroke="' + p[0] + '" stroke-width="9" stroke-linecap="round"/>';
  });
  return '<div class="nu"><div class="gauge"><svg viewBox="0 0 120 104" aria-hidden="true">' + arcs + '</svg><div class="g-c"><b>' + CW.fmtNum(s.kcal) + '</b><span>' + CW.fmtNum(g.kcal) + ' kcal</span></div></div>'
    + '<div class="nu-r"><div class="hd"><div class="hd-l"><div class="ttl">Nutrition</div></div>' + go() + '</div>'
    + [["Carbs", "var(--blue)", s.c * 4], ["Protein", "var(--green)", s.p * 4], ["Fat", "var(--orange)", s.f * 9]].map(function (x) {
      return '<div class="mac"><i style="background:' + x[1] + '"></i><span>' + x[0] + '</span><b>' + CW.fmtNum(x[2]) + '<small> kcal</small></b></div>';
    }).join("") + '</div></div>';
}

/* ═══ Syllabus: what's ticked in his Notion subject databases ═══════════ */
function sylRing(s) {
  var R = 33, C = 2 * Math.PI * R, a = s.pct / 100 * C, b = Math.min(C - a, s.prog * C);
  return '<svg class="sy-ring" viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="' + R + '" class="tk"/>'
    + (b > 0.5 ? '<circle cx="42" cy="42" r="' + R + '" class="ip" stroke-dasharray="' + b.toFixed(1) + ' ' + C.toFixed(1) + '" stroke-dashoffset="' + (-a).toFixed(1) + '"/>' : "")
    + (a > 0.5 ? '<circle cx="42" cy="42" r="' + R + '" class="dn" stroke-dasharray="' + a.toFixed(1) + ' ' + C.toFixed(1) + '"/>' : "")
    + '<text x="42" y="47" text-anchor="middle">' + s.pct + '<tspan dx="1" dy="-9">%</tspan></text></svg>';
}
function renderSyllabus(S) {
  var Y = CW.syllabus(S);
  if (!Y.has) return head("Syllabus", "From your Notion databases") + '<div class="notice"><b>Nothing from Notion yet.</b> Open Compass → Tools → Connections once and your four subject databases appear here.</div>';
  var h = head("Syllabus", "<b>" + Y.pct + "%</b> ticked in Notion · " + Y.done + " of " + Y.total + " sections");
  h += '<div class="sy-row">' + Y.subs.map(function (s) {
    var line = s.now ? '<span class="k">Now</span>' + esc(s.now) + (s.more ? ' <span class="k">+' + s.more + '</span>' : "")
      : s.next ? '<span class="k">Next</span>' + esc(s.next) : '<span class="k">All ticked</span>';
    var meta = [s.rev ? s.rev + " to revise" : "", s.weak ? s.weak + " weak" : ""].filter(Boolean).join(" · ");
    return '<div class="sy-col" style="--c:' + CW.color(s.code) + '" title="' + esc(CW.subName(s.code) + ": " + s.done + " of " + s.total + " sections") + '">' + sylRing(s)
      + '<div class="sy-nm"><i></i>' + esc(CW.subShort(s.code)) + '</div><div class="sy-now">' + line + '</div>'
      + '<div class="sy-meta">' + (meta ? esc(meta) : "&nbsp;") + '</div></div>';
  }).join("") + '</div>';
  return h;
}

var RENDER = { now: renderNow, today: renderToday, week: renderWeek, road: renderRoad, focus: renderFocus, papers: renderPapers,
  revise: renderRevise, habits: renderHabits, deadlines: renderDeadlines, fuel: renderFuel, syllabus: renderSyllabus };
var THEME = { revise: "blue", road: "orange" };

/* Lists that don't fit lose rows from the end (Today: past rows first), with a "+N more". */
function trimAll() {
  [].slice.call(card.querySelectorAll("[data-trim]")).forEach(function (box) {
    var over = function () { return box.scrollHeight > box.clientHeight + 1 || card.scrollHeight > card.clientHeight + 1; };
    if (box.dataset.trim === "today") {
      /* Drop the earliest finished rows first, then the latest ones. */
      box.insertAdjacentHTML("afterbegin", '<div class="more" data-e hidden></div>');
      box.insertAdjacentHTML("beforeend", '<div class="more" data-l hidden></div>');
      var eEl = box.querySelector("[data-e]"), lEl = box.querySelector("[data-l]"), hid = 0, later = 0;
      while (over()) {
        var rowsNow = box.querySelectorAll(".ag");
        if (rowsNow.length <= 1) break;
        var past = box.querySelector('.ag[data-past="1"]');
        if (past) { past.remove(); hid++; eEl.hidden = false; eEl.textContent = hid + " earlier"; }
        else { rowsNow[rowsNow.length - 1].remove(); later++; lEl.hidden = false; lEl.textContent = "+" + later + " later"; }
      }
      return;
    }
    var rows = [].slice.call(box.querySelectorAll(".tr")), more = box.querySelector(".more"), cut = 0;
    while (over() && rows.length > 1) { rows.pop().remove(); cut++; if (more) { more.hidden = false; more.textContent = "+" + cut + " more"; } }
    /* a heading whose rows were all cut goes too */
    [].slice.call(box.querySelectorAll(".rv-note")).forEach(function (n) { var nx = n.nextElementSibling; if (!nx || !nx.classList.contains("tr")) n.remove(); });
  });
}

/* This week: place each day's items by time, but never shorter than one line of
   text and never touching. Items keep their order and stay near their time;
   when a busy day is full they slide together, and only an overfull day
   shrinks. The now-line and due marks are mapped through the same layout. */
function layoutWeek() {
  var GAP = 3, MINH = 17;
  [].slice.call(card.querySelectorAll(".wk-col")).forEach(function (col) {
    var H = col.clientHeight, lo = +col.dataset.lo, hi = +col.dataset.hi; if (!H || hi <= lo) return;
    var k = H / (hi - lo), groups = [];
    [].slice.call(col.querySelectorAll(".wk-it")).forEach(function (el) {
      var o = { el: el, s: +el.dataset.s, e: +el.dataset.e, l: +el.dataset.l, n: +el.dataset.n || 1, g: el.dataset.g };
      var G = groups[groups.length - 1];
      if (!G || G.id !== o.g) groups.push(G = { id: o.g, items: [], s: o.s, e: o.e });
      G.items.push(o); G.s = Math.min(G.s, o.s); G.e = Math.max(G.e, o.e);
    });
    groups.forEach(function (G) { G.top = (G.s - lo) * k; G.h = Math.max(MINH, (G.e - G.s) * k); });
    var y = -Infinity;
    groups.forEach(function (G) { if (G.top < y + GAP) G.top = y + GAP; y = G.top + G.h; });
    var lim = H;
    for (var i = groups.length - 1; i >= 0; i--) { var G = groups[i]; if (G.top + G.h > lim) G.top = lim - G.h; lim = G.top - GAP; }
    if (groups.length && groups[0].top < 0) {
      var need = groups.reduce(function (a, G) { return a + G.h; }, 0) + GAP * (groups.length - 1), f = (H - GAP * (groups.length - 1)) / (need - GAP * (groups.length - 1)), yy = 0;
      groups.forEach(function (G) { G.h = Math.max(5, G.h * f); G.top = yy; yy += G.h + GAP; });
    }
    groups.forEach(function (G) {
      var span = Math.max(1, G.e - G.s);
      G.items.forEach(function (o) {
        var t = G.items.length === 1 ? G.top : G.top + (o.s - G.s) / span * G.h, b = G.items.length === 1 ? G.top + G.h : G.top + (o.e - G.s) / span * G.h;
        var hh = Math.max(4, b - t - (G.items.length > 1 && b < G.top + G.h - 0.5 ? 1 : 0));
        o.el.style.top = t.toFixed(1) + "px"; o.el.style.height = hh.toFixed(1) + "px";
        if (o.n > 1) { o.el.style.left = "calc(" + (o.l * 100 / o.n) + "% + 3px)"; o.el.style.right = "auto"; o.el.style.width = "calc(" + (100 / o.n) + "% - 5px)"; }
        o.el.classList.toggle("two", hh >= 28 && o.n === 1);
        o.el.classList.toggle("tiny", hh < 12);
      });
    });
    var knots = [[lo, 0]];
    groups.forEach(function (G) { knots.push([G.s, G.top], [G.e, G.top + G.h]); });
    knots.push([hi, H]);
    function yOf(t) {
      for (var j = 1; j < knots.length; j++) {
        var a = knots[j - 1], b = knots[j];
        if (t <= b[0]) return b[0] === a[0] ? b[1] : a[1] + (t - a[0]) / (b[0] - a[0]) * (b[1] - a[1]);
      }
      return H;
    }
    [].slice.call(col.querySelectorAll("[data-t]")).forEach(function (el) { el.style.top = clamp(yOf(+el.dataset.t), 0, H).toFixed(1) + "px"; });
  });
}

function render() {
  var S = state(), at = now();
  card.className = "card k-" + KIND + (THEME[KIND] ? " " + THEME[KIND] : "");
  card.style.removeProperty("--tint");
  if (!S) {
    card.innerHTML = head("Compass", "") + '<div class="notice">' + (snap && snap.error
      ? "<b>Can't load Compass yet.</b> " + esc(snap.error) : "<b>Loading your Compass…</b>") + '</div>';
  } else {
    try { card.innerHTML = (RENDER[KIND] || renderNow)(S, at); trimAll(); if (KIND === "week") layoutWeek(); }
    catch (e) { card.innerHTML = head("Compass", "") + '<div class="notice">Something in the data didn’t fit this widget.</div>'; console.error(e); }
  }
  document.body.classList.toggle("locked", !!(snap && snap.locked));
  if (!pinned) { pinned = true; invoke("fit", { height: 0 }).catch(function () {}); }
}
var pinned = false;

/* Drag to move (after a few pixels, so clicks and double-clicks still work),
   double-click or the ↗ button to open Compass. */
var down = null;
document.addEventListener("mousedown", function (e) {
  if (e.button !== 0 || e.target.closest("[data-open]")) return;
  down = { x: e.screenX, y: e.screenY };
});
document.addEventListener("mousemove", function (e) {
  if (!down || !(e.buttons & 1)) { down = null; return; }
  if (Math.abs(e.screenX - down.x) + Math.abs(e.screenY - down.y) > 4) { down = null; invoke("drag").catch(function () {}); }
});
document.addEventListener("mouseup", function () { down = null; });
document.addEventListener("dblclick", function (e) { if (!e.target.closest("[data-open]")) invoke("open_compass"); });
document.addEventListener("click", function (e) { if (e.target.closest("[data-open]")) invoke("open_compass"); });
document.addEventListener("contextmenu", function (e) { e.preventDefault(); });

function start() {
  if (T) {
    T.event.listen("snapshot", function (ev) { snap = ev.payload; render(); });
    invoke("snapshot").then(function (s) { snap = s; render(); }).catch(render);
  } else render();
  /* Times and countdowns move on their own; the data refreshes from the worker. */
  setInterval(render, 30000);
}
var src = !T && /[?&#]src=([\w.\/-]+)/.exec(Q);
if (src) { var sc = document.createElement("script"); sc.src = src[1]; sc.onload = start; sc.onerror = start; document.head.appendChild(sc); }
else start();
})();
