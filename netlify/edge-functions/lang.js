// netlify/edge-functions/lang.js
//
// Serves the website in another language (Nathan, 14 Dec 2026).
// /es/tgc/level-1/ is the English page /tgc/level-1/ with its words
// swapped for Spanish ones before it leaves Netlify, so a visitor, Google
// and link previews all get a Spanish page. See /i18n/core.js for how
// the swapping works and /i18n/es.json for the words.
//
// Anything that is not a page (pictures, scripts, data) is passed
// through from its English address unchanged.
import { parseHTML } from "https://esm.sh/linkedom@0.18.12";
import { LANGUAGES, LIVE_LANGUAGES, makeDict, addCountries, translateTree, translateHead, stripLang } from "../../i18n/core.js";
import es from "../../i18n/es.json" with { type: "json" };
import fr from "../../i18n/fr.json" with { type: "json" };
import it from "../../i18n/it.json" with { type: "json" };
import de from "../../i18n/de.json" with { type: "json" };
import pt from "../../i18n/pt.json" with { type: "json" };
import pl from "../../i18n/pl.json" with { type: "json" };
import ja from "../../i18n/ja.json" with { type: "json" };
import ko from "../../i18n/ko.json" with { type: "json" };
import zhTw from "../../i18n/zh-tw.json" with { type: "json" };
import zhCn from "../../i18n/zh-cn.json" with { type: "json" };
import nl from "../../i18n/nl.json" with { type: "json" };

const SITE = "https://birdboxcoaching.com";

// German and Japanese are open to everyone and on Google (Nathan, 17 Dec
// 2026: LIVE_LANGUAGES in /i18n/core.js). The other languages are still
// being checked: kept out of search engines, and anyone without the
// preview link is sent to the English page. Opening any page with
// ?preview=birdbox-review once lets that browser in for 90 days.
const PREVIEW_KEY = "birdbox-review";
const PREVIEW_COOKIE = "bb_preview";

const DICTS = { es: addCountries(makeDict(es), "es"), fr: addCountries(makeDict(fr), "fr"), it: addCountries(makeDict(it), "it"), de: addCountries(makeDict(de), "de"), pt: addCountries(makeDict(pt), "pt"), pl: addCountries(makeDict(pl), "pl"), ja: addCountries(makeDict(ja), "ja"), ko: addCountries(makeDict(ko), "ko"), "zh-tw": addCountries(makeDict(zhTw), "zh-tw"), "zh-cn": addCountries(makeDict(zhCn), "zh-cn"), nl: addCountries(makeDict(nl), "nl") };

export default async (request) => {
  const url = new URL(request.url);
  const lang = url.pathname.split("/")[1];
  if (!LANGUAGES.includes(lang)) return;
  const live = LIVE_LANGUAGES.includes(lang);

  // a language not open yet: reviewers only
  if (!live) {
    if (url.searchParams.get("preview") === PREVIEW_KEY) {
      url.searchParams.delete("preview");
      return new Response(null, { status: 302, headers: {
        location: url.pathname + url.search + url.hash,
        "set-cookie": `${PREVIEW_COOKIE}=1; Path=/; Max-Age=7776000; Secure; SameSite=Lax`,
        "cache-control": "no-store",
      } });
    }
    const cookies = request.headers.get("cookie") || "";
    const allowed = new RegExp("(^|;\\s*)" + PREVIEW_COOKIE + "=1(;|$)").test(cookies);
    if (!allowed && request.method === "GET") {
      return new Response(null, { status: 302, headers: {
        location: stripLang(url.pathname) + url.search, "cache-control": "no-store",
      } });
    }
  }

  // the English page this is a translation of
  const englishPath = stripLang(url.pathname);
  const english = new URL(englishPath + url.search, url);
  // also as a query value, so the link-preview function (share-meta.js)
  // knows which language to describe the page in
  english.searchParams.set("bb_lang", lang);
  const res = await fetch(english, {
    headers: { "user-agent": request.headers.get("user-agent") || "", "accept": request.headers.get("accept") || "*/*", "x-bb-lang": lang },
    redirect: "manual",
  });

  // a redirect stays inside the language
  if (res.status >= 300 && res.status < 400) {
    const to = res.headers.get("location") || "/";
    const target = new URL(to, english);
    if (target.origin === url.origin) {
      return Response.redirect(new URL("/" + lang + stripLang(target.pathname) + target.search, url), res.status);
    }
    return res;
  }

  const type = res.headers.get("content-type") || "";
  if (!type.includes("text/html")) return res;

  const html = await res.text();
  const { document } = parseHTML(html);
  const dict = DICTS[lang];
  translateHead(document, dict, lang, englishPath, SITE);
  translateTree(document.body, dict, lang);

  if (!live) {
    for (const m of document.querySelectorAll('meta[name="robots"]')) m.remove();
    const robots = document.createElement("meta");
    robots.setAttribute("name", "robots");
    robots.setAttribute("content", "noindex, nofollow");
    document.head.prepend(robots);
  }

  // the language, set before the page's own scripts run (dates, names)
  const set = document.createElement("script");
  set.textContent = `window.BB_LANG = "${lang}";`;
  document.head.prepend(set);

  // the browser half, for words the page adds while it runs
  const s = document.createElement("script");
  s.setAttribute("type", "module");
  s.setAttribute("src", "/i18n/runtime.js");
  document.head.append(s);

  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.set("content-language", lang);
  if (!live) headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("content-type", "text/html; charset=utf-8");
  // a preview page must not be kept in a shared cache and shown to others
  if (!live) headers.set("cache-control", "private, no-store");
  return new Response("<!DOCTYPE html>\n" + document.documentElement.outerHTML, { status: res.status, headers });
};

export const config = { path: ["/es", "/es/*", "/fr", "/fr/*", "/it", "/it/*", "/de", "/de/*", "/pt", "/pt/*", "/pl", "/pl/*", "/ja", "/ja/*", "/ko", "/ko/*", "/zh-tw", "/zh-tw/*", "/zh-cn", "/zh-cn/*", "/nl", "/nl/*"] };
