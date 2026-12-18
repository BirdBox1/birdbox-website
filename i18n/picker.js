// /i18n/picker.js
//
// The language picker (Nathan, 14 Dec 2026): in the top menu.
// English is always where people land; picking a language takes them to
// the same page in that language, and every link from there stays in it
// until they pick again. The choice is remembered on this device.
//
// LIVE (Nathan, 17 Dec 2026): the languages open to everyone. Only these
// show in the menu, and course pages open in their language only for
// these. The others are reachable only with the preview link, and on those
// preview pages the menu lists every language for reviewers.
// Keep in step with LIVE_LANGUAGES in /i18n/core.js.
(function () {
  "use strict";
  var LIVE = ["de", "ja", "fr", "it", "es"];
  var LANGS = [{ code: "en", label: "EN", name: "English" }, { code: "es", label: "ES", name: "Español" }, { code: "fr", label: "FR", name: "Français" }, { code: "it", label: "IT", name: "Italiano" }, { code: "de", label: "DE", name: "Deutsch" }, { code: "pt", label: "PT", name: "Português" }, { code: "pl", label: "PL", name: "Polski" }, { code: "ja", label: "JA", name: "日本語" }, { code: "ko", label: "KO", name: "한국어" }, { code: "nl", label: "NL", name: "Nederlands" }, { code: "zh-tw", label: "繁中", name: "繁體中文（台灣）" }, { code: "zh-cn", label: "简中", name: "简体中文（中国）" }];
  window.BB_I18N_LIVE = LIVE;

  var m = location.pathname.match(/^\/(es|fr|it|de|pt|pl|ja|ko|zh-tw|zh-cn|nl)(\/|$)/);
  var here = m ? m[1] : "en";
  var english = m ? (location.pathname.slice(m[1].length + 1) || "/") : location.pathname;
  var preview = here !== "en" && LIVE.indexOf(here) < 0;
  var SHOWN = LANGS.filter(function (l) { return preview || l.code === "en" || LIVE.indexOf(l.code) >= 0; });

  // English-only areas have no translated version to switch to
  if (/^\/(portal|learn\/portfolio|learn\/rate)(\/|$)/.test(english)) return;

  function remember(code) { try { localStorage.setItem("bb-lang", code); } catch (e) {} }

  // A drop-down (Nathan, 17 Dec 2026): a globe and the two letters in the
  // menu; the list shows each language in its own words (日本語, Español).
  // No flags: a flag is a country, and Spanish or Portuguese are not one
  // country's.
  var GLOBE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
  var CHEVRON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  function build() {
    if (document.getElementById("bb-lang")) return;
    var current = LANGS.filter(function (l) { return l.code === here; })[0] || LANGS[0];

    var box = document.createElement("span");
    box.id = "bb-lang";
    box.style.cssText = "position:relative;display:inline-flex;align-items:center;font-size:12px;letter-spacing:.08em";

    var btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-haspopup", "true");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-label", "Language: " + current.name);
    btn.innerHTML = GLOBE + "<span>" + current.label + "</span>" + CHEVRON;
    btn.style.cssText = "display:inline-flex;gap:6px;align-items:center;background:none;border:1px solid rgba(255,255,255,.25);border-radius:4px;color:#fff;font:inherit;letter-spacing:inherit;padding:5px 9px;cursor:pointer";

    var list = document.createElement("div");
    list.setAttribute("role", "menu");
    list.hidden = true;
    list.style.cssText = "position:absolute;right:0;top:calc(100% + 6px);min-width:170px;background:#1f1b1a;border:1px solid rgba(255,255,255,.15);border-radius:6px;padding:4px 0;z-index:1000;letter-spacing:normal;text-transform:none;text-align:left";

    SHOWN.forEach(function (l) {
      var a = document.createElement("a");
      a.setAttribute("role", "menuitem");
      a.setAttribute("lang", l.code);
      a.setAttribute("data-lang-keep", "");
      a.href = (l.code === "en" ? "" : "/" + l.code) + english + location.search + location.hash;
      a.style.cssText = "display:flex;gap:10px;padding:6px 12px;color:#ccc;text-decoration:none;font-size:13px;white-space:nowrap";
      var code = document.createElement("span");
      code.textContent = l.label;
      code.style.cssText = "width:22px;letter-spacing:.08em;color:#888";
      var name = document.createElement("span");
      name.textContent = l.name;
      a.appendChild(code); a.appendChild(name);
      if (l.code === here) { a.setAttribute("aria-current", "true"); a.style.color = "#fff"; a.style.background = "rgba(255,255,255,.08)"; code.style.color = "#fff"; }
      a.addEventListener("mouseenter", function () { if (l.code !== here) a.style.background = "rgba(255,255,255,.05)"; });
      a.addEventListener("mouseleave", function () { if (l.code !== here) a.style.background = ""; });
      a.addEventListener("click", function () { remember(l.code); });
      list.appendChild(a);
    });

    function open(yes) {
      list.hidden = !yes;
      btn.setAttribute("aria-expanded", yes ? "true" : "false");
    }
    btn.addEventListener("click", function (e) { e.stopPropagation(); open(list.hidden); });
    document.addEventListener("click", function (e) { if (!box.contains(e.target)) open(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !list.hidden) { open(false); btn.focus(); } });

    box.appendChild(btn);
    box.appendChild(list);

    var nav = document.querySelector("nav.bb-topbar");
    if (nav) { nav.appendChild(box); return; }
    // pages without the shared menu (booking, BirdBox Learn): a small tab
    // in the bottom left corner, opening upwards
    box.style.cssText += ";position:fixed;bottom:12px;left:12px;z-index:50";
    btn.style.background = "rgba(0,0,0,.55)";
    list.style.top = "auto"; list.style.bottom = "calc(100% + 6px)"; list.style.right = "auto"; list.style.left = "0";
    document.body.appendChild(box);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(build, 0); });
  else setTimeout(build, 0);
})();
