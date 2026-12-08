/* Reading Compass's state the way Compass does (index.html, main branch):
   - planner blocks     S.plan.blocks  [{id,t,sub,k,d,s,e,info,src,done}]
   - Lectio lessons     S.lectio.lessons [{d,s,e,sub,team,topic,room,hw,status}]
                        with his edits in S.plan.lessonEdits["L:d|s|sub"] and
                        his own extra lessons in S.plan.extraLessons
   - hand-ins           S.lectio.tasks [{d:"YYYY-MM-DDTHH:MM",t,s,done}] and S.tasks[].due
   - the day            S.days["YYYY-MM-DD"] {big3:[{t,d,mins,pri}], habits:{id:"done"}, focus}
   - habits             S.habits [{id,n,target}]
   - focus sessions     S.focus.log [{d,m,s,t}] (s = a subject id from S.subjects) and S.focus.goal
   - subjects           S.subjects [{id,name,level,c}]
   - past papers        S.papers [{id,sub,ses,year,paper,tz,score,max,mins,date,note}], S.predict
   - revision           S.rev [{id,s,t,box,next,reps}] (Leitner boxes 1-5, reps 0 = never reviewed)
   - milestones         S.ms [{title,date,done,subject}]
   - nutrition          S.nutri {goals:{kcal,p,c,f}, log:{"YYYY-MM-DD":[{n,m,kcal,p,c,f}]}}
   Everything here only reads. */
(function () {
"use strict";

var SUB = {
  ma: ["Maths AA HL", "Maths"], ke: ["Chemistry HL", "Chemistry"], fy: ["Physics SL", "Physics"],
  da: ["Danish B HL", "Danish B"], eo: ["Economics SL", "Economics"], fa: ["Persian A Lit", "Persian A"],
  th: ["TOK", "TOK"], gen: ["General", "General"]
};
var ABBR = { ma: "Ma", ke: "Ch", fy: "Ph", da: "Da", eo: "Ec", fa: "Pe", th: "TOK", gen: "—" };
var KIND = { study: "Study", proj: "Hand-in", hw: "Homework" };

/* The fixed dates Compass itself counts down to (DEADLINES / BANDS in index.html). */
var MILESTONES = [
  { d: "2027-02-01T12:00", t: "Danish oral", s: "da" },
  { d: "2027-02-28T12:00", t: "TOK essay", s: "th" },
  { d: "2027-03-07T12:00", t: "Chemistry IA", s: "ke" },
  { d: "2027-04-23T09:00", t: "IB exams", s: "gen", hot: 1 },
  { d: "2027-07-05T12:00", t: "Results", s: "gen" }
];
var BREAKS = [
  { a: "2026-10-12", b: "2026-10-18", t: "Autumn break" },
  { a: "2026-12-18", b: "2027-01-03", t: "Christmas" },
  { a: "2027-02-15", b: "2027-02-21", t: "Winter break" },
  { a: "2027-04-23", b: "2027-05-19", t: "Exams", ex: 1 }
];
var DP_START = "2025-08-11T08:00", EXAMS = "2027-04-23T09:00";

function pad(n) { return (n < 10 ? "0" : "") + n; }
function ymd(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function dateOf(k) { var p = String(k).split("-"); return new Date(+p[0], +p[1] - 1, +p[2], 12); }
function addDays(k, n) { var d = dateOf(k); d.setDate(d.getDate() + n); return ymd(d); }
function mins(t) { var p = String(t || "").split(":"); return (+p[0]) * 60 + (+p[1] || 0); }
function nowMin(d) { d = d || new Date(); return d.getHours() * 60 + d.getMinutes(); }
function okTime(t) { return /^\d{1,2}:\d{2}$/.test(String(t || "")); }
function mondayOf(k) { var d = dateOf(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); }
function dayLabel(k) { return dateOf(k).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); }
function isoWeek(k) {
  var d = dateOf(k); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  var w1 = new Date(d.getFullYear(), 0, 4, 12);
  return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}
function daysBetween(a, b) { return Math.round((dateOf(b) - dateOf(a)) / 864e5); }
function subOf(s) { return SUB[s] ? s : "gen"; }
function color(s) { return "var(--" + subOf(s) + ")"; }
function subName(s) { return SUB[subOf(s)][0]; }
function subShort(s) { return SUB[subOf(s)][1]; }
function abbr(s) { return ABBR[subOf(s)]; }
function fmtDur(m) { m = Math.max(0, Math.round(m)); if (m < 60) return m + " min"; var h = Math.floor(m / 60), r = m % 60; return r ? h + " h " + r + " min" : h + " h"; }
function fmtHM(m) { m = Math.max(0, Math.round(m)); if (m < 60) return m + "m"; var h = Math.floor(m / 60), r = m % 60; return r ? h + "h " + pad(r) + "m" : h + "h"; }
function fmtIn(m) { m = Math.max(0, Math.round(m)); if (m < 60) return m + " min"; var h = Math.floor(m / 60), r = m % 60; return r ? h + " h " + pad(r) + " m" : h + " h"; }
function num(v) { var x = +v; return isFinite(x) ? x : 0; }
function fmtNum(n) { return Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
function parseAt(s) {
  s = String(s || "");
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(s);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], m[4] != null ? +m[4] : 23, m[5] != null ? +m[5] : 59);
}

/* Compass's own subjects (su1, su2, …) mapped to the short codes the planner uses. */
function codeOfName(name) {
  var t = " " + String(name || "").toLowerCase() + " ";
  if (/\btok\b|theory of/.test(t)) return "th";
  if (/math|\bmat/.test(t)) return "ma";
  if (/chem|kemi/.test(t)) return "ke";
  if (/phys|fysik/.test(t)) return "fy";
  if (/danish|dansk/.test(t)) return "da";
  if (/econ|øk|oek/.test(t)) return "eo";
  if (/pers|farsi/.test(t)) return "fa";
  return "gen";
}
function subjects(S) {
  var list = (S && Array.isArray(S.subjects)) ? S.subjects : [];
  return list.filter(function (x) { return x && x.id; }).map(function (x) {
    return { id: x.id, name: String(x.name || "Subject"), code: codeOfName(x.name) };
  });
}
function codeOf(S, id) {
  if (SUB[id]) return id;
  var su = subjects(S).filter(function (x) { return x.id === id; })[0];
  return su ? su.code : "gen";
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
    out.push({ type: "lesson", s: l.s, e: l.e, sub: subOf(l.sub), title: subName(l.sub), short: subShort(l.sub),
      topic: l.topic || "", room: l.room || "", note: [l.topic, l.room].filter(Boolean).join(" · "), kind: "Lesson",
      cancelled: l.status === "cancelled", changed: l.status === "changed", done: false });
  });
  var blocks = (S && S.plan && Array.isArray(S.plan.blocks)) ? S.plan.blocks : [];
  blocks.forEach(function (b) {
    if (!b || b.d !== d) return;
    out.push({ type: "block", s: b.s, e: b.e, sub: subOf(b.sub), title: String(b.t || "Block"), short: subShort(b.sub),
      kind: b.k === "proj" ? "Hand-in" : b.k === "hw" ? "Homework" : "Study", kindRaw: b.k, note: "", topic: "", room: "",
      cancelled: false, done: !!b.done });
  });
  return out.filter(function (x) { return okTime(x.s) && okTime(x.e) && mins(x.e) > mins(x.s); })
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
      var k = addDays(d, i), list = itemsOn(S, k).filter(function (x) { return !x.cancelled; });
      if (list.length) tomorrow = { day: k, item: list[0], items: list, offset: i };
    }
  }
  return { day: d, m: m, items: items, live: live, cur: cur, next: next, tomorrow: tomorrow };
}

/* ── focus sessions ─────────────────────────────────────────────────── */
function focusByDay(S) {
  var log = (S && S.focus && Array.isArray(S.focus.log)) ? S.focus.log : [], out = {};
  log.forEach(function (x) {
    if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.d || ""))) return;
    var m = num(x.m); if (m <= 0) return;
    var o = out[x.d] || (out[x.d] = { m: 0, subs: {} }), c = codeOf(S, x.s);
    o.m += m; o.subs[c] = (o.subs[c] || 0) + m;
  });
  return out;
}
function focusGoal(S) { return num(S && S.focus && S.focus.goal) || 120; }

/* Minutes studied today: the focus log, or the day's own counter if that is higher. */
function studiedOn(S, k, byDay) {
  byDay = byDay || focusByDay(S);
  var a = byDay[k] ? byDay[k].m : 0, b = num(dayOf(S, k).focus);
  return Math.max(a, b);
}

function study(S, at) {
  at = at || new Date();
  var byDay = focusByDay(S), today = ymd(at), mon = mondayOf(today), lastMon = addDays(mon, -7);
  /* Against last week fairly: whole days before today's weekday on both sides,
     and today itself only once the evening is here. */
  var idx = daysBetween(mon, today), upto = nowMin(at) >= 20 * 60 ? idx : idx - 1;
  var week = [], total = 0, last = 0, thisCmp = 0, lastSame = 0;
  for (var i = 0; i < 7; i++) {
    var k = addDays(mon, i), m = studiedOn(S, k, byDay), lk = addDays(lastMon, i), lm = studiedOn(S, lk, byDay);
    week.push({ k: k, m: m, today: k === today, future: k > today });
    total += m; last += lm;
    if (i <= upto) { thisCmp += m; lastSame += lm; }
  }
  /* Streak: days in a row with a focus session, counting today only once it has one. */
  var streak = 0, k2 = today;
  if (!studiedOn(S, k2, byDay)) k2 = addDays(k2, -1);
  while (studiedOn(S, k2, byDay) > 0 && streak < 999) { streak++; k2 = addDays(k2, -1); }
  var best = 0;
  Object.keys(byDay).forEach(function (k) { if (byDay[k].m > best) best = byDay[k].m; });
  var subs = {};
  week.forEach(function (d) { var o = byDay[d.k]; if (o) Object.keys(o.subs).forEach(function (c) { subs[c] = (subs[c] || 0) + o.subs[c]; }); });
  return { week: week, total: total, lastWeek: last, lastSame: lastSame,
    delta: upto >= 0 && lastSame >= 30 ? Math.round((thisCmp - lastSame) / lastSame * 100) : null,
    today: studiedOn(S, today, byDay), goal: focusGoal(S), streak: streak, best: best, subs: subs, byDay: byDay,
    any: Object.keys(byDay).length > 0 };
}

/* Weeks of daily study minutes for the heatmap, oldest first, ending this week. */
function heat(S, at, weeks) {
  at = at || new Date();
  var byDay = focusByDay(S), today = ymd(at), start = addDays(mondayOf(today), -7 * (weeks - 1)), out = [];
  for (var w = 0; w < weeks; w++) {
    var col = [];
    for (var i = 0; i < 7; i++) {
      var k = addDays(start, w * 7 + i);
      col.push({ k: k, m: k > today ? 0 : studiedOn(S, k, byDay), today: k === today, future: k > today });
    }
    out.push(col);
  }
  return out;
}

/* ── the week ───────────────────────────────────────────────────────── */
function week(S, at) {
  at = at || new Date();
  var today = ymd(at), mon = mondayOf(today), byDay = focusByDay(S), due = handins(S, at, true), days = [];
  for (var i = 0; i < 7; i++) {
    var k = addDays(mon, i), items = itemsOn(S, k);
    days.push({ k: k, items: items, today: k === today, past: k < today,
      studied: studiedOn(S, k, byDay),
      lessons: items.filter(function (x) { return x.type === "lesson" && !x.cancelled; }).length,
      blocks: items.filter(function (x) { return x.type === "block"; }),
      due: due.filter(function (x) { return ymd(x.at) === k; }) });
  }
  return { mon: mon, sun: addDays(mon, 6), week: isoWeek(mon), days: days };
}

/* Hand-ins: Lectio's own list plus any to-do with a due date. */
function handins(S, at, all) {
  at = at || new Date();
  var out = [], seen = {};
  var L = S && S.lectio;
  if (L && Array.isArray(L.tasks)) L.tasks.forEach(function (x) {
    if (!x || (x.done && !all) || !x.d) return;
    var when = parseAt(x.d); if (!when) return;
    var key = x.d + "|" + x.t; if (seen[key]) return; seen[key] = 1;
    out.push({ at: when, t: String(x.t || "").replace(/^[^:]{0,24}:\s*/, ""), full: String(x.t || ""), s: subOf(x.s), src: "Lectio", done: !!x.done });
  });
  (S && Array.isArray(S.tasks) ? S.tasks : []).forEach(function (x) {
    if (!x || (x.done && !all) || !x.due) return;
    var when = parseAt(x.due); if (!when) return;
    out.push({ at: when, t: String(x.text || ""), full: String(x.text || ""), s: "gen", src: "To-do", done: !!x.done });
  });
  var cutoff = at.getTime() - 36 * 3600e3;
  return out.filter(function (x) { return all || x.at.getTime() >= cutoff; })
    .sort(function (a, b) { return a.at - b.at; });
}

function countdown(when, at) {
  at = at || new Date();
  var ms = when - at, h = ms / 36e5;
  if (ms <= 0) return { txt: "overdue", cls: "crit" };
  var d = Math.floor(h / 24);
  var txt = d >= 1 ? d + "d " + Math.floor(h % 24) + "h" : Math.floor(h) + "h " + Math.floor((ms / 6e4) % 60) + "m";
  return { txt: txt, cls: h < 48 ? "crit" : h < 168 ? "warn" : "ok" };
}

function milestones(S, at) {
  at = at || new Date();
  var list = MILESTONES.map(function (x) { return { at: parseAt(x.d), t: x.t, s: x.s, hot: !!x.hot }; });
  (S && Array.isArray(S.ms) ? S.ms : []).forEach(function (m) {
    if (!m || m.done || !m.date) return;
    var when = parseAt(m.date); if (!when) return;
    list.push({ at: when, t: String(m.title || "Milestone"), s: codeOfName(m.subject), hot: false });
  });
  var today = ymd(at);
  return list.filter(function (x) { return x.at && x.at > at; })
    .sort(function (a, b) { return a.at - b.at; })
    .map(function (x) { x.days = daysBetween(today, ymd(x.at)); return x; });
}

/* The road to the exams: from today to the end of the exam session. */
function road(S, at) {
  at = at || new Date();
  var today = ymd(at), exam = parseAt(EXAMS), start = parseAt(DP_START);
  var end = "2027-05-19";
  var span = Math.max(1, daysBetween(today, end));
  var pos = function (k) { return Math.max(0, Math.min(1, daysBetween(today, k) / span)); };
  var ms = milestones(S, at).filter(function (x) { return ymd(x.at) <= end; })
    .map(function (x) { return { t: x.t, s: x.s, k: ymd(x.at), x: pos(ymd(x.at)), days: x.days, hot: x.hot }; });
  var breaks = BREAKS.filter(function (b) { return b.b >= today && b.a <= end; })
    .map(function (b) { var a = b.a < today ? today : b.a; return { t: b.t, a: a, b: b.b, x1: pos(a), x2: pos(b.b), ex: !!b.ex, days: daysBetween(today, a) }; });
  var due = handins(S, at).filter(function (x) { return ymd(x.at) <= end; })
    .map(function (x) { return { t: x.t, s: x.s, x: pos(ymd(x.at)), k: ymd(x.at) }; });
  var months = [], d = dateOf(today); d.setDate(1);
  for (var i = 0; i < 8; i++) {
    var mk = ymd(new Date(d.getFullYear(), d.getMonth() + i, 1, 12));
    if (mk > end) break;
    months.push({ k: mk, x: pos(mk < today ? today : mk), label: dateOf(mk).toLocaleDateString("en-GB", { month: "short" }) });
  }
  var left = Math.max(0, Math.ceil((exam - at) / 864e5));
  var done = Math.max(0, Math.min(100, Math.round((at - start) / (exam - start) * 100)));
  return { today: today, end: end, left: left, done: done, ms: ms, breaks: breaks, due: due, months: months };
}

/* ── past papers ─────────────────────────────────────────────────────── */
var BOUND = [[7, 72], [6, 60], [5, 48], [4, 37], [3, 26], [2, 14]];
function pct(p) { return p && p.max > 0 ? Math.round(p.score / p.max * 100) : null; }
function gradeOf(pc) { if (pc == null) return null; for (var i = 0; i < BOUND.length; i++) if (pc >= BOUND[i][1]) return BOUND[i][0]; return 1; }
var CORE = { A: { A: 3, B: 3, C: 2, D: 2 }, B: { A: 3, B: 2, C: 2, D: 1 }, C: { A: 2, B: 2, C: 1, D: 0 }, D: { A: 2, B: 1, C: 0, D: 0 } };

function papers(S) {
  var all = (S && Array.isArray(S.papers)) ? S.papers.filter(function (p) { return p && pct(p) != null; }) : [];
  var P = (S && S.predict && typeof S.predict === "object") ? S.predict : {}, man = P.manual || {};
  var sum = 0, known = 0;
  var subs = subjects(S).map(function (su) {
    var L = all.filter(function (p) { return p.sub === su.id; }).sort(function (a, b) { return (a.date || "") < (b.date || "") ? -1 : 1; });
    var last5 = L.slice(-5), avg = last5.length ? Math.round(last5.reduce(function (a, p) { return a + pct(p); }, 0) / last5.length) : null;
    var auto = gradeOf(avg), g = man[su.id] ? +man[su.id] : auto;
    if (g) { sum += g; known++; }
    return { id: su.id, code: su.code, name: su.name, n: L.length, avg: avg, last: L.length ? pct(L[L.length - 1]) : null,
      grade: g, manual: !!man[su.id], trend: L.slice(-8).map(pct) };
  });
  var core = (P.tok && P.ee && CORE[P.tok] && CORE[P.tok][P.ee] != null) ? CORE[P.tok][P.ee] : null;
  var latest = all.slice().sort(function (a, b) { return (b.date || "") < (a.date || "") ? -1 : 1; })[0] || null;
  if (latest) latest = { name: (subjects(S).filter(function (x) { return x.id === latest.sub; })[0] || { name: "Subject" }).name,
    code: codeOf(S, latest.sub), ses: latest.ses, year: latest.year, paper: latest.paper, pct: pct(latest), date: latest.date };
  return { n: all.length, subs: subs, total: sum + (core || 0), complete: subs.length > 0 && known === subs.length,
    known: known, core: core, latest: latest,
    avg: all.length ? Math.round(all.reduce(function (a, p) { return a + pct(p); }, 0) / all.length) : null };
}

/* ── revision (Leitner boxes, as Compass runs them) ─────────────────── */
function revision(S, at) {
  at = at || new Date();
  var today = ymd(at), R = (S && Array.isArray(S.rev)) ? S.rev.filter(function (r) { return r && r.t; }) : [];
  var isDue = function (r) { return r.reps > 0 && (!r.next || r.next <= today); };
  var tally = [0, 0, 0, 0, 0, 0];
  R.forEach(function (r) { tally[r.reps ? Math.max(1, Math.min(5, r.box || 1)) : 0]++; });
  var due = R.filter(isDue).sort(function (a, b) { return (a.box - b.box) || ((a.next || "") < (b.next || "") ? -1 : 1); });
  /* Deal round-robin across subjects, like Compass's queue. */
  var by = {}, order = [];
  due.forEach(function (r) { if (!by[r.s]) { by[r.s] = []; order.push(r.s); } by[r.s].push(r); });
  var queue = [], i = 0, added = true;
  while (added) { added = false; order.forEach(function (s) { if (i < by[s].length) { queue.push(by[s][i]); added = true; } }); i++; }
  var started = R.filter(function (r) { return r.reps > 0; });
  var solid = started.filter(function (r) { return r.box >= 4; }).length;
  var forecast = [];
  for (var d = 0; d < 7; d++) {
    var k = addDays(today, d);
    forecast.push({ k: k, n: R.filter(function (r) { return r.reps > 0 && (d === 0 ? (!r.next || r.next <= k) : r.next === k); }).length });
  }
  var subs = subjects(S).map(function (su) {
    var mine = R.filter(function (r) { return r.s === su.id; });
    return { code: su.code, name: su.name, total: mine.length, started: mine.filter(function (r) { return r.reps > 0; }).length,
      due: mine.filter(isDue).length, solid: mine.filter(function (r) { return r.reps > 0 && r.box >= 4; }).length };
  }).filter(function (x) { return x.total > 0; });
  var fresh = R.filter(function (r) { return !r.reps; });
  return {
    total: R.length, started: started.length, fresh: fresh.length, tally: tally,
    mastery: started.length ? Math.round(solid / started.length * 100) : 0,
    due: queue.map(function (r) { return { t: String(r.t), code: codeOf(S, r.s), box: r.box || 1 }; }),
    suggest: (function () {
      var bs = {}, ord = [], out = [];
      fresh.forEach(function (r) { if (!bs[r.s]) { bs[r.s] = []; ord.push(r.s); } bs[r.s].push(r); });
      for (var j = 0; out.length < 4 && j < 50; j++) ord.forEach(function (s) { if (bs[s][j] && out.length < 4) out.push({ t: String(bs[s][j].t), code: codeOf(S, s) }); });
      return out;
    })(),
    forecast: forecast, subs: subs
  };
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

function habits(S, at) {
  at = at || new Date();
  var today = ymd(at), mon = mondayOf(today), list = (S && Array.isArray(S.habits)) ? S.habits : [];
  return list.filter(function (h) { return h && h.id && h.n; }).map(function (h) {
    var wk = [], count = 0;
    for (var i = 0; i < 7; i++) {
      var k = addDays(mon, i), dd = dayOf(S, k), done = !!(dd.habits && dd.habits[h.id] === "done");
      if (done) count++;
      wk.push({ k: k, done: done, today: k === today, future: k > today });
    }
    return { n: String(h.n), target: num(h.target) || 7, week: wk, count: count };
  });
}

/* ── syllabus (the Notion link in Compass keeps S.notion.syl) ────────── */
var SYL_ORDER = ["ma", "fy", "ke", "eo"];
function sylLabel(c) {
  var cc = String(c.c || "").trim();
  if (!cc || /^ch\.?\s*\d+$/i.test(cc) || String(c.t).toLowerCase().indexOf(cc.toLowerCase()) === 0) return String(c.t);
  return cc + " " + c.t;
}
function syllabus(S) {
  var syl = (S && S.notion && S.notion.syl) || {};
  var subs = SYL_ORDER.filter(function (k) { return syl[k] && Array.isArray(syl[k].ch) && syl[k].ch.length; }).map(function (k) {
    var t = 0, d = 0, prog = 0, ip = [], rev = 0, weak = 0, next = null;
    syl[k].ch.forEach(function (c) {
      var secs = Array.isArray(c.s) ? c.s : [], tot = secs.length || 1, st = String(c.st || "");
      var dn = st === "Done" ? tot : secs.length ? secs.filter(function (x) { return x && x.d; }).length : (c.d ? 1 : 0);
      t += tot; d += dn;
      if (/progress/i.test(st)) { ip.push(c); prog += tot - dn; }
      else if (/revis/i.test(st)) rev++;
      else if (!next && /to ?do/i.test(st)) next = c;
      secs.forEach(function (x) { if (x && x.cf === "Weak") weak++; });
    });
    return { code: k, pct: t ? Math.round(d / t * 100) : 0, done: d, total: t, prog: t ? prog / t : 0,
      now: ip.length ? sylLabel(ip[0]) : null, more: Math.max(0, ip.length - 1), rev: rev, weak: weak, next: next ? sylLabel(next) : null };
  });
  var T = 0, D = 0; subs.forEach(function (s) { T += s.total; D += s.done; });
  return { has: subs.length > 0, subs: subs, pct: T ? Math.round(D / T * 100) : 0, done: D, total: T };
}

window.CW = {
  SUB: SUB, KIND: KIND, pad: pad, ymd: ymd, dateOf: dateOf, addDays: addDays, mins: mins, nowMin: nowMin,
  dayLabel: dayLabel, isoWeek: isoWeek, mondayOf: mondayOf, daysBetween: daysBetween,
  color: color, subName: subName, subShort: subShort, abbr: abbr, subOf: subOf,
  fmtDur: fmtDur, fmtHM: fmtHM, fmtIn: fmtIn, fmtNum: fmtNum,
  itemsOn: itemsOn, nowNext: nowNext, handins: handins, countdown: countdown, milestones: milestones,
  study: study, heat: heat, week: week, road: road, papers: papers, revision: revision,
  nutrition: nutrition, todos: todos, habits: habits, syllabus: syllabus
};
})();
