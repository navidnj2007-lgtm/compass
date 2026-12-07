/* Reading Compass's state the way Compass does (index.html, main branch):
   - planner blocks     S.plan.blocks  [{id,t,sub,k,d,s,e,info,src,done}]
   - Lectio lessons     S.lectio.lessons [{d,s,e,sub,team,topic,room,hw,status}]
                        with his edits in S.plan.lessonEdits["L:d|s|sub"] and
                        his own extra lessons in S.plan.extraLessons
   - hand-ins           S.lectio.tasks [{d:"YYYY-MM-DDTHH:MM",t,s,done}] and S.tasks[].due
   - the day            S.days["YYYY-MM-DD"] {big3:[{t,d,mins,pri}], habits:{id:"done"}, focus}
   - habits             S.habits [{id,n,target}]
   - nutrition          S.nutri {goals:{kcal,p,c,f}, log:{"YYYY-MM-DD":[{n,m,kcal,p,c,f}]}}
   Everything here only reads. */
(function () {
"use strict";

var SUB = {
  ma: ["Maths AA HL", "Maths"], ke: ["Chemistry HL", "Chemistry"], fy: ["Physics SL", "Physics"],
  da: ["Danish B HL", "Danish B"], eo: ["Economics SL", "Economics"], fa: ["Persian A Lit", "Persian A"],
  th: ["TOK", "TOK"], gen: ["General", "General"]
};
var KIND = { study: "Study", proj: "Hand-in", hw: "Homework" };

/* The fixed dates Compass itself counts down to (DEADLINES / BANDS in index.html). */
var MILESTONES = [
  { d: "2026-12-18T15:00", t: "Christmas break", s: "gen" },
  { d: "2027-02-01T12:00", t: "Danish oral", s: "da" },
  { d: "2027-02-15T08:00", t: "Winter break", s: "gen" },
  { d: "2027-02-28T12:00", t: "TOK essay", s: "th" },
  { d: "2027-03-07T12:00", t: "Chemistry IA", s: "ke" },
  { d: "2027-04-23T09:00", t: "IB exams", s: "gen", hot: 1 },
  { d: "2027-07-05T12:00", t: "Results", s: "gen" }
];

function pad(n) { return (n < 10 ? "0" : "") + n; }
function ymd(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function addDays(k, n) { var p = k.split("-"); return ymd(new Date(+p[0], +p[1] - 1, +p[2] + n, 12)); }
function mins(t) { var p = String(t || "").split(":"); return (+p[0]) * 60 + (+p[1] || 0); }
function nowMin(d) { d = d || new Date(); return d.getHours() * 60 + d.getMinutes(); }
function okTime(t) { return /^\d{1,2}:\d{2}$/.test(String(t || "")); }
function mondayOf(k) { var p = k.split("-"), d = new Date(+p[0], +p[1] - 1, +p[2], 12); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); }
function dayLabel(k) { var p = k.split("-"); return new Date(+p[0], +p[1] - 1, +p[2], 12).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); }
function subOf(s) { return SUB[s] ? s : "gen"; }
function color(s) { return "var(--" + subOf(s) + ")"; }
function subName(s) { return SUB[subOf(s)][0]; }
function subShort(s) { return SUB[subOf(s)][1]; }
function fmtDur(m) { m = Math.max(0, Math.round(m)); if (m < 60) return m + " min"; var h = Math.floor(m / 60), r = m % 60; return r ? h + " h " + r + " min" : h + " h"; }
function fmtIn(m) { m = Math.max(0, Math.round(m)); if (m < 60) return m + " min"; var h = Math.floor(m / 60), r = m % 60; return r ? h + " h " + pad(r) + " m" : h + " h"; }
function num(v) { var x = +v; return isFinite(x) ? x : 0; }
function fmtNum(n) { return Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
function parseAt(s) {
  s = String(s || "");
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(s);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], m[4] != null ? +m[4] : 23, m[5] != null ? +m[5] : 59);
}

function lessonsOn(S, d) {
  var p = (S && S.plan) || {}, ed = p.lessonEdits || {}, out = [], L = S && S.lectio;
  if (L && Array.isArray(L.lessons)) L.lessons.forEach(function (x) {
    if (!x) return;
    var e = ed["L:" + x.d + "|" + x.s + "|" + x.sub] || {};
    if (e.deleted || (e.d || x.d) !== d) return;
    out.push({ s: e.s || x.s, e: e.e || x.e, sub: e.sub || x.sub, team: x.team || "",
      topic: e.topic != null ? e.topic : (x.topic || ""), room: x.room || "", status: e.status || x.status || "planned" });
  });
  (Array.isArray(p.extraLessons) ? p.extraLessons : []).forEach(function (x) {
    if (x && x.d === d) out.push({ s: x.s, e: x.e, sub: x.sub, team: "", topic: x.topic || "", room: "", status: x.status || "planned" });
  });
  return out;
}

/* Lessons and planner blocks for one day, in time order. */
function itemsOn(S, d) {
  var out = [];
  lessonsOn(S, d).forEach(function (l) {
    out.push({ type: "lesson", s: l.s, e: l.e, sub: subOf(l.sub), title: subName(l.sub),
      note: [l.topic, l.room].filter(Boolean).join(" · "), kind: "Lesson",
      cancelled: l.status === "cancelled", done: false });
  });
  var blocks = (S && S.plan && Array.isArray(S.plan.blocks)) ? S.plan.blocks : [];
  blocks.forEach(function (b) {
    if (!b || b.d !== d) return;
    out.push({ type: "block", s: b.s, e: b.e, sub: subOf(b.sub), title: String(b.t || "Block"),
      kind: b.k === "proj" ? "Hand-in" : subShort(b.sub), kindRaw: b.k, note: "", cancelled: false, done: !!b.done });
  });
  return out.filter(function (x) { return okTime(x.s) && okTime(x.e); })
    .sort(function (a, b) { return mins(a.s) - mins(b.s) || (a.type === "lesson" ? -1 : 1); });
}

function nowNext(S, at) {
  at = at || new Date();
  var d = ymd(at), m = nowMin(at), items = itemsOn(S, d);
  var live = items.filter(function (x) { return !x.cancelled; });
  var cur = null, next = [];
  live.forEach(function (x) {
    if (mins(x.s) <= m && m < mins(x.e) && !x.done) { if (!cur || mins(x.s) >= mins(cur.s)) cur = x; }
  });
  live.forEach(function (x) { if (mins(x.s) > m && x !== cur) next.push(x); });
  var tomorrow = null;
  if (!next.length) {
    for (var i = 1; i <= 7 && !tomorrow; i++) {
      var k = addDays(d, i), t = itemsOn(S, k).filter(function (x) { return !x.cancelled; })[0];
      if (t) tomorrow = { day: k, item: t, offset: i };
    }
  }
  return { day: d, m: m, items: items, cur: cur, next: next, tomorrow: tomorrow };
}

/* Hand-ins: Lectio's own list plus any to-do with a due date. */
function handins(S, at) {
  at = at || new Date();
  var out = [], seen = {};
  var L = S && S.lectio;
  if (L && Array.isArray(L.tasks)) L.tasks.forEach(function (x) {
    if (!x || x.done || !x.d) return;
    var when = parseAt(x.d); if (!when) return;
    var key = x.d + "|" + x.t; if (seen[key]) return; seen[key] = 1;
    out.push({ at: when, t: String(x.t || ""), s: subOf(x.s), src: "Lectio" });
  });
  (S && Array.isArray(S.tasks) ? S.tasks : []).forEach(function (x) {
    if (!x || x.done || !x.due) return;
    var when = parseAt(x.due); if (!when) return;
    out.push({ at: when, t: String(x.text || ""), s: "gen", src: "To-do" });
  });
  var cutoff = at.getTime() - 36 * 3600e3;
  return out.filter(function (x) { return x.at.getTime() >= cutoff; })
    .sort(function (a, b) { return a.at - b.at; });
}

function countdown(when, at) {
  at = at || new Date();
  var ms = when - at, h = ms / 36e5;
  if (ms <= 0) return { txt: "overdue", cls: "crit" };
  var d = Math.floor(h / 24);
  var txt = d >= 1 ? d + " d " + Math.floor(h % 24) + " h" : Math.floor(h) + " h " + Math.floor((ms / 6e4) % 60) + " m";
  return { txt: txt, cls: h < 48 ? "crit" : h < 168 ? "warn" : "ok" };
}

function milestones(at) {
  at = at || new Date();
  var fut = MILESTONES.map(function (x) { return { at: parseAt(x.d), t: x.t, s: x.s, hot: !!x.hot }; })
    .filter(function (x) { return x.at > at; });
  var pick = fut.slice(0, 2), hot = fut.filter(function (x) { return x.hot; })[0];
  if (hot && pick.indexOf(hot) < 0) pick.push(hot); else if (fut[2]) pick.push(fut[2]);
  return pick.slice(0, 3).map(function (x) {
    var a = new Date(at.getFullYear(), at.getMonth(), at.getDate()), b = new Date(x.at.getFullYear(), x.at.getMonth(), x.at.getDate());
    x.days = Math.round((b - a) / 864e5);
    return x;
  });
}

function nutrition(S, at) {
  var k = ymd(at || new Date()), n = (S && S.nutri) || {};
  var g = n.goals || {}, goals = { kcal: num(g.kcal) || 2250, p: num(g.p) || 180, c: num(g.c) || 220, f: num(g.f) || 70 };
  var list = (n.log && Array.isArray(n.log[k])) ? n.log[k] : [];
  var sum = list.reduce(function (a, x) { a.kcal += num(x.kcal); a.p += num(x.p); a.c += num(x.c); a.f += num(x.f); return a; }, { kcal: 0, p: 0, c: 0, f: 0 });
  return { goals: goals, sum: sum, count: list.length };
}

function dayOf(S, k) { return (S && S.days && S.days[k]) || {}; }

function todos(S, at) {
  var d = dayOf(S, ymd(at || new Date()));
  return (Array.isArray(d.big3) ? d.big3 : []).filter(function (x) { return x && String(x.t || "").trim(); })
    .map(function (x) { return { t: String(x.t).trim(), d: !!x.d, mins: num(x.mins), pri: x.pri || "md" }; });
}

function focus(S, at) {
  var d = dayOf(S, ymd(at || new Date()));
  var goal = num(S && S.focus && S.focus.goal) || 60;
  return { mins: num(d.focus), goal: goal };
}

function habits(S, at) {
  at = at || new Date();
  var today = ymd(at), mon = mondayOf(today), list = (S && Array.isArray(S.habits)) ? S.habits : [];
  return list.filter(function (h) { return h && h.id && h.n; }).map(function (h) {
    var week = [], count = 0;
    for (var i = 0; i < 7; i++) {
      var k = addDays(mon, i), dd = dayOf(S, k), done = !!(dd.habits && dd.habits[h.id] === "done");
      if (done) count++;
      week.push({ k: k, done: done, today: k === today, future: k > today });
    }
    return { n: String(h.n), target: num(h.target) || 7, week: week, count: count };
  });
}

window.CW = {
  SUB: SUB, KIND: KIND, pad: pad, ymd: ymd, addDays: addDays, mins: mins, nowMin: nowMin, dayLabel: dayLabel,
  color: color, subName: subName, subShort: subShort, fmtDur: fmtDur, fmtIn: fmtIn, fmtNum: fmtNum,
  itemsOn: itemsOn, nowNext: nowNext, handins: handins, countdown: countdown, milestones: milestones,
  nutrition: nutrition, todos: todos, focus: focus, habits: habits
};
})();
