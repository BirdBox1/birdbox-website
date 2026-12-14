// netlify/lib/email-lang.mjs
//
// Emails in the language the person used the website in (Nathan, 14 Dec
// 2026). Every email is still written once, in English, exactly as it was
// approved. For someone who booked or signed up on the Spanish site, the
// finished email goes through the same Spanish word list as the website
// (/i18n/es.json) just before it is sent, and links to our own pages point
// at the Spanish ones.
//
// Never a half-translated email: if any sentence in it has no Spanish yet,
// the English email is sent as it is, and the office is told which lines
// to add (so the gap is filled before the next one goes out).
import { parseHTML } from "linkedom";
import { LANGUAGES, makeDict, addCountries, lookup, translateTree, norm } from "../../i18n/core.js";
import { readFileSync } from "node:fs";

// The word lists are bundled with the functions (netlify.toml
// included_files = i18n/**), the same files the website uses.
const DICTS = {};
function dictFor(lang) {
  if (!DICTS[lang]) {
    let words = {};
    try { words = JSON.parse(readFileSync(`i18n/${lang}.json`, "utf8")); }
    catch (e) { console.error("email-lang: no word list for", lang, e.message); }
    DICTS[lang] = addCountries(makeDict(words), lang);
  }
  return DICTS[lang];
}

// "WHAT TO BRING" -> "QUÉ LLEVAR": the capitals version of each line
const UPPER = new WeakMap();
function upper(dict) {
  if (!UPPER.has(dict)) {
    const m = new Map();
    for (const [k, v] of dict.exact) m.set(k.toUpperCase(), String(v).toUpperCase());
    UPPER.set(dict, m);
  }
  return UPPER.get(dict);
}

// The language to write to someone in: one the site speaks, else English.
export function siteLang(v) {
  const s = String(v || "").trim().toLowerCase();
  return LANGUAGES.includes(s) ? s : "en";
}

// https://birdboxcoaching.com/learn/ -> https://birdboxcoaching.com/es/learn/
function localUrl(href, lang) {
  const m = String(href || "").match(/^(https?:\/\/(?:www\.)?birdboxcoaching\.com)(\/[^?#]*)?([?#].*)?$/i);
  if (!m) return href;
  const path = m[2] || "/";
  if (/^\/(es)(\/|$)/.test(path) || /^\/(shop|portal|learn\/portfolio|learn\/rate|manuals|\.netlify)(\/|$)/.test(path)) return href;
  if (/\.(pdf|png|jpe?g|gif|webp|svg|ics|mp4)$/i.test(path)) return href;
  return m[1] + "/" + lang + path + (m[3] || "");
}

// Words that only appear in English sentences, to tell a sentence that
// still needs translating from a name, a date or an address.
const ENGLISH = /\b(the|you|your|we|our|is|are|will|with|for|and|this|that|have|has|to|of|on|in|at|be|it|please|can|not)\b/i;

function untranslated(missing) {
  // each sentence on its own: a line can be half Spanish, half English
  const sentences = [];
  for (const t of missing) for (const part of String(t).split(/(?<=[.!?:])\s+/)) if (part.trim()) sentences.push(part.trim());
  return sentences.filter((t) => {
    // course and company names are English on purpose
    const plain = t.replace(/<[^>]+>/g, " ")
      .replace(/\bThe (Gymnastics|Coaches|Endurance|Weightlifting) Course\b/gi, " ")
      .replace(/\bBirdBox( Coaching( Limited| Ltd)?| Learn| Academy| Mentorship)?\b/gi, " ");
    // already in Spanish (written in that language by the code itself)
    if (/[áéíóúñ¿¡]/i.test(plain) || /\b(que|para|con|tu|una|los|las|del|por|nos|te|el|la|de|en|y|fue|es|un)\b/i.test(plain)) return false;
    return (plain.match(/[A-Za-z]{2,}/g) || []).length >= 3 && ENGLISH.test(plain);
  });
}

// { subject, text, html } in English -> the same in `lang`.
// Returns { ...email, lang, missing } where lang is what was actually used.
export function localise(email, lang) {
  lang = siteLang(lang);
  if (lang === "en") return { ...email, lang: "en", missing: [] };
  const dict = dictFor(lang);
  const missing = new Set();
  const out = { ...email };

  if (email.subject) {
    const s = lookup(dict, email.subject);
    if (s == null) missing.add(norm(email.subject)); else out.subject = s;
  }

  if (email.html) {
    const wrapped = /<html[\s>]/i.test(email.html) ? email.html : `<!DOCTYPE html><html><head></head><body>${email.html}</body></html>`;
    const { document } = parseHTML(wrapped);
    translateTree(document.body, dict, lang, missing);
    for (const a of document.querySelectorAll("a[href]")) a.setAttribute("href", localUrl(a.getAttribute("href"), lang));
    document.documentElement.setAttribute("lang", lang);
    out.html = /<html[\s>]/i.test(email.html) ? "<!DOCTYPE html>\n" + document.documentElement.outerHTML : document.body.innerHTML;
  }

  if (email.text) {
    // the plain-text version, line by line; blank lines and links kept
    out.text = String(email.text).split("\n").map((line) => {
      const t = line.trim();
      if (!t || !/[A-Za-z]{2}/.test(t) || /^https?:\/\/\S+$/.test(t)) return line.replace(/https?:\/\/\S+/g, (u) => localUrl(u, lang));
      const lead = line.match(/^\s*(?:[-•*]\s+)?/)[0];
      const body = line.slice(lead.length);
      let r = lookup(dict, body);
      // headings written in capitals in the plain-text email
      if (r == null && body === body.toUpperCase()) r = upper(dict).get(norm(body)) ?? null;
      if (r == null) { missing.add(norm(body)); return line; }
      return lead + r.replace(/https?:\/\/\S+/g, (u) => localUrl(u, lang));
    }).join("\n");
  }

  // Last check, on what would actually be sent: any English sentence left
  // anywhere (for example inside a line matched as a whole) means the
  // English email goes instead.
  const left = new Set(missing);
  if (out.text) for (const line of String(out.text).split("\n")) left.add(norm(line));
  if (out.html) {
    const { document } = parseHTML(`<!DOCTYPE html><html><body>${out.html}</body></html>`);
    const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) left.add(norm(c.nodeValue)); else if (c.nodeType === 1 && !/^(SCRIPT|STYLE)$/i.test(c.tagName)) walk(c); } };
    walk(document.body);
  }
  if (out.subject) left.add(norm(out.subject));
  const done = (t) => dict.outputs.has(t) || [...upper(dict).values()].includes(t);
  const gaps = untranslated(new Set([...left].filter((t) => !done(t))));
  if (gaps.length) return { ...email, lang: "en", missing: gaps };
  return { ...out, lang, missing: [] };
}
