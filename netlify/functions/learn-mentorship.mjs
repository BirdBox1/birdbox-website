// netlify/functions/learn-mentorship.mjs
//
// The signed-in person's own BirdBox Mentorship pre-registration, for the
// Mentorship tab in BirdBox Learn (Nathan, 2 Dec 2026). Found by their
// login email. mentor_applications has no browser access, so this is the
// only way the tab can see it, and it only ever returns their own.
//
// GET  -> { application: null | { status, first_name, tz, starts_on, created_at, mentor,
//            slots?: [{starts_at, ends_at}], booking?: {starts_at, ends_at}, fee } }
//         slots: the mentor's open discovery-call times, once the mentor
//         has accepted them (status call_offered)
// POST { action: "book", starts_at } -> { ok, booking } | { pending, payUrl } | { error }
//         holds the time and takes the €150 from their saved card

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json, userFrom } from "../lib/directory.mjs";
import { MENTOR_TEAM } from "../../portal/mentor/mentor-team.js";
import { openingSlots, bookDiscoveryCall, CALL_FEE_CENTS, moveByMentee, cancelByMentee, canMove, movedAlready, refundIfCancelled, MOVE_HOURS, REFUND_HOURS, subscriptionCheckout, billingPortal, callInvoices } from "../lib/mentorship-flow.mjs";
import { priceOf } from "../../portal/mentor/mentor-team.js";

async function myApplication(email) {
  const { data, error } = await db.from("mentor_applications").select("*")
    .ilike("email", email.replace(/[%_\\]/g, "\\$&"))
    .order("created_at", { ascending: false }).limit(5);
  if (error) throw error;
  const rows = data || [];
  // The live one if there is one; otherwise the latest (withdrawn / declined).
  return rows.find((r) => !["withdrawn", "declined"].includes(r.status)) || rows[0] || null;
}

const __watched = async (req) => {
  const user = await userFrom(req);
  if (!user?.email) return json({ error: "Please log in again." }, 401);
  try {
    const a = await myApplication(user.email);

    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (!a) return json({ error: "We couldn't find your pre-registration." }, 404);
      if (body.action === "move") {
        if (!Date.parse(body.starts_at || "")) return json({ error: "Pick a time." }, 400);
        const r = await moveByMentee(a, body.starts_at);
        return r.error ? json({ error: r.error }, 409) : json(r);
      }
      if (body.action === "subscribe" || body.action === "manage") {
        const r = body.action === "subscribe" ? await subscriptionCheckout(a, new URL(req.url).origin) : await billingPortal(a, new URL(req.url).origin);
        return r.error ? json({ error: r.error }, 409) : json({ ok: true, url: r.url });
      }
      if (body.action === "cancel") {
        const r = await cancelByMentee(a);
        return r.error ? json({ error: r.error }, 409) : json(r);
      }
      if (body.action !== "book") return json({ error: "Unknown action." }, 400);
      if (a.status === "call_booked") return json({ error: "Your discovery call is already booked." }, 409);
      if (!Date.parse(body.starts_at || "")) return json({ error: "Pick a time." }, 400);
      const r = await bookDiscoveryCall(a, body.starts_at);
      if (r.error) return json({ error: r.error }, 409);
      if (r.pending) return json({ pending: true, payUrl: r.payUrl });
      return json({ ok: true, booking: { starts_at: r.booking.starts_at, ends_at: r.booking.ends_at } });
    }

    if (!a) return json({ application: null }, 200, "private, no-store");
    let mentor = null;
    if (a.mentor_id && ["call_offered", "call_booked", "accepted", "declined"].includes(a.status)) {
      const t = MENTOR_TEAM.find((m) => m.id === a.mentor_id);
      const { data: s } = await db.from("staff").select("full_name").eq("id", a.mentor_id).maybeSingle();
      mentor = { name: s?.full_name || t?.name || "Your mentor", photo: t ? `/birdbox-team/${t.photo}.jpeg` : null };
    }
    const out = { status: a.status, first_name: a.first_name, tz: a.tz, starts_on: a.starts_on, created_at: a.created_at, mentor, fee: CALL_FEE_CENTS / 100 };
    if (a.status === "call_offered") {
      out.slots = (await openingSlots(a.mentor_id, 21)).slots;
      // a time held while their bank confirms the €150 (3D Secure): the way back to Stripe's page
      if (a.booking_id) {
        const [{ data: hb }, invs] = await Promise.all([
          db.from("mentor_bookings").select("starts_at, status").eq("id", a.booking_id).maybeSingle(),
          callInvoices(a, a.booking_id).catch(() => []),
        ]);
        const inv = invs.find((i) => i.status === "open" && i.hosted_invoice_url);
        if (hb?.status === "booked" && inv) out.pending_payment = { starts_at: hb.starts_at, pay_url: inv.hosted_invoice_url };
      }
    }
    // the Discovery Report in their portfolio, once sent; the offer with it
    if (["accepted", "declined"].includes(a.status)) {
      const { data: rep } = await db.from("mentor_reports").select("body, outcome, sent_at").eq("application_id", a.id).eq("status", "sent").maybeSingle();
      if (rep) out.report = { ...rep.body, outcome: rep.outcome, sent_at: rep.sent_at };
      if (a.status === "accepted") {
        const t = MENTOR_TEAM.find((m) => m.id === a.mentor_id);
        out.offer = { weekly: priceOf(t || {}), starts_on: a.starts_on, enrolled: !!a.stripe_subscription_id };
      }
    }
    if (a.booking_id && ["call_booked", "accepted"].includes(a.status)) {
      const { data: b } = await db.from("mentor_bookings").select("starts_at, ends_at, status, room_url, note").eq("id", a.booking_id).maybeSingle();
      if (b && b.status !== "cancelled") {
        out.booking = { starts_at: b.starts_at, ends_at: b.ends_at, can_move: canMove(b), moved: movedAlready(b),
          refund_if_cancelled: refundIfCancelled(b) / 100, move_hours: MOVE_HOURS, refund_hours: REFUND_HOURS };
        if (canMove(b)) out.slots = (await openingSlots(a.mentor_id, 21)).slots;
        // The Join button: from 15 minutes before until an hour after the end.
        // The room only exists once the mentor has started the call (mentor-call.mjs).
        const now = Date.now(), open = now > Date.parse(b.starts_at) - 15 * 60000 && now < Date.parse(b.ends_at) + 3600000;
        if (open && b.status === "booked") { out.booking.join_window = true; if (b.room_url) out.booking.room_url = b.room_url; }
      }
    }
    return json({ application: out }, 200, "private, no-store");
  } catch (err) {
    console.error("learn-mentorship", err);
    return json({ error: "Something went wrong." }, 500);
  }
};
export default watch("learn-mentorship", __watched);
