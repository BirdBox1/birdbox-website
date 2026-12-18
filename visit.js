// Our own visitor counter (Nathan, 18 Dec 2026). Loaded by nav.js and
// pixel.js, so it runs on every public page.
//
// Sends one small message per page opened to
// /.netlify/functions/visit: the address and the website the visitor came
// from. No cookies, nothing saved on the visitor's device, nothing shown
// on the page, so no consent is needed. See visit.mjs for what is kept.
//
// The team is never counted: the portal marks a team member's browser
// with "bb_team" (portal/index.html and portal/menu.js), and this skips
// any browser that carries it. Translation reviews opened with
// ?preview=birdbox-review are counted (we want to see them).
(function () {
  "use strict";
  if (window.__bbVisit) return;
  window.__bbVisit = true;
  try {
    if (localStorage.getItem("bb_team") === "1") return;
  } catch (e) { /* storage blocked: count as a visitor */ }
  if (!/(^|\.)birdboxcoaching\.com$/.test(location.hostname)) return;
  if (navigator.webdriver) return;
  var body = JSON.stringify({ p: location.pathname, r: document.referrer || "" });
  try {
    if (navigator.sendBeacon && navigator.sendBeacon("/.netlify/functions/visit", new Blob([body], { type: "text/plain" }))) return;
  } catch (e) { /* fall through */ }
  try {
    fetch("/.netlify/functions/visit", { method: "POST", body: body, keepalive: true, headers: { "Content-Type": "text/plain" } });
  } catch (e) { /* not counted */ }
})();
