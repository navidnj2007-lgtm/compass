/* Compass for Lectio — runs on lectio.dk in his own logged-in Chrome.
   Whenever he opens Lectio (at most every 30 minutes, or when he presses
   "Update now"), it reads his timetable for this week and the next three and
   his hand-ins, exactly like the "Send to Compass" bookmark in Compass, and
   hands them to the background to send to Compass. It only reads. */
(function () {
  "use strict";
  var m = location.pathname.match(/\/lectio\/(\d+)\//i);
  if (!m || window.__compassLectio) return;
  window.__compassLectio = true;
  var base = "/lectio/" + m[1] + "/";

  function send(msg) {
    return new Promise(function (res) {
      try { chrome.runtime.sendMessage(msg, function (r) { res(chrome.runtime.lastError ? null : r); }); } catch (e) { res(null); }
    });
  }

  /* ── a quiet note in the corner ── */
  function note(text, ok) {
    var host = document.createElement("div");
    host.style.cssText = "position:fixed;z-index:2147483647;right:18px;bottom:18px";
    var sh = host.attachShadow({ mode: "closed" });
    sh.innerHTML = '<div style="display:flex;align-items:center;gap:10px;padding:11px 15px;border-radius:14px;background:#141416;color:#f1f1f4;'
      + 'font:600 13px/1.35 system-ui,Segoe UI,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.08);max-width:340px">'
      + '<span style="width:8px;height:8px;border-radius:50%;flex:none;background:' + (ok ? "#3ddc97" : "#ff7a4d") + '"></span><span></span></div>';
    sh.querySelectorAll("span")[1].textContent = text;
    document.documentElement.appendChild(host);
    setTimeout(function () { host.remove(); }, ok ? 4000 : 8000);
  }

  /* ── reading Lectio (same as the bookmark in Compass's index.html) ── */
  var pad = function (x) { return ("0" + x).slice(-2); };
  var ymd = function (d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  var isoWk = function (d) {
    var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())), day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    var y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
    return pad(w) + y;
  };
  function eid() {
    return (location.href.match(/elevid=(\d+)/) || document.documentElement.innerHTML.match(/elevid=(\d+)/) || [])[1];
  }
  function parseSkema(doc) {
    var out = [];
    doc.querySelectorAll(".s2skemabrik").forEach(function (a) {
      var t = a.getAttribute("data-additionalinfo") || a.getAttribute("data-tooltip") || a.getAttribute("title") || "";
      var dm = t.match(/(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})\s+til\s+(\d{1,2}):(\d{2})/);
      if (!dm) return;
      var L = t.split("\n").map(function (x) { return x.trim(); }), title = "";
      for (var i = 0; i < L.length && L[i].indexOf(dm[0]) < 0; i++) if (L[i] && !/^(ændret|aflyst)!?$/i.test(L[i])) title = L[i];
      var hw = "", hi = t.search(/Lektier:/i);
      if (hi > -1) hw = t.slice(hi + 8).split(/\n\s*\n|\nNote:|\nØvrigt indhold:/i)[0].trim();
      var cls = a.className || "";
      out.push({
        d: dm[3] + "-" + pad(dm[2]) + "-" + pad(dm[1]), s: pad(dm[4]) + ":" + dm[5], e: pad(dm[6]) + ":" + dm[7],
        team: ((t.match(/Hold:\s*(.+)/) || [])[1] || "").trim(), room: ((t.match(/Lokaler?:\s*(.+)/) || [])[1] || "").trim(),
        topic: title, hw: hw.slice(0, 600),
        status: /aflyst/i.test(t.slice(0, 40)) || /s2cancelled/.test(cls) ? "cancelled" : (/ændret/i.test(t.slice(0, 40)) || /s2changed/.test(cls) ? "changed" : ""),
      });
    });
    return out;
  }
  function parseTasks(doc) {
    var out = [], tb = doc.querySelector("table[id*='ExerciseGV'],table.ls-table-layout1");
    if (!tb) return out;
    var rows = [].slice.call(tb.querySelectorAll("tr"));
    var hd = rows.length ? [].slice.call(rows[0].children).map(function (c) { return c.textContent.trim().toLowerCase(); }) : [];
    var col = function (n) { for (var i = 0; i < hd.length; i++) if (hd[i].indexOf(n) === 0) return i; return -1; };
    var cH = col("hold"), cT = col("opgavetitel"), cF = col("frist"), cS = col("status");
    rows.slice(1).forEach(function (r) {
      var c = r.children;
      if (!c.length || cT < 0) return;
      var f = cF > -1 ? (c[cF].textContent.match(/(\d{1,2})-(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})/) || null) : null;
      out.push({
        team: cH > -1 ? c[cH].textContent.trim() : "", t: c[cT].textContent.trim(),
        d: f ? f[3] + "-" + pad(f[2]) + "-" + pad(f[1]) + "T" + pad(f[4]) + ":" + f[5] : "",
        done: cS > -1 && /afleveret/i.test(c[cS].textContent),
      });
    });
    return out;
  }
  function get(u) {
    return fetch(u, { credentials: "include" }).then(function (r) { return r.text(); })
      .then(function (x) { return new DOMParser().parseFromString(x, "text/html"); });
  }
  function read() {
    var id = eid();
    var mon = new Date(); mon.setHours(12, 0, 0, 0); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    var weeks = [0, 1, 2, 3].map(function (i) { var d = new Date(mon); d.setDate(d.getDate() + 7 * i); return d; });
    var sk = function (d) {
      var u = new URL(location.origin + base + "SkemaNy.aspx" + (id ? "?type=elev&elevid=" + id : ""));
      u.searchParams.set("week", isoWk(d));
      return u.toString();
    };
    return Promise.all(weeks.map(function (d) { return get(sk(d)).then(parseSkema).catch(function () { return []; }); })
      .concat([get(location.origin + base + "OpgaverElev.aspx" + (id ? "?elevid=" + id : "")).then(parseTasks).catch(function () { return []; })]))
      .then(function (r) {
        var to = new Date(mon); to.setDate(to.getDate() + 27);
        return { v: 1, from: ymd(mon), to: ymd(to), lessons: [].concat.apply([], r.slice(0, 4)), tasks: r[4] };
      });
  }

  var running = false;
  function run(force) {
    if (running) return Promise.resolve({ ok: false, err: "Already reading Lectio." });
    return send({ type: "due" }).then(function (d) {
      if (!d) return { ok: false, err: "The extension isn't ready." };
      if (!d.paired) {
        if (force || Date.now() - (d.hintAt || 0) > 864e5) { note("Compass for Lectio: open Compass in this Chrome once to connect it.", false); send({ type: "hinted" }); }
        return { ok: false, err: "Not connected to Compass yet." };
      }
      if (!force && !d.due) return { ok: true, skipped: true };
      running = true;
      return read().then(function (data) {
        if (!data.lessons.length) { running = false; if (force) note("Couldn't read your timetable. Log in to Lectio and try again.", false); return { ok: false, err: "No lessons found. Are you logged in?" }; }
        return send({ type: "push", data: data }).then(function (r) {
          running = false;
          r = r || { ok: false, err: "No answer from the extension." };
          var open = data.tasks.filter(function (x) { return !x.done; }).length;
          if (r.ok) note("Compass updated: " + data.lessons.length + " lessons, " + open + " open hand-in" + (open === 1 ? "" : "s") + ".", true);
          else note("Compass for Lectio: " + r.err, false);
          return r;
        });
      }).catch(function (e) { running = false; return { ok: false, err: String(e && e.message || e) }; });
    });
  }

  send({ type: "seen", url: location.origin + base + "SkemaNy.aspx" });
  chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
    if (msg && msg.type === "sync-now") { run(true).then(reply); return true; }
    return false;
  });
  /* Only on pages that show he is logged in: skip the login and front pages. */
  if (!/login|forside|default\.aspx/i.test(location.pathname) || eid()) setTimeout(function () { run(false); }, 1500);
})();
