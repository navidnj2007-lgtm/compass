/* Sample data in Compass's own shape, used until the widgets are connected to
   the worker, so they look alive from the first second. Dates are relative to
   today. */
(function () {
"use strict";
var ymd = CW.ymd, add = CW.addDays;

window.demoState = function () {
  var t = ymd(new Date()), mon = (function () { var d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); })();
  var days = {};
  var pattern = { h1: [1, 1, 0, 1, 1, 0, 1], h2: [1, 1, 1, 1, 0, 1, 1], h3: [1, 0, 0, 1, 0, 0, 0], h4: [1, 1, 0, 1, 1, 0, 0], h5: [0, 1, 1, 0, 1, 0, 0], h6: [1, 0, 0, 1, 0, 0, 0], h7: [0, 0, 1, 0, 0, 1, 0] };
  for (var i = 0; i < 7; i++) {
    var k = add(mon, i); if (k > t) break;
    var hb = {}; Object.keys(pattern).forEach(function (h) { if (pattern[h][i]) hb[h] = "done"; });
    days[k] = { big3: [], habits: hb, focus: 60 + i * 10 };
  }
  days[t] = days[t] || { habits: {} };
  days[t].focus = 85;
  days[t].big3 = [
    { t: "Finish the R2.2 lab write-up", d: true, mins: 45, pri: "hi" },
    { t: "Message the group about the hand-in split", d: true, mins: 15, pri: "md" },
    { t: "Danish Paper 1: one timed text", d: false, mins: 60, pri: "hi" },
    { t: "Pack the gym bag", d: false, mins: 10, pri: "lo" }
  ];
  return {
    lectio: {
      from: add(t, -3), to: add(t, 10),
      lessons: [
        { d: t, s: "08:00", e: "09:35", sub: "ma", team: "MA HL", topic: "Probability distributions", room: "B12" },
        { d: t, s: "09:50", e: "11:25", sub: "ke", team: "KE HL", topic: "Reactivity 2.2", room: "Lab 2" },
        { d: t, s: "11:55", e: "13:30", sub: "fy", team: "FY SL", topic: "D.3 Motion in fields", room: "F1" },
        { d: t, s: "13:40", e: "15:15", sub: "da", team: "DA HL", topic: "Hvidstengruppen", room: "A3" },
        { d: add(t, 1), s: "08:00", e: "09:35", sub: "eo", team: "ØK SL", topic: "International trade", room: "C2" }
      ],
      tasks: [
        { d: add(t, 1) + "T09:50", t: "Danish: læserbrev om bæredygtighed", s: "da" },
        { d: add(t, 3) + "T09:00", t: "Integration hand-in (individual)", s: "ma" },
        { d: add(t, 6) + "T11:55", t: "Chemistry: R2.2 lab report", s: "ke" },
        { d: add(t, 11) + "T23:59", t: "Economics: Commentary 3 draft", s: "eo" }
      ]
    },
    plan: {
      v: 1, lessonEdits: {}, extraLessons: [],
      blocks: [
        { id: "d1", d: t, s: "15:45", e: "16:35", sub: "ke", k: "study", t: "R2.2.4–8 Activation energy & catalysts", done: true },
        { id: "d2", d: t, s: "17:00", e: "17:50", sub: "fy", k: "study", t: "D.3 Moving charge in a B-field", done: false },
        { id: "d3", d: t, s: "18:00", e: "18:30", sub: "da", k: "study", t: "Danish vocabulary + grammar", done: false },
        { id: "d4", d: t, s: "19:30", e: "20:30", sub: "ma", k: "proj", t: "Individual hand-in: part 2", done: false },
        { id: "d5", d: t, s: "21:00", e: "21:30", sub: "gen", k: "study", t: "Shutdown + pack for tomorrow", done: false },
        { id: "d6", d: add(t, 1), s: "16:00", e: "16:50", sub: "fa", k: "study", t: "Antigone: notes on pp. 1–20", done: false }
      ]
    },
    days: days,
    habits: [
      { id: "h1", n: "Fixed wake time, no snooze", target: 7 },
      { id: "h2", n: "Daylight within 30 min", target: 7 },
      { id: "h3", n: "Moved 20+ minutes", target: 4 },
      { id: "h4", n: "One deep block, phone away", target: 5 },
      { id: "h5", n: "Shutdown ritual done", target: 6 },
      { id: "h6", n: "Screens dimmed before bed", target: 5 },
      { id: "h7", n: "Something that isn't school", target: 3 }
    ],
    focus: { goal: 120 },
    tasks: [],
    nutri: {
      goals: { kcal: 2250, p: 180, c: 220, f: 70 },
      log: (function () { var o = {}; o[t] = [
        { n: "Oats 80 g", m: "b", kcal: 300, p: 10, c: 54, f: 6 },
        { n: "Chicken rice bowl", m: "l", kcal: 650, p: 55, c: 70, f: 14 },
        { n: "Skyr 400 g", m: "s", kcal: 249, p: 44, c: 16, f: 1 },
        { n: "Salmon, potatoes", m: "d", kcal: 720, p: 45, c: 60, f: 30 }
      ]; return o; })()
    }
  };
};
})();
