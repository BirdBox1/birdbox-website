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

// Every sentence of every Spanish line in the word list, as a pattern
// ("has completado {title}." -> /^has completado .+?\.$/), to recognise a
// sentence we wrote ourselves once a name or a date is filled in.
const PIECES = new WeakMap();
function spanishPieces(dict) {
  if (!PIECES.has(dict)) {
    const list = [];
    const outs = [...dict.exact.values(), ...dict.patterns.map((p) => p.out)];
    for (const o of outs) {
      for (const part of String(o).replace(/<[^>]+>/g, " ").split(/(?<=(?<!\b\d{1,2})[.!?:])\s+/)) {
        const t = norm(part);
        if (!/\{[a-z0-9_]+\}/i.test(t)) continue;
        const bits = t.split(/\{[a-z0-9_]+\}/i);
        // enough real Spanish words around the gaps to recognise the sentence
        if (bits.join("").replace(/[^\p{L}]/gu, "").length < 12) continue;
        const re = "^" + bits.map((x) => x.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join(".{1,80}?") + "$";
        try { list.push({ re: new RegExp(re), fixed: bits.join("").length }); } catch (e) {}
      }
    }
    PIECES.set(dict, list);
  }
  return PIECES.get(dict);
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

// "it" -> "Italian", for office alerts about an email that fell back to English
const LANG_NAMES = { es: "Spanish", fr: "French", it: "Italian", de: "German", pt: "Portuguese", pl: "Polish", ja: "Japanese", ko: "Korean", "zh-tw": "Chinese (Taiwan)", "zh-cn": "Chinese (China)", nl: "Dutch" };
export function langName(code) { return LANG_NAMES[code] || String(code || ""); }

// The language to write to someone in: one the site speaks, else English.
export function siteLang(v) {
  const s = String(v || "").trim().toLowerCase();
  return LANGUAGES.includes(s) ? s : "en";
}

// https://birdboxcoaching.com/learn/ -> https://birdboxcoaching.com/es/learn/ (or /fr/...)
function localUrl(href, lang) {
  const m = String(href || "").match(/^(https?:\/\/(?:www\.)?birdboxcoaching\.com)(\/[^?#]*)?([?#].*)?$/i);
  if (!m) return href;
  const path = m[2] || "/";
  if (new RegExp("^/(" + LANGUAGES.join("|") + ")(/|$)").test(path) || /^\/(shop|portal|learn\/portfolio|learn\/rate|manuals|\.netlify)(\/|$)/.test(path)) return href;
  if (/\.(pdf|png|jpe?g|gif|webp|svg|ics|mp4)$/i.test(path)) return href;
  return m[1] + "/" + lang + path + (m[3] || "");
}

// To tell a sentence still in English from a Spanish one, a name, a date
// or an address: count the everyday words of each language in it.
const EN_WORDS = new Set("the you your we our us is are was were will would should could with for and but or if this that these have had to of on in at be been it please can not an new all any just from into here there what when which who how my i see ask did does do get got let our them they their".split(" "));
const ES_WORDS = new Set("de la que el en y a los del se las por un para con no una su al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde quien desde todo nos durante todos uno les ni otros ese eso ante e esto mí antes qué unos yo otro otra él esa estos mucho nada cual poco ella estar estas algo mi mis tú te ti tu tus puedes tienes tiene es son está están ha has hemos han fue ser aquí ahora pulsa entra recibirás tendrás gracias hola".split(" "));
const FR_WORDS = new Set("le la les des du de un une et pour avec vous votre vos dans sur est pas ce cette ces qui que au aux nous il elle ils sont été être plus tout tous toutes ici merci bonjour si ou mais très votre déjà encore".split(" "));
const IT_WORDS = new Set("il lo la gli le di del della dei delle degli e per con che un una uno tuo tua tuoi tue sono non nel nella nei alla al ai da dal dalla sei hai ha ci ti questo questa ecco grazie ciao corsi corso tutti tutte trovi puoi anche già ancora qui".split(" "));
const DE_WORDS = new Set("der die das und ist nicht ein eine einen einem dem den des mit für auf du dein deine deinen dir dich wir uns unser unsere zu zum zur von im bei sind wird werden auch noch schon hier danke hallo kannst hast bist wenn oder aber nach vor über".split(" "));
const PT_WORDS = new Set("o os as um uma uns umas do da dos das no na nos nas ao aos pelo pela é são não com para por que tu te teu tua teus tuas ti nós nosso nossa estás tens podes vais foi ser estar também já aqui obrigado olá se ou mas depois antes sobre mais muito".split(" "));
const PL_WORDS = new Set("i w z na do że się nie jest to dla od po przez twój twoja twoje twojego ci cię ty my nas nasz nasza jak już jeszcze tutaj dziękujemy cześć możesz masz jesteś lub ale przed po o kurs kursu".split(" "));
const NL_WORDS = new Set("de het een en niet je jij jouw jullie wij ons onze voor met op van te bij zijn wordt worden ook nog hier bedankt hoi kun kunt heb hebt bent als maar na naar dat deze dit er wat hoe waar cursus".split(" "));
// Japanese has no words in Latin letters, so any English left counts as English
const LOCAL = { es: ES_WORDS, fr: FR_WORDS, it: IT_WORDS, de: DE_WORDS, pt: PT_WORDS, pl: PL_WORDS, ja: new Set(), ko: new Set(), "zh-tw": new Set(), "zh-cn": new Set(), nl: NL_WORDS };
// words spelt the same in English and that language: they count for neither
const BOTH = {
  es: new Set(["a", "no", "me", "e", "o", "mi", "has", "ha"]),
  fr: new Set(["a", "on", "me", "or", "as"]),
  it: new Set(["a", "i", "in", "no", "e", "come", "do", "at"]),
  de: new Set(["in", "an", "was", "will", "so", "also", "bitte", "hat", "man", "most"]),
  pt: new Set(["a", "as", "do", "no", "me", "se", "e", "o", "para", "com"]),
  pl: new Set(["i", "w", "z", "na", "do", "to", "o", "po", "jak", "ale"]),
  ja: new Set(),
  ko: new Set(),
  "zh-tw": new Set(),
  "zh-cn": new Set(),
  nl: new Set(["in", "is", "we", "of", "over", "door", "al", "die", "me"]),
};
function looksEnglish(text, lang = "es") {
  text = String(text).replace(/https?:\/\/\S+/g, " ").replace(/\S+@\S+\.\S+/g, " ")
    // a bare web address ("birdboxcoaching.com/it/learn") is not words
    .replace(/\S+\.(com|org|net|ie|es|fr|it)(\/\S*)?/gi, " ");
  const words = (text.toLowerCase().match(/[a-záéíóúñüàâçèêëîïôûùœìäößãõąćęłńśźż]+/g) || []);
  if (words.length < 3) return false;
  const local = LOCAL[lang] || ES_WORDS, both = BOTH[lang] || BOTH.es;
  let en = 0, es = 0;
  for (const w of words) { if (EN_WORDS.has(w) && !both.has(w)) en++; if (local.has(w) && !both.has(w)) es++; }
  // Sentences we wrote in Spanish are recognised before this, so what is
  // left is names, dates and addresses, or English. Two everyday English
  // words is English, even with a Spanish date or name filled in ("…is
  // now miércoles, 13 de enero…"); so is one with no Spanish word at all.
  return en >= 2 || (en >= 1 && es === 0);
}

function untranslated(missing, keep = [], lang = "es") {
  // each sentence on its own: a line can be half Spanish, half English
  const sentences = [];
  for (const t of missing) for (const part of String(t).split(/(?<=(?<!\b\d{1,2})[.!?:])\s+/)) if (part.trim()) sentences.push(part.trim());
  return sentences.filter((t) => {
    // course and company names are English on purpose, and so are the
    // names the email itself passes in (a venue, a product, a course title)
    let plain = t.replace(/<[^>]+>/g, " ");
    for (const k of keep) if (k && k.length > 2) plain = plain.split(k).join(" ");
    plain = plain
      .replace(/\bThe (Gymnastics|Coaches|Endurance|Weightlifting) Course\b/gi, " ")
      .replace(/\bBirdBox( Coaching( Limited| Ltd)?| Learn| Academy| Mentorship)?\b/gi, " ");
    // already in Spanish (written in that language by the code itself)
    return looksEnglish(plain, lang);
  });
}

// { subject, text, html } in English -> the same in `lang`.
// Returns { ...email, lang, missing } where lang is what was actually used.
// keep: names in the email that stay as they are (venue, course title,
// product, person), so they never count as untranslated English.
export function localise(email, lang, keep = []) {
  keep = [...new Set(keep.filter(Boolean).map((k) => norm(String(k))))].sort((a, b) => b.length - a.length);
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
    for (const a of document.querySelectorAll("a[href]")) {
      const was = a.getAttribute("href"), now = localUrl(was, lang);
      a.setAttribute("href", now);
      // a link that shows its own address shows the Spanish one too,
      // written the same way ("https://…/c/x/" or "birdboxcoaching.com/learn")
      if (now !== was) {
        const shown = a.textContent.trim(), bare = (u) => u.replace(/^https?:\/\//, "").replace(/\/$/, "");
        if (shown === was) a.textContent = now;
        else if (shown === bare(was)) a.textContent = bare(now);
      }
    }
    // addresses written out in a sentence ("See your listing: https://…")
    const walkText = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3 && /birdboxcoaching\.com/i.test(c.nodeValue)) {
          c.nodeValue = c.nodeValue.replace(/https?:\/\/(?:www\.)?birdboxcoaching\.com[^\s<>"')]*/gi, (u) => {
            const end = u.match(/[.,;:]+$/); const core = end ? u.slice(0, -end[0].length) : u;
            return localUrl(core, lang) + (end ? end[0] : "");
          });
        } else if (c.nodeType === 1 && !/^(SCRIPT|STYLE|A)$/i.test(c.tagName)) walkText(c);
      }
    };
    walkText(document.body);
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
  // a sentence that is part of a Spanish line we wrote (with a name or a
  // date filled in) is Spanish too
  const known = (sentence) => spanishPieces(dict).some((p) => p.fixed >= sentence.length * 0.4 && p.re.test(sentence));
  const gaps = untranslated(new Set([...left].filter((t) => !done(t))), keep, lang).filter((sentence) => !known(sentence));
  if (gaps.length) return { ...email, lang: "en", missing: gaps };
  if (lang === "de") {
    // German writes clock times as "8:30 bis 17:00 Uhr", not "08:30" (Michaela, 15 Dec 2026)
    const clock = (t) => (typeof t === "string" ? t.replace(/(^|[^\d:\/=.])0(\d:\d\d)(?![\d:])/g, "$1$2") : t);
    return { ...out, subject: clock(out.subject), text: clock(out.text), html: clock(out.html), lang, missing: [] };
  }
  return { ...out, lang, missing: [] };
}
