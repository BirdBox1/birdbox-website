// netlify/lib/learn-pass.mjs
//
// The Level 1 discounts shown in BirdBox Learn (Nathan, 1 Nov 2026), so
// people do not have to ask for them afterwards:
//
//   online -> live   bought TGC (or TCC) Level 1 Online: 50% off a Level 1
//                    live seminar of the same course. Reached only from
//                    their logged-in BirdBox Learn page, through a pass.
//   live -> online   attended a TGC (or TCC) Level 1 live seminar: 50% off
//                    Level 1 Online of the same course, through their
//                    personal offer link (online_offers, as already sent
//                    after seminars).
//
// Never across courses: TGC to TGC, TCC to TCC. Once used, it is gone.
//
// The pass is not a code. It is signed here, names one person (their
// login, email and the name already on their BirdBox record), one course
// family, and lasts a day. The seminar checkout checks it again, takes the
// 50% off, and books the seat in that name and email, which cannot be
// changed there. So passing it on gets nobody else anything.

import crypto from "node:crypto";
import { db } from "./directory.mjs";

const SECRET = process.env.LEARN_PASS_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "x";
const DAY = 86400000;
export const PASS_PERCENT = 50;
export const BRANDS = ["tgc", "tcc"];

// on the registration, so a second 50% booking can be refused
export const passCode = (brand) => `L1ONLINE50-${String(brand).toUpperCase()}`;

const b64 = (s) => Buffer.from(s).toString("base64url");
const sign = (body) => crypto.createHmac("sha256", SECRET).update("learn-pass:" + body).digest("base64url");

export function makePass({ user, email, first, last, brand }) {
  const body = b64(JSON.stringify({ u: user, e: email, f: first, l: last, b: brand, x: Date.now() + DAY }));
  return body + "." + sign(body);
}

export function readPass(token) {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac) return null;
  const want = sign(body);
  if (mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!p.x || p.x < Date.now() || !BRANDS.includes(p.b)) return null;
    return { user: p.u, email: p.e, first: p.f, last: p.l, brand: p.b };
  } catch (e) { return null; }
}

const like = (email) => String(email || "").replace(/[%_\\]/g, "\\$&");
const isL1 = (level) => String(level || "").replace(/\D/g, "") === "1";

// The Level 1 online courses they own, by course family
async function onlineL1(email) {
  const { data } = await db.from("learn_enrolments")
    .select("learn_courses(brand, level)").ilike("email", like(email));
  return new Set((data || []).map((r) => r.learn_courses).filter((c) => c && isL1(c.level))
    .map((c) => String(c.brand || "").toLowerCase()));
}

// Their Level 1 live seminar registrations, attended or not
async function liveL1(email) {
  const { data } = await db.from("registrations")
    .select("id, first_name, last_name, attended, status, discount_code, created_at, courses!registrations_course_id_fkey(brand, type, level)")
    .ilike("email", like(email)).order("created_at", { ascending: false });
  return (data || []).filter((r) => r.courses && r.courses.type === "live_seminar" && isL1(r.courses.level));
}

// Level 1 seminars from before our records: verified by the office on
// their Trainer Directory listing, or a certificate we sent through
// SimpleCert (Nathan, 17 Nov 2026)
async function verifiedLiveL1(user, email) {
  const out = new Set();
  const e = String(email || "").trim().toLowerCase();
  if (e) {
    const { data: past } = await db.from("past_certificates").select("brand")
      .eq("email", e).eq("kind", "seminar").eq("level", "1").is("revoked_at", null);
    for (const p of past || []) out.add(String(p.brand || "").toLowerCase());
  }
  if (!user?.id) return out;
  const { data: prof } = await db.from("directory_profiles").select("id").eq("user_id", user.id).maybeSingle();
  if (!prof) return out;
  const { data } = await db.from("directory_courses").select("brand, level, kind")
    .eq("profile_id", prof.id).not("verified_at", "is", null);
  for (const c of data || []) {
    if (c.kind !== "online" && c.kind !== "workshop" && isL1(c.level)) out.add(String(c.brand || "").toLowerCase());
  }
  return out;
}

// Their most recent Level 1 seminar certificate per course, sent through
// SimpleCert in the last five years: { tgc: id, tcc: id }
export const PAST_OFFER_YEARS = 5;
export async function recentPastL1(email) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return {};
  const since = new Date();
  since.setFullYear(since.getFullYear() - PAST_OFFER_YEARS);
  const { data } = await db.from("past_certificates").select("id, brand, awarded_on")
    .eq("email", e).eq("kind", "seminar").eq("level", "1").is("revoked_at", null)
    .gte("awarded_on", since.toISOString().slice(0, 10)).order("awarded_on", { ascending: false });
  const out = {};
  for (const p of data || []) if (!out[p.brand]) out[p.brand] = p.id;
  return out;
}

const split = (name) => {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  const i = n.lastIndexOf(" ");
  return i > 0 ? { first: n.slice(0, i), last: n.slice(i + 1) } : n ? { first: n, last: "" } : null;
};

// The name the seat is booked in: as on their BirdBox certificate, else
// their last seminar registration, else their account.
export async function lockedName(user, email) {
  const { data: oc } = await db.from("learn_certificates").select("name")
    .or(`user_id.eq.${user.id},email.ilike.${like(email)}`).order("created_at", { ascending: false }).limit(1);
  if (oc?.[0]?.name) { const n = split(oc[0].name); if (n?.last) return { ...n, from: "certificate" }; }
  const { data: regs } = await db.from("registrations").select("id, first_name, last_name")
    .ilike("email", like(email)).order("created_at", { ascending: false }).limit(5);
  const ids = (regs || []).map((r) => r.id);
  if (ids.length) {
    const { data: lc } = await db.from("certificates").select("participant_name").in("registration_id", ids)
      .order("issued_at", { ascending: false }).limit(1);
    if (lc?.[0]?.participant_name) { const n = split(lc[0].participant_name); if (n?.last) return { ...n, from: "certificate" }; }
    const r = regs.find((x) => x.first_name && x.last_name && x.first_name !== "—");
    if (r) return { first: r.first_name, last: r.last_name };
  }
  const m = user.user_metadata || {};
  if (m.first_name && m.last_name) return { first: m.first_name, last: m.last_name };
  return split(m.full_name || m.name);
}

async function boughtWithSeminar(regs) {
  if (!regs.length) return false;
  const { data } = await db.from("online_offers").select("id")
    .in("registration_id", regs.map((r) => r.id)).not("online_sale_id", "is", null).limit(1);
  return !!(data && data.length);
}

// What they are owed, for the My courses tab
export async function discountsFor(user, email) {
  const [online, live, verified, recent] = await Promise.all([onlineL1(email), liveL1(email), verifiedLiveL1(user, email), recentPastL1(email)]);
  const out = [];
  for (const b of BRANDS) {
    const lives = live.filter((r) => String(r.courses.brand).toLowerCase() === b);
    const active = lives.filter((r) => (r.status || "active") !== "cancelled");
    // online -> live: not yet booked a Level 1 seminar of this course, and
    // no older Level 1 seminar verified on their directory listing or
    // sent through SimpleCert either (Nathan, 16 Nov 2026: both bought
    // already means no offer)
    // and not when the online course was itself bought at 50% with a seminar
    // booking they have since cancelled (Nathan, 23 Dec 2026)
    if (online.has(b) && !active.length && !verified.has(b) && !(await boughtWithSeminar(lives))) out.push({ kind: "seminar", brand: b });
    // live -> online: attended, and no online course yet
    const attended = active.find((r) => r.attended === true);
    if (attended && !online.has(b)) out.push({ kind: "online", brand: b, registration_id: attended.id });
    // or a Level 1 seminar certificate sent through SimpleCert in the last
    // five years (Nathan, 17 Nov 2026)
    else if (!attended && !online.has(b) && recent[b]) out.push({ kind: "online", brand: b, past_certificate_id: recent[b] });
  }
  return out;
}

// Has this person already booked with their 50%?
export async function passUsed(email, brand) {
  const { count } = await db.from("registrations").select("id", { count: "exact", head: true })
    .ilike("email", like(email)).eq("discount_code", passCode(brand)).neq("status", "cancelled");
  return (count || 0) > 0;
}
