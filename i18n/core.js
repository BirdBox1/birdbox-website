// /i18n/core.js
//
// The website in other languages (Nathan, 14 Dec 2026).
//
// There is one website. Each page is written once, in English. A visitor
// who picks Spanish sees the same pages at /es/..., with the English words
// swapped for Spanish ones from /i18n/es.json, a plain list of
// "English": "Spanish" pairs. Nothing is copied, so a design change or a
// fix is made once and every language has it.
//
// This file does the swapping. It runs in two places with the same rules:
//   - the edge function (netlify/edge-functions/lang.js), before the page
//     leaves Netlify, so Google and link previews see the Spanish page;
//   - the browser (/i18n/runtime.js), for the words a page adds while it
//     runs (seminar lists, messages, buttons drawn by JavaScript).
//
// How a match works:
//   - The English text is matched whole, ignoring spacing and line breaks.
//     "Upcoming Seminars" matches; "Upcoming" alone does not.
//   - A sentence with bold or italic words inside it is matched with its
//     tags, e.g. "Develop <em>better</em> coaches." The Spanish keeps tags.
//   - A line with a value in it uses {name}, e.g. "{n} places left" ->
//     "{n} plazas disponibles".
//   - Anything with no Spanish yet stays English, so a page is never blank,
//     and it is listed by scripts/i18n-missing.mjs for translating.
//
// Links stay in the language: every link to one of our own pages gets the
// /es/ in front, except the places that are English only (the shop, the
// staff portal, files).

// zh-tw = Chinese for Taiwan (Traditional), zh-cn = Chinese for China
// (Simplified), 18 Dec 2026. Codes are full locale tags so dates and
// country names come out right.
export const LANGUAGES = ["es", "fr", "it", "de", "pt", "pl", "ja", "ko", "zh-tw", "zh-cn", "nl"];
// nl = Dutch (Netherlands + Flanders), 18 Dec 2026, hidden for review.
// Open to everyone (Nathan, 17 Dec 2026; French added the same day): in the language menu and on
// Google. The others are only for reviewers with the preview link (see
// netlify/edge-functions/lang.js); anyone else is sent to the English page.
// Keep in step with LIVE in /i18n/picker.js.
// bump a language here when its /share/{lang}/ pictures are redrawn
const SHARE_VERSION = { fr: 2 };
export const LIVE_LANGUAGES = ["de", "ja", "fr", "it", "es"];

// Course cities in Japanese (Gus, 17 Dec 2026: city names in katakana,
// to match the country). A city not listed here stays in English: add it
// when a course is set up somewhere new.
export const CITY_JA = {
  "Adelaide": "アデレード",
  "Alberton": "アルバートン",
  "Almada": "アルマダ",
  "Almere": "アルメレ",
  "Arnhem": "アーネム",
  "Augsburg": "アウクスブルク",
  "Baltimore": "ボルチモア",
  "Bangor": "バンゴー",
  "Barcelona": "バルセロナ",
  "Belfast": "ベルファスト",
  "Berlin": "ベルリン",
  "Bern": "ベルン",
  "Białystok": "ビャウィストク",
  "Bilbao": "ビルバオ",
  "Blessington (Dublin)": "ブレシントン（ダブリン）",
  "Bogotá": "ボゴタ",
  "Boise": "ボイシ",
  "Brisbane": "ブリスベン",
  "Brussels": "ブリュッセル",
  "Buenos Aires": "ブエノスアイレス",
  "Busan": "釜山",
  "Cáceres": "カセレス",
  "Cagliari": "カリャリ",
  "Cape Town": "ケープタウン",
  "Chapel Hill": "チャペルヒル",
  "Charlotte": "シャーロット",
  "Chicago": "シカゴ",
  "Ciudad de México": "メキシコシティ",
  "Colchester": "コルチェスター",
  "Colorado Springs": "コロラドスプリングス",
  "Denver": "デンバー",
  "Denver (Castle Rock)": "デンバー（キャッスルロック）",
  "Dublin": "ダブリン",
  "Düsseldorf": "デュッセルドルフ",
  "Erlenbach": "エルレンバッハ",
  "Gaithersburg": "ゲイザースバーグ",
  "Graz": "グラーツ",
  "Gresham": "グレシャム",
  "Guayaquil": "グアヤキル",
  "Halifax": "ハリファックス",
  "Huntingdon": "ハンティンドン",
  "Jakarta": "ジャカルタ",
  "Kaiserslautern": "カイザースラウテルン",
  "Kaohsiung": "高雄",
  "Kaohsiung City": "高雄市",
  "Las Vegas": "ラスベガス",
  "Leiria": "レイリア",
  "Liège": "リエージュ",
  "Limerick": "リムリック",
  "London": "ロンドン",
  "Long Island City": "ロングアイランドシティ",
  "Madrid": "マドリード",
  "Málaga": "マラガ",
  "Mallorca": "マヨルカ",
  "Melbourne": "メルボルン",
  "Newcastle": "ニューカッスル",
  "Northampton": "ノーサンプトン",
  "Oklahoma City": "オクラホマシティ",
  "Oxford": "オックスフォード",
  "Palma, Mallorca": "パルマ・デ・マヨルカ",
  "Paris": "パリ",
  "Perth": "パース",
  "Phoenix": "フェニックス",
  "Plzeň": "プルゼニ",
  "Portland": "ポートランド",
  "Poznań": "ポズナン",
  "Quito": "キト",
  "Rennes": "レンヌ",
  "Richmond (Henrico)": "リッチモンド（ヘンライコ）",
  "Rome": "ローマ",
  "San Sebastián": "サン・セバスティアン",
  "Santiago": "サンティアゴ",
  "São Paulo": "サンパウロ",
  "Sevilla": "セビリア",
  "Seville": "セビリア",
  "Shreveport": "シュリーブポート",
  "Simpsonville": "シンプソンビル",
  "Sofia": "ソフィア",
  "Stroud": "ストラウド",
  "Sunshine Coast": "サンシャインコースト",
  "Tegernsee": "テーゲルンゼー",
  "Toledo": "トレド",
  "Torino": "トリノ",
  "Toronto": "トロント",
  "Toulouse": "トゥールーズ",
  "Townsville": "タウンズビル",
  "Trenton": "トレントン",
  "Valencia": "バレンシア",
  "Vicenza": "ヴィチェンツァ",
  "Warrnambool": "ウォーナンブール",
  "Zeist": "ザイスト",
};
// Also people's first names (or common words): never turned into katakana
// on their own, only as the city at the end of a course title.
const CITY_ALSO_NAME = new Set(["Charlotte", "Sofia", "Santiago", "Perth", "Toledo", "Phoenix", "Bangor"]);

// "Level 1" in a course name, per language. French and Italian keep "Level"
// (as CrossFit and our French and Italian teams write it: "TGC Level 1";
// Italian since 17 Dec 2026; Spanish too, as CrossFit Spain writes it).
export const LEVEL_WORD = { ja: "レベル" };
export function levelIn(title, lang) {
  const w = LEVEL_WORD[lang];
  // Japanese writes it as CrossFit Japan does, with no space: "レベル1"
  if (w && lang === "ja") {
    // and the city at the end in katakana: "TGC Level 1 — Madrid" -> "TGC レベル1 — マドリード"
    return String(title || "").replace(/\bLevel\s*(?=\d)/g, w).replace(/\bLevel\b/g, w)
      .replace(/( [—–-] )([^—–]+)$/, (all, dash, city) => CITY_JA[city.trim()] ? dash + CITY_JA[city.trim()] : all);
  }
  // German uses the en dash between course and city: "TCC Level 1 – Sevilla" (Michaela, 15 Dec 2026)
  if (lang === "de") return String(title || "").replace(/ — /g, " – ");
  return w ? String(title || "").replace(/\bLevel\b/g, w) : title;
}

// Pages that stay English whatever language is picked (the staff portal
// is staff only). The shop is translated since 17 Dec 2026, except the
// Ecwid product listings (data-i18n-skip on the store).
// The portfolio tools and course rating pages come with the course's own
// language (an online course is bought in a language), so they are left
// as they are.
const ENGLISH_ONLY = [/^\/portal(\/|$)/, /^\/\.netlify\//, /^\/api\//,
  /^\/learn\/portfolio(\/|$)/, /^\/learn\/rate(\/|$)/, /^\/manuals(\/|$)/];
const FILE = /\.(pdf|png|jpe?g|gif|webp|svg|ico|mp4|mov|zip|json|xml|txt|css|js|mjs)$/i;

const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE", "TEXTAREA", "TEMPLATE", "svg", "SVG"]);
const INLINE = new Set(["EM", "STRONG", "B", "I", "BR", "SPAN", "A", "SMALL", "SUP", "SUB", "U", "MARK"]);
const ATTRS = ["placeholder", "alt", "title", "aria-label"];

export function norm(s) {
  return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
}

// html tags written the same way whichever parser produced them
function normHtml(s) {
  return norm(s).replace(/\s*<br\s*\/?>\s*/gi, "<br>").replace(/>\s+</g, "> <");
}

function esc(s) {
  return s.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
}

// Build the lookup once per language.
export function makeDict(pairs) {
  const exact = new Map();
  const patterns = [];
  // the translations themselves, so they are never reported as missing
  const outputs = new Set();
  for (const [en, out] of Object.entries(pairs || {})) {
    if (en.startsWith("_") || out == null || out === "") continue;
    outputs.add(/<[a-z]/i.test(out) ? normHtml(out) : norm(out));
    const key = /<[a-z]/i.test(en) ? normHtml(en) : norm(en);
    if (/\{[a-z0-9_]+\}/i.test(key)) {
      // What a value can be: {n} is always a number; a value at the very
      // start or end of a line is short (a name, a price, a date), never a
      // sentence, so "Level {n}" cannot swallow "Level 2 is the next step…"
      // and "No. {x}" cannot swallow "No. There are no prerequisites…".
      const names = [];
      const bits = key.split(/(\{[a-z0-9_]+\})/i);
      const re = new RegExp("^" + bits.map((part, i) => {
        const m = part.match(/^\{([a-z0-9_]+)\}$/i);
        if (!m) return esc(part);
        names.push(m[1]);
        if (/^(n|num|count|percent|days|months)$/i.test(m[1])) return "(\\d[\\d.,]*)";
        // {date}, {date2}…: a written-out date, which can be longer than a
        // name ("sábado, 13 de febrero de 2027", or with a time and zone) but is still one phrase
        if (/^date\d*$/i.test(m[1])) return "((?:\\b\\d{1,2}\\.|[^.!?\\n]){1,80}?)";
        // {t1}, {t2}…: a clock time ("09:00", "9.30", "5pm"), never words
        if (/^t\d+$/i.test(m[1])) return "(\\d{1,2}(?:[:.h]\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)";
        const edge = bits.slice(0, i).join("") === "" || bits.slice(i + 1).join("") === "";
        const fixedLen = key.replace(/\{[a-z0-9_]+\}/gi, "").trim().length;
        // and no value ever runs on into the next sentence
        // (a full stop straight after a number is part of a German date, "13. Februar", not the end of a sentence)
        return edge && fixedLen < 10 ? "((?:\\b\\d{1,2}\\.|[^.!?]){1,25}?)" : "((?:(?!(?<!\\b\\d{1,2})[.!?]\\s+[A-Z¿¡“\"(]).)+?)";
      }).join("") + "$");
      patterns.push({ re, names, out, fixed: key.replace(/\{[a-z0-9_]+\}/gi, "").length });
    } else {
      exact.set(key, out);
    }
  }
  // the most specific pattern first: "{x} — Level {n}" after a longer one
  patterns.sort((a, b) => b.fixed - a.fixed);
  return { exact, patterns, outputs };
}

// Country names, said in the page's language, without listing them all:
// the browser knows every country's name in every language. Names that
// are also people's first names or US states are left out, so a coach
// called Jordan is never turned into a country.
const NOT_COUNTRIES = new Set(["Jordan", "Chad", "Georgia", "Jersey", "Guernsey", "Dominica", "Niger", "Unknown Region"]);
export function addCountries(dict, lang) {
  try {
    const en = new Intl.DisplayNames(["en"], { type: "region" });
    const local = new Intl.DisplayNames([lang], { type: "region" });
    for (let x = 65; x <= 90; x++) for (let y = 65; y <= 90; y++) {
      const code = String.fromCharCode(x, y);
      let name, there;
      try { name = en.of(code); there = local.of(code); } catch (e) { continue; }
      if (!name || name === code || NOT_COUNTRIES.has(name) || dict.exact.has(name)) continue;
      if (there && there !== name) { dict.exact.set(name, there); dict.outputs.add(there); }
    }
  } catch (e) { /* no country names in this browser: they stay English */ }
  if (lang === "ja") for (const [city, there] of Object.entries(CITY_JA)) {
    if (CITY_ALSO_NAME.has(city) || dict.exact.has(city)) continue;
    dict.exact.set(city, there); dict.outputs.add(there);
  }
  return dict;
}

export function lookup(dict, text) {
  const key = norm(text);
  if (!key) return null;
  return whole(dict, key) ?? pieces(dict, key);
}

function whole(dict, key) {
  if (dict.exact.has(key)) return dict.exact.get(key);
  for (const p of dict.patterns) {
    const m = key.match(p.re);
    if (!m) continue;
    let out = p.out;
    // a value filled in by the page is translated too when it is a known
    // word (a country, a course type): "Prices in € for France"
    p.names.forEach((n, i) => {
      const v = m[i + 1];
      out = out.split("{" + n + "}").join(fillValue(dict, v));
    });
    return out;
  }
  return null;
}

// A value filled into a sentence: known whole ("Spain"), or a place
// made of known parts ("Bilbao, Spain", "CF Iruka · Bilbao, Spain")
// with each known part translated (17 Dec 2026).
function fillValue(dict, v) {
  if (dict.exact.has(v)) return dict.exact.get(v);
  return String(v).split(" · ").map((bit) => bit.split(", ")
    .map((part) => (dict.exact.has(part) ? dict.exact.get(part) : part)).join(", ")).join(" · ");
}

// Pages often join several short facts into one line ("Live seminar ·
// September 2021 · CrossFit R2, Paris") or two sentences into one. With
// no match for the whole line, each fact or sentence is looked up on its
// own; names and dates that have no translation stay as they are.
function pieces(dict, key) {
  for (const sep of [" · ", /(?<=(?<!\b\d{1,2})[.!?])\s+(?=[A-Z0-9“"(])/]) {
    const parts = key.split(sep);
    if (parts.length < 2) continue;
    let changed = false;
    const out = parts.map((part) => {
      const t = whole(dict, norm(part));
      if (t != null && t !== part) { changed = true; return t; }
      return part;
    });
    if (changed) return out.join(typeof sep === "string" ? sep : " ");
  }
  return null;
}

// "/tgc/level-1/" -> "/es/tgc/level-1/". Leaves outside links, files,
// anchors and English-only pages alone.
export function localHref(href, lang) {
  if (!href || typeof href !== "string") return href;
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const path = href.split(/[?#]/)[0];
  for (const l of LANGUAGES) if (path === "/" + l || path.startsWith("/" + l + "/")) return href;
  if (FILE.test(path)) return href;
  if (ENGLISH_ONLY.some((re) => re.test(path))) return href;
  // the two quizzes have their own language versions: /quiz/es/
  const quiz = path.match(/^(\/(?:tgc\/)?quiz)\/?$/);
  if (quiz) return quiz[1] + "/" + lang + "/" + href.slice(path.length);
  return "/" + lang + (href === "/" ? "/" : href);
}

// The English address for a language one: "/es/tgc/" -> "/tgc/".
export function stripLang(path) {
  for (const l of LANGUAGES) {
    if (path === "/" + l) return "/";
    if (path.startsWith("/" + l + "/")) return path.slice(l.length + 1);
  }
  return path;
}

// Only write when something changes. Writing the same value again still
// counts as a change to the browser, which would wake runtime.js's
// watcher again, for ever.
// Spanish and German write the euro sign after the amount: "150 €", "4.500 €" (Marcus's
// review, 18 Dec 2026). Prices built by code or left as numbers only ("€150")
// are turned round here.
const EURO_AFTER = { es: true, de: true }; // German too (Sarah, 18 Dec 2026)
function euroAfter(lang, s) {
  if (!EURO_AFTER[lang] || typeof s !== "string" || s.indexOf("€") < 0) return s;
  return s.replace(/€\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![\d,])/g,
    (m, a, b) => a.replace(/,/g, ".") + (b ? "," + b.slice(1) : "") + " €");
}

function setText(node, value) {
  if (node.nodeValue !== value) node.nodeValue = value;
}
function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

// Note an English line with no translation yet (skipping lines that are
// already in the other language).
function miss(missing, dict, text) {
  if (!missing || !text || dict.outputs.has(text)) return;
  missing.add(text);
}

function keepSpace(original, replacement) {
  const lead = original.match(/^\s*/)[0];
  const trail = original.match(/\s*$/)[0];
  return lead + replacement + trail;
}

// A sentence with formatting inside it: words directly in the element,
// plus bold/italic/line breaks/links that themselves hold only words.
// A box of separate items (a row of cards, a form) is not a sentence.
function hasOnlyInline(el) {
  let tags = 0;
  let words = false;
  for (const c of el.childNodes) {
    if (c.nodeType === 3) {
      if (/[A-Za-z]/.test(c.nodeValue)) words = true;
    } else if (c.nodeType === 1) {
      if (!INLINE.has(c.tagName.toUpperCase())) return false;
      for (const g of c.childNodes) {
        if (g.nodeType === 1 && g.tagName.toUpperCase() !== "BR") return false;
      }
      tags++;
    }
  }
  return tags > 0 && words;
}

// Translate one element and everything inside it, in place.
export function translateTree(root, dict, lang, missing) {
  // only on the English site, e.g. the Staff Login link (Nathan, 17 Dec
  // 2026); taken out first, so the sentence around it matches whole
  if (root.querySelectorAll) for (const el of [...root.querySelectorAll("[data-english-only]")]) {
    const before = el.previousSibling;
    if (before && before.nodeType === 3) before.nodeValue = before.nodeValue.replace(/\s+$/, "");
    el.remove();
  }
  // some parsers split "Explore &rarr;" into two pieces of text; join them
  if (root.normalize) root.normalize();
  const visit = (el) => {
    if (el.nodeType !== 1) return;
    const tag = el.tagName;
    // a text box's own words are what the person types, but its hint
    // (placeholder) is ours and is translated (15 Dec 2026)
    if (tag.toUpperCase() === "TEXTAREA") { translateAttrs(el, dict, lang, missing); return; }
    if (SKIP.has(tag) || SKIP.has(tag.toUpperCase())) return;
    if (el.hasAttribute && el.hasAttribute("data-i18n-skip")) return;

    // A dropdown choice with no value of its own sends its words. Pin the
    // English words as its value first, so a form sent from the Spanish
    // page records the same answer as the English one.
    if (tag.toUpperCase() === "OPTION" && !el.hasAttribute("value")) {
      el.setAttribute("value", norm(el.textContent));
    }

    translateAttrs(el, dict, lang, missing);

    // One English word with two meanings ("Apply" a code / "Apply" for a
    // job): the page names which one with data-i18n="Apply (application)".
    // Languages without that entry fall back to the plain words (17 Dec 2026).
    const ctx = el.getAttribute && el.getAttribute("data-i18n");
    if (ctx) {
      const out = whole(dict, norm(ctx));
      if (out != null) { if (el.textContent !== out) el.textContent = out; return; }
    }

    // a sentence with bold/italic/line breaks inside it, matched whole
    if (hasOnlyInline(el)) {
      const html = normHtml(el.innerHTML);
      const key = norm(html);
      const full = key ? whole(dict, key) : null;
      const out = full ?? (key ? pieces(dict, key) : null);
      if (out != null) {
        if (normHtml(out) !== html) el.innerHTML = out;
        for (const a of el.querySelectorAll ? el.querySelectorAll("a[href]") : []) {
          if (!a.hasAttribute("data-lang-keep")) setAttr(a, "href", localHref(a.getAttribute("href"), lang));
        }
        // matched piece by piece ("Translated automatically · <a>Read the
        // original in English</a>"): a piece that is a link or bold text
        // is translated on its own too (17 Dec 2026)
        if (full == null) for (const c of [...el.children]) if (!c.children.length) {
          const t = lookup(dict, c.innerHTML);
          if (t != null && normHtml(t) !== normHtml(c.innerHTML)) c.innerHTML = t;
        }
        return;
      }
      // no whole match: reported whole, and the pieces below are still
      // translated one by one where they can be
      miss(missing, dict, html);
    }

    for (const child of [...el.childNodes]) {
      if (child.nodeType === 3) {
        const text = child.nodeValue;
        if (!norm(text)) continue;
        if (!/[A-Za-z]/.test(text)) { const e = euroAfter(lang, text); if (e !== text) setText(child, e); continue; }
        const out = lookup(dict, text);
        if (out != null) setText(child, euroAfter(lang, keepSpace(text, out)));
        else if (euroAfter(lang, text) !== text) setText(child, euroAfter(lang, text));
        else if (missing && !hasOnlyInline(el)) miss(missing, dict, norm(text));
      } else if (child.nodeType === 1) {
        visit(child);
      }
    }
  };
  visit(root);
}

export function translateAttrs(el, dict, lang, missing) {
  for (const name of ATTRS) {
    const v = el.getAttribute(name);
    if (!v || !/[A-Za-z]/.test(v)) continue;
    const out = lookup(dict, v);
    if (out != null) setAttr(el, name, out);
    else miss(missing, dict, norm(v));
  }
  const tag = el.tagName.toUpperCase();
  // data-lang-keep: a link that must stay as written, e.g. "read the
  // original in English" or the language picker
  if (tag === "A" && el.hasAttribute("href") && !el.hasAttribute("data-lang-keep")) {
    setAttr(el, "href", localHref(el.getAttribute("href"), lang));
  }
  if (tag === "FORM" && el.hasAttribute("action")) {
    setAttr(el, "action", localHref(el.getAttribute("action"), lang));
  }
  if (tag === "INPUT" && /^(submit|button)$/i.test(el.getAttribute("type") || "")) {
    const v = el.getAttribute("value");
    const out = v && lookup(dict, v);
    if (out != null) setAttr(el, "value", out);
  }
}

// The <head>: title, description, link-preview text, language, and the
// addresses of the other languages for Google.
export function translateHead(doc, dict, lang, englishPath, site, missing) {
  doc.documentElement.setAttribute("lang", lang);
  const title = doc.querySelector("title");
  if (title) {
    const out = lookup(dict, title.textContent);
    if (out != null) title.textContent = out;
    else miss(missing, dict, norm(title.textContent));
  }
  for (const m of doc.querySelectorAll('meta[name="description"], meta[property="og:title"], meta[property="og:description"], meta[name="twitter:title"], meta[name="twitter:description"], meta[property="og:image:alt"], meta[name="twitter:image:alt"]')) {
    const v = m.getAttribute("content");
    const out = v && lookup(dict, v);
    if (out != null) m.setAttribute("content", out);
    else if (v) miss(missing, dict, norm(v));
  }
  // the link-preview picture in this language (/share/es/..., made by
  // share-source/render.py --es)
  for (const m of doc.querySelectorAll('meta[property="og:image"], meta[property="og:image:secure_url"], meta[name="twitter:image"]')) {
    const v = m.getAttribute("content") || "";
    // French pictures were first saved from an error page (fixed 17 Dec 2026);
    // a new address makes Instagram, WhatsApp and Facebook fetch them again
    const fresh = SHARE_VERSION[lang] ? "?v=" + SHARE_VERSION[lang] : "";
    const swapped = v.replace(/\/share\/([\w-]+\.jpg)(\?.*)?$/, (all, file, q) => "/share/" + lang + "/" + file + (q || fresh));
    if (swapped !== v) m.setAttribute("content", swapped);
  }
  const ogUrl = doc.querySelector('meta[property="og:url"]');
  if (ogUrl) ogUrl.setAttribute("content", site + "/" + lang + englishPath);
  const canon = doc.querySelector('link[rel="canonical"]');
  if (canon) canon.setAttribute("href", site + "/" + lang + englishPath);

  const head = doc.querySelector("head");
  if (head && !doc.querySelector('link[hreflang]')) {
    for (const l of ["en", ...LIVE_LANGUAGES]) {
      const link = doc.createElement("link");
      link.setAttribute("rel", "alternate");
      link.setAttribute("hreflang", l);
      link.setAttribute("href", site + (l === "en" ? "" : "/" + l) + englishPath);
      head.append(link);
    }
    const x = doc.createElement("link");
    x.setAttribute("rel", "alternate");
    x.setAttribute("hreflang", "x-default");
    x.setAttribute("href", site + englishPath);
    head.append(x);
  }
}
