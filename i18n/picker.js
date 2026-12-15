// /i18n/picker.js
//
// The language picker (Nathan, 14 Dec 2026): "EN · ES" in the top menu.
// English is always where people land; picking a language takes them to
// the same page in that language, and every link from there stays in it
// until they pick again. The choice is remembered on this device.
//
// LIVE: while false, the picker only shows on Spanish pages (so anyone who
// reaches one has a way back to English), and course links do not open in
// the course's language. Set it to true to launch Spanish for everyone.
(function () {
  "use strict";
  var LIVE = false;
  var LANGS = [{ code: "en", label: "EN", name: "English" }, { code: "es", label: "ES", name: "Español" }, { code: "fr", label: "FR", name: "Français" }, { code: "it", label: "IT", name: "Italiano" }, { code: "de", label: "DE", name: "Deutsch" }, { code: "pt", label: "PT", name: "Português" }, { code: "pl", label: "PL", name: "Polski" }, { code: "ja", label: "JA", name: "日本語" }, { code: "ko", label: "KO", name: "한국어" }];
  window.BB_I18N_LIVE = LIVE;

  var m = location.pathname.match(/^\/(es|fr|it|de|pt|pl|ja|ko)(\/|$)/);
  var here = m ? m[1] : "en";
  var english = m ? (location.pathname.slice(3) || "/") : location.pathname;
  if (!LIVE && here === "en") return;

  // English-only areas have no translated version to switch to
  if (/^\/(shop|portal|learn\/portfolio|learn\/rate)(\/|$)/.test(english)) return;

  function remember(code) { try { localStorage.setItem("bb-lang", code); } catch (e) {} }

  function build() {
    if (document.getElementById("bb-lang")) return;
    var box = document.createElement("span");
    box.id = "bb-lang";
    box.setAttribute("aria-label", "Language");
    box.style.cssText = "display:inline-flex;gap:6px;align-items:center;font-size:12px;letter-spacing:.08em";
    LANGS.forEach(function (l, i) {
      if (i) { var dot = document.createElement("span"); dot.textContent = "·"; dot.style.opacity = ".5"; box.appendChild(dot); }
      var a = document.createElement("a");
      a.textContent = l.label;
      a.title = l.name;
      a.setAttribute("lang", l.code);
      a.setAttribute("data-lang-keep", "");
      a.href = (l.code === "en" ? "" : "/" + l.code) + english + location.search + location.hash;
      if (l.code === here) { a.setAttribute("aria-current", "true"); a.style.fontWeight = "800"; a.style.color = "#fff"; }
      a.addEventListener("click", function () { remember(l.code); });
      box.appendChild(a);
    });

    var nav = document.querySelector("nav.bb-topbar");
    if (nav) { nav.appendChild(box); return; }
    // pages without the shared menu (booking, BirdBox Learn): a small tab
    // in the bottom left corner
    box.style.cssText += ";position:fixed;bottom:12px;left:12px;z-index:50;background:rgba(0,0,0,.55);padding:5px 10px;border-radius:3px;color:#ccc";
    document.body.appendChild(box);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(build, 0); });
  else setTimeout(build, 0);
})();
