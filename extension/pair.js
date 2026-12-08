/* Compass for Lectio — runs on Compass (GitHub Pages) in the same Chrome.
   Says hello to Compass; Compass, which knows his worker and passphrase,
   answers with the worker address and a write-only Lectio key. The key is
   kept by the extension and is good for nothing but sending Lectio data. */
(function () {
  "use strict";
  var V = chrome.runtime.getManifest().version;
  function hello() {
    try {
      chrome.runtime.sendMessage({ type: "status" }, function (s) {
        if (chrome.runtime.lastError) return;
        window.postMessage({ type: "compass-lectio-hello", version: V, paired: !!(s && s.paired), last: (s && s.last) || null }, location.origin);
      });
    } catch (e) {}
  }
  window.addEventListener("message", function (e) {
    if (e.source !== window || !e.data || e.data.type !== "compass-lectio-pair") return;
    chrome.runtime.sendMessage({ type: "pair", url: e.data.url, token: e.data.token }, function (r) {
      if (chrome.runtime.lastError) return;
      window.postMessage({ type: "compass-lectio-paired", ok: !!(r && r.ok) }, location.origin);
    });
  });
  hello();
  setTimeout(hello, 3000);
})();
