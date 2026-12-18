// /i18n/runtime.js
//
// The browser half of the translated website (see /i18n/core.js). The
// edge function has already translated the page as it was sent; this
// translates whatever the page adds afterwards while it runs: seminar
// lists, prices, messages, buttons drawn by JavaScript. It also keeps
// links made later in the visitor's language.
//
// Pages can read window.BB_LANG ("es") and window.bbT("English text")
// when they build words themselves, e.g. for dates.
import { LANGUAGES, makeDict, addCountries, lookup, translateTree, translateAttrs } from "/i18n/core.js";

const lang = location.pathname.split("/")[1];

if (LANGUAGES.includes(lang)) {
  window.BB_LANG = lang;
  start().catch((e) => console.warn("translation did not load", e))
    // parts marked data-i18n-wait stay hidden until this is set
    .finally(() => document.documentElement.classList.add("bb-i18n-ready"));
}

async function start() {
  const res = await fetch("/i18n/" + lang + ".json", { cache: "no-cache" });
  const dict = addCountries(makeDict(await res.json()), lang);
  const missing = new Set();
  window.bbT = (text) => lookup(dict, text) ?? text;
  window.bbMissing = missing; // for checking a page: console.log([...bbMissing])

  const run = (node) => {
    if (!node) return;
    // nothing inside a part kept English (the shop's Ecwid listings), even
    // when it is added after the page has loaded
    const host = node.nodeType === 1 ? node : node.parentElement;
    if (host && host.closest && host.closest("[data-i18n-skip]")) return;
    if (node.nodeType === 3) {
      const out = lookup(dict, node.nodeValue);
      if (out != null && out !== node.nodeValue.trim()) {
        const lead = node.nodeValue.match(/^\s*/)[0];
        const trail = node.nodeValue.match(/\s*$/)[0];
        node.nodeValue = lead + out + trail;
      }
      return;
    }
    if (node.nodeType === 1) translateTree(node, dict, lang, missing);
  };

  legalNote();
  run(document.body);
  const title = lookup(dict, document.title);
  if (title != null && title !== document.title) document.title = title;

  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "childList") {
        r.addedNodes.forEach((n) => {
          // a text node replaced inside a sentence: redo the whole sentence
          if (n.nodeType === 3 && n.parentNode && n.parentNode.nodeType === 1) run(n.parentNode);
          else run(n);
        });
      } else if (r.type === "characterData") {
        run(r.target);
      } else if (r.type === "attributes" && r.target.nodeType === 1 && !r.target.closest("[data-i18n-skip]")) {
        translateAttrs(r.target, dict, lang, missing);
      }
    }
  }).observe(document.documentElement, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["href", "placeholder", "alt", "title", "aria-label"],
  });
}

// The terms, waiver, privacy notice and programming agreements: a
// translation for reading, with the English as the binding version.
function legalNote() {
  const english = location.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/, "");
  if (!/^\/(agreements|privacy|programming-agreements)(\/|$)/.test(english)) return;
  const p = document.createElement("p");
  p.style.cssText = "margin:12px auto;max-width:46rem;padding:10px 14px;border:1px solid rgba(255,255,255,.25);font-size:13px;line-height:1.5";
  p.append("This is a translation for your convenience. The English version is the legally binding one: ");
  const a = document.createElement("a");
  a.href = english + location.hash;
  a.setAttribute("data-lang-keep", "");
  a.textContent = "read it in English";
  a.style.color = "inherit";
  p.append(a, ".");
  const main = document.querySelector("main") || document.body;
  main.prepend(p);
}
