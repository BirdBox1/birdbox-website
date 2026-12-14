// netlify/functions/mentor-applications.mjs
//
// New mentees in the mentor portal (Nathan, 2 Dec 2026): the BirdBox
// Mentorship pre-registrations from /mentorship/apply/, and the steps that
// follow (see netlify/lib/mentorship-flow.mjs):
//
//   applied      admin allocates a mentor → the mentor is emailed
//   allocated    the mentor accepts (needs MIN_OPEN open discovery-call
//                times in the next 14 days) → the mentee is emailed to book
//                in Learn; or says they can't → back to applied, office told
//   call_offered waiting for the mentee to book and pay in Learn
//   call_booked  booked and paid
//
// Who sees what (Nathan, 25 Nov): admins (Nathan, Michaela) see everyone,
// allocate, keep notes and can accept for a mentor. Anyone else who can use
// the mentor portal sees only the people allocated to them, and can accept
// or turn down only those.
//
// GET  -> { me, applications, mentors, started, open: {mentorId: count}, bookings: {id: booking} }
// POST { action, id, ... }
//   preview_allocate { id, mentor_id }   admins: the mentor's email, nothing sent
//   allocate         { id, mentor_id, email_mentor }
//   accept           { id }              the allocated mentor, or an admin
//   cant_take        { id, reason }      the allocated mentor, or an admin
//   note             { id, office_notes }   admins
//   set_status       { id, status: "withdrawn" | "declined" | "applied" }   admins

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json, userFrom, sendMail } from "../lib/directory.mjs";
import { canUseMentor } from "../../portal/mentor/access.js";
import { MENTOR_TEAM, priceOf } from "../../portal/mentor/mentor-team.js";
import { MIN_OPEN, openingSlots, allocatedEmail, acceptedEmail, cantTakeEmail, mentorById, releaseHold, approveRefund, TO_APPROVE, cleanReport, sendReport } from "../lib/mentorship-flow.mjs";

const LIVE = ["applied", "allocated", "call_offered", "call_booked", "accepted"];
const COLS = "id, email, first_name, last_name, phone, country, tz, answers, preferred_mentor, mentor_id, business_name, vat_number, vat_checked, reverse_charge, status, starts_on, office_notes, created_at, updated_at, allocated_at, mentor_replied_at, mentor_reply_note, booking_id, reminded_at";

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

// Open discovery-call times in the next 14 days, for the mentors who need it shown.
async function openCounts(ids) {
  const out = {};
  await Promise.all([...new Set(ids)].map(async (id) => { try { out[id] = (await openingSlots(id, 14)).slots.length; } catch { out[id] = null; } }));
  return out;
}

const __watched = async (req) => {
  const me = await whoIs(req);
  if (!me) return json({ error: "Please sign in again." }, 401);
  if (!canUseMentor(me)) return json({ error: "The mentor portal isn't open yet." }, 403);
  const isAdmin = me.role === "admin";

  try {
    if (req.method === "GET" && new URL(req.url).searchParams.get("transcript")) {
      // the discovery call transcript, for the call's mentor or an admin
      const { data: b } = await db.from("mentor_bookings").select("mentor_id, mentee_name, starts_at, call_language, transcript").eq("id", new URL(req.url).searchParams.get("transcript")).maybeSingle();
      if (!b) return json({ error: "Call not found." }, 404);
      if (!isAdmin && b.mentor_id !== me.id) return json({ error: "This isn't your call." }, 403);
      return json({ mentee: b.mentee_name, starts_at: b.starts_at, language: b.call_language, transcript: b.transcript || null });
    }
    if (req.method === "GET") {
      let q = db.from("mentor_applications").select(COLS).neq("status", "pending_card").order("created_at", { ascending: true });
      if (!isAdmin) q = q.eq("mentor_id", me.id);
      const [{ data, error }, mentors] = await Promise.all([q, mentorList()]);
      if (error) throw error;
      const rows = data || [];
      let started = 0;
      if (isAdmin) {
        const { count } = await db.from("mentor_applications").select("id", { count: "exact", head: true }).eq("status", "pending_card");
        started = count || 0;
      }
      const waiting = rows.filter((a) => a.status === "allocated").map((a) => a.mentor_id);
      const open = await openCounts([...waiting, me.id]);
      const bookingIds = rows.map((a) => a.booking_id).filter(Boolean);
      const bookings = {};
      if (bookingIds.length) {
        const { data: bs } = await db.from("mentor_bookings").select("id, starts_at, ends_at, status, call_language, room_opened_at, transcript_ready_at").in("id", bookingIds);
        (bs || []).forEach((b) => { bookings[b.id] = b; });
      }
      // refunds waiting for an admin to approve (Nathan, 3 Dec 2026: the office approves each)
      let refunds = [];
      if (isAdmin) {
        const { data: due } = await db.from("mentor_bookings").select("id, mentee_name, mentee_email, starts_at, cancel_reason, cancelled_at, mentor_id").not("application_id", "is", null).like("cancel_reason", `%${TO_APPROVE}%`).order("cancelled_at");
        refunds = due || [];
      }
      // Discovery Reports (draft or sent) for the people on the board
      const reports = {};
      if (rows.length) {
        const { data: reps } = await db.from("mentor_reports").select("application_id, status, draft, body, outcome, sent_at, error, updated_at").in("application_id", rows.map((a) => a.id));
        (reps || []).forEach((r) => { reports[r.application_id] = r; });
      }
      const apps = rows.map((a) => isAdmin ? a : { ...a, office_notes: undefined, vat_number: undefined, business_name: undefined });
      return json({ me: { id: me.id, name: me.full_name, admin: isAdmin }, applications: apps,
        mentors: isAdmin ? mentors : mentors.filter((m) => m.id === me.id), started, open, bookings, minOpen: MIN_OPEN, refunds, reports });
    }

    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const body = await req.json().catch(() => ({}));
    if (body.action === "approve_refund") {
      if (!isAdmin) return json({ error: "Only admins can approve refunds." }, 403);
      const r = await approveRefund(body.booking_id, me.full_name);
      return r.error ? json({ error: r.error }, 409) : json(r);
    }
    const { data: app, error } = await db.from("mentor_applications").select(COLS).eq("id", body.id || "").maybeSingle();
    if (error) throw error;
    if (!app) return json({ error: "Application not found." }, 404);
    const now = new Date().toISOString();
    const mine = app.mentor_id === me.id;

    // ---------- the allocated mentor (or an admin): accept or can't take ----------
    if (body.action === "accept" || body.action === "cant_take") {
      if (!isAdmin && !mine) return json({ error: "This person isn't allocated to you." }, 403);
      if (app.status !== "allocated") return json({ error: "This person has already been answered." }, 409);
      const mentor = await mentorById(app.mentor_id);
      if (!mentor) return json({ error: "Mentor not found." }, 400);
      if (body.action === "accept") {
        const open = (await openingSlots(app.mentor_id, 14)).slots.length;
        if (open < MIN_OPEN) return json({ error: `You need at least ${MIN_OPEN} open discovery-call times in the next 2 weeks (you have ${open}). Add availability in Calendar & availability first.`, open }, 409);
        const { data: moved, error: e2 } = await db.from("mentor_applications")
          .update({ status: "call_offered", mentor_replied_at: now, mentor_reply_note: null, reminded_at: null, updated_at: now })
          .eq("id", app.id).eq("status", "allocated").select("id").maybeSingle();
        if (e2) throw e2;
        if (!moved) return json({ error: "This person has already been answered." }, 409);
        const sent = await sendMail({ ...acceptedEmail(app, mentor), onceKey: `ma-accepted-${app.id}-${mentor.id}` });
        return json({ ok: true, sent });
      }
      const reason = String(body.reason || "").trim().slice(0, 500);
      if (!reason) return json({ error: "Say briefly why, so we can find them the right mentor." }, 400);
      const { error: e2 } = await db.from("mentor_applications")
        .update({ status: "applied", mentor_id: null, mentor_replied_at: now, mentor_reply_note: `${mentor.name}: ${reason}`, reminded_at: null, updated_at: now })
        .eq("id", app.id).eq("status", "allocated");
      if (e2) throw e2;
      await sendMail(cantTakeEmail(app, mentor, reason));
      return json({ ok: true });
    }

    // ---------- the Discovery Report: the mentor (or an admin) saves and sends it ----------
    if (["save_report", "send_report", "write_by_hand"].includes(body.action)) {
      if (!isAdmin && !mine) return json({ error: "This person isn't allocated to you." }, 403);
      if (body.action === "write_by_hand") {
        // no transcript, or the draft failed: an empty report the mentor fills in from their notes
        if (!["call_booked", "accepted", "declined"].includes(app.status)) return json({ error: "There's no discovery call for this person yet." }, 409);
        const { data: ex } = await db.from("mentor_reports").select("status, draft, body").eq("application_id", app.id).maybeSingle();
        if (ex?.status === "sent") return json({ error: "This report has already been sent." }, 409);
        if (ex?.status === "draft") return json({ ok: true, report: ex });
        const row = { application_id: app.id, booking_id: app.booking_id || null, mentor_id: app.mentor_id, status: "draft", body: ex?.body || {}, error: null, updated_at: now };
        const { data: saved, error: e2 } = await db.from("mentor_reports").upsert(row, { onConflict: "application_id" }).select("status, draft, body").single();
        if (e2) throw e2;
        return json({ ok: true, report: saved });
      }
      if (body.action === "save_report") {
        const { data: saved } = await db.from("mentor_reports").update({ body: cleanReport(body.report), updated_at: now }).eq("application_id", app.id).eq("status", "draft").select("id").maybeSingle();
        return saved ? json({ ok: true }) : json({ error: "There's no draft to save (it may already be sent)." }, 409);
      }
      const r = await sendReport(app, body.report, body.outcome, me);
      return r.error ? json({ error: r.error }, 409) : json(r);
    }

    // ---------- admins only from here ----------
    if (!isAdmin) return json({ error: "Only admins can change applications." }, 403);

    if (body.action === "preview_allocate" || body.action === "allocate") {
      if (!["applied", "allocated"].includes(app.status)) return json({ error: "This person is past the allocation step." }, 409);
      const team = (await mentorList()).find((m) => m.id === body.mentor_id);
      if (!team) return json({ error: "Pick a mentor from the team." }, 400);
      const mentor = await mentorById(team.id);
      const mail = allocatedEmail(app, mentor);
      if (body.action === "preview_allocate") return json({ email: mail, open: (await openCounts([team.id]))[team.id], minOpen: MIN_OPEN });
      const { error: e2 } = await db.from("mentor_applications")
        .update({ mentor_id: team.id, status: "allocated", allocated_at: now, mentor_replied_at: null, reminded_at: null, updated_at: now }).eq("id", app.id);
      if (e2) throw e2;
      const sent = body.email_mentor && mentor.email ? await sendMail({ ...mail, onceKey: `ma-alloc-${app.id}-${team.id}-${now.slice(0, 13)}` }) : false;
      return json({ ok: true, sent });
    }
    if (body.action === "note") {
      // the note doesn't touch updated_at, which the reminders don't use either
      const { error: e2 } = await db.from("mentor_applications").update({ office_notes: String(body.office_notes || "").slice(0, 4000) }).eq("id", app.id);
      if (e2) throw e2;
      return json({ ok: true });
    }
    if (body.action === "set_status") {
      const to = body.status;
      if (!["withdrawn", "declined", "applied"].includes(to)) return json({ error: "Unknown status." }, 400);
      if (to === "applied" && !["allocated", "call_offered", "withdrawn", "declined"].includes(app.status)) return json({ error: "Can't move this one back." }, 409);
      if (app.status === "call_offered" && app.booking_id) {
        const { data: full } = await db.from("mentor_applications").select("*").eq("id", app.id).single();
        const r = await releaseHold(full); // voids the unpaid invoice too
        if (r?.paid) return json({ error: "Their €150 has just been paid, so the call is now booked. Refresh the board." }, 409);
      }
      // "applied" = back to waiting for a mentor (clears the mentor). A booked call stays in the diary: cancel it there.
      const patch = to === "applied" ? { status: "applied", mentor_id: null, booking_id: null, reminded_at: null, updated_at: now } : { status: to, updated_at: now };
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
