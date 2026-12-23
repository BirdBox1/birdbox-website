// netlify/functions/parent-consent.mjs
//
// The parent or guardian form for a participant under 18 (Nathan,
// 23 Dec 2026). Staff copy /parent-consent/?r=<registration id> from the
// portal and send it to the parent, who fills it in and signs.
//
// No login. The registration's uuid is the key, and it only ever shows
// the participant's name and the course, never an email, phone or price.
//
//   GET  ?r=<registration id>   what the form needs to draw itself
//   POST { r, ...answers }       save the signed consent

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

export const VERSION = "parent-2026-12-v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAD_LINK = "This link is not valid. Please reply to the email it came in and we will help.";

const __watched = async (request) => {
  try {
    if (request.method === "GET") {
      const r = new URL(request.url).searchParams.get("r") || "";
      const reg = await byId(r);
      if (!reg) return json({ error: BAD_LINK }, 404);
      const { data: done } = await supabase.from("parent_consents")
        .select("signed_at, parent_name").eq("registration_id", reg.id)
        .order("signed_at", { ascending: false }).limit(1);
      return json({
        child: [reg.first_name, reg.last_name].filter(Boolean).join(" "),
        course: courseLine(reg.courses),
        signed: done && done[0] ? { at: done[0].signed_at, by: done[0].parent_name } : null,
        version: VERSION,
      });
    }

    if (request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      const reg = await byId(b.r);
      if (!reg) return json({ error: BAD_LINK }, 404);

      const t = (v, max = 200) => String(v ?? "").trim().slice(0, max);
      const row = {
        registration_id: reg.id,
        course_id: reg.course_id,
        version: VERSION,
        child_name: t(b.child_name),
        child_dob: t(b.child_dob, 10),
        parent_name: t(b.parent_name),
        relationship: t(b.relationship, 80),
        parent_email: t(b.parent_email).toLowerCase(),
        parent_phone: t(b.parent_phone, 40),
        emergency_name: t(b.emergency_name) || null,
        emergency_phone: t(b.emergency_phone, 40) || null,
        health_notes: t(b.health_notes, 2000) || null,
        media_consent: b.media_consent === true,
        signature_png: String(b.signature_png || ""),
        ip_address: request.headers.get("x-nf-client-connection-ip") || request.headers.get("x-forwarded-for") || null,
        user_agent: t(request.headers.get("user-agent"), 400) || null,
      };

      const missing = [];
      if (!row.child_name) missing.push("the participant's name");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.child_dob) || isNaN(Date.parse(row.child_dob))) missing.push("their date of birth");
      if (!row.parent_name) missing.push("your name");
      if (!row.relationship) missing.push("your relationship to them");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.parent_email)) missing.push("your email");
      if (!row.parent_phone) missing.push("your phone number");
      if (missing.length) return json({ error: "Please add " + missing.join(", ") + "." }, 400);

      if (b.agree_consent !== true || b.agree_terms !== true || b.agree_health !== true) {
        return json({ error: "Please tick the three boxes to give your consent." }, 400);
      }
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(row.signature_png) || row.signature_png.length > 400000) {
        return json({ error: "Please sign in the box." }, 400);
      }

      const { error } = await supabase.from("parent_consents").insert(row);
      if (error) {
        console.error("parent-consent insert failed", error);
        return json({ error: "Could not save that. Please try again in a moment." }, 500);
      }
      return json({ ok: true });
    }

    return json({ error: "Use GET or POST" }, 405);
  } catch (err) {
    console.error("parent-consent", err);
    return json({ error: "Something went wrong. Please try again in a moment." }, 500);
  }
};

async function byId(id) {
  if (!UUID.test(String(id || ""))) return null;
  const { data } = await supabase.from("registrations")
    .select("id, course_id, first_name, last_name, status, courses!registrations_course_id_fkey(title, city, country, starts_at, ends_at, timezone)")
    .eq("id", id).maybeSingle();
  if (!data || data.status === "cancelled") return null;
  return data;
}

function courseLine(c) {
  if (!c) return "";
  const tz = c.timezone || "UTC";
  const day = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: tz });
  const when = c.starts_at
    ? (c.ends_at && day(c.ends_at) !== day(c.starts_at) ? `${day(c.starts_at)} to ${day(c.ends_at)}` : day(c.starts_at))
    : "";
  return [c.title, when].filter(Boolean).join(", ");
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export default watch("parent-consent", __watched);
