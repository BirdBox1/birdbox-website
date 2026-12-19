import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
// netlify/functions/visit.mjs
//
// Our own visitor counter (Nathan, 18 Dec 2026). /visit.js sends one small
// message here for every public page opened; this saves one row in
// public.site_visits. The figures are shown to admins at /portal/visits/.
//
// Nothing personal is kept and nothing is put on the visitor's device:
//   - no IP address: the address and the browser name are mixed with a
//     secret that changes every day (site_visit_salt) into a one-way code,
//     so one person counts once a day and cannot be traced or followed
//   - the country comes from Netlify (two letters), never the city
//   - only the other website's name is kept as the referrer, never the
//     full address (that can carry search words or emails)
//   - anything after "?" in our own address is dropped
//
// It always answers 204 and never an error a visitor could see: a visit
// that cannot be saved is simply not counted.

import { createHash } from "node:crypto";
import { db } from "../lib/directory.mjs";

// Kept in step with LANGUAGES in i18n/core.js. Add a language here when
// it is added there, or its visits count as English.
const LANGS = new Set(["es", "fr", "it", "de", "pt", "pl", "ja", "ko", "zh-tw", "zh-cn", "nl"]);

// Search engines, link previews and test tools that run page scripts.
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|curl|wget|python|node-fetch|axios|playwright|puppeteer|phantom|selenium/i;

// Never counted: the team's and learners' own areas.
const SKIP = /^\/(portal|learn|\.netlify|api)(\/|$)/;

const OWN = /(^|\.)birdboxcoaching\.com$|\.netlify\.app$|^localhost$|^127\.0\.0\.1$/;

let saltDay = "";
let salt = "";
async function todaysSalt() {
  const day = new Date().toISOString().slice(0, 10);
  if (day === saltDay && salt) return salt;
  const { data, error } = await db.rpc("site_visit_salt");
  if (error || !data) throw new Error("no salt");
  saltDay = day;
  salt = data;
  return salt;
}

const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

const __watched = async (req, context) => {
  if (req.method !== "POST") return done();
  const ua = req.headers.get("user-agent") || "";
  if (!ua || BOT.test(ua)) return done();

  let body;
  try { body = JSON.parse(await req.text()); } catch { return done(); }
  let raw = typeof body?.p === "string" ? body.p : "";
  if (!raw.startsWith("/") || raw.length > 300) return done();
  raw = raw.split("?")[0].split("#")[0];

  // /de/tcc/ -> lang de, path /tcc/
  let lang = "en";
  let path = raw;
  const first = raw.split("/")[1]?.toLowerCase() || "";
  if (LANGS.has(first)) {
    lang = first;
    path = raw.slice(first.length + 1) || "/";
  }
  if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) path += "/";
  if (SKIP.test(path)) return done();

  let referrer = null;
  try {
    const host = new URL(String(body?.r || "")).hostname.replace(/^www\./, "").toLowerCase();
    if (host && !OWN.test(host)) referrer = host.slice(0, 100);
  } catch { /* no referrer */ }

  let country = null;
  const code = context?.geo?.country?.code;
  if (code && /^[A-Za-z]{2}$/.test(code)) country = code.toUpperCase();

  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "";
  try {
    const visitor = createHash("sha256").update(await todaysSalt() + "|" + ip + "|" + ua).digest("hex").slice(0, 20);
    const { error } = await db.from("site_visits").insert({
      path: path.slice(0, 200), lang, country, referrer, visitor,
      mobile: /mobile|android|iphone|ipad/i.test(ua),
    });
    if (error) console.error("visit: insert failed", error.message);
  } catch (e) {
    console.error("visit:", e.message || e);
  }
  return done();
};

export default watch("visit", __watched);
