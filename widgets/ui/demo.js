/* Sample data in Compass's own shape, used until the widgets are connected to
   the worker, so they look alive from the first second. Dates are relative to
   today, and the "random" parts come from a fixed seed so it looks the same
   every time. */
(function () {
"use strict";
var ymd = CW.ymd, add = CW.addDays;

function rng(seed) { return function () { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }

window.demoState = function (at) {
  at = at || new Date();
  var t = ymd(at), mon = CW.mondayOf(t), r = rng(7);
  var SUBJ = [
    { id: "su1", name: "Maths AA HL", level: "HL", c: "--d1" }, { id: "su2", name: "Physics SL", level: "SL", c: "--d2" },
    { id: "su3", name: "Chemistry HL", level: "HL", c: "--d3" }, { id: "su4", name: "Danish B HL", level: "HL", c: "--d4" },
    { id: "su5", name: "Economics SL", level: "SL", c: "--d5" }, { id: "su6", name: "Persian A Lit SL", level: "SL", c: "--d6" }
  ];

  /* Six months of focus sessions, busier lately and quieter at weekends. */
  var log = [];
  for (var back = 182; back >= 0; back--) {
    var k = add(t, -back), wd = (CW.dateOf(k).getDay() + 6) % 7, busy = 0.35 + 0.5 * (1 - back / 182);
    if (wd > 4) busy *= 0.55;
    var n = r() < busy ? 1 + Math.floor(r() * 3) : 0;
    if (back === 0) n = 2;
    for (var i = 0; i < n; i++) log.push({ d: k, m: [25, 30, 45, 50, 60, 75, 90][Math.floor(r() * 7)], s: SUBJ[Math.floor(r() * 6)].id, t: "Focus" });
  }

  /* A timetable for the whole week, and study blocks around it. */
  var TT = [
    [["08:00", "09:35", "ma", "Vectors"], ["09:50", "11:25", "ke", "Reactivity 3.1"], ["11:55", "13:30", "fy", "D.3 Motion in fields"], ["13:40", "15:15", "da", "Oplæg"]],
    [["09:50", "11:25", "ma", "Planes"], ["13:40", "15:15", "fy", ""]],
    [["08:00", "09:35", "da", "Digte"], ["09:50", "11:25", "ke", "Reactivity 3.1"], ["11:55", "13:30", "eo", "Short test"]],
    [["08:00", "09:35", "ma", "Angles between planes"], ["09:50", "11:25", "th", ""], ["11:55", "13:30", "fy", ""]],
    [["09:50", "11:25", "da", "Opsummering"], ["11:55", "13:30", "eo", ""], ["13:40", "15:15", "ke", "Reactivity 3.1"]]
  ];
  var lessons = [];
  TT.forEach(function (day, i) { day.forEach(function (l) { lessons.push({ d: add(mon, i), s: l[0], e: l[1], sub: l[2], team: "", topic: l[3], room: ["112", "061", "017", "139"][lessons.length % 4] }); }); });
  var B = [
    [0, "15:45", "16:35", "ke", "study", "R3.1 Brønsted–Lowry practice"], [0, "17:00", "17:50", "fy", "study", "D.3 Moving charge in a B-field"],
    [0, "19:30", "20:30", "ma", "proj", "Vectors problem set"], [0, "21:00", "21:30", "gen", "study", "Shutdown + pack for tomorrow"],
    [1, "16:00", "16:50", "fa", "study", "Antigone: notes pp. 1–20"], [1, "17:15", "18:15", "eo", "study", "Commentary 3 draft"],
    [2, "15:30", "16:30", "ma", "study", "Planes: past-paper questions"], [2, "18:00", "18:45", "da", "study", "Paper 1 timed text"],
    [3, "16:00", "17:00", "ke", "study", "R3.1 pH calculations"], [3, "19:00", "19:50", "fy", "study", "Fields recap"],
    [4, "16:00", "16:45", "th", "study", "TOK essay outline"], [5, "10:00", "11:30", "ma", "study", "Paper 2 (timed)"],
    [6, "11:00", "12:00", "eo", "study", "Weekly review + plan"]
  ];
  var blocks = B.map(function (b, i) {
    var d = add(mon, b[0]);
    return { id: "d" + i, d: d, s: b[1], e: b[2], sub: b[3], k: b[4], t: b[5], done: d < t || (d === t && CW.mins(b[2]) <= CW.nowMin(at)) };
  });

  var days = {};
  var pattern = { h1: [1, 1, 0, 1, 1, 0, 1], h2: [1, 1, 1, 1, 0, 1, 1], h3: [1, 0, 0, 1, 0, 0, 0], h4: [1, 1, 0, 1, 1, 0, 0], h5: [0, 1, 1, 0, 1, 0, 0], h6: [1, 0, 0, 1, 0, 0, 0], h7: [0, 0, 1, 0, 0, 1, 0] };
  for (var j = 0; j < 7; j++) {
    var dk = add(mon, j); if (dk > t) break;
    var hb = {}; Object.keys(pattern).forEach(function (h) { if (pattern[h][j] && (dk < t || j % 2 === 0)) hb[h] = "done"; });
    days[dk] = { big3: [], habits: hb };
  }
  days[t] = days[t] || { habits: {} };
  days[t].big3 = [
    { t: "Finish the R3.1 lab write-up", d: true, mins: 45, pri: "hi" },
    { t: "Message the group about the hand-in split", d: true, mins: 15, pri: "md" },
    { t: "Danish Paper 1: one timed text", d: false, mins: 60, pri: "hi" },
    { t: "Pack the gym bag", d: false, mins: 10, pri: "lo" }
  ];

  /* Revision: a third of the topics started, a few due. */
  var TOP = {
    su1: ["Complex numbers", "Vectors: planes", "Integration by parts", "Probability distributions", "Proof by induction", "Differential equations", "Binomial theorem", "Trig identities"],
    su2: ["A.1 Kinematics", "A.2 Forces", "B.1 Thermal energy", "D.3 Motion in fields", "C.1 SHM", "E.1 Structure of the atom"],
    su3: ["R3.1 Proton transfer", "S2.2 Covalent model", "R2.2 Rates", "S1.4 Counting particles", "R1.1 Enthalpy", "S3.2 Functional groups"],
    su4: ["Læserbrev", "Debatindlæg", "Grammatik: ledsætninger"],
    su5: ["Elasticities", "Market failure", "Exchange rates", "Fiscal policy"],
    su6: ["Antigone", "Literary devices"]
  };
  var rev = [], n2 = 0;
  Object.keys(TOP).forEach(function (s) {
    TOP[s].forEach(function (name) {
      var started = r() < 0.55, box = started ? 1 + Math.floor(r() * 5) : 1;
      var off = started ? Math.floor(r() * 9) - 2 : 0;
      rev.push({ id: "r" + (n2++), s: s, t: name, box: box, reps: started ? 1 + Math.floor(r() * 4) : 0, next: started ? add(t, off) : null });
    });
  });

  /* A few past papers, so the grade estimates have something to show. */
  var papers = [], P = [["su1", 61, 110], ["su1", 70, 110], ["su1", 76, 110], ["su2", 31, 45], ["su2", 29, 45], ["su3", 58, 90], ["su3", 66, 90], ["su4", 21, 30], ["su5", 47, 75]];
  P.forEach(function (p, i) { papers.push({ id: "p" + i, sub: p[0], ses: i % 2 ? "Nov" : "May", year: 2019 + (i % 5), paper: String(1 + (i % 2)), score: p[1], max: p[2], date: add(t, -40 + i * 4) }); });

  return {
    subjects: SUBJ,
    lectio: {
      from: mon, to: add(mon, 27),
      lessons: lessons,
      tasks: [
        { d: add(t, 1) + "T09:50", t: "3i daBHL: læserbrev om bæredygtighed", s: "da" },
        { d: add(t, 3) + "T09:00", t: "3i maHL AA: vectors hand-in", s: "ma" },
        { d: add(t, 9) + "T11:55", t: "3i keHL: R3.1 lab report", s: "ke" },
        { d: add(t, 23) + "T23:59", t: "3i eøSL: Commentary 3 draft", s: "eo" }
      ]
    },
    plan: { v: 1, lessonEdits: {}, extraLessons: [], blocks: blocks },
    days: days,
    habits: [
      { id: "h1", n: "Fixed wake time, no snooze", target: 7 }, { id: "h2", n: "Daylight within 30 min", target: 7 },
      { id: "h3", n: "Moved 20+ minutes", target: 4 }, { id: "h4", n: "One deep block, phone away", target: 5 },
      { id: "h5", n: "Shutdown ritual done", target: 6 }, { id: "h6", n: "Screens dimmed before bed", target: 5 },
      { id: "h7", n: "Something that isn't school", target: 3 }
    ],
    focus: { goal: 120, log: log },
    notion: { syl: (function () {
      function ch(c, t, st, n, d, weak) { var s = []; for (var i = 0; i < n; i++) s.push({ id: c + i, t: t + " " + (i + 1), d: i < d, cf: i < weak ? "Weak" : null }); return { id: c, t: t, c: c, st: st, s: s }; }
      return {
        ma: { n: "Maths AA HL", ch: [ch("Ch 1", "Algebra and function basics", "Done", 5, 5, 0), ch("Ch 2", "Functions", "Done", 6, 6, 0), ch("Ch 12", "Differential calculus 1", "Revision Pending", 6, 2, 1), ch("Ch 14", "Integral calculus 1", "In progress", 8, 3, 2), ch("Ch 15", "Probability distributions", "To Do", 5, 0, 0)] },
        fy: { n: "Physics SL", ch: [ch("A.1", "Kinematics", "Done", 4, 4, 0), ch("C.4", "Standing waves", "In progress", 5, 2, 1), ch("D.2", "Electric and magnetic fields", "To Do", 6, 0, 0), ch("D.3", "Motion in EM fields", "To Do", 5, 0, 0)] },
        ke: { n: "Chemistry HL", ch: [ch("R1.1", "Measuring enthalpy changes", "Done", 3, 3, 0), ch("R2.1", "How much?", "In progress", 5, 4, 0), ch("R2.2", "How fast?", "To Do", 9, 0, 0), ch("S2.2", "The covalent model", "Revision Pending", 8, 5, 3)] },
        eo: { n: "Economics SL", ch: [ch("1.1", "What is economics?", "Done", 4, 4, 0), ch("4.1", "Benefits of international trade", "In progress", 6, 1, 0), ch("4.2", "Types of trade protection", "To Do", 7, 0, 0)] }
      };
    })() },
    rev: rev, papers: papers, predict: { manual: { su6: "6" }, tok: "B", ee: "B" }, ms: [],
    tasks: [],
    nutri: {
      goals: { kcal: 2250, p: 180, c: 220, f: 70 },
      log: (function () { var o = {}; o[t] = [
        { n: "Oats 80 g", m: "b", kcal: 300, p: 10, c: 54, f: 6 }, { n: "Chicken rice bowl", m: "l", kcal: 650, p: 55, c: 70, f: 14 },
        { n: "Skyr 400 g", m: "s", kcal: 249, p: 44, c: 16, f: 1 }, { n: "Salmon, potatoes", m: "d", kcal: 720, p: 45, c: 60, f: 30 }
      ]; return o; })()
    }
  };
};
})();
