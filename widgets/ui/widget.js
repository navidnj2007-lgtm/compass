/* One file draws every widget; the window label (w-now, w-today, …) says which.
   Opened in a plain browser (no Tauri) it reads ?w=now and shows demo data, which
   is handy for working on the design. */
(function () {
"use strict";

var T = window.__TAURI__ || null;
var invoke = T ? T.core.invoke : function () { return Promise.resolve(null); };
var KIND = (function () {
  if (T) { try { return T.window.getCurrentWindow().label.replace(/^w-/, ""); } catch (e) {} }
  var m = /[?&#]w=(\w+)/.exec(location.search + location.hash);
  return m ? m[1] : "now";
})();

var card = document.getElementById("card");
var snap = null;

function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function agoTxt(ms) {
  var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return "just now"; if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 172800) return Math.round(s / 3600) + " h ago"; return Math.round(s / 86400) + " days ago";
}

var GLYPH = '<svg class="glyph" viewBox="0 0 512 512" aria-hidden="true"><path d="M396.95 204.7A150 150 0 1 1 307.3 115.05" fill="none" stroke="#ececef" stroke-width="44" stroke-linecap="round"/><path d="M390.3 121.7 232 232l48 48Z" fill="#e8687e"/><path d="M171.1 340.9 232 232l48 48Z" fill="#ececef" fill-opacity=".4"/></svg>';
var OPEN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h7v7M13 3 4 12"/></svg>';
var TICK = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 6.3 2.4 2.4 4.6-5"/></svg>';

function state() {
  if (snap && snap.connected && snap.state) return snap.state;
  if (snap && snap.connected) return null;
  return window.demoState();
}

function head(label, meta) {
  var dot = "";
  if (!snap || !snap.connected) dot = '<span class="chip" title="Not connected yet: this is sample data. Use the tray icon → Connect and settings.">Demo</span>';
  else if (snap.error) dot = '<i class="dot err" title="' + esc(snap.error + (snap.fetched_at ? " · last good fetch " + agoTxt(snap.fetched_at) : "")) + '"></i>';
  else dot = '<i class="dot" title="' + esc("Synced " + (snap.fetched_at ? agoTxt(snap.fetched_at) : "") + (snap.device ? " · last saved on " + snap.device : "")) + '"></i>';
  return '<div class="hd"><span class="lbl">' + GLYPH + label + '</span>'
    + (meta ? '<span class="meta">' + meta + '</span>' : '<span class="meta"></span>') + dot
    + '<button class="open" data-open title="Open Compass">' + OPEN + '</button></div>';
}

/* ── Now & next ─────────────────────────────────────────────────────── */
function renderNow(S, at) {
  var nn = CW.nowNext(S, at), h = "", time = CW.pad(at.getHours()) + ":" + CW.pad(at.getMinutes());
  h += head("Now", CW.dayLabel(nn.day) + " · " + time);
  var cur = nn.cur, next = nn.next;
  if (cur) {
    var s = CW.mins(cur.s), e = CW.mins(cur.e), p = Math.min(1, Math.max(0, (nn.m - s) / Math.max(1, e - s)));
    card.style.setProperty("--glow", "color-mix(in srgb," + CW.color(cur.sub) + " 26%,transparent)");
    h += '<div style="--c:' + CW.color(cur.sub) + '"><div class="now-k"><i></i>' + esc(cur.type === "lesson" ? "Lesson" : cur.kind) + '</div>'
      + '<div class="now-t">' + esc(cur.title) + '</div>'
      + (cur.note ? '<div class="now-n">' + esc(cur.note) + '</div>' : "")
      + '<div class="bar"><i style="width:' + (p * 100).toFixed(1) + '%"></i></div>'
      + '<div class="row2"><span>' + esc(cur.s + "–" + cur.e) + '</span><span>ends in <b>' + CW.fmtIn(e - nn.m) + '</b></span></div></div>';
  } else if (next.length) {
    var n0 = next[0], gap = CW.mins(n0.s) - nn.m, night = nn.m < 300 || nn.m >= 23 * 60;
    card.style.setProperty("--glow", "color-mix(in srgb," + CW.color(n0.sub) + " 22%,transparent)");
    h += '<div style="--c:' + CW.color(n0.sub) + '"><div class="now-k"><i></i>Next · ' + esc(n0.type === "lesson" ? "Lesson" : n0.kind) + '</div>'
      + '<div class="now-t">' + esc(n0.title) + '</div>'
      + (n0.note ? '<div class="now-n">' + esc(n0.note) + '</div>' : "")
      + '<div class="row2" style="margin-top:10px"><span>' + (night ? "Sleep well" : "Free until " + esc(n0.s)) + '</span>'
      + '<span>' + esc(n0.s) + ' · in <b>' + CW.fmtIn(gap) + '</b></span></div></div>';
  } else {
    card.style.setProperty("--glow", "rgba(63,185,80,.16)");
    h += '<div class="big-free">That’s the day <span class="ok">✓</span></div>';
    if (nn.tomorrow) {
      var tw = nn.tomorrow;
      h += '<div class="now-n">' + (tw.offset === 1 ? "Tomorrow" : esc(CW.dayLabel(tw.day))) + ' starts ' + esc(tw.item.s) + ' with ' + esc(tw.item.title) + '</div>';
    } else h += '<div class="now-n">Nothing planned in the next week.</div>';
  }
  /* With something on now: the next two. When free, the next is already the
     headline, so the two after it. */
  next.slice(cur ? 0 : 1, cur ? 2 : 3).forEach(function (x) {
    h +='<div class="nx" style="--c:' + CW.color(x.sub) + '"><span class="tm">' + esc(x.s) + '</span><span class="cb"></span>'
      + '<span class="tt">' + esc(x.title) + '</span><span class="in">in ' + CW.fmtIn(CW.mins(x.s) - nn.m) + '</span></div>';
  });
  if (nn.items.length) {
    var done = 0, dots = nn.items.filter(function (x) { return !x.cancelled; }).map(function (x) {
      var past = CW.mins(x.e) <= nn.m, isCur = x === cur, f = x.done || (x.type === "lesson" && past);
      if (f) done++;
      return '<i class="' + (isCur ? "n" : f ? "f" : past ? "x" : "") + '" style="--c:' + CW.color(x.sub) + '" title="' + esc(x.s + " " + x.title) + '"></i>';
    });
    h += '<div class="daydots">' + dots.join("") + '<span>' + done + ' of ' + dots.length + ' done</span></div>';
  }
  return h;
}

/* ── Today's plan ───────────────────────────────────────────────────── */
function renderToday(S, at) {
  var d = CW.ymd(at), m = CW.nowMin(at), items = CW.itemsOn(S, d);
  var blocks = items.filter(function (x) { return x.type === "block"; });
  var doneN = blocks.filter(function (x) { return x.done; }).length;
  var h = head("Today", blocks.length ? doneN + " of " + blocks.length + " blocks done" : CW.dayLabel(d));
  if (!items.length) return h + '<div class="empty">Nothing planned today. Enjoy it.</div>';

  var rows = items.map(function (x) {
    var past = CW.mins(x.e) <= m, cur = !x.cancelled && CW.mins(x.s) <= m && m < CW.mins(x.e);
    return { x: x, past: past, cur: cur };
  });
  var firstLive = rows.findIndex(function (r) { return !r.past; });
  var hidden = 0;
  if (rows.length > 9 && firstLive > 1) { hidden = Math.min(firstLive - 1, rows.length - 9); rows = rows.slice(hidden); }

  var out = "", lineDone = false;
  if (hidden) out += '<div class="more">' + hidden + ' earlier</div>';
  rows.forEach(function (r) {
    var x = r.x;
    if (!lineDone && !r.past && !r.cur && CW.mins(x.s) > m) {
      out += '<div class="nowline"><span>' + CW.pad(at.getHours()) + ":" + CW.pad(at.getMinutes()) + '</span></div>';
      lineDone = true;
    }
    if (r.cur) lineDone = true;
    var right = x.done ? '<span class="chk" title="Done">' + TICK + '</span>'
      : x.cancelled ? "cancelled"
      : r.cur ? '<span style="color:var(--hi);font-weight:650">now</span>'
      : CW.fmtDur(CW.mins(x.e) - CW.mins(x.s));
    out += '<div class="it' + (r.past && !r.cur ? " past" : "") + (r.cur ? " cur" : "") + (x.done ? " done" : "") + (x.cancelled ? " cx" : "")
      + '" style="--c:' + CW.color(x.sub) + '"><span class="tm">' + esc(x.s) + '</span><span class="cb"></span>'
      + '<div class="tx"><div class="tt">' + esc(x.title) + '</div><div class="nt"><span class="k">' + esc(x.kind) + '</span>'
      + (x.note ? " · " + esc(x.note) : "") + '</div></div><span class="rt">' + right + '</span></div>';
  });
  if (!lineDone) out += '<div class="nowline"><span>' + CW.pad(at.getHours()) + ":" + CW.pad(at.getMinutes()) + '</span></div>';
  return h + '<div class="ag">' + out + '</div>';
}

/* ── Hand-ins & countdowns ──────────────────────────────────────────── */
function renderDeadlines(S, at) {
  var list = CW.handins(S, at), h = head("Hand-ins", list.length ? list.length + " open" : "");
  if (!list.length) h += '<div class="empty">No open hand-ins in Compass. Lectio hand-ins show up here once Compass has them.</div>';
  list.slice(0, 5).forEach(function (x) {
    var c = CW.countdown(x.at, at);
    var when = x.at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) + " " + CW.pad(x.at.getHours()) + ":" + CW.pad(x.at.getMinutes());
    h += '<div class="dl" style="--c:' + CW.color(x.s) + '"><i></i><div style="min-width:0"><div class="tt">' + esc(x.t) + '</div>'
      + '<div class="wh">' + esc(CW.subShort(x.s) === "General" ? x.src : CW.subShort(x.s)) + ' · ' + esc(when) + '</div></div>'
      + '<div class="cd ' + c.cls + '">' + esc(c.txt) + '</div></div>';
  });
  if (list.length > 5) h += '<div class="more" style="padding-left:18px">+' + (list.length - 5) + ' more</div>';
  var ms = CW.milestones(at);
  if (ms.length) {
    h += '<div class="sec">Countdowns</div><div class="tiles">' + ms.map(function (x) {
      return '<div class="tile' + (x.hot ? " hot" : "") + '" title="' + esc(x.at.toDateString()) + '"><b>' + x.days + '<small>' + (x.days === 1 ? "day" : "days") + '</small></b><span>' + esc(x.t) + '</span></div>';
    }).join("") + '</div>';
  }
  return h;
}

/* ── Nutrition ──────────────────────────────────────────────────────── */
function renderFuel(S, at) {
  var n = CW.nutrition(S, at), g = n.goals, s = n.sum;
  var R = 47, C = 2 * Math.PI * R, f = g.kcal > 0 ? Math.min(s.kcal / g.kcal, 1) : 0, over = s.kcal > g.kcal * 1.05;
  var h = head("Nutrition", n.count ? n.count + (n.count === 1 ? " item" : " items") + " today" : "today");
  var ring = '<div class="ring"><svg viewBox="0 0 112 112" aria-hidden="true"><defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b8344b"/><stop offset="1" stop-color="#ff7d92"/></linearGradient></defs>'
    + '<circle class="tr" cx="56" cy="56" r="' + R + '"/>'
    + (f > 0 ? '<circle class="ar' + (over ? " over" : "") + '" cx="56" cy="56" r="' + R + '" stroke-dasharray="' + (C * f).toFixed(1) + " " + C.toFixed(1) + '"/>' : "")
    + '</svg><div class="c"><b>' + CW.fmtNum(s.kcal) + '</b><span>of ' + CW.fmtNum(g.kcal) + ' kcal</span></div></div>';
  function mac(name, col, v, goal) {
    var p = goal > 0 ? Math.min(1, v / goal) : 0;
    return '<div class="mac" style="--c:' + col + '"><div class="l"><span><i></i>' + name + '</span><em><b>' + Math.round(v) + '</b> / ' + Math.round(goal) + ' g</em></div>'
      + '<div class="b"><i style="width:' + (p * 100).toFixed(1) + '%"></i></div></div>';
  }
  h += '<div class="nu">' + ring + '<div>' + mac("Protein", "#e8687e", s.p, g.p) + mac("Carbs", "#e3b341", s.c, g.c) + mac("Fat", "#39c5cf", s.f, g.f) + '</div></div>';
  var left = Math.round(g.kcal - s.kcal);
  if (!n.count) h += '<div class="foot"><span class="muted">Nothing logged yet today.</span></div>';
  else h += '<div class="foot"><span class="pill' + (left < 0 ? " over" : "") + '">' + (left >= 0 ? CW.fmtNum(left) + " kcal left" : CW.fmtNum(-left) + " kcal over") + '</span>'
    + '<span class="muted">' + Math.max(0, Math.round(g.p - s.p)) + ' g protein to go</span></div>';
  return h;
}

/* ── To-dos & habits ────────────────────────────────────────────────── */
function renderHabits(S, at) {
  var td = CW.todos(S, at), done = td.filter(function (x) { return x.d; }).length;
  var h = head("To-do", td.length ? done + " of " + td.length + " done" : "");
  if (!td.length) h += '<div class="empty">No to-dos for today yet.</div>';
  td.slice(0, 6).forEach(function (x) {
    h += '<div class="td' + (x.d ? " d" : "") + '"><span class="cbx">' + (x.d ? TICK : "") + '</span><span class="tt">' + esc(x.t) + '</span>'
      + '<span class="mn">' + (x.mins ? CW.fmtDur(x.mins) : "") + '<i class="' + esc(x.pri) + '"></i></span></div>';
  });
  if (td.length > 6) h += '<div class="more" style="padding-left:25px">+' + (td.length - 6) + ' more</div>';

  var fo = CW.focus(S, at), fp = fo.goal ? Math.min(1, fo.mins / fo.goal) : 0;
  h += '<div class="sec">Focus<span class="r">' + (fo.mins >= fo.goal ? '<span class="ok">goal met</span>' : CW.fmtDur(fo.goal - fo.mins) + ' to go') + '</span></div>'
    + '<div class="fbar"><b>' + CW.fmtDur(fo.mins) + '</b><span>of ' + CW.fmtDur(fo.goal) + '</span><div class="bar" style="--c:var(--accent)"><i style="width:' + (fp * 100).toFixed(1) + '%"></i></div></div>';

  var hs = CW.habits(S, at);
  if (hs.length) {
    h += '<div class="sec">Habits<span class="r"><span class="wkh">' + "MTWTFSS".split("").map(function (c) { return "<i>" + c + "</i>"; }).join("") + '</span></span><span style="width:30px"></span></div>';
    hs.forEach(function (x) {
      h += '<div class="hb"><span class="n" title="' + esc(x.n) + '">' + esc(x.n) + '</span><span class="wk">'
        + x.week.map(function (d) { return '<i class="' + (d.done ? "f" : "") + (d.today ? " t" : "") + (d.future ? " z" : "") + '"></i>'; }).join("")
        + '</span><span class="ct' + (x.count >= x.target ? " met" : "") + '">' + x.count + '/' + x.target + '</span></div>';
    });
  }
  return h;
}

var RENDER = { now: renderNow, today: renderToday, deadlines: renderDeadlines, fuel: renderFuel, habits: renderHabits };

function render() {
  var S = state(), at = new Date();
  if (!S) {
    card.innerHTML = head("Compass", "") + '<div class="notice">' + (snap && snap.error
      ? "<b>Can't load Compass yet.</b> " + esc(snap.error)
      : "<b>Loading your Compass…</b>") + '</div>';
  } else {
    try { card.innerHTML = (RENDER[KIND] || renderNow)(S, at); }
    catch (e) { card.innerHTML = head("Compass", "") + '<div class="notice">Something in the data didn’t fit this widget.</div>'; console.error(e); }
  }
  document.body.classList.toggle("locked", !!(snap && snap.locked));
  fit();
}

var lastH = 0;
function fit() {
  requestAnimationFrame(function () {
    var h = Math.ceil(card.getBoundingClientRect().height + 16);
    if (Math.abs(h - lastH) >= 1) { lastH = h; invoke("fit", { height: h }).catch(function () {}); }
  });
}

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

if (T) {
  T.event.listen("snapshot", function (ev) { snap = ev.payload; render(); });
  invoke("snapshot").then(function (s) { snap = s; render(); }).catch(render);
} else {
  render();
}
/* Times and countdowns move on their own; the data refreshes from the worker. */
setInterval(render, 30000);
})();
