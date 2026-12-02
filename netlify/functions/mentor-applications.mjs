// netlify/functions/mentor-applications.mjs
//
// New mentees board in the mentor portal (Nathan, 2 Dec 2026): the real
// BirdBox Mentorship pre-registrations from /mentorship/apply/.
// The only way in to mentor_applications (no browser policies, see
// sql/mentor-applications.sql).
//
// Who sees what (Nathan, 25 Nov): admins (Nathan, Michaela) see everyone
// and allocate mentors. Anyone else who can use the mentor portal sees only
// the people allocated to them, and can't change anything here.
//
// GET  -> { me, applications, mentors, started }
// POST (admins only) { action, id, ... }
//   preview_allocate { id, mentor_id }               -> the two emails, nothing sent
//   allocate         { id, mentor_id, email_mentee, email_mentor }
//   note             { id, office_notes }
//   set_status       { id, status: "withdrawn" | "declined" | "applied" }

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json, userFrom, sendMail } from "../lib/directory.mjs";
import { learnStartLink } from "./learnworlds.mjs";
import { canUseMentor } from "../../portal/mentor/access.js";
import { MENTOR_TEAM, priceOf } from "../../portal/mentor/mentor-team.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LIVE = ["applied", "allocated", "call_offered", "call_booked", "accepted"];
const COLS = "id, email, first_name, last_name, phone, country, tz, answers, preferred_mentor, mentor_id, business_name, vat_number, vat_checked, reverse_charge, status, starts_on, office_notes, created_at, updated_at";

async function whoIs(req) {
  const user = await userFrom(req);
  if (!user) return null;
  const { data: staff } = await db.from("staff").select("id, full_name, role, active, email").eq("id", user.id).maybeSingle();
  return staff && staff.active ? staff : null;
}

// The mentor team with places left (what each set in their calendar, minus people allocated to them).
async function mentorList() {
  const ids = MENTOR_TEAM.map((m) => m.id);
  const [staff, sets, apps] = await Promise.all([
    db.from("staff").select("id, full_name, email, active, country").in("id", ids),
    db.from("mentor_settings").select("staff_id, places, tz").in("staff_id", ids),
    db.from("mentor_applications").select("mentor_id").not("mentor_id", "is", null).in("status", LIVE),
  ]);
  for (const r of [staff, sets, apps]) if (r.error) throw r.error;
  const s = Object.fromEntries((staff.data || []).map((x) => [x.id, x]));
  const p = Object.fromEntries((sets.data || []).map((x) => [x.staff_id, x]));
  const taken = {};
  (apps.data || []).forEach((a) => { taken[a.mentor_id] = (taken[a.mentor_id] || 0) + 1; });
  return MENTOR_TEAM.filter((m) => s[m.id]?.active).map((m) => ({
    id: m.id, name: m.name, email: s[m.id].email, price: priceOf(m), founder: !!m.founder,
    tz: p[m.id]?.tz || null, places: p[m.id]?.places || 0, taken: taken[m.id] || 0,
    placesLeft: Math.max(0, (p[m.id]?.places || 0) - (taken[m.id] || 0)),
  }));
}

function emailsFor(app, mentor) {
  const a = app.answers || {};
  const first = app.first_name || "there";
  const mFirst = mentor.name.split(" ")[0];
  const link = learnStartLink(app.email, 30);
  const mentee = {
    to: app.email,
    subject: `Meet your BirdBox mentor: ${mentor.name}`,
    text: [
      `Hi ${first},`,
      `Good news: your mentor for BirdBox Mentorship is ${mentor.name}.`,
      `${mFirst} will offer you times for your discovery call (60 to 90 minutes) and we'll email you when they're ready to pick from. The €150 fee is only taken once your call is booked.`,
      `Your mentorship starts on Monday 4 January 2027. You can see each step in your BirdBox account: ${link}`,
      `Any questions, just reply to this email.`,
      `BirdBox Coaching`,
    ].join("\n\n"),
  };
  mentee.html = `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#16181b;max-width:560px">
    <p>Hi ${esc(first)},</p>
    <p>Good news: your mentor for BirdBox Mentorship is <b>${esc(mentor.name)}</b>.</p>
    <p>${esc(mFirst)} will offer you times for your discovery call (60 to 90 minutes) and we'll email you when they're ready to pick from. The €150 fee is only taken once your call is booked.</p>
    <p>Your mentorship starts on <b>Monday 4 January 2027</b>.</p>
    <p><a href="${esc(link)}" style="display:inline-block;background:#2f7fd0;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:7px">Open my BirdBox account</a></p>
    <p>Any questions, just reply to this email.</p><p>BirdBox Coaching</p></div>`;
  const lines = [
    `Hi ${mFirst},`,
    `${app.first_name} ${app.last_name} is your new BirdBox Mentorship mentee, starting Monday 4 January 2027.`,
    `Where: ${app.country || "-"} · their time zone ${app.tz || "-"}`,
    `Role: ${a.role || "-"} · coaching ${a.years || "-"} years${a.gym ? " · " + a.gym : ""}`,
    `Wants help with: ${(a.help || []).join(", ") || "-"}`,
    a.why ? `In their words: "${a.why}"` : "",
    a.quals ? `Qualifications: ${a.quals}` : "",
    `Best times for calls: ${(a.times || []).join(", ") || "-"}`,
    `Next: you'll offer them times for their discovery call from the mentor portal. We'll let you know when that's open.`,
    `BirdBox Coaching`,
  ].filter(Boolean);
  const mentorMail = { to: mentor.email, subject: `New mentee: ${app.first_name} ${app.last_name}`, text: lines.join("\n\n"),
    html: `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#16181b;max-width:560px">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}</div>` };
  return { mentee, mentor: mentorMail };
}

const __watched = async (req) => {
  const me = await whoIs(req);
  if (!me) return json({ error: "Please sign in again." }, 401);
  if (!canUseMentor(me)) return json({ error: "The mentor portal isn't open yet." }, 403);
  const isAdmin = me.role === "admin";

  try {
    if (req.method === "GET") {
      let q = db.from("mentor_applications").select(COLS).neq("status", "pending_card").order("created_at", { ascending: true });
      if (!isAdmin) q = q.eq("mentor_id", me.id);
      const [{ data, error }, mentors] = await Promise.all([q, mentorList()]);
      if (error) throw error;
      // People who filled in the form but haven't saved a card yet (admins only, a count).
      let started = 0;
      if (isAdmin) {
        const { count } = await db.from("mentor_applications").select("id", { count: "exact", head: true }).eq("status", "pending_card");
        started = count || 0;
      }
      const apps = (data || []).map((a) => isAdmin ? a : { ...a, office_notes: undefined, vat_number: undefined, business_name: undefined });
      return json({ me: { id: me.id, name: me.full_name, admin: isAdmin }, applications: apps,
        mentors: isAdmin ? mentors : mentors.filter((m) => m.id === me.id), started });
    }

    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    if (!isAdmin) return json({ error: "Only admins can change applications." }, 403);
    const body = await req.json().catch(() => ({}));
    const { data: app, error } = await db.from("mentor_applications").select(COLS).eq("id", body.id || "").maybeSingle();
    if (error) throw error;
    if (!app) return json({ error: "Application not found." }, 404);
    const now = new Date().toISOString();

    if (body.action === "preview_allocate" || body.action === "allocate") {
      if (!["applied", "allocated"].includes(app.status)) return json({ error: "This person is past the allocation step." }, 409);
      const mentor = (await mentorList()).find((m) => m.id === body.mentor_id);
      if (!mentor) return json({ error: "Pick a mentor from the team." }, 400);
      const mails = emailsFor(app, mentor);
      if (body.action === "preview_allocate") return json({ emails: mails });
      const { error: e2 } = await db.from("mentor_applications").update({ mentor_id: mentor.id, status: "allocated", updated_at: now }).eq("id", app.id);
      if (e2) throw e2;
      const sent = { mentee: false, mentor: false };
      if (body.email_mentee) sent.mentee = await sendMail({ ...mails.mentee, onceKey: `ma-mentee-${app.id}-${mentor.id}` });
      if (body.email_mentor && mentor.email) sent.mentor = await sendMail({ ...mails.mentor, onceKey: `ma-mentor-${app.id}-${mentor.id}` });
      return json({ ok: true, sent });
    }
    if (body.action === "note") {
      const { error: e2 } = await db.from("mentor_applications").update({ office_notes: String(body.office_notes || "").slice(0, 4000), updated_at: now }).eq("id", app.id);
      if (e2) throw e2;
      return json({ ok: true });
    }
    if (body.action === "set_status") {
      const to = body.status;
      if (!["withdrawn", "declined", "applied"].includes(to)) return json({ error: "Unknown status." }, 400);
      // "applied" = undo: back to waiting for a mentor (clears the mentor).
      const patch = to === "applied" ? { status: "applied", mentor_id: null, updated_at: now } : { status: to, updated_at: now };
      if (to === "applied" && !["allocated", "withdrawn", "declined"].includes(app.status)) return json({ error: "Can't move this one back." }, 409);
      const { error: e2 } = await db.from("mentor_applications").update(patch).eq("id", app.id);
      if (e2) throw e2;
      return json({ ok: true });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (err) {
    console.error("mentor-applications", err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
};
export default watch("mentor-applications", __watched);
