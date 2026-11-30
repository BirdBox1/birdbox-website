// /error-report.js — tells the office when the database fails in a
// visitor's browser (Nathan, 30 Nov 2026).
//
// Learn, the staff portal and the public pages read the database straight
// from the browser, so the servers never see those errors. This watches
// those calls and sends a short note to /.netlify/functions/client-errors,
// which adds it to the same list the hourly health check emails to info@.
//
// It never changes what the page does: every call gets the same answer.
// The note holds the page address and the database address only, never the
// part after "?" (it can carry emails and tokens), and at most 5 notes are
// sent per page load. Normal outcomes are not reported: no row found,
// already there, an expired sign-in, or the visitor's own connection
// dropping.
//
// Load it as an ordinary <script> at the top of <head>, before the page's
// own scripts: the database library keeps hold of fetch when it starts.
(function () {
  if (window.__bbErrorReport) return;
  window.__bbErrorReport = true;
  var realFetch = window.fetch;
  if (!realFetch) return;
  var DB = "yvdmazpxtpuvidlcifnq.supabase.co";
  var REPORT = "/.netlify/functions/client-errors";
  var left = 5;
  var APP = /^\/learn\//.test(location.pathname) ? "learn"
    : /^\/portal\//.test(location.pathname) ? "portal" : "site";

  function report(note) {
    if (left <= 0) return;
    left--;
    try {
      realFetch(REPORT, {
        method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(note),
      }).catch(function () {});
    } catch (e) {}
  }

  window.fetch = function (input, init) {
    var url;
    try { url = new URL(typeof input === "string" ? input : (input && input.url) || String(input), location.href); } catch (e) {}
    var p = realFetch.apply(this, arguments);
    if (!url || url.host !== DB || /^\/auth\/v1\/(token|logout)/.test(url.pathname)) return p;
    var method = (init && init.method) || (input && input.method) || "GET";
    p.then(function (res) {
      if (res.status < 400) return;
      var rest = url.pathname.indexOf("/rest/v1/") === 0;
      if (!rest && res.status < 500) return;
      res.clone().text().then(function (body) {
        if (/PGRST116|"23505"|PGRST301|PGRST303|JWT expired/.test(body)) return;
        report({
          app: APP, page: location.pathname, status: res.status,
          call: method + " " + url.pathname, error: String(body).slice(0, 300),
        });
      }).catch(function () {});
    }).catch(function () {});
    return p;
  };
})();
