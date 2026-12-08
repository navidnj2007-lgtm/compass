/* Compass for Lectio — the toolbar popup: is it connected, when did Lectio last
   reach Compass, and a button to update now. */
"use strict";
const COMPASS = "https://navidnj2007-lgtm.github.io/compass/";
const $ = (id) => document.getElementById(id);

function ago(t) {
  if (!t) return "never";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function paint(s) {
  if (!s) return;
  $("ver").textContent = "Version " + s.version;
  $("pdot").className = "dot " + (s.paired ? "ok" : "bad");
  $("ptxt").textContent = s.paired ? "Connected to Compass" : "Not connected yet";
  $("psub").textContent = s.paired ? "Sends to " + new URL(s.url).host : "Open Compass in this Chrome once and it connects by itself.";
  const L = s.last;
  $("ldot").className = "dot " + (L ? (L.ok ? "ok" : "bad") : "");
  $("ltxt").textContent = L ? (L.ok ? "Lectio sent " + ago(L.at) : "Last try failed " + ago(L.at)) : "Nothing sent yet";
  $("lsub").textContent = L ? (L.ok ? L.lessons + " lessons and " + L.tasks + " hand-ins. It updates by itself whenever you open Lectio." : L.err) : "Open Lectio and log in; your timetable goes to Compass by itself.";
}

function refresh() { chrome.runtime.sendMessage({ type: "status" }, paint); }

$("compass").addEventListener("click", () => chrome.tabs.create({ url: COMPASS }));
$("now").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "status" }, (s) => {
    chrome.tabs.query({ url: "https://www.lectio.dk/*" }, (tabs) => {
      if (!tabs || !tabs.length) { chrome.tabs.create({ url: (s && s.lectioUrl) || "https://www.lectio.dk/" }); return; }
      $("now").disabled = true; $("now").textContent = "Reading Lectio…";
      chrome.tabs.sendMessage(tabs[0].id, { type: "sync-now" }, () => {
        void chrome.runtime.lastError;
        $("now").disabled = false; $("now").textContent = "Update now";
        refresh();
      });
    });
  });
});
refresh();
