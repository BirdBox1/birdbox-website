import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db } from "../lib/directory.mjs";

// netlify/functions/client-errors.mjs
//
// POST /.netlify/functions/client-errors — a short note from a visitor's
// browser that a database call failed there (Nathan, 30 Nov 2026). Sent by
// /error-report.js on the website and by the programming app. It becomes
// one row in public.function_errors ("browser/learn", "browser/portal",
// "browser/site", "browser/app"), which the hourly health check emails to
// info@.
//
// Anyone can call this, so it takes very little and trusts none of it:
// small notes only, email addresses blanked out, at most 20 notes an hour
// from one connection and 300 an hour in all. It always answers 204, so it
// tells a caller nothing.

const APPS = new Set(["learn", "portal", "site", "app"]);
const ORIGINS = new Set([
  "https://app.birdboxcoaching.com", "https://birdbox-train.netlify.app",
  "capacitor://localhost", "https://localhost", "http://localhost",
]);
const PER_IP_HOUR = 20;
const ALL_HOUR = 300;
const seen = new Map(); // connection -> [times], this instance only

const clean = (s, n) => String(s == null ? "" : s)
  .replace(/[^\s"'<>@]+@[^\s"'<>@]+\.[a-z]{2,}/gi, "[email]")
  .replace(/[\u0000-\u001f]/g, " ")
  .slice(0, n);

function cors(req) {
  const o = req.headers.get("origin");
  return o && ORIGINS.has(o)
    ? { "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" }
    : {};
}

const __watched = async (req, context) => {
  const done = () => new Response(null, { status: 204, headers: cors(req) });
  if (req.method === "OPTIONS") return done();
  if (req.method !== "POST") return done();

  const text = await req.text().catch(() => "");
  if (!text || text.length > 2000) return done();
  let n;
  try { n = JSON.parse(text); } catch { return done(); }
  const status = Number(n?.status);
  if (!APPS.has(n?.app) || !(status >= 400 && status <= 599)) return done();

  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "?";
  const now = Date.now();
  const mine = (seen.get(ip) || []).filter((t) => now - t < 3600000);
  if (mine.length >= PER_IP_HOUR) return done();
  mine.push(now);
  seen.set(ip, mine);
  if (seen.size > 5000) seen.clear();

  const { count } = await db.from("function_errors").select("id", { count: "exact", head: true })
    .like("fn", "browser/%").gte("at", new Date(now - 3600000).toISOString());
  if ((count || 0) >= ALL_HOUR) return done();

  const call = clean(n.call, 160).split("?")[0];
  await db.from("function_errors").insert({
    fn: "browser/" + n.app,
    status,
    method: call.split(" ")[0].slice(0, 10) || null,
    path: clean(n.page, 200).split("?")[0] || null,
    message: `Call failed: ${call} answered ${status}: ${clean(n.error, 300)}`,
  });
  return done();
};

export default watch("client-errors", __watched);
