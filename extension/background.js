/* Compass for Lectio — background.
   Keeps the pairing (his Compass worker address and the write-only Lectio key
   Compass handed over) and sends what the Lectio page read to /lectio on the
   worker. It never sees his Compass passphrase or his Lectio login. */
"use strict";

const EVERY = 30 * 60 * 1000; // read Lectio at most every 30 minutes unless he asks

async function state() {
  return Object.assign({ url: "", token: "", last: null, pairedAt: 0, hintAt: 0, lectioUrl: "" }, await chrome.storage.local.get(null));
}

async function push(data) {
  const s = await state();
  if (!s.url || !s.token) return { ok: false, at: Date.now(), err: "Not connected to Compass yet: open Compass in this Chrome once." };
  let last;
  try {
    const r = await fetch(new URL("/lectio", s.url).toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: s.token, data, agent: "compass-for-lectio/" + chrome.runtime.getManifest().version }),
    });
    const j = await r.json().catch(() => ({}));
    last = r.ok
      ? { ok: true, at: Date.now(), lessons: j.lessons || 0, tasks: j.tasks || 0 }
      : { ok: false, at: Date.now(), err: j.error || "The worker answered " + r.status + "." };
  } catch (e) {
    last = { ok: false, at: Date.now(), err: "Couldn't reach your Compass worker (" + (e && e.message || e) + ")." };
  }
  await chrome.storage.local.set({ last });
  return last;
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  (async () => {
    const s = await state();
    switch (msg && msg.type) {
      case "pair": {
        const ok = /^https:\/\/[^\s/]+/.test(String(msg.url || "")) && /^[0-9a-f]{64}$/.test(String(msg.token || ""));
        if (ok) await chrome.storage.local.set({ url: msg.url, token: msg.token, pairedAt: s.pairedAt || Date.now() });
        return send({ ok });
      }
      case "status":
        return send({ paired: !!(s.url && s.token), url: s.url, last: s.last, pairedAt: s.pairedAt, lectioUrl: s.lectioUrl, version: chrome.runtime.getManifest().version });
      case "due":
        return send({ paired: !!(s.url && s.token), due: !s.last || !s.last.ok || Date.now() - s.last.at > EVERY, hintAt: s.hintAt });
      case "hinted":
        await chrome.storage.local.set({ hintAt: Date.now() });
        return send({});
      case "seen":
        if (/^https:\/\/www\.lectio\.dk\/lectio\/\d+\//.test(String(msg.url || ""))) await chrome.storage.local.set({ lectioUrl: msg.url });
        return send({});
      case "push":
        return send(await push(msg.data));
      default:
        return send({});
    }
  })();
  return true;
});
