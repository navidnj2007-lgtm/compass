(function () {
"use strict";
var T = window.__TAURI__, invoke = T.core.invoke;
function $(id) { return document.getElementById(id); }
function ago(ms) {
  var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return "just now"; if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 172800) return Math.round(s / 3600) + " h ago"; return Math.round(s / 86400) + " days ago";
}
function msg(text, cls) { var m = $("msg"); m.textContent = text || ""; m.className = "msg" + (cls ? " " + cls : ""); }

function show(info) {
  var st = $("status");
  if (info.connected) {
    st.className = "status " + (info.error ? "err" : "on");
    st.querySelector("span").textContent = info.error
      ? "Connected to " + info.host + ", but the last fetch failed: " + info.error
      : "Connected to " + info.host + (info.fetched_at ? " · fetched " + ago(info.fetched_at) : "") + (info.device ? " · last saved on " + info.device : "");
  } else {
    st.className = "status";
    st.querySelector("span").textContent = "Not connected. The widgets are showing sample data.";
  }
  if (info.url && !$("url").value) $("url").value = info.url;
  $("pass").placeholder = info.connected ? "Saved (type it again only to change it)" : "The one you typed into Compass";
  $("go").textContent = info.connected ? "Reconnect" : "Connect";
  $("off").hidden = !info.connected;
  $("now").hidden = !info.connected;
  $("auto").checked = !!info.autostart;
  $("lock").checked = !!info.locked;
  $("ver").textContent = "Compass widgets " + info.version + " · read-only";
}
function load() { return invoke("settings_info").then(show); }

$("f").addEventListener("submit", function (e) {
  e.preventDefault();
  var url = $("url").value.trim(), pass = $("pass").value;
  if (!pass) { msg("Type the passphrase.", "bad"); $("pass").focus(); return; }
  $("go").disabled = true; msg("Checking with your worker…");
  invoke("connect", { url: url, passphrase: pass }).then(function (ok) {
    $("pass").value = ""; msg(ok, "good"); return load();
  }).catch(function (err) { msg(String(err), "bad"); })
    .finally(function () { $("go").disabled = false; });
});
$("off").addEventListener("click", function () {
  invoke("disconnect").then(function () { msg("Disconnected. The saved passphrase was deleted from this PC."); return load(); });
});
$("now").addEventListener("click", function () { invoke("refresh"); msg("Refreshing…"); setTimeout(load, 2500); });
$("auto").addEventListener("change", function (e) { invoke("set_autostart", { on: e.target.checked }).then(function (v) { e.target.checked = v; }); });
$("lock").addEventListener("change", function (e) { invoke("set_locked", { on: e.target.checked }); });
T.event.listen("snapshot", load);
load();
})();
